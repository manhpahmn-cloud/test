import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Download,
  Eye,
  FileSpreadsheet,
  FileUp,
  Layers,
  Loader2,
  Printer,
  RotateCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type CornerQuad,
  type DetectedSheetData,
  type Exam,
  type GradeBreakdown,
  type GradedPaper,
  type Part1Choice,
  type Part2Choice,
  type Part2SubKey,
  type SheetTemplate,
  type StudentNameSource,
} from '../types/exam';
import type { CornerDetectionResult } from '../omr/detector';
import { buildDetectFiducialOptions } from '../omr/customTemplates';
import {
  detectAndScanSheetAsync,
  detectCornersAsync,
  warpAndScanAsync,
} from '../omr/omrWorkerClient';
import {
  cropStudentNameStrip,
  drawGradingOverlay,
  generateDemoBatchSpecs,
  renderSampleSheetCanvas,
} from '../omr/sampleSheet';
import { gradeSheet, roundScore, splitPart3ToColumns } from '../omr/scoring';
import { type BatchDuplicatePolicy, type BatchItemStatus, classifyBatchItemStatus } from '../omr/batch';
import {
  downloadSampleRosterTemplate,
  exportExamToXlsx,
  parseClassRosterFile,
} from '../utils/excelExport';
import { lookupRosterName, normalizeSbd } from '../utils/rosterUtils';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useVirtualList } from '../hooks/useVirtualList';
import {
  type BatchDraftRecord,
  canvasToJpegBlob,
  clearBatchSessionBlobs,
  clearBatchSessionDraft,
  deleteBatchSourceBlob,
  loadBatchSessionDraft,
  loadBatchSourceBlob,
  saveBatchSessionDraft,
  saveBatchSourceBlob,
} from '../utils/batchDraftVault';
import { releaseCanvas, savePaperSourceBundleToVault } from '../utils/mediaVault';
import {
  type OcrNameRequestItem,
  recognizePhachInfoBatch,
  recognizeStudentNamesBatch,
} from '../utils/nameOcrClient';
import { BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID } from '../omr/standardTemplates';
import { expandUploadedBatchFiles } from '../utils/pdfRasterizer';
import { playScanSuccessTone } from '../utils/feedback';
import { CornerAlignCanvas } from './CornerAlignCanvas';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { ModalSheet } from './ui/ModalSheet';
import { SegmentedTabs, type SegmentedTabItem } from './ui/SegmentedTabs';
import { StatusBadge } from './ui/StatusBadge';
import { useToast } from './ui/ToastProvider';
import { Button } from './ui/Button';

interface BatchScannerViewProps {
  exam: Exam;
  templates: SheetTemplate[];
  soundEnabled: boolean;
  onSaveBatchPapers: (papers: GradedPaper[], policy: BatchDuplicatePolicy) => void;
  onUpdateRoster: (roster: Record<string, string> | undefined) => void;
  onGoToResults: () => void;
  onUnsavedBatchChange?: (dirty: boolean) => void;
}

interface WarpedBufferState {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  innerW: number;
  innerH: number;
}

interface BatchRecord {
  id: string;
  order: number;
  sourceLabel: string;
  sbd: string;
  studentName: string;
  studentNameSource: StudentNameSource;
  examCode: string;
  status: BatchItemStatus;
  errorMessage?: string;
  detected: DetectedSheetData | null;
  breakdown: GradeBreakdown | null;
  cornerInfo: CornerDetectionResult | null;
  quad: CornerQuad | null;
  sensitivity: number;
  part4Score: number;
  thumbnailDataUrl?: string;
  hasSourceBlob?: boolean;
  nameStripBase64?: string;
  scannedAt: string;
}

const P1_CHOICES: Part1Choice[] = ['A', 'B', 'C', 'D'];
const P2_SUBS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function loadCanvasFromBlob(blob: Blob): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d', { willReadFrequently: true })!.drawImage(img, 0, 0);
        resolve(c);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Không thể tải lại ảnh gốc của phiếu.'));
    };
    img.src = objectUrl;
  });
}

function createCompactThumbnail(overlayCanvas: HTMLCanvasElement, targetW = 360): string {
  const thumb = document.createElement('canvas');
  thumb.width = targetW;
  thumb.height = Math.max(
    1,
    Math.round((targetW * overlayCanvas.height) / Math.max(1, overlayCanvas.width))
  );
  thumb
    .getContext('2d', { willReadFrequently: true })!
    .drawImage(overlayCanvas, 0, 0, thumb.width, thumb.height);
  const url = thumb.toDataURL('image/jpeg', 0.72);
  releaseCanvas(thumb);
  return url;
}

function formatNameSourceLabel(source: StudentNameSource): string {
  switch (source) {
    case 'roster':
      return 'Danh sách lớp';
    case 'ai':
      return 'AI đọc tay';
    case 'manual':
      return 'Nhập tay';
    default:
      return '';
  }
}

export const BatchScannerView: React.FC<BatchScannerViewProps> = ({
  exam,
  templates,
  soundEnabled,
  onSaveBatchPapers,
  onUpdateRoster,
  onGoToResults,
  onUnsavedBatchChange,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rosterInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const orderCounterRef = useRef<number>(1);
  const sessionIdRef = useRef<string>(`session-${exam.id}-${Date.now()}`);
  const draftHydratedExamRef = useRef<string | null>(null);

  const [items, setItems] = useState<BatchRecord[]>([]);
  const [aiOcrEnabled, setAiOcrEnabled] = useState<boolean>(true);
  const [duplicatePolicy, setDuplicatePolicy] = useState<BatchDuplicatePolicy>('overwrite');
  const [filterMode, setFilterMode] = useState<
    'all' | 'review' | 'ok' | 'duplicate_sbd' | 'missing_key' | 'error' | 'warning'
  >('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const isDesktop = useMediaQuery('(min-width: 768px)', true);
  const [confirmAction, setConfirmAction] = useState<'clearBatch' | 'clearRoster' | null>(null);
  const [hasSavedLatestBatch, setHasSavedLatestBatch] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [showRosterSetup, setShowRosterSetup] = useState<boolean>(false);
  const { showToast } = useToast();

  // Processing queue state
  const [processing, setProcessing] = useState<{
    active: boolean;
    phase: 'preparing' | 'omr' | 'ocr';
    done: number;
    total: number;
    label: string;
  }>({ active: false, phase: 'omr', done: 0, total: 0, label: '' });

  // Inline notices
  const [rosterNotice, setRosterNotice] = useState<string>('');
  const [ocrNotice, setOcrNotice] = useState<string>('');
  const [actionNotice, setActionNotice] = useState<string>('');
  const [savedSuccessCount, setSavedSuccessCount] = useState<number | null>(null);

  useEffect(() => {
    if (!rosterNotice) return;
    showToast({ message: rosterNotice, tone: 'success' });
    setRosterNotice('');
  }, [rosterNotice, showToast]);

  useEffect(() => {
    if (!actionNotice) return;
    const isError = actionNotice.startsWith('Không thể') || actionNotice.startsWith('Chưa có');
    showToast({ message: actionNotice, tone: isError ? 'warning' : 'success' });
    setActionNotice('');
  }, [actionNotice, showToast]);

  // Individual Inspector modal state
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [inspectSourceCanvas, setInspectSourceCanvas] = useState<HTMLCanvasElement | null>(null);
  const [inspectWarped, setInspectWarped] = useState<WarpedBufferState | null>(null);
  const [inspectAlignMode, setInspectAlignMode] = useState<boolean>(false);
  const [inspectSection, setInspectSection] = useState<'p1' | 'p2' | 'p3'>('p1');
  const [reRunningSingleOcr, setReRunningSingleOcr] = useState<boolean>(false);
  const inspectOverlayRef = useRef<HTMLCanvasElement | null>(null);

  const rosterCount = useMemo(() => Object.keys(exam.roster ?? {}).length, [exam.roster]);
  const detectOptions = useMemo(
    () => buildDetectFiducialOptions(exam.templateId, templates),
    [exam.templateId, templates]
  );

  // Cancel any in-flight work on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      onUnsavedBatchChange?.(false);
    };
  }, [onUnsavedBatchChange]);

  useEffect(() => {
    onUnsavedBatchChange?.(items.length > 0 && !hasSavedLatestBatch);
  }, [items.length, hasSavedLatestBatch, onUnsavedBatchChange]);

  // Restore auto-draft from IndexedDB when opening BatchScannerView for this exam
  useEffect(() => {
    let cancelled = false;
    draftHydratedExamRef.current = null;
    void loadBatchSessionDraft(exam.id).then((draft) => {
      if (cancelled) return;
      draftHydratedExamRef.current = exam.id;
      if (!draft || draft.records.length === 0) return;
      sessionIdRef.current = draft.sessionId;
      setDuplicatePolicy(draft.duplicatePolicy);
      const restored: BatchRecord[] = draft.records.map((r) => ({
        id: r.id,
        order: r.order,
        sourceLabel: r.sourceLabel,
        sbd: r.sbd,
        studentName: r.studentName,
        studentNameSource: r.studentNameSource,
        examCode: r.examCode,
        status: r.status,
        errorMessage: r.errorMessage,
        detected: r.detected,
        breakdown: r.breakdown,
        cornerInfo: r.cornerInfo,
        quad: r.quad ?? null,
        sensitivity: r.sensitivity,
        part4Score: r.part4Score,
        thumbnailDataUrl: r.thumbnailDataUrl,
        hasSourceBlob: r.hasSourceBlob,
        scannedAt: r.scannedAt,
      }));
      orderCounterRef.current =
        restored.reduce((max, it) => Math.max(max, it.order), 0) + 1;
      setItems(restored);
      setHasSavedLatestBatch(false);
      setActionNotice(
        `Đã khôi phục ${restored.length} phiếu từ bản nháp tự động trước đó.`
      );
    });
    return () => {
      cancelled = true;
    };
  }, [exam.id]);

  // Auto-save batch draft to IndexedDB (debounced 450ms) so iOS Safari reloads never lose work
  useEffect(() => {
    if (draftHydratedExamRef.current !== exam.id) return;
    if (items.length === 0) {
      void clearBatchSessionDraft(exam.id);
      return;
    }
    const timer = window.setTimeout(() => {
      const records: BatchDraftRecord[] = items.map((it) => ({
        id: it.id,
        order: it.order,
        sourceLabel: it.sourceLabel,
        sbd: it.sbd,
        studentName: it.studentName,
        studentNameSource: it.studentNameSource,
        examCode: it.examCode,
        status: it.status,
        errorMessage: it.errorMessage,
        detected: it.detected,
        breakdown: it.breakdown,
        cornerInfo: it.cornerInfo,
        quad: it.quad ?? undefined,
        sensitivity: it.sensitivity,
        part4Score: it.part4Score,
        thumbnailDataUrl: it.thumbnailDataUrl,
        hasSourceBlob: it.hasSourceBlob,
        scannedAt: it.scannedAt,
      }));
      void saveBatchSessionDraft({
        sessionId: sessionIdRef.current,
        examId: exam.id,
        updatedAt: new Date().toISOString(),
        duplicatePolicy,
        records,
      });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [items, duplicatePolicy, exam.id]);

  // Re-grade batch items automatically if exam config or answer keys change
  useEffect(() => {
    setItems((prev) =>
      prev.map((item) => {
        if (!item.detected) return item;
        const matchedKey = exam.answerKeys.find((k) => k.code === item.examCode) ?? null;
        const breakdown = gradeSheet(item.detected, matchedKey, exam.config, item.part4Score);
        const status = classifyBatchItemStatus(
          { ...item.detected, sbd: item.sbd, examCode: item.examCode },
          matchedKey,
          item.cornerInfo,
          item.errorMessage
        );
        return { ...item, breakdown, status };
      })
    );
  }, [exam.answerKeys, exam.config]);

  const inspectedItem = useMemo(
    () => items.find((it) => it.id === inspectId) ?? null,
    [items, inspectId]
  );

  // Load source canvas & warped buffer from IndexedDB Blob whenever opening the Inspector modal
  useEffect(() => {
    if (!inspectedItem || !inspectedItem.hasSourceBlob || !inspectedItem.quad) {
      setInspectSourceCanvas(null);
      setInspectWarped(null);
      return;
    }

    let cancelled = false;
    loadBatchSourceBlob(sessionIdRef.current, inspectedItem.id)
      .then((blob) => {
        if (!blob) throw new Error('Không tìm thấy ảnh gốc trong bộ nhớ tạm.');
        return loadCanvasFromBlob(blob);
      })
      .then(async (srcCanvas) => {
        if (cancelled) {
          releaseCanvas(srcCanvas);
          return;
        }
        setInspectSourceCanvas(srcCanvas);
        if (!inspectedItem.detected) {
          setInspectWarped(null);
          return;
        }
        const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
        if (!ctx || !inspectedItem.quad) return;
        const imgData = ctx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
        const { warped } = await warpAndScanAsync({
          rgba: imgData.data,
          width: srcCanvas.width,
          height: srcCanvas.height,
          quad: inspectedItem.quad,
          config: exam.config,
          sensitivity: inspectedItem.sensitivity,
          templates,
          preferredTemplateId: inspectedItem.detected?.templateIdUsed ?? exam.templateId ?? 'auto',
          verifiedCv1239InnerMarkers: inspectedItem.cornerInfo?.verifiedInnerMarkers ?? 0,
          transferRgba: true,
        });
        if (!cancelled) {
          setInspectWarped(warped);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInspectSourceCanvas(null);
          setInspectWarped(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    inspectedItem?.id,
    inspectedItem?.hasSourceBlob,
    inspectedItem?.quad,
    inspectedItem?.sensitivity,
    inspectedItem?.detected?.templateIdUsed,
    inspectedItem?.cornerInfo?.verifiedInnerMarkers,
    exam.config,
    exam.templateId,
    templates,
  ]);

  // Draw graded overlay inside Inspector modal
  useEffect(() => {
    if (
      !inspectOverlayRef.current ||
      !inspectWarped ||
      !inspectedItem?.detected ||
      !inspectedItem.breakdown ||
      inspectAlignMode
    ) {
      return;
    }
    const matchedKey = exam.answerKeys.find((k) => k.code === inspectedItem.examCode) ?? null;
    const matchedTemplate =
      templates.find((t) => t.id === (inspectedItem.detected?.templateIdUsed || exam.templateId)) ?? null;
    drawGradingOverlay(
      inspectOverlayRef.current,
      inspectWarped,
      inspectedItem.detected,
      matchedKey,
      exam.config,
      inspectedItem.breakdown,
      matchedTemplate
    );
  }, [
    inspectWarped,
    inspectedItem?.detected,
    inspectedItem?.breakdown,
    inspectedItem?.examCode,
    inspectAlignMode,
    exam.answerKeys,
    exam.config,
    exam.templateId,
    templates,
  ]);

  // Summary metrics, duplicates, and per-exam-code breakdown
  // Note: Số phách on rọc phách sheets is shared for an entire room/bundle, never flagged as duplicate SBD.
  const isItemPhach = useCallback(
    (item: BatchRecord) => {
      const tplId = item.detected?.templateIdUsed;
      if (tplId === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID || item.detected?.soPhach) return true;
      const tpl = templates.find((t) => t.id === tplId);
      return Boolean(tpl?.geometry.phachRegion);
    },
    [templates]
  );

  const summary = useMemo(() => {
    const keyCodes = new Set(exam.answerKeys.map((k) => k.code));
    const sbdCounts = new Map<string, number>();

    for (const item of items) {
      if (isItemPhach(item)) continue;
      const cleanSbd = normalizeSbd(item.sbd);
      if (cleanSbd && !cleanSbd.includes('?')) {
        sbdCounts.set(cleanSbd, (sbdCounts.get(cleanSbd) ?? 0) + 1);
      }
    }

    const duplicateSbdSet = new Set<string>();
    for (const [sbd, cnt] of sbdCounts.entries()) {
      if (cnt > 1) duplicateSbdSet.add(sbd);
    }

    let okCount = 0;
    let reviewCount = 0;
    let duplicateCount = 0;
    let missingKeyCount = 0;
    let errorCount = 0;
    let warningCount = 0;
    let gradedCount = 0;
    let scoreSum = 0;
    let highest = -Infinity;
    let lowest = Infinity;

    const codeBuckets = new Map<string, { count: number; sum: number }>();

    for (const item of items) {
      const cleanSbd = normalizeSbd(item.sbd);
      const isDup = !isItemPhach(item) && Boolean(cleanSbd && duplicateSbdSet.has(cleanSbd));
      const needsReview = item.status !== 'ok' || isDup;
      if (needsReview) reviewCount++;
      else okCount++;
      if (isDup) duplicateCount++;
      if (item.status === 'missing_key') missingKeyCount++;
      if (item.status === 'error') errorCount++;
      if (item.status === 'warning') warningCount++;

      if (item.breakdown) {
        gradedCount++;
        const sc = item.breakdown.totalScore;
        scoreSum += sc;
        if (sc > highest) highest = sc;
        if (sc < lowest) lowest = sc;

        const code = item.examCode.trim() || '????';
        const bucket = codeBuckets.get(code) ?? { count: 0, sum: 0 };
        bucket.count++;
        bucket.sum += sc;
        codeBuckets.set(code, bucket);
      }
    }

    const codeStats = [...codeBuckets.entries()]
      .map(([code, data]) => ({
        code,
        count: data.count,
        average: roundScore(data.sum / Math.max(1, data.count)),
        hasAnswerKey: keyCodes.has(code),
      }))
      .sort((a, b) => a.code.localeCompare(b.code));

    return {
      total: items.length,
      okCount,
      reviewCount,
      duplicateCount,
      missingKeyCount,
      errorCount,
      warningCount,
      gradedCount,
      duplicateSbdSet,
      average: gradedCount > 0 ? roundScore(scoreSum / gradedCount) : 0,
      highest: gradedCount > 0 ? roundScore(highest) : 0,
      lowest: gradedCount > 0 ? roundScore(lowest) : 0,
      codeStats,
    };
  }, [items, exam.answerKeys, isItemPhach]);

  const filteredItems = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return items.filter((item) => {
      const cleanSbd = normalizeSbd(item.sbd);
      const isDup = !isItemPhach(item) && Boolean(cleanSbd && summary.duplicateSbdSet.has(cleanSbd));
      const needsReview = item.status !== 'ok' || isDup;

      if (filterMode === 'review' && !needsReview) return false;
      if (filterMode === 'ok' && needsReview) return false;
      if (filterMode === 'duplicate_sbd' && !isDup) return false;
      if (filterMode === 'missing_key' && item.status !== 'missing_key') return false;
      if (filterMode === 'error' && item.status !== 'error') return false;
      if (filterMode === 'warning' && item.status !== 'warning') return false;

      if (!q) return true;
      return (
        item.sbd.toLowerCase().includes(q) ||
        item.studentName.toLowerCase().includes(q) ||
        item.examCode.toLowerCase().includes(q) ||
        item.sourceLabel.toLowerCase().includes(q)
      );
    });
  }, [items, filterMode, deferredSearchQuery, summary.duplicateSbdSet, isItemPhach]);

  const desktopVirtual = useVirtualList(filteredItems, {
    itemHeight: 74,
    overscan: 6,
    initialCount: 30,
  });
  const mobileVirtual = useVirtualList(filteredItems, {
    itemHeight: 256,
    overscan: 4,
    initialCount: 20,
  });
  const useBatchVirtual = filteredItems.length > 30;

  const processSheetJobs = useCallback(
    async (
      jobs: Array<{
        sourceLabel: string;
        render: () => Promise<HTMLCanvasElement>;
        cleanup?: () => Promise<void>;
      }>,
      appendMode: boolean
    ) => {
      if (jobs.length === 0) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setOcrNotice('');
      setActionNotice('');
      setSavedSuccessCount(null);
      setHasSavedLatestBatch(false);

      if (!appendMode) {
        void clearBatchSessionBlobs(sessionIdRef.current);
        sessionIdRef.current = `session-${exam.id}-${Date.now()}`;
        setItems([]);
        orderCounterRef.current = 1;
      }

      setProcessing({
        active: true,
        phase: 'omr',
        done: 0,
        total: jobs.length,
        label: jobs[0]?.sourceLabel ?? '',
      });

      const ocrQueue: OcrNameRequestItem[] = [];
      const phachOcrQueue: OcrNameRequestItem[] = [];
      const pendingFlushBuffer: BatchRecord[] = [];
      let lastFlushAt = Date.now();
      let completedCount = 0;

      const flushPendingRecords = (force = false) => {
        if (pendingFlushBuffer.length === 0) return;
        const now = Date.now();
        if (!force && pendingFlushBuffer.length < 4 && now - lastFlushAt < 150) {
          return;
        }
        const chunk = pendingFlushBuffer.splice(0, pendingFlushBuffer.length);
        lastFlushAt = now;
        setItems((prev) => [...prev, ...chunk]);
      };

      try {
        for (const job of jobs) {
        if (controller.signal.aborted) break;

        setProcessing({
          active: true,
          phase: 'omr',
          done: completedCount,
          total: jobs.length,
          label: job.sourceLabel,
        });

        await nextFrame();

        const recordId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const order = orderCounterRef.current++;
        let hasSourceBlob = false;
        let fallbackQuad: CornerQuad | null = null;

        try {
          const canvas = await job.render();
          try {
            const sourceBlob = await canvasToJpegBlob(canvas, 0.8);
            if (sourceBlob) {
              await saveBatchSourceBlob(sessionIdRef.current, recordId, sourceBlob);
              hasSourceBlob = true;
            }
            fallbackQuad = {
              tl: { x: canvas.width * 0.05, y: canvas.height * 0.05 },
              tr: { x: canvas.width * 0.95, y: canvas.height * 0.05 },
              br: { x: canvas.width * 0.95, y: canvas.height * 0.95 },
              bl: { x: canvas.width * 0.05, y: canvas.height * 0.95 },
            };
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) {
              throw new Error('Không khởi tạo được bộ xử lý ảnh.');
            }
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const sensitivity = 0.24;
            const workerRes = await detectAndScanSheetAsync({
              rgba: imgData.data,
              width: canvas.width,
              height: canvas.height,
              detectOptions,
              config: exam.config,
              sensitivity,
              autoCalibrate: true,
              templates,
              preferredTemplateId: exam.templateId || 'auto',
              answerKeys: exam.answerKeys,
              part4Score: 0,
              transferRgba: true,
            });
            const {
              warped,
              detected,
              templateUsed,
              effectiveQuad,
              wasFlipped180,
              cornerInfo,
              breakdown: workerBreakdown,
            } = workerRes;
            const alignedCornerInfo: CornerDetectionResult = wasFlipped180
              ? {
                  ...cornerInfo,
                  quad: effectiveQuad,
                  wasRotated180: true,
                }
              : cornerInfo;

            const cleanSbd = detected.sbd.replace(/\?/g, '');
            const cleanCode = detected.examCode.replace(/\?/g, '');
            const matchedKey = exam.answerKeys.find((k) => k.code === cleanCode) ?? null;
            const breakdown =
              workerBreakdown ?? gradeSheet(detected, matchedKey, exam.config, 0);
            const status = classifyBatchItemStatus(detected, matchedKey, alignedCornerInfo);

            // Render compact graded thumbnail
            const tempOverlay = document.createElement('canvas');
            drawGradingOverlay(
              tempOverlay,
              warped,
              detected,
              matchedKey,
              exam.config,
              breakdown,
              templateUsed
            );
            const thumbnailDataUrl = createCompactThumbnail(tempOverlay, 380);
            releaseCanvas(tempOverlay);
            // Save EXACT raw pre-warp photo + exact 4 corners & resolution for lossless re-grading from Statistics
            void savePaperSourceBundleToVault(
              `paper-${recordId}`,
              canvas.toDataURL('image/jpeg', 0.92),
              {
                width: canvas.width,
                height: canvas.height,
                quad: effectiveQuad,
                verifiedInnerMarkers: alignedCornerInfo.verifiedInnerMarkers ?? 0,
                isAlreadyWarped: false,
                templateIdUsed: templateUsed.id,
                sensitivity,
                autoCalibrated: true,
              }
            );

            // Priority 1: Exact roster match by SBD (skipped on cut-off rọc phách sheets)
            const isPhachSheet = Boolean(templateUsed.geometry.phachRegion);
            const rosterName = isPhachSheet ? null : lookupRosterName(exam.roster, cleanSbd);
            const studentName = rosterName ?? '';
            const studentNameSource: StudentNameSource = rosterName ? 'roster' : 'none';

            // Crop header box for AI OCR (Số phách & STT on rọc phách sheets; Họ tên on normal sheets)
            const nameStrip = cropStudentNameStrip(
              warped,
              isPhachSheet
                ? templateUsed.geometry.phachRegion
                : templateUsed.geometry.nameStripRegion
            );
            if (isPhachSheet && aiOcrEnabled) {
              phachOcrQueue.push({
                id: recordId,
                mimeType: nameStrip.mimeType,
                data: nameStrip.data,
              });
            } else if (!rosterName && aiOcrEnabled) {
              ocrQueue.push({
                id: recordId,
                mimeType: nameStrip.mimeType,
                data: nameStrip.data,
              });
            }

            const newRecord: BatchRecord = {
              id: recordId,
              order,
              sourceLabel: job.sourceLabel,
              sbd: cleanSbd || detected.sbd,
              studentName,
              studentNameSource,
              examCode: cleanCode || detected.examCode,
              status,
              detected,
              breakdown,
              cornerInfo: alignedCornerInfo,
              quad: effectiveQuad,
              sensitivity: detected.calibratedSensitivity ?? sensitivity,
              part4Score: 0,
              thumbnailDataUrl,
              hasSourceBlob,
              nameStripBase64: nameStrip.data,
              scannedAt: new Date().toISOString(),
            };

            pendingFlushBuffer.push(newRecord);
            flushPendingRecords(false);
          } finally {
            releaseCanvas(canvas);
          }
        } catch (err: unknown) {
          const message =
            err instanceof Error ? err.message : 'Không thể đọc ảnh phiếu này.';
          const errorRecord: BatchRecord = {
            id: recordId,
            order,
            sourceLabel: job.sourceLabel,
            sbd: '',
            studentName: '',
            studentNameSource: 'none',
            examCode: '',
            status: 'error',
            errorMessage: message,
            detected: null,
            breakdown: null,
            cornerInfo: null,
            quad: fallbackQuad,
            sensitivity: 0.24,
            part4Score: 0,
            hasSourceBlob,
            scannedAt: new Date().toISOString(),
          };
          pendingFlushBuffer.push(errorRecord);
          flushPendingRecords(false);
        }

        completedCount++;
      }
      flushPendingRecords(true);
      } finally {
        flushPendingRecords(true);
        await Promise.allSettled(jobs.map((j) => j.cleanup?.()));
      }

      // Phase 2A: Batch AI Handwriting OCR for Số phách & Số thứ tự on cut-off (rọc phách) sheets
      if (!controller.signal.aborted && aiOcrEnabled && phachOcrQueue.length > 0) {
        let phachDone = 0;
        setProcessing({
          active: true,
          phase: 'ocr',
          done: 0,
          total: phachOcrQueue.length,
          label: `Đang đọc Số phách & STT bằng AI (${phachOcrQueue.length} phiếu)...`,
        });

        const { error } = await recognizePhachInfoBatch(phachOcrQueue, {
          signal: controller.signal,
          onChunkComplete: (chunkResults) => {
            phachDone += chunkResults.length;
            setProcessing({
              active: true,
              phase: 'ocr',
              done: Math.min(phachDone, phachOcrQueue.length),
              total: phachOcrQueue.length,
              label: `Đang nhận diện Số phách & STT (${Math.min(phachDone, phachOcrQueue.length)}/${phachOcrQueue.length})...`,
            });

            const byId = new Map(chunkResults.map((r) => [r.id, r]));
            setItems((prev) =>
              prev.map((item) => {
                const hit = byId.get(item.id);
                if (!hit || (!hit.soPhach && !hit.soThuTu)) return item;
                const nextSbd = hit.soPhach || item.sbd;
                const nextName =
                  item.studentNameSource === 'manual'
                    ? item.studentName
                    : hit.soThuTu
                      ? `STT ${hit.soThuTu}`
                      : item.studentName;
                const nextSource: StudentNameSource =
                  item.studentNameSource === 'manual'
                    ? 'manual'
                    : hit.soThuTu
                      ? 'ai'
                      : item.studentNameSource;
                const nextDetected = item.detected
                  ? {
                      ...item.detected,
                      sbd: nextSbd,
                      soPhach: hit.soPhach || item.detected.soPhach,
                      soThuTu: hit.soThuTu || item.detected.soThuTu,
                    }
                  : null;
                const matchedKey = exam.answerKeys.find((k) => k.code === item.examCode) ?? null;
                const nextStatus = classifyBatchItemStatus(
                  nextDetected,
                  matchedKey,
                  item.cornerInfo,
                  item.errorMessage
                );
                return {
                  ...item,
                  sbd: nextSbd,
                  studentName: nextName,
                  studentNameSource: nextSource,
                  detected: nextDetected,
                  status: nextStatus,
                };
              })
            );
          },
        });

        if (error) {
          setOcrNotice(error);
        }
      }

      // Phase 2B: Batch AI Handwriting OCR for papers without roster match
      if (!controller.signal.aborted && aiOcrEnabled && ocrQueue.length > 0) {
        let ocrDone = 0;
        setProcessing({
          active: true,
          phase: 'ocr',
          done: 0,
          total: ocrQueue.length,
          label: `Đang đọc chữ viết tay Họ và tên (${ocrQueue.length} phiếu)...`,
        });

        const { error } = await recognizeStudentNamesBatch(ocrQueue, {
          signal: controller.signal,
          onChunkComplete: (chunkResults) => {
            ocrDone += chunkResults.length;
            setProcessing({
              active: true,
              phase: 'ocr',
              done: Math.min(ocrDone, ocrQueue.length),
              total: ocrQueue.length,
              label: `Đang nhận diện Họ và tên (${Math.min(ocrDone, ocrQueue.length)}/${ocrQueue.length})...`,
            });

            const byId = new Map(chunkResults.map((r) => [r.id, r]));
            setItems((prev) =>
              prev.map((item) => {
                const hit = byId.get(item.id);
                if (!hit || !hit.studentName) return item;
                // Respect manual or roster edits that happened while OCR was running
                if (item.studentNameSource === 'manual' || item.studentNameSource === 'roster') {
                  return item;
                }
                return {
                  ...item,
                  studentName: hit.studentName,
                  studentNameSource: 'ai',
                };
              })
            );
          },
        });

        if (error) {
          setOcrNotice(error);
        }
      }

      setProcessing({ active: false, phase: 'omr', done: 0, total: 0, label: '' });
      if (!controller.signal.aborted) {
        playScanSuccessTone(soundEnabled);
      }
    },
    [
      aiOcrEnabled,
      detectOptions,
      exam.answerKeys,
      exam.config,
      exam.roster,
      exam.templateId,
      soundEnabled,
      templates,
    ]
  );

  const handleFilesSelected = async (fileList: FileList | File[], appendMode: boolean) => {
    const files = Array.from(fileList).filter(Boolean);
    if (files.length === 0) return;

    setActionNotice('');
    setProcessing({
      active: true,
      phase: 'preparing',
      done: 0,
      total: files.length,
      label: 'Đang chuẩn bị danh sách ảnh và trang PDF...',
    });

    try {
      const jobs = await expandUploadedBatchFiles(files, (info) => {
        setProcessing((prev) => ({ ...prev, phase: 'preparing', label: info.label }));
      });
      await processSheetJobs(jobs, appendMode);
    } catch (err: unknown) {
      setProcessing({ active: false, phase: 'omr', done: 0, total: 0, label: '' });
      setActionNotice(
        err instanceof Error
          ? err.message
          : 'Không thể đọc tệp tải lên. Vui lòng chọn ảnh JPG/PNG hoặc tệp PDF hợp lệ.'
      );
    }
  };

  const handleRunDemoBatch = async () => {
    const demoSpecs = generateDemoBatchSpecs(exam);
    const jobs = demoSpecs.map((entry) => ({
      sourceLabel: entry.sourceLabel,
      render: async () => renderSampleSheetCanvas(entry.spec),
    }));
    await processSheetJobs(jobs, false);
  };

  const isRecordPhachSheet = useCallback(
    (item: BatchRecord) => {
      const tplId = item.detected?.templateIdUsed;
      if (tplId === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID || item.detected?.soPhach) return true;
      const tpl = templates.find((t) => t.id === tplId);
      return Boolean(tpl?.geometry.phachRegion);
    },
    [templates]
  );

  const handleRetryMissingNamesOcr = async () => {
    const missingPhachQueue: OcrNameRequestItem[] = [];
    const missingNameQueue: OcrNameRequestItem[] = [];
    for (const it of items) {
      if (!it.nameStripBase64) continue;
      if (isRecordPhachSheet(it)) {
        if (!it.sbd.trim() || !it.studentName.trim()) {
          missingPhachQueue.push({
            id: it.id,
            mimeType: 'image/jpeg',
            data: it.nameStripBase64,
          });
        }
      } else if (!it.studentName.trim()) {
        missingNameQueue.push({
          id: it.id,
          mimeType: 'image/jpeg',
          data: it.nameStripBase64,
        });
      }
    }

    const totalCount = missingPhachQueue.length + missingNameQueue.length;
    if (totalCount === 0) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setOcrNotice('');
    let done = 0;

    if (missingPhachQueue.length > 0) {
      setProcessing({
        active: true,
        phase: 'ocr',
        done: 0,
        total: totalCount,
        label: `Đang thử đọc lại Số phách & STT (${missingPhachQueue.length} phiếu)...`,
      });
      const { error } = await recognizePhachInfoBatch(missingPhachQueue, {
        signal: controller.signal,
        onChunkComplete: (chunkResults) => {
          done += chunkResults.length;
          setProcessing({
            active: true,
            phase: 'ocr',
            done: Math.min(done, totalCount),
            total: totalCount,
            label: `Đang nhận diện Số phách & STT (${Math.min(done, totalCount)}/${totalCount})...`,
          });
          const byId = new Map(chunkResults.map((r) => [r.id, r]));
          setItems((prev) =>
            prev.map((item) => {
              const hit = byId.get(item.id);
              if (!hit || (!hit.soPhach && !hit.soThuTu)) return item;
              const nextSbd = hit.soPhach || item.sbd;
              const nextName =
                item.studentNameSource === 'manual'
                  ? item.studentName
                  : hit.soThuTu
                    ? `STT ${hit.soThuTu}`
                    : item.studentName;
              const nextDetected = item.detected
                ? {
                    ...item.detected,
                    sbd: nextSbd,
                    soPhach: hit.soPhach || item.detected.soPhach,
                    soThuTu: hit.soThuTu || item.detected.soThuTu,
                  }
                : null;
              return {
                ...item,
                sbd: nextSbd,
                studentName: nextName,
                studentNameSource:
                  item.studentNameSource === 'manual'
                    ? 'manual'
                    : hit.soThuTu
                      ? 'ai'
                      : item.studentNameSource,
                detected: nextDetected,
              };
            })
          );
        },
      });
      if (error) {
        setOcrNotice(error);
      }
    }

    if (!controller.signal.aborted && missingNameQueue.length > 0) {
      setProcessing({
        active: true,
        phase: 'ocr',
        done,
        total: totalCount,
        label: `Đang thử đọc lại Họ và tên (${missingNameQueue.length} phiếu)...`,
      });

      const { error } = await recognizeStudentNamesBatch(missingNameQueue, {
        signal: controller.signal,
        onChunkComplete: (chunkResults) => {
          done += chunkResults.length;
          setProcessing({
            active: true,
            phase: 'ocr',
            done: Math.min(done, totalCount),
            total: totalCount,
            label: `Đang nhận diện Họ và tên (${Math.min(done, totalCount)}/${totalCount})...`,
          });
          const byId = new Map(chunkResults.map((r) => [r.id, r]));
          setItems((prev) =>
            prev.map((item) => {
              const hit = byId.get(item.id);
              if (!hit || !hit.studentName) return item;
              if (item.studentNameSource === 'manual' || item.studentNameSource === 'roster') {
                return item;
              }
              return { ...item, studentName: hit.studentName, studentNameSource: 'ai' };
            })
          );
        },
      });
      if (error) {
        setOcrNotice(error);
      }
    }

    setProcessing({ active: false, phase: 'omr', done: 0, total: 0, label: '' });
  };

  const handleRosterFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const parsed = await parseClassRosterFile(file);
      onUpdateRoster(parsed.roster);
      setRosterNotice(
        `Đã nạp ${parsed.totalRows} thí sinh từ "${file.name}"${
          parsed.skippedRows > 0 ? ` (bỏ qua ${parsed.skippedRows} dòng trống)` : ''
        }.`
      );
      // Immediately backfill matching names on existing batch items
      setItems((prev) =>
        prev.map((item) => {
          const hit = lookupRosterName(parsed.roster, item.sbd);
          if (!hit) return item;
          if (item.studentNameSource === 'manual') return item;
          return {
            ...item,
            studentName: hit,
            studentNameSource: 'roster',
          };
        })
      );
    } catch (err: unknown) {
      setRosterNotice(
        err instanceof Error ? err.message : 'Không thể đọc tệp danh sách lớp Excel/CSV.'
      );
    }
  };

  const handleCancelProcessing = () => {
    abortRef.current?.abort();
    setProcessing({ active: false, phase: 'omr', done: 0, total: 0, label: '' });
    setActionNotice('Đã dừng hàng đợi chấm bài. Các phiếu đã quét xong vẫn được giữ lại.');
  };

  const updateItemSbd = (id: string, nextRaw: string) => {
    setHasSavedLatestBatch(false);
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const isPhach = isRecordPhachSheet(item);
        const clean = isPhach
          ? nextRaw.toUpperCase().replace(/[^A-Z0-9\-_/.]/g, '').slice(0, 24)
          : nextRaw.replace(/\D/g, '').slice(0, 8);
        const matchedKey = exam.answerKeys.find((k) => k.code === item.examCode) ?? null;
        const nextDetected = item.detected
          ? { ...item.detected, sbd: clean, ...(isPhach ? { soPhach: clean || undefined } : {}) }
          : null;
        const rosterHit = isPhach ? null : lookupRosterName(exam.roster, clean);
        const shouldUseRoster = Boolean(rosterHit && item.studentNameSource !== 'manual');
        const nextStatus = classifyBatchItemStatus(
          nextDetected,
          matchedKey,
          item.cornerInfo,
          item.errorMessage
        );
        return {
          ...item,
          sbd: clean,
          studentName: shouldUseRoster ? rosterHit! : item.studentName,
          studentNameSource: shouldUseRoster ? 'roster' : item.studentNameSource,
          detected: nextDetected,
          status: nextStatus,
        };
      })
    );
  };

  const updateItemName = (id: string, nextName: string) => {
    setHasSavedLatestBatch(false);
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        return {
          ...item,
          studentName: nextName,
          studentNameSource: nextName.trim() ? 'manual' : 'none',
        };
      })
    );
  };

  const updateItemExamCode = (id: string, nextRaw: string) => {
    setHasSavedLatestBatch(false);
    const clean = nextRaw.replace(/\D/g, '').slice(0, 4);
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const matchedKey = exam.answerKeys.find((k) => k.code === clean) ?? null;
        const nextDetected = item.detected ? { ...item.detected, examCode: clean } : null;
        const nextBreakdown = nextDetected
          ? gradeSheet(nextDetected, matchedKey, exam.config, item.part4Score)
          : null;
        const nextStatus = classifyBatchItemStatus(
          nextDetected,
          matchedKey,
          item.cornerInfo,
          item.errorMessage
        );
        return {
          ...item,
          examCode: clean,
          detected: nextDetected,
          breakdown: nextBreakdown,
          status: nextStatus,
        };
      })
    );
  };

  const updateItemPart4Score = (id: string, rawValue: string) => {
    const parsed = Number(rawValue.replace(',', '.'));
    const maxP4 = exam.config.includePart4Essay ? exam.config.part4MaxPoints : 10;
    const safeScore = Number.isFinite(parsed)
      ? Math.max(0, Math.min(maxP4, Math.round(parsed * 100) / 100))
      : 0;
    setHasSavedLatestBatch(false);
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const matchedKey = exam.answerKeys.find((k) => k.code === item.examCode) ?? null;
        const nextBreakdown = item.detected
          ? gradeSheet(item.detected, matchedKey, exam.config, safeScore)
          : item.breakdown;
        return {
          ...item,
          part4Score: safeScore,
          breakdown: nextBreakdown,
        };
      })
    );
  };

  const removeItem = (id: string) => {
    setHasSavedLatestBatch(false);
    setItems((prev) => prev.filter((item) => item.id !== id));
    void deleteBatchSourceBlob(sessionIdRef.current, id);
    if (inspectId === id) {
      setInspectId(null);
    }
  };

  const rescanInspectedItem = async (
    nextQuad: CornerQuad,
    nextSens: number,
    autoCalibrate = false
  ) => {
    if (!inspectedItem || !inspectSourceCanvas) return;
    const ctx = inspectSourceCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const imgData = ctx.getImageData(0, 0, inspectSourceCanvas.width, inspectSourceCanvas.height);
    const { warped, detected, templateUsed, effectiveQuad, wasFlipped180 } = await warpAndScanAsync({
      rgba: imgData.data,
      width: inspectSourceCanvas.width,
      height: inspectSourceCanvas.height,
      quad: nextQuad,
      config: exam.config,
      sensitivity: nextSens,
      autoCalibrate,
      templates,
      preferredTemplateId: exam.templateId || 'auto',
      verifiedCv1239InnerMarkers: inspectedItem.cornerInfo?.verifiedInnerMarkers ?? 0,
      transferRgba: true,
    });
    setInspectWarped(warped);

    const cleanSbd = detected.sbd.replace(/\?/g, '');
    const cleanCode = detected.examCode.replace(/\?/g, '');
    const matchedKey = exam.answerKeys.find((k) => k.code === cleanCode) ?? null;
    const breakdown = gradeSheet(detected, matchedKey, exam.config, inspectedItem.part4Score);

    const tempOverlay = document.createElement('canvas');
    drawGradingOverlay(tempOverlay, warped, detected, matchedKey, exam.config, breakdown, templateUsed);
    const thumbnailDataUrl = createCompactThumbnail(tempOverlay, 380);
    releaseCanvas(tempOverlay);
    void savePaperSourceBundleToVault(
      `paper-${inspectedItem.id}`,
      inspectSourceCanvas.toDataURL('image/jpeg', 0.92),
      {
        width: inspectSourceCanvas.width,
        height: inspectSourceCanvas.height,
        quad: effectiveQuad,
        verifiedInnerMarkers: inspectedItem.cornerInfo?.verifiedInnerMarkers ?? 0,
        isAlreadyWarped: false,
        templateIdUsed: templateUsed.id,
        sensitivity: nextSens,
        autoCalibrated: autoCalibrate,
      }
    );
    const strip = cropStudentNameStrip(
      warped,
      templateUsed.geometry.phachRegion ?? templateUsed.geometry.nameStripRegion
    );
    const manualCornerInfo: CornerDetectionResult = {
      quad: effectiveQuad,
      autoDetected: true,
      foundCount: 4,
      verifiedInnerMarkers: inspectedItem.cornerInfo?.verifiedInnerMarkers ?? 0,
      wasRotated180: wasFlipped180,
      alignmentQuality: 'excellent',
      confidenceScore: 1,
    };
    const nextStatus = classifyBatchItemStatus(detected, matchedKey, manualCornerInfo);

    setItems((prev) =>
      prev.map((it) =>
        it.id === inspectedItem.id
          ? {
              ...it,
              sbd: cleanSbd || detected.sbd,
              examCode: cleanCode || detected.examCode,
              errorMessage: undefined,
              detected,
              breakdown,
              quad: effectiveQuad,
              cornerInfo: manualCornerInfo,
              sensitivity: detected.calibratedSensitivity ?? nextSens,
              status: nextStatus,
              thumbnailDataUrl,
              nameStripBase64: strip.data,
            }
          : it
      )
    );
    setHasSavedLatestBatch(false);
  };

  const handleInspectRotate180 = () => {
    if (!inspectedItem?.quad) return;
    const q = inspectedItem.quad;
    const flipped: CornerQuad = { tl: q.br, tr: q.bl, br: q.tl, bl: q.tr };
    void rescanInspectedItem(flipped, inspectedItem.sensitivity);
  };

  const handleInspectOverride = (updater: (d: DetectedSheetData) => DetectedSheetData) => {
    if (!inspectedItem?.detected) return;
    const nextDet = updater(inspectedItem.detected);
    const matchedKey = exam.answerKeys.find((k) => k.code === inspectedItem.examCode) ?? null;
    const nextBreakdown = gradeSheet(nextDet, matchedKey, exam.config, inspectedItem.part4Score);
    const nextStatus = classifyBatchItemStatus(
      nextDet,
      matchedKey,
      inspectedItem.cornerInfo,
      inspectedItem.errorMessage
    );

    let nextThumb = inspectedItem.thumbnailDataUrl;
    if (inspectWarped) {
      const tempOverlay = document.createElement('canvas');
      const matchedTpl =
        templates.find((t) => t.id === (nextDet.templateIdUsed || exam.templateId)) ?? null;
      drawGradingOverlay(
        tempOverlay,
        inspectWarped,
        nextDet,
        matchedKey,
        exam.config,
        nextBreakdown,
        matchedTpl
      );
      nextThumb = createCompactThumbnail(tempOverlay, 380);
      releaseCanvas(tempOverlay);
    }

    setHasSavedLatestBatch(false);
    setItems((prev) =>
      prev.map((it) =>
        it.id === inspectedItem.id
          ? {
              ...it,
              detected: nextDet,
              breakdown: nextBreakdown,
              status: nextStatus,
              thumbnailDataUrl: nextThumb,
            }
          : it
      )
    );
  };

  const handleRerunSingleOcr = async () => {
    if (!inspectedItem?.nameStripBase64) return;
    setReRunningSingleOcr(true);
    setOcrNotice('');
    try {
      if (isRecordPhachSheet(inspectedItem)) {
        const { results, error } = await recognizePhachInfoBatch([
          {
            id: inspectedItem.id,
            mimeType: 'image/jpeg',
            data: inspectedItem.nameStripBase64,
          },
        ]);
        if (error) {
          setOcrNotice(error);
        } else {
          const hit = results[inspectedItem.id];
          if (hit && (hit.soPhach || hit.soThuTu)) {
            setItems((prev) =>
              prev.map((it) => {
                if (it.id !== inspectedItem.id) return it;
                const nextSbd = hit.soPhach || it.sbd;
                const nextName = hit.soThuTu ? `STT ${hit.soThuTu}` : it.studentName;
                return {
                  ...it,
                  sbd: nextSbd,
                  studentName: nextName,
                  studentNameSource: hit.soThuTu ? 'ai' : it.studentNameSource,
                  detected: it.detected
                    ? {
                        ...it.detected,
                        sbd: nextSbd,
                        soPhach: hit.soPhach || it.detected.soPhach,
                        soThuTu: hit.soThuTu || it.detected.soThuTu,
                      }
                    : null,
                };
              })
            );
          } else {
            setOcrNotice('AI chưa đọc rõ Số phách / STT viết tay trên phiếu này.');
          }
        }
        return;
      }

      const { results, error } = await recognizeStudentNamesBatch([
        {
          id: inspectedItem.id,
          mimeType: 'image/jpeg',
          data: inspectedItem.nameStripBase64,
        },
      ]);
      if (error) {
        setOcrNotice(error);
      } else {
        const hit = results[inspectedItem.id];
        if (hit?.studentName) {
          setItems((prev) =>
            prev.map((it) =>
              it.id === inspectedItem.id
                ? { ...it, studentName: hit.studentName, studentNameSource: 'ai' }
                : it
            )
          );
        } else {
          setOcrNotice('AI chưa đọc được rõ chữ viết tay trên dòng Họ và tên của phiếu này.');
        }
      }
    } finally {
      setReRunningSingleOcr(false);
    }
  };

  const buildGradedPapersList = useCallback((): GradedPaper[] => {
    return items
      .filter((it) => it.detected && it.breakdown)
      .map((it) => ({
        id: `paper-${it.id}`,
        examId: exam.id,
        sbd: it.sbd.trim() || it.detected!.sbd,
        studentName: it.studentName.trim() || undefined,
        studentNameSource: it.studentName.trim() ? it.studentNameSource : 'none',
        examCode: it.examCode.trim() || it.detected!.examCode,
        scannedAt: it.scannedAt,
        detected: {
          ...it.detected!,
          sbd: it.sbd.trim() || it.detected!.sbd,
          examCode: it.examCode.trim() || it.detected!.examCode,
        },
        part4Score: it.part4Score,
        breakdown: it.breakdown!,
        thumbnailDataUrl: it.thumbnailDataUrl,
        templateIdUsed: it.detected!.templateIdUsed,
      }));
  }, [items, exam.id]);

  const handleSaveAllToResults = () => {
    const validPapers = buildGradedPapersList();
    if (validPapers.length === 0) {
      setActionNotice('Chưa có phiếu hợp lệ nào để lưu vào Bảng điểm.');
      return;
    }
    onSaveBatchPapers(validPapers, duplicatePolicy);
    playScanSuccessTone(soundEnabled);
    setSavedSuccessCount(validPapers.length);
    setHasSavedLatestBatch(true);
    setActionNotice('');
    void clearBatchSessionDraft(exam.id);
  };

  const handleExportBatchXlsx = async () => {
    const validPapers = buildGradedPapersList();
    if (validPapers.length === 0) return;
    try {
      const filename = await exportExamToXlsx(exam, validPapers);
      setActionNotice(
        `Đã xuất ${validPapers.length} bài thi ra tệp Excel "${filename}" (gồm 3 sheet: Bảng điểm, Chi tiết câu, Thống kê).`
      );
    } catch {
      setActionNotice('Không thể xuất file Excel lúc này. Vui lòng thử lại.');
    }
  };

  const handlePrintBatch = () => {
    window.print();
  };

  const batchFilterTabs = useMemo<
    SegmentedTabItem<'all' | 'review' | 'ok' | 'duplicate_sbd' | 'missing_key' | 'error' | 'warning'>[]
  >(() => {
    const tabs: SegmentedTabItem<
      'all' | 'review' | 'ok' | 'duplicate_sbd' | 'missing_key' | 'error' | 'warning'
    >[] = [
      { id: 'all', label: `Tất cả (${summary.total})` },
      {
        id: 'review',
        label: `Cần kiểm tra (${summary.reviewCount})`,
        testId: 'batch-filter-review',
        tone: summary.reviewCount > 0 ? 'warning' : 'default',
      },
      { id: 'ok', label: `Hợp lệ (${summary.okCount})` },
    ];
    if (summary.duplicateCount > 0) {
      tabs.push({ id: 'duplicate_sbd', label: `Trùng SBD (${summary.duplicateCount})`, tone: 'warning' });
    }
    if (summary.missingKeyCount > 0) {
      tabs.push({ id: 'missing_key', label: `Thiếu mã đề (${summary.missingKeyCount})`, tone: 'warning' });
    }
    if (summary.errorCount > 0) {
      tabs.push({ id: 'error', label: `Lỗi đọc (${summary.errorCount})`, tone: 'warning' });
    }
    if (summary.warningCount > 0) {
      tabs.push({ id: 'warning', label: `Cảnh báo (${summary.warningCount})`, tone: 'warning' });
    }
    return tabs;
  }, [
    summary.total,
    summary.reviewCount,
    summary.okCount,
    summary.duplicateCount,
    summary.missingKeyCount,
    summary.errorCount,
    summary.warningCount,
  ]);

  return (
    <div className="space-y-6">
      {/* Interactive Batch Workspace (hidden during A4 print) */}
      <div className="no-print space-y-5">
        {/* Compact Collapsible Setup Strip: Class Roster Matching + AI Handwriting OCR */}
        <section className="bg-surface border border-border-subtle rounded-card overflow-hidden shadow-card">
          <div className="px-4 py-3.5 sm:px-5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-full bg-mint text-brand-text flex items-center justify-center shrink-0">
                <Users className="w-4 h-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs sm:text-sm">
                  <span className="font-bold text-ink">Nhận diện Họ tên:</span>
                  <span className="text-ink-secondary truncate">
                    {rosterCount > 0
                      ? `Danh sách lớp (${rosterCount} HS)`
                      : 'Chưa nạp danh sách'}
                  </span>
                  <span aria-hidden="true" className="text-border-strong">·</span>
                  <span className="text-brand-text font-semibold">
                    AI đọc tay: {aiOcrEnabled ? 'Bật' : 'Tắt'}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowRosterSetup((v) => !v)}
              aria-expanded={showRosterSetup}
              className="focus-ring min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink bg-subtle hover:bg-mint/70 rounded-full transition whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Thiết lập</span>
              {showRosterSetup ? (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>

          {showRosterSetup && (
            <div className="px-4 pb-4 pt-3 sm:px-5 border-t border-border-subtle space-y-3 bg-subtle/40">
              <p className="text-xs text-ink-muted leading-relaxed">
                Nạp danh sách lớp (.xlsx/.csv) để khớp tên chính xác theo SBD; phiếu chưa có sẽ nhờ AI đọc dòng họ tên.
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={rosterInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                  onChange={handleRosterFileChange}
                  className="hidden"
                  aria-label="Tải danh sách lớp Excel hoặc CSV"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => rosterInputRef.current?.click()}
                  icon={<FileSpreadsheet className="w-4 h-4 text-brand-text shrink-0" aria-hidden="true" />}
                >
                  {rosterCount > 0 ? 'Đổi danh sách lớp' : 'Nạp danh sách (.xlsx)'}
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void downloadSampleRosterTemplate(exam.name)}
                  icon={<Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                >
                  File mẫu
                </Button>

                {rosterCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setConfirmAction('clearRoster')}
                    className="focus-ring min-h-[40px] px-3.5 py-1.5 text-xs font-semibold text-danger hover:bg-danger-soft rounded-full transition whitespace-nowrap cursor-pointer"
                  >
                    Gỡ danh sách
                  </button>
                )}

                <button
                  type="button"
                  role="switch"
                  aria-checked={aiOcrEnabled}
                  onClick={() => setAiOcrEnabled((v) => !v)}
                  className={`focus-ring min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-full border transition whitespace-nowrap cursor-pointer ${
                    aiOcrEnabled
                      ? 'border-border-mint bg-mint text-brand-text'
                      : 'border-border-subtle bg-surface text-ink-secondary'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>AI đọc tên: {aiOcrEnabled ? 'Bật' : 'Tắt'}</span>
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Upload Dropzone & Demo Batch Trigger */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            if (!processing.active) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (!processing.active && e.dataTransfer.files.length > 0) {
              handleFilesSelected(e.dataTransfer.files, items.length > 0);
            }
          }}
          className={`border-2 border-dashed rounded-card transition ${
            isDragging
              ? 'border-brand bg-mint'
              : items.length === 0
                ? 'border-border-mint bg-mint/45 hover:bg-mint/65'
                : 'border-border-strong bg-surface hover:border-brand/50'
          } ${items.length === 0 ? 'p-6 sm:p-10' : 'p-4 sm:p-5'}`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,application/pdf,.pdf"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                handleFilesSelected(e.target.files, items.length > 0);
              }
              e.target.value = '';
            }}
            className="hidden"
            aria-label="Chọn nhiều ảnh phiếu hoặc tệp PDF nhiều trang"
          />

          {items.length === 0 ? (
            <div className="text-center max-w-xl mx-auto space-y-4">
              <div className="w-14 h-14 rounded-full bg-surface text-brand-text border border-border-mint mx-auto flex items-center justify-center shadow-card">
                <Layers className="w-7 h-7" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-lg sm:text-xl font-extrabold text-ink tracking-tight">
                  Tải lên nhiều ảnh phiếu hoặc PDF
                </h2>
                <p className="mt-1.5 text-xs sm:text-sm text-ink-secondary leading-relaxed">
                  Chấm cùng lúc 30–50 phiếu khác mã đề. Tự tách trang PDF, khử nghiêng, xoay ngược 180° và đọc tên thí sinh.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-1">
                <Button
                  type="button"
                  variant="lime"
                  size="lg"
                  disabled={processing.active}
                  onClick={() => fileInputRef.current?.click()}
                  icon={<Upload className="w-4 h-4" aria-hidden="true" />}
                >
                  Chọn nhiều ảnh / PDF
                </Button>
                <Button
                  type="button"
                  variant="surface"
                  size="lg"
                  data-testid="batch-demo-10-btn"
                  disabled={processing.active}
                  onClick={handleRunDemoBatch}
                  icon={<Sparkles className="w-4 h-4 text-brand-text" aria-hidden="true" />}
                >
                  Thử 10 phiếu mẫu
                </Button>
              </div>

              <p className="text-[11px] sm:text-xs text-ink-muted">
                Kéo thả ảnh JPG/PNG hoặc PDF scan trực tiếp vào khung này.
              </p>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-mint text-brand-text flex items-center justify-center shrink-0">
                  <FileUp className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-ink">
                    Thêm phiếu vào lô ({items.length} phiếu)
                  </p>
                  <p className="text-xs text-ink-muted">
                    Kéo thả thêm ảnh JPG/PNG hoặc PDF bất cứ lúc nào.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  type="button"
                  variant="mint"
                  size="sm"
                  disabled={processing.active}
                  onClick={() => fileInputRef.current?.click()}
                  icon={<Upload className="w-4 h-4 shrink-0" aria-hidden="true" />}
                >
                  Thêm ảnh / PDF
                </Button>
                <button
                  type="button"
                  disabled={processing.active}
                  onClick={() => setConfirmAction('clearBatch')}
                  className="focus-ring min-h-[40px] px-3.5 py-1.5 text-xs sm:text-sm font-semibold text-ink-secondary hover:text-danger hover:bg-danger-soft disabled:opacity-50 rounded-full transition whitespace-nowrap cursor-pointer"
                >
                  Xóa lô
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Live Progress Indicator */}
        {processing.active && (
          <section
            role="status"
            aria-live="polite"
            className="bg-surface border border-border-mint rounded-card p-4 sm:p-5 space-y-3 shadow-soft"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Loader2 className="w-5 h-5 text-brand-text animate-spin shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="text-sm font-bold text-ink truncate">
                    {processing.phase === 'preparing'
                      ? 'Đang tách trang...'
                      : processing.phase === 'ocr'
                        ? 'AI đang đọc họ tên thí sinh...'
                        : `Đang chấm OMR phiếu ${Math.min(processing.done + 1, processing.total)} / ${processing.total}`}
                  </div>
                  <div className="text-xs text-ink-muted truncate mt-0.5">{processing.label}</div>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleCancelProcessing}
              >
                Dừng
              </Button>
            </div>

            <div className="h-2.5 w-full rounded-full bg-subtle overflow-hidden">
              <div
                className="h-full rounded-full bg-lime transition-all duration-200"
                style={{
                  width: `${
                    processing.total > 0
                      ? Math.max(6, Math.round((processing.done / processing.total) * 100))
                      : 15
                  }%`,
                }}
              />
            </div>
          </section>
        )}

        {/* Inline OCR Retry Notice */}
        {ocrNotice && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-card-sm bg-warning-soft border border-warning/30 text-xs sm:text-sm text-ink"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
              <span>{ocrNotice}</span>
            </div>
            {!processing.active && items.some((it) => !it.studentName.trim() && it.nameStripBase64) && (
              <Button
                type="button"
                variant="forest"
                size="sm"
                onClick={handleRetryMissingNamesOcr}
                className="self-start sm:self-auto"
              >
                Đọc lại tên AI
              </Button>
            )}
          </div>
        )}

        {savedSuccessCount !== null && (
          <div
            role="status"
            data-testid="batch-saved-banner"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-card-sm bg-success-soft border border-success/25 text-xs sm:text-sm text-ink"
          >
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 text-success shrink-0" aria-hidden="true" />
              <span>
                Đã lưu {savedSuccessCount} bài vào Bảng điểm kỳ thi "{exam.name}".
              </span>
            </div>
            <button
              type="button"
              onClick={onGoToResults}
              className="focus-ring font-bold text-brand-text underline rounded-full px-1 whitespace-nowrap self-start sm:self-auto cursor-pointer"
            >
              Mở Bảng điểm
            </button>
          </div>
        )}

        {/* Batch Results Stage */}
        {items.length > 0 && (
          <>
            {/* 4-column KPI Summary Strip */}
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <div className="bg-surface border border-border-subtle rounded-card p-4 shadow-card">
                <p className="text-xs text-ink-muted">Tổng số phiếu</p>
                <p
                  data-testid="batch-total-count"
                  className="mt-1 text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-ink"
                >
                  {summary.total}
                </p>
              </div>
              <div className="bg-surface border border-border-subtle rounded-card p-4 shadow-card">
                <p className="text-xs text-ink-muted">Hợp lệ / Kiểm tra</p>
                <p
                  data-testid="batch-review-summary"
                  className="mt-1 text-2xl sm:text-3xl font-extrabold font-mono tabular-nums"
                >
                  <span className="text-success">{summary.okCount}</span>
                  <span className="text-border-strong mx-1">/</span>
                  <span className={summary.reviewCount > 0 ? 'text-warning' : 'text-ink-muted'}>
                    {summary.reviewCount}
                  </span>
                </p>
              </div>
              <div className="bg-mint border border-border-mint rounded-card p-4">
                <p className="text-xs font-semibold text-brand-text">Điểm trung bình</p>
                <p className="mt-1 text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-ink">
                  {summary.gradedCount > 0 ? summary.average.toFixed(2) : '—'}
                </p>
              </div>
              <div className="bg-surface border border-border-subtle rounded-card p-4 shadow-card">
                <p className="text-xs text-ink-muted">Cao / Thấp nhất</p>
                <p className="mt-1 text-lg sm:text-2xl font-extrabold font-mono tabular-nums text-ink whitespace-nowrap">
                  {summary.gradedCount > 0
                    ? `${summary.highest.toFixed(2)} / ${summary.lowest.toFixed(2)}`
                    : '—'}
                </p>
              </div>
            </section>

            {/* Per-Exam-Code Breakdown Line */}
            {summary.codeStats.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-secondary px-1">
                <span className="font-bold text-ink">Phân bổ mã đề:</span>
                {summary.codeStats.map((cs) => (
                  <span key={cs.code} className="font-mono tabular-nums">
                    Đề <strong className="text-ink">{cs.code}</strong>: {cs.count} bài (TB{' '}
                    {cs.average.toFixed(2)})
                    {!cs.hasAnswerKey && (
                      <span className="text-warning font-sans font-semibold ml-1">
                        · Chưa có đáp án
                      </span>
                    )}
                  </span>
                ))}
              </div>
            )}

            {/* Review Toolbar: Filter Tabs + Search + Duplicate Policy + Primary Save/Export/Print */}
            <section className="bg-surface border border-border-subtle rounded-card overflow-hidden shadow-card">
              <div className="p-4 border-b border-border-subtle space-y-3">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <SegmentedTabs
                      layoutId="batch-filter-tabs"
                      ariaLabel="Lọc danh sách phiếu hàng loạt"
                      size="sm"
                      value={filterMode}
                      onChange={setFilterMode}
                      tabs={batchFilterTabs}
                    />

                    <div className="relative flex-1 min-w-[200px] sm:w-64">
                      <Search
                        className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <label htmlFor="batch-search" className="sr-only">
                        Tìm trong lô phiếu
                      </label>
                      <input
                        id="batch-search"
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Tìm SBD, họ tên, mã đề..."
                        className="focus-ring w-full min-h-[40px] pl-10 pr-3.5 py-1.5 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-full focus:bg-surface focus:border-brand"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <label htmlFor="duplicate-policy" className="sr-only">
                      Xử lý trùng số báo danh khi lưu
                    </label>
                    <select
                      id="duplicate-policy"
                      data-testid="batch-duplicate-policy"
                      value={duplicatePolicy}
                      onChange={(e) => setDuplicatePolicy(e.target.value as BatchDuplicatePolicy)}
                      className="focus-ring min-h-[40px] px-3.5 py-1.5 text-base sm:text-xs font-semibold text-ink-secondary bg-subtle border border-border-subtle rounded-full focus:border-brand cursor-pointer"
                    >
                      <option value="overwrite">Ghi đè bài trùng SBD</option>
                      <option value="skip">Bỏ qua nếu SBD đã có</option>
                      <option value="keepBoth">Giữ cả hai nếu trùng SBD</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border-subtle">
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    disabled={processing.active || summary.gradedCount === 0}
                    onClick={handlePrintBatch}
                    icon={<Printer className="w-4 h-4" aria-hidden="true" />}
                  >
                    In bảng điểm
                  </Button>

                  <Button
                    type="button"
                    variant="mint"
                    size="md"
                    data-testid="batch-export-xlsx-btn"
                    disabled={processing.active || summary.gradedCount === 0}
                    onClick={() => void handleExportBatchXlsx()}
                    icon={<FileSpreadsheet className="w-4 h-4" aria-hidden="true" />}
                  >
                    Xuất Excel (.xlsx)
                  </Button>

                  <Button
                    type="button"
                    variant="lime"
                    size="md"
                    data-testid="batch-save-all-btn"
                    disabled={processing.active || summary.gradedCount === 0}
                    onClick={handleSaveAllToResults}
                    icon={<Save className="w-4 h-4" aria-hidden="true" />}
                  >
                    Lưu vào Bảng điểm ({summary.gradedCount})
                  </Button>
                </div>
              </div>

              {/* Desktop Review Table OR Mobile iPhone Touch Cards */}
              {isDesktop ? (
              <div
                ref={useBatchVirtual ? desktopVirtual.containerRef : undefined}
                onScroll={useBatchVirtual ? desktopVirtual.onScroll : undefined}
                className={`overflow-x-auto ${
                  useBatchVirtual ? 'max-h-[600px] overflow-y-auto' : ''
                }`}
              >
                <table className="w-full text-left border-collapse text-sm">
                  <thead className={useBatchVirtual ? 'sticky top-0 z-10' : undefined}>
                    <tr className="border-b border-border-subtle bg-subtle text-xs font-semibold text-ink-secondary">
                      <th className="py-3 pl-4 pr-2 w-12">STT</th>
                      <th className="py-3 px-2 w-16">Phiếu</th>
                      <th className="py-3 px-2 w-32">Số báo danh</th>
                      <th className="py-3 px-2 min-w-[190px]">Họ và tên thí sinh</th>
                      <th className="py-3 px-2 w-40">Mã đề</th>
                      <th className="py-3 px-2 text-right font-mono">P.I / P.II / P.III</th>
                      {exam.config.includePart4Essay && (
                        <th className="py-3 px-2 text-right w-24">Tự luận</th>
                      )}
                      <th className="py-3 px-2 text-right w-24">Tổng điểm</th>
                      <th className="py-3 px-2 w-36">Trạng thái</th>
                      <th className="py-3 pl-2 pr-4 text-right w-28">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {useBatchVirtual && desktopVirtual.topPadding > 0 && (
                      <tr aria-hidden="true">
                        <td
                          colSpan={exam.config.includePart4Essay ? 10 : 9}
                          style={{ height: desktopVirtual.topPadding, padding: 0 }}
                        />
                      </tr>
                    )}
                    {(useBatchVirtual
                      ? desktopVirtual.virtualItems.map((v) => v.item)
                      : filteredItems
                    ).map((item) => {
                      const cleanSbd = normalizeSbd(item.sbd);
                      const isDup =
                        !isItemPhach(item) && Boolean(cleanSbd && summary.duplicateSbdSet.has(cleanSbd));
                      const hasKey = exam.answerKeys.some((k) => k.code === item.examCode);
                      const sourceHint = formatNameSourceLabel(item.studentNameSource);

                      return (
                        <tr
                          key={item.id}
                          data-testid={`batch-row-${item.order}`}
                          className={`hover:bg-subtle/60 transition ${
                            item.status !== 'ok' || isDup ? 'bg-warning-soft/55' : ''
                          }`}
                        >
                          <td className="py-2.5 pl-4 pr-2 font-mono tabular-nums text-xs text-ink-muted">
                            {item.order}
                          </td>
                          <td className="py-2.5 px-2">
                            {item.thumbnailDataUrl ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectId(item.id);
                                  setInspectAlignMode(
                                    Boolean(item.cornerInfo && !item.cornerInfo.autoDetected)
                                  );
                                }}
                                aria-label={`Xem phiếu ${item.sourceLabel}`}
                                className="focus-ring w-10 h-14 rounded-lg overflow-hidden border border-border-subtle bg-subtle block hover:border-brand transition"
                              >
                                <img
                                  src={item.thumbnailDataUrl}
                                  alt={item.sourceLabel}
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            ) : (
                              <div className="w-10 h-14 rounded-lg border border-dashed border-border-strong bg-subtle flex items-center justify-center text-[10px] text-ink-muted">
                                Lỗi
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-2">
                            <input
                              type="text"
                              inputMode={isRecordPhachSheet(item) ? 'text' : 'numeric'}
                              maxLength={isRecordPhachSheet(item) ? 24 : 8}
                              placeholder={isRecordPhachSheet(item) ? 'Số phách' : undefined}
                              aria-label={`${isRecordPhachSheet(item) ? 'Số phách' : 'Số báo danh'} dòng ${item.order}`}
                              value={item.sbd}
                              onChange={(e) => updateItemSbd(item.id, e.target.value)}
                              className={`focus-ring w-28 min-h-[38px] px-2.5 py-1 text-sm font-mono tabular-nums font-semibold rounded-lg border focus:border-brand ${
                                isDup || item.sbd.includes('?') || !item.sbd
                                  ? 'border-warning/60 bg-warning-soft text-ink'
                                  : 'border-border-subtle bg-surface text-ink'
                              }`}
                            />
                          </td>
                          <td className="py-2.5 px-2">
                            <input
                              type="text"
                              aria-label={`Họ tên thí sinh dòng ${item.order}`}
                              value={item.studentName}
                              onChange={(e) => updateItemName(item.id, e.target.value)}
                              placeholder="Nhập hoặc đợi AI đọc..."
                              className="focus-ring w-full min-h-[38px] px-2.5 py-1 text-sm bg-surface text-ink border border-border-subtle rounded-lg focus:border-brand"
                            />
                            <div className="mt-0.5 text-[11px] text-ink-muted truncate max-w-[240px]">
                              {sourceHint ? `${sourceHint} · ` : ''}
                              {item.sourceLabel}
                            </div>
                          </td>
                          <td className="py-2.5 px-2">
                            <select
                              aria-label={`Mã đề dòng ${item.order}`}
                              value={hasKey ? item.examCode : ''}
                              onChange={(e) => {
                                if (e.target.value) updateItemExamCode(item.id, e.target.value);
                              }}
                              className={`focus-ring w-36 min-h-[38px] px-2.5 py-1 text-xs font-mono font-semibold rounded-lg border focus:border-brand ${
                                !hasKey
                                  ? 'border-warning/70 bg-warning-soft text-warning'
                                  : 'border-border-subtle bg-surface text-ink'
                              }`}
                            >
                              {!hasKey && (
                                <option value="">
                                  {item.examCode || '????'} (Thiếu)
                                </option>
                              )}
                              {exam.answerKeys.map((k) => (
                                <option key={k.code} value={k.code}>
                                  Đề {k.code}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums text-xs text-ink-secondary whitespace-nowrap">
                            {item.breakdown
                              ? `${item.breakdown.part1Score.toFixed(2)} / ${item.breakdown.part2Score.toFixed(2)} / ${item.breakdown.part3Score.toFixed(2)}`
                              : '—'}
                          </td>
                          {exam.config.includePart4Essay && (
                            <td className="py-2.5 px-2 text-right">
                              <input
                                type="number"
                                step="0.25"
                                min={0}
                                max={exam.config.part4MaxPoints}
                                aria-label={`Điểm tự luận dòng ${item.order}`}
                                value={item.part4Score}
                                onChange={(e) => updateItemPart4Score(item.id, e.target.value)}
                                className="focus-ring w-20 min-h-[38px] px-2 py-1 text-right text-sm font-mono tabular-nums bg-surface text-ink border border-border-subtle rounded-lg"
                              />
                            </td>
                          )}
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                            {item.breakdown ? (
                              <div>
                                <div className="text-base font-bold text-ink">
                                  {item.breakdown.totalScore.toFixed(2)}
                                </div>
                                <div className="text-[11px] text-ink-muted">
                                  / {item.breakdown.totalMax.toFixed(2)}
                                </div>
                              </div>
                            ) : (
                              <span className="text-ink-muted">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-xs">
                            {item.status === 'error' ? (
                              <StatusBadge tone="danger" icon={<XCircle className="w-3.5 h-3.5" aria-hidden="true" />}>
                                Lỗi đọc ảnh
                              </StatusBadge>
                            ) : item.status === 'missing_key' ? (
                              <StatusBadge tone="warning" icon={<AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />}>
                                Chưa có mã đề
                              </StatusBadge>
                            ) : isDup ? (
                              <StatusBadge tone="warning" icon={<AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />}>
                                Trùng SBD
                              </StatusBadge>
                            ) : item.status === 'warning' ? (
                              <StatusBadge tone="warning" icon={<AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />}>
                                Cần kiểm tra
                              </StatusBadge>
                            ) : (
                              <StatusBadge tone="success" icon={<CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}>
                                Hợp lệ
                              </StatusBadge>
                            )}
                          </td>
                          <td className="py-2.5 pl-2 pr-4 text-right">
                            <div className="inline-flex items-center gap-1">
                              {(item.detected || item.hasSourceBlob) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setInspectId(item.id);
                                    setInspectAlignMode(
                                      !item.detected ||
                                        Boolean(item.cornerInfo && !item.cornerInfo.autoDetected)
                                    );
                                  }}
                                  aria-label={
                                    item.status === 'error'
                                      ? `Thử lại / Chỉnh 4 góc phiếu dòng ${item.order}`
                                      : `Xem và sửa phiếu ${item.sbd || item.order}`
                                  }
                                  title={item.status === 'error' ? 'Thử lại / Chỉnh 4 góc' : 'Xem & sửa'}
                                  className={`focus-ring min-h-[38px] px-2.5 flex items-center justify-center rounded-full transition text-xs font-semibold cursor-pointer ${
                                    item.status === 'error'
                                      ? 'text-warning bg-warning-soft hover:brightness-95 whitespace-nowrap'
                                      : 'min-w-[38px] text-ink-secondary hover:text-brand-text hover:bg-mint'
                                  }`}
                                >
                                  {item.status === 'error' ? (
                                    <span>Chỉnh 4 góc</span>
                                  ) : (
                                    <Eye className="w-4 h-4" />
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => removeItem(item.id)}
                                aria-label={`Xóa phiếu dòng ${item.order}`}
                                className="focus-ring min-h-[38px] min-w-[38px] flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-soft rounded-full transition cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {useBatchVirtual && desktopVirtual.bottomPadding > 0 && (
                      <tr aria-hidden="true">
                        <td
                          colSpan={exam.config.includePart4Essay ? 10 : 9}
                          style={{ height: desktopVirtual.bottomPadding, padding: 0 }}
                        />
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              ) : (
              <div
                ref={useBatchVirtual ? mobileVirtual.containerRef : undefined}
                onScroll={useBatchVirtual ? mobileVirtual.onScroll : undefined}
                className={`divide-y divide-border-subtle ${
                  useBatchVirtual ? 'max-h-[640px] overflow-y-auto' : ''
                }`}
              >
                {useBatchVirtual && mobileVirtual.topPadding > 0 && (
                  <div style={{ height: mobileVirtual.topPadding }} aria-hidden="true" />
                )}
                {(useBatchVirtual
                  ? mobileVirtual.virtualItems.map((v) => v.item)
                  : filteredItems
                ).map((item) => {
                  const cleanSbd = normalizeSbd(item.sbd);
                  const isDup =
                    !isItemPhach(item) && Boolean(cleanSbd && summary.duplicateSbdSet.has(cleanSbd));
                  const hasKey = exam.answerKeys.some((k) => k.code === item.examCode);
                  const sourceHint = formatNameSourceLabel(item.studentNameSource);

                  return (
                    <div
                      key={item.id}
                      className={`p-4 space-y-3 ${
                        item.status !== 'ok' || isDup ? 'bg-warning-soft/55' : 'bg-surface'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          {item.thumbnailDataUrl ? (
                            <button
                              type="button"
                              onClick={() => {
                                setInspectId(item.id);
                                setInspectAlignMode(
                                  Boolean(item.cornerInfo && !item.cornerInfo.autoDetected)
                                );
                              }}
                              className="focus-ring w-12 h-16 rounded-lg overflow-hidden border border-border-subtle bg-subtle shrink-0"
                            >
                              <img
                                src={item.thumbnailDataUrl}
                                alt={item.sourceLabel}
                                className="w-full h-full object-cover"
                              />
                            </button>
                          ) : null}
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-xs text-ink-muted flex-wrap">
                              <span className="font-mono font-semibold text-ink-secondary">
                                #{item.order}
                              </span>
                              <span aria-hidden="true">·</span>
                              {item.status === 'ok' && !isDup ? (
                                <StatusBadge tone="success" icon={<CheckCircle2 className="w-3 h-3" aria-hidden="true" />}>
                                  Hợp lệ
                                </StatusBadge>
                              ) : (
                                <StatusBadge
                                  tone={item.status === 'error' ? 'danger' : 'warning'}
                                  icon={<AlertTriangle className="w-3 h-3" aria-hidden="true" />}
                                >
                                  {item.status === 'missing_key'
                                    ? 'Chưa có mã đề'
                                    : isDup
                                      ? 'Trùng SBD'
                                      : item.status === 'error'
                                        ? 'Lỗi đọc ảnh'
                                        : 'Cần kiểm tra'}
                                </StatusBadge>
                              )}
                            </div>
                            <p className="mt-0.5 text-xs text-ink-muted truncate">
                              {sourceHint ? `${sourceHint} · ` : ''}
                              {item.sourceLabel}
                            </p>
                          </div>
                        </div>

                        <div className="text-right shrink-0 font-mono tabular-nums">
                          <div className="text-xl font-bold text-ink">
                            {item.breakdown ? item.breakdown.totalScore.toFixed(2) : '—'}
                          </div>
                          {item.breakdown && (
                            <div className="text-[11px] text-ink-muted">
                              / {item.breakdown.totalMax.toFixed(2)}đ
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label htmlFor={`batch-m-sbd-${item.id}`} className="block text-xs font-medium text-ink-secondary mb-1">
                            {isRecordPhachSheet(item) ? 'Số phách' : 'Số báo danh'}
                          </label>
                          <input
                            id={`batch-m-sbd-${item.id}`}
                            type="text"
                            inputMode={isRecordPhachSheet(item) ? 'text' : 'numeric'}
                            maxLength={isRecordPhachSheet(item) ? 24 : 8}
                            placeholder={isRecordPhachSheet(item) ? 'VD: X07' : undefined}
                            value={item.sbd}
                            onChange={(e) => updateItemSbd(item.id, e.target.value)}
                            className="focus-ring w-full min-h-[44px] px-3 py-2 text-base sm:text-sm font-mono font-semibold bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                          />
                        </div>
                        <div>
                          <label htmlFor={`batch-m-code-${item.id}`} className="block text-xs font-medium text-ink-secondary mb-1">
                            Mã đề
                          </label>
                          <select
                            id={`batch-m-code-${item.id}`}
                            value={hasKey ? item.examCode : ''}
                            onChange={(e) => {
                              if (e.target.value) updateItemExamCode(item.id, e.target.value);
                            }}
                            className={`focus-ring w-full min-h-[44px] px-3 py-2 text-base sm:text-sm font-mono font-semibold rounded-xl border ${
                              !hasKey
                                ? 'border-warning/70 bg-warning-soft text-warning'
                                : 'border-border-subtle bg-subtle text-ink'
                            }`}
                          >
                            {!hasKey && <option value="">{item.examCode || '????'} (Thiếu)</option>}
                            {exam.answerKeys.map((k) => (
                              <option key={k.code} value={k.code}>
                                Đề {k.code}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div>
                        <label htmlFor={`batch-m-name-${item.id}`} className="block text-xs font-medium text-ink-secondary mb-1">
                          Họ và tên thí sinh
                        </label>
                        <input
                          id={`batch-m-name-${item.id}`}
                          type="text"
                          value={item.studentName}
                          onChange={(e) => updateItemName(item.id, e.target.value)}
                          placeholder="Nhập họ tên thí sinh..."
                          className="focus-ring w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                        />
                      </div>

                      {exam.config.includePart4Essay && (
                        <div className="flex items-center justify-between gap-3">
                          <label htmlFor={`batch-m-p4-${item.id}`} className="text-xs font-medium text-ink-secondary">
                            Điểm tự luận (P.IV · tối đa {exam.config.part4MaxPoints}đ)
                          </label>
                          <input
                            id={`batch-m-p4-${item.id}`}
                            type="number"
                            step="0.25"
                            min={0}
                            max={exam.config.part4MaxPoints}
                            value={item.part4Score}
                            onChange={(e) => updateItemPart4Score(item.id, e.target.value)}
                            className="focus-ring w-28 min-h-[44px] px-3 py-2 text-base sm:text-sm text-right font-mono bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                          />
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <div className="text-xs font-mono tabular-nums text-ink-muted">
                          {item.breakdown
                            ? `P.I ${item.breakdown.part1Score.toFixed(2)} · P.II ${item.breakdown.part2Score.toFixed(2)} · P.III ${item.breakdown.part3Score.toFixed(2)}`
                            : item.errorMessage || ''}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {(item.detected || item.hasSourceBlob) && (
                            <button
                              type="button"
                              onClick={() => {
                                setInspectId(item.id);
                                setInspectAlignMode(
                                  !item.detected ||
                                    Boolean(item.cornerInfo && !item.cornerInfo.autoDetected)
                                );
                              }}
                              className={`focus-ring min-h-[40px] px-3.5 py-1.5 text-xs font-semibold rounded-full cursor-pointer ${
                                item.status === 'error'
                                  ? 'text-warning bg-warning-soft'
                                  : 'text-brand-text bg-mint'
                              }`}
                            >
                              {item.status === 'error' ? 'Thử lại / 4 góc' : 'Xem & sửa'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            aria-label={`Xóa phiếu #${item.order}`}
                            className="focus-ring w-10 h-10 flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-soft rounded-full cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {useBatchVirtual && mobileVirtual.bottomPadding > 0 && (
                  <div style={{ height: mobileVirtual.bottomPadding }} aria-hidden="true" />
                )}
              </div>
              )}

              {filteredItems.length === 0 && (
                <div className="p-8 text-center text-sm text-ink-muted">
                  Không có phiếu nào khớp bộ lọc hiện tại.
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* Individual Paper Inspector & 4-Corner Re-Align Modal */}
      {inspectedItem && (inspectedItem.detected || inspectedItem.hasSourceBlob) && (
        <ModalSheet
          open
          onClose={() => {
            setInspectId(null);
            setInspectAlignMode(false);
          }}
          size="xl"
          title={`SBD ${inspectedItem.sbd || '--------'} · Đề ${inspectedItem.examCode || '----'}`}
          subtitle={`Phiếu #${inspectedItem.order} · ${inspectedItem.sourceLabel}`}
          closeLabel="Đóng kiểm tra chi tiết phiếu"
          footer={
            <div className="flex justify-end">
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={() => {
                  setInspectId(null);
                  setInspectAlignMode(false);
                }}
              >
                Xong
              </Button>
            </div>
          }
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: OMR Overlay OR CornerAlignCanvas */}
            <div className="lg:col-span-6 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-medium text-ink-secondary">
                  {inspectAlignMode
                    ? 'Kéo 4 vòng tâm vào 4 ô vuông đen ngoài cùng'
                    : 'Ảnh phiếu đã chấm OMR'}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleInspectRotate180}
                    title="Xoay phiếu 180°"
                    aria-label="Xoay phiếu 180 độ"
                    className="focus-ring min-h-[38px] min-w-[38px] flex items-center justify-center text-ink-secondary bg-subtle hover:bg-border-subtle/70 rounded-lg"
                  >
                    <RotateCw className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!inspectedItem.detected}
                    onClick={() => setInspectAlignMode((v) => !v)}
                    className="focus-ring min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink-secondary bg-subtle hover:bg-border-subtle/70 disabled:opacity-50 rounded-lg"
                  >
                    <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{inspectAlignMode ? 'Xem kết quả' : 'Chỉnh 4 góc'}</span>
                  </button>
                </div>
              </div>

              {inspectAlignMode && inspectSourceCanvas && inspectedItem.quad ? (
                <div className="space-y-3">
                  <CornerAlignCanvas
                    imageCanvas={inspectSourceCanvas}
                    quad={inspectedItem.quad}
                    expectedCornerSideRatio={
                      inspectedItem.detected?.templateIdUsed &&
                      templates.find(
                        (t) =>
                          t.id === inspectedItem.detected?.templateIdUsed &&
                          t.id !== BUILT_IN_CV1239_TEMPLATE_ID
                      )
                        ? 0.022
                        : undefined
                    }
                    onChange={(nextQuad) => {
                      setItems((prev) =>
                        prev.map((it) =>
                          it.id === inspectedItem.id ? { ...it, quad: nextQuad } : it
                        )
                      );
                    }}
                    onAutoReset={() => {
                      const ctx = inspectSourceCanvas.getContext('2d', {
                        willReadFrequently: true,
                      })!;
                      const imgData = ctx.getImageData(
                        0,
                        0,
                        inspectSourceCanvas.width,
                        inspectSourceCanvas.height
                      );
                      void detectCornersAsync({
                        rgba: imgData.data,
                        width: inspectSourceCanvas.width,
                        height: inspectSourceCanvas.height,
                        options: detectOptions,
                        transferRgba: true,
                      }).then((res) => {
                        void rescanInspectedItem(res.quad, inspectedItem.sensitivity);
                      });
                    }}
                  />
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    onClick={() => {
                      if (inspectedItem.quad) {
                        void rescanInspectedItem(inspectedItem.quad, inspectedItem.sensitivity);
                      }
                      setInspectAlignMode(false);
                    }}
                    className="w-full"
                  >
                    Quét lại theo 4 góc mới
                  </Button>
                </div>
              ) : (
                <div className="rounded-xl overflow-hidden border border-border-subtle bg-subtle">
                  <canvas ref={inspectOverlayRef} className="w-full h-auto block" />
                </div>
              )}

              {inspectSourceCanvas && inspectedItem.quad && (
                <div className="pt-2 border-t border-border-subtle space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <label htmlFor="inspect-sensitivity" className="font-medium text-ink-secondary">
                        Ngưỡng nhận diện nét bút chì
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          if (inspectedItem.quad) {
                            void rescanInspectedItem(inspectedItem.quad, 0.24, true);
                          }
                        }}
                        className="focus-ring px-2 py-0.5 rounded-full text-[11px] font-semibold bg-brand-soft text-brand-text border border-brand/30 hover:opacity-90 transition"
                      >
                        Tự cân chỉnh
                      </button>
                    </div>
                    <span className="font-mono tabular-nums font-semibold text-ink">
                      {Math.round(inspectedItem.sensitivity * 100)}%
                      {inspectedItem.detected?.autoCalibrated ? ' · Auto' : ''}
                    </span>
                  </div>
                  <input
                    id="inspect-sensitivity"
                    type="range"
                    min={0.12}
                    max={0.36}
                    step={0.02}
                    value={Math.max(0.12, Math.min(0.36, inspectedItem.sensitivity))}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      if (inspectedItem.quad) {
                        void rescanInspectedItem(inspectedItem.quad, next, false);
                      }
                    }}
                    className="w-full accent-brand"
                  />
                </div>
              )}
            </div>

            {/* Right: Score, Metadata, AI Name Re-Run, Per-Question Overrides */}
            <div className="lg:col-span-6 space-y-4">
              {inspectedItem.breakdown && (
                <div className="p-4 rounded-xl bg-subtle border border-border-subtle flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs text-ink-muted">Tổng điểm</div>
                    <div className="text-3xl font-bold font-mono tabular-nums text-brand-text">
                      {inspectedItem.breakdown.totalScore.toFixed(2)}
                      <span className="text-sm font-normal text-ink-muted">
                        {' '}
                        / {inspectedItem.breakdown.totalMax.toFixed(2)}
                      </span>
                    </div>
                  </div>
                  <div className="text-right text-xs font-mono tabular-nums text-ink-secondary space-y-0.5">
                    <div>P.I: {inspectedItem.breakdown.part1Score.toFixed(2)}</div>
                    <div>P.II: {inspectedItem.breakdown.part2Score.toFixed(2)}</div>
                    <div>P.III: {inspectedItem.breakdown.part3Score.toFixed(2)}</div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="batch-inspect-sbd" className="block text-xs font-medium text-ink-secondary mb-1">
                    {isRecordPhachSheet(inspectedItem) ? 'Số phách' : 'Số báo danh'}
                  </label>
                  <input
                    id="batch-inspect-sbd"
                    type="text"
                    inputMode={isRecordPhachSheet(inspectedItem) ? 'text' : 'numeric'}
                    maxLength={isRecordPhachSheet(inspectedItem) ? 24 : 8}
                    placeholder={isRecordPhachSheet(inspectedItem) ? 'VD: X07' : undefined}
                    value={inspectedItem.sbd}
                    onChange={(e) => updateItemSbd(inspectedItem.id, e.target.value)}
                    className="focus-ring w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm font-mono font-semibold bg-subtle text-ink border border-border-strong rounded-xl focus:bg-surface focus:border-brand"
                  />
                </div>
                <div>
                  <label htmlFor="batch-inspect-code" className="block text-xs font-medium text-ink-secondary mb-1">
                    Mã đề thi
                  </label>
                  <select
                    id="batch-inspect-code"
                    value={
                      exam.answerKeys.some((k) => k.code === inspectedItem.examCode)
                        ? inspectedItem.examCode
                        : ''
                    }
                    onChange={(e) => {
                      if (e.target.value) updateItemExamCode(inspectedItem.id, e.target.value);
                    }}
                    className="focus-ring w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm font-mono font-semibold border border-border-strong rounded-xl bg-subtle text-ink"
                  >
                    {!exam.answerKeys.some((k) => k.code === inspectedItem.examCode) && (
                      <option value="">{inspectedItem.examCode || '????'} (Chưa có đáp án)</option>
                    )}
                    {exam.answerKeys.map((k) => (
                      <option key={k.code} value={k.code}>
                        Đề {k.code}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="batch-inspect-name" className="text-xs font-medium text-ink-secondary">
                    {isRecordPhachSheet(inspectedItem) ? 'Số thứ tự (STT)' : 'Họ và tên thí sinh'}
                  </label>
                  {inspectedItem.nameStripBase64 && (
                    <button
                      type="button"
                      disabled={reRunningSingleOcr}
                      onClick={handleRerunSingleOcr}
                      className="focus-ring inline-flex items-center gap-1 text-xs font-semibold text-brand-text hover:underline rounded px-1 disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {reRunningSingleOcr
                          ? 'Đang đọc...'
                          : isRecordPhachSheet(inspectedItem)
                            ? 'AI đọc Phách & STT'
                            : 'AI đọc lại tên'}
                      </span>
                    </button>
                  )}
                </div>
                <input
                  id="batch-inspect-name"
                  type="text"
                  value={inspectedItem.studentName}
                  onChange={(e) => updateItemName(inspectedItem.id, e.target.value)}
                  placeholder={
                    isRecordPhachSheet(inspectedItem)
                      ? 'VD: STT 01'
                      : 'Nhập họ tên thí sinh...'
                  }
                  className="focus-ring w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm bg-subtle text-ink border border-border-strong rounded-xl focus:bg-surface focus:border-brand"
                />
              </div>

              {exam.config.includePart4Essay && (
                <div>
                  <label htmlFor="batch-inspect-part4" className="block text-xs font-medium text-ink-secondary mb-1">
                    Điểm Tự luận Phần IV (tối đa {exam.config.part4MaxPoints}đ)
                  </label>
                  <input
                    id="batch-inspect-part4"
                    type="number"
                    step="0.25"
                    min={0}
                    max={exam.config.part4MaxPoints}
                    value={inspectedItem.part4Score}
                    onChange={(e) => updateItemPart4Score(inspectedItem.id, e.target.value)}
                    className="focus-ring w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm font-mono font-semibold bg-subtle text-ink border border-border-strong rounded-xl focus:bg-surface focus:border-brand"
                  />
                </div>
              )}

              {!inspectedItem.detected && (
                <div className="p-3.5 rounded-card-sm bg-warning-soft border border-warning/30 text-xs text-ink">
                  Kéo 4 vòng tâm ở ảnh bên trái vào 4 góc phiếu rồi bấm{' '}
                  <strong>Quét lại theo 4 góc mới</strong>.
                </div>
              )}

              {/* Per-Part Manual Overrides */}
              {inspectedItem.detected && (
                <div className="border border-border-subtle rounded-xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-ink">
                      Sửa nhanh đáp án thí sinh
                    </span>
                    <div className="inline-flex p-0.5 bg-subtle rounded-lg text-xs border border-border-subtle">
                      {exam.config.part1Count > 0 && (
                        <button
                          type="button"
                          onClick={() => setInspectSection('p1')}
                          className={`focus-ring px-2.5 py-1 rounded-md font-medium ${
                            inspectSection === 'p1' ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary'
                          }`}
                        >
                          P.I
                        </button>
                      )}
                      {exam.config.part2Count > 0 && (
                        <button
                          type="button"
                          onClick={() => setInspectSection('p2')}
                          className={`focus-ring px-2.5 py-1 rounded-md font-medium ${
                            inspectSection === 'p2' ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary'
                          }`}
                        >
                          P.II
                        </button>
                      )}
                      {exam.config.part3Count > 0 && (
                        <button
                          type="button"
                          onClick={() => setInspectSection('p3')}
                          className={`focus-ring px-2.5 py-1 rounded-md font-medium ${
                            inspectSection === 'p3' ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary'
                          }`}
                        >
                          P.III
                        </button>
                      )}
                    </div>
                  </div>

                  {inspectSection === 'p1' && exam.config.part1Count > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 max-h-60 overflow-y-auto pr-1">
                      {Array.from({ length: exam.config.part1Count }, (_, idx) => {
                        const q = idx + 1;
                        const sel = inspectedItem.detected?.part1[q] ?? null;
                        return (
                          <div
                            key={q}
                            className="flex items-center justify-between gap-1 py-1 border-b border-border-subtle"
                          >
                            <span className="text-xs font-mono font-semibold text-ink-secondary">
                              {String(q).padStart(2, '0')}
                            </span>
                            <div className="flex items-center gap-1">
                              {P1_CHOICES.map((ch) => (
                                <button
                                  key={ch}
                                  type="button"
                                  onClick={() =>
                                    handleInspectOverride((d) => ({
                                      ...d,
                                      part1: { ...d.part1, [q]: d.part1[q] === ch ? null : ch },
                                    }))
                                  }
                                  className={`focus-ring min-h-[44px] min-w-[44px] rounded-full text-xs font-semibold flex items-center justify-center ${
                                    sel === ch
                                      ? 'bg-brand text-[#F2EFE9]'
                                      : 'bg-subtle text-ink-secondary hover:bg-border-subtle/70'
                                  }`}
                                >
                                  {ch}
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {inspectSection === 'p2' && exam.config.part2Count > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-60 overflow-y-auto pr-1">
                      {Array.from({ length: exam.config.part2Count }, (_, idx) => {
                        const q = idx + 1;
                        const row = inspectedItem.detected?.part2[q] ?? {
                          a: null,
                          b: null,
                          c: null,
                          d: null,
                        };
                        return (
                          <div key={q} className="rounded-lg border border-border-subtle bg-subtle/40 p-2.5 space-y-1.5">
                            <div className="text-xs font-semibold text-ink">Câu {q}</div>
                            {P2_SUBS.map((sk) => (
                              <div key={sk} className="flex items-center gap-1.5 text-xs">
                                <span className="font-mono w-4 text-ink-secondary">{sk})</span>
                                {(['D', 'S'] as const).map((opt) => (
                                  <button
                                    key={opt}
                                    type="button"
                                    onClick={() =>
                                      handleInspectOverride((d) => {
                                        const prevRow = d.part2[q] ?? {
                                          a: null,
                                          b: null,
                                          c: null,
                                          d: null,
                                        };
                                        return {
                                          ...d,
                                          part2: {
                                            ...d.part2,
                                            [q]: {
                                              ...prevRow,
                                              [sk]: prevRow[sk] === opt ? null : opt,
                                            },
                                          },
                                        };
                                      })
                                    }
                                    className={`focus-ring flex-1 min-h-[44px] rounded-md font-semibold ${
                                      row[sk] === opt
                                        ? 'bg-brand text-[#F2EFE9]'
                                        : 'bg-surface border border-border-subtle text-ink-secondary'
                                    }`}
                                  >
                                    {opt === 'D' ? 'Đúng' : 'Sai'}
                                  </button>
                                ))}
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {inspectSection === 'p3' && exam.config.part3Count > 0 && (
                    <div className="grid grid-cols-2 gap-2.5">
                      {Array.from({ length: exam.config.part3Count }, (_, idx) => {
                        const q = idx + 1;
                        const val = inspectedItem.detected?.part3[q] ?? '';
                        return (
                          <div key={q} className="space-y-1">
                            <label htmlFor={`batch-inspect-p3-${q}`} className="text-xs font-semibold text-ink-secondary">
                              Câu {q}
                            </label>
                            <input
                              id={`batch-inspect-p3-${q}`}
                              type="text"
                              maxLength={4}
                              value={val}
                              onChange={(e) => {
                                const clean = e.target.value
                                  .replace(/\./g, ',')
                                  .replace(/[^0-9,\-]/g, '')
                                  .slice(0, 4);
                                handleInspectOverride((d) => ({
                                  ...d,
                                  part3: { ...d.part3, [q]: clean },
                                  part3Columns: {
                                    ...d.part3Columns,
                                    [q]: splitPart3ToColumns(clean),
                                  },
                                }));
                              }}
                              className="focus-ring w-full min-h-[40px] px-2.5 py-1 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-strong rounded-lg focus:bg-surface focus:border-brand"
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </ModalSheet>
      )}

      {/* Clean A4 Printable Report (visible only in @media print) */}
      <div className="print-only">
        <h1 style={{ fontSize: '18px', fontWeight: 700, marginBottom: '4px' }}>
          BẢNG KẾT QUẢ CHẤM THI TRẮC NGHIỆM — {exam.name}
        </h1>
        <p style={{ fontSize: '12px', marginBottom: '12px' }}>
          Môn: {exam.subject} · Ngày thi: {exam.date} · Tổng số phiếu: {summary.total} · Điểm TB:{' '}
          {summary.gradedCount > 0 ? summary.average.toFixed(2) : '—'}
        </p>
        <table className="print-table">
          <thead>
            <tr>
              <th>STT</th>
              <th>Số báo danh</th>
              <th>Họ và tên</th>
              <th>Mã đề</th>
              <th>Phần I</th>
              <th>Phần II</th>
              <th>Phần III</th>
              <th>Tổng điểm</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>{item.order}</td>
                <td>{item.sbd}</td>
                <td>{item.studentName || ''}</td>
                <td>{item.examCode}</td>
                <td>{item.breakdown ? item.breakdown.part1Score.toFixed(2) : '—'}</td>
                <td>{item.breakdown ? item.breakdown.part2Score.toFixed(2) : '—'}</td>
                <td>{item.breakdown ? item.breakdown.part3Score.toFixed(2) : '—'}</td>
                <td>
                  <strong>{item.breakdown ? item.breakdown.totalScore.toFixed(2) : '—'}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction === 'clearRoster' ? 'Gỡ danh sách lớp?' : 'Xóa toàn bộ lô đang chấm?'}
        description={
          confirmAction === 'clearRoster'
            ? `Toàn bộ ${rosterCount} học sinh trong danh sách lớp của kỳ thi "${exam.name}" sẽ bị gỡ bỏ.`
            : `Toàn bộ ${items.length} phiếu trong lô hiện tại chưa lưu vào Bảng điểm sẽ bị xóa.`
        }
        confirmLabel={confirmAction === 'clearRoster' ? 'Gỡ danh sách' : 'Xóa lô'}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          if (confirmAction === 'clearRoster') {
            onUpdateRoster(undefined);
            setRosterNotice('Đã gỡ danh sách lớp khỏi kỳ thi này.');
          } else if (confirmAction === 'clearBatch') {
            void clearBatchSessionBlobs(sessionIdRef.current);
            void clearBatchSessionDraft(exam.id);
            sessionIdRef.current = `session-${exam.id}-${Date.now()}`;
            setItems([]);
            setSavedSuccessCount(null);
            setHasSavedLatestBatch(false);
            setOcrNotice('');
            setActionNotice('');
          }
          setConfirmAction(null);
        }}
      />
    </div>
  );
};
