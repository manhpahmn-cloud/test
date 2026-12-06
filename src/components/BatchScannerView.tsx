import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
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
  X,
  XCircle,
} from 'lucide-react';
import type {
  CornerQuad,
  DetectedSheetData,
  Exam,
  GradeBreakdown,
  GradedPaper,
  Part1Choice,
  Part2Choice,
  Part2SubKey,
  SheetTemplate,
  StudentNameSource,
} from '../types/exam';
import {
  type CornerDetectionResult,
  detectFiducialCorners,
} from '../omr/detector';
import {
  buildDetectFiducialOptions,
  warpAndScanWithTemplateAutoDetect,
} from '../omr/customTemplates';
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
  lookupRosterName,
  normalizeSbd,
  parseClassRosterFile,
} from '../utils/excelExport';
import { type OcrNameRequestItem, recognizeStudentNamesBatch } from '../utils/nameOcrClient';
import { expandUploadedBatchFiles } from '../utils/pdfRasterizer';
import { playScanSuccessTone } from '../utils/feedback';
import { CornerAlignCanvas } from './CornerAlignCanvas';

interface BatchScannerViewProps {
  exam: Exam;
  templates: SheetTemplate[];
  soundEnabled: boolean;
  onSaveBatchPapers: (papers: GradedPaper[], policy: BatchDuplicatePolicy) => void;
  onUpdateRoster: (roster: Record<string, string> | undefined) => void;
  onGoToResults: () => void;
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
  sourceDataUrl?: string;
  nameStripBase64?: string;
  scannedAt: string;
}

const P1_CHOICES: Part1Choice[] = ['A', 'B', 'C', 'D'];
const P2_SUBS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function loadCanvasFromDataUrl(dataUrl: string): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d', { willReadFrequently: true })!.drawImage(img, 0, 0);
      resolve(c);
    };
    img.onerror = () => reject(new Error('Không thể tải lại ảnh gốc của phiếu.'));
    img.src = dataUrl;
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
  return thumb.toDataURL('image/jpeg', 0.72);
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
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rosterInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const orderCounterRef = useRef<number>(1);

  const [items, setItems] = useState<BatchRecord[]>([]);
  const [aiOcrEnabled, setAiOcrEnabled] = useState<boolean>(true);
  const [duplicatePolicy, setDuplicatePolicy] = useState<BatchDuplicatePolicy>('overwrite');
  const [filterMode, setFilterMode] = useState<'all' | 'review' | 'ok'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isDragging, setIsDragging] = useState<boolean>(false);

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
    };
  }, []);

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

  // Load source canvas & warped buffer whenever opening the Inspector modal for a batch row
  useEffect(() => {
    if (!inspectedItem || !inspectedItem.sourceDataUrl || !inspectedItem.quad) {
      setInspectSourceCanvas(null);
      setInspectWarped(null);
      return;
    }

    let cancelled = false;
    loadCanvasFromDataUrl(inspectedItem.sourceDataUrl)
      .then((srcCanvas) => {
        if (cancelled) return;
        setInspectSourceCanvas(srcCanvas);
        const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
        if (!ctx || !inspectedItem.quad) return;
        const imgData = ctx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
        const { warped } = warpAndScanWithTemplateAutoDetect(
          imgData.data,
          srcCanvas.width,
          srcCanvas.height,
          inspectedItem.quad,
          exam.config,
          inspectedItem.sensitivity,
          templates,
          inspectedItem.detected?.templateIdUsed ?? exam.templateId ?? 'auto',
          inspectedItem.cornerInfo?.verifiedInnerMarkers ?? 0
        );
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
    inspectedItem?.sourceDataUrl,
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
  const summary = useMemo(() => {
    const keyCodes = new Set(exam.answerKeys.map((k) => k.code));
    const sbdCounts = new Map<string, number>();

    for (const item of items) {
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
    let gradedCount = 0;
    let scoreSum = 0;
    let highest = -Infinity;
    let lowest = Infinity;

    const codeBuckets = new Map<string, { count: number; sum: number }>();

    for (const item of items) {
      const cleanSbd = normalizeSbd(item.sbd);
      const isDup = Boolean(cleanSbd && duplicateSbdSet.has(cleanSbd));
      const needsReview = item.status !== 'ok' || isDup;
      if (needsReview) reviewCount++;
      else okCount++;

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
      gradedCount,
      duplicateSbdSet,
      average: gradedCount > 0 ? roundScore(scoreSum / gradedCount) : 0,
      highest: gradedCount > 0 ? roundScore(highest) : 0,
      lowest: gradedCount > 0 ? roundScore(lowest) : 0,
      codeStats,
    };
  }, [items, exam.answerKeys]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      const cleanSbd = normalizeSbd(item.sbd);
      const isDup = Boolean(cleanSbd && summary.duplicateSbdSet.has(cleanSbd));
      const needsReview = item.status !== 'ok' || isDup;

      if (filterMode === 'review' && !needsReview) return false;
      if (filterMode === 'ok' && needsReview) return false;

      if (!q) return true;
      return (
        item.sbd.toLowerCase().includes(q) ||
        item.studentName.toLowerCase().includes(q) ||
        item.examCode.toLowerCase().includes(q) ||
        item.sourceLabel.toLowerCase().includes(q)
      );
    });
  }, [items, filterMode, searchQuery, summary.duplicateSbdSet]);

  const processSheetJobs = useCallback(
    async (
      jobs: Array<{ sourceLabel: string; render: () => Promise<HTMLCanvasElement> }>,
      appendMode: boolean
    ) => {
      if (jobs.length === 0) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setOcrNotice('');
      setActionNotice('');
      setSavedSuccessCount(null);

      if (!appendMode) {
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
      let completedCount = 0;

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

        try {
          const canvas = await job.render();
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) {
            throw new Error('Không khởi tạo được bộ xử lý ảnh.');
          }
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const cornerRes = detectFiducialCorners(
            imgData.data,
            canvas.width,
            canvas.height,
            detectOptions
          );
          const sensitivity = 0.24;
          const { warped, detected, templateUsed, effectiveQuad, wasFlipped180 } = warpAndScanWithTemplateAutoDetect(
            imgData.data,
            canvas.width,
            canvas.height,
            cornerRes.quad,
            exam.config,
            sensitivity,
            templates,
            exam.templateId || 'auto',
            cornerRes.verifiedInnerMarkers
          );
          const alignedCornerInfo: CornerDetectionResult = wasFlipped180
            ? {
                ...cornerRes,
                quad: effectiveQuad,
                wasRotated180: true,
              }
            : cornerRes;

          const cleanSbd = detected.sbd.replace(/\?/g, '');
          const cleanCode = detected.examCode.replace(/\?/g, '');
          const matchedKey = exam.answerKeys.find((k) => k.code === cleanCode) ?? null;
          const breakdown = gradeSheet(detected, matchedKey, exam.config, 0);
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
          const sourceDataUrl = canvas.toDataURL('image/jpeg', 0.78);

          // Priority 1: Exact roster match by SBD
          const rosterName = lookupRosterName(exam.roster, cleanSbd);
          let studentName = rosterName ?? '';
          let studentNameSource: StudentNameSource = rosterName ? 'roster' : 'none';

          // Crop student name strip for AI OCR fallback / single-item re-run
          const nameStrip = cropStudentNameStrip(warped, templateUsed.geometry.nameStripRegion);
          if (!rosterName && aiOcrEnabled) {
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
            sensitivity,
            part4Score: 0,
            thumbnailDataUrl,
            sourceDataUrl,
            nameStripBase64: nameStrip.data,
            scannedAt: new Date().toISOString(),
          };

          setItems((prev) => [...prev, newRecord]);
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
            quad: null,
            sensitivity: 0.24,
            part4Score: 0,
            scannedAt: new Date().toISOString(),
          };
          setItems((prev) => [...prev, errorRecord]);
        }

        completedCount++;
      }

      // Phase 2: Batch AI Handwriting OCR for papers without roster match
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

  const handleRetryMissingNamesOcr = async () => {
    const missingQueue: OcrNameRequestItem[] = items
      .filter((it) => !it.studentName.trim() && Boolean(it.nameStripBase64))
      .map((it) => ({
        id: it.id,
        mimeType: 'image/jpeg' as const,
        data: it.nameStripBase64!,
      }));

    if (missingQueue.length === 0) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setOcrNotice('');
    setProcessing({
      active: true,
      phase: 'ocr',
      done: 0,
      total: missingQueue.length,
      label: `Đang thử đọc lại Họ và tên (${missingQueue.length} phiếu)...`,
    });

    let done = 0;
    const { error } = await recognizeStudentNamesBatch(missingQueue, {
      signal: controller.signal,
      onChunkComplete: (chunkResults) => {
        done += chunkResults.length;
        setProcessing({
          active: true,
          phase: 'ocr',
          done: Math.min(done, missingQueue.length),
          total: missingQueue.length,
          label: `Đang nhận diện Họ và tên (${Math.min(done, missingQueue.length)}/${missingQueue.length})...`,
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

    setProcessing({ active: false, phase: 'omr', done: 0, total: 0, label: '' });
    if (error) {
      setOcrNotice(error);
    }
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
    const clean = nextRaw.replace(/\D/g, '').slice(0, 8);
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const matchedKey = exam.answerKeys.find((k) => k.code === item.examCode) ?? null;
        const nextDetected = item.detected ? { ...item.detected, sbd: clean } : null;
        const rosterHit = lookupRosterName(exam.roster, clean);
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

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
    if (inspectId === id) {
      setInspectId(null);
    }
  };

  const rescanInspectedItem = (nextQuad: CornerQuad, nextSens: number) => {
    if (!inspectedItem || !inspectSourceCanvas) return;
    const ctx = inspectSourceCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const imgData = ctx.getImageData(0, 0, inspectSourceCanvas.width, inspectSourceCanvas.height);
    const { warped, detected, templateUsed, effectiveQuad, wasFlipped180 } = warpAndScanWithTemplateAutoDetect(
      imgData.data,
      inspectSourceCanvas.width,
      inspectSourceCanvas.height,
      nextQuad,
      exam.config,
      nextSens,
      templates,
      exam.templateId || 'auto',
      inspectedItem.cornerInfo?.verifiedInnerMarkers ?? 0
    );
    setInspectWarped(warped);

    const cleanSbd = detected.sbd.replace(/\?/g, '');
    const cleanCode = detected.examCode.replace(/\?/g, '');
    const matchedKey = exam.answerKeys.find((k) => k.code === cleanCode) ?? null;
    const breakdown = gradeSheet(detected, matchedKey, exam.config, inspectedItem.part4Score);

    const tempOverlay = document.createElement('canvas');
    drawGradingOverlay(tempOverlay, warped, detected, matchedKey, exam.config, breakdown, templateUsed);
    const thumbnailDataUrl = createCompactThumbnail(tempOverlay, 380);
    const strip = cropStudentNameStrip(warped, templateUsed.geometry.nameStripRegion);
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
              detected,
              breakdown,
              quad: effectiveQuad,
              cornerInfo: manualCornerInfo,
              sensitivity: nextSens,
              status: nextStatus,
              thumbnailDataUrl,
              nameStripBase64: strip.data,
            }
          : it
      )
    );
  };

  const handleInspectRotate180 = () => {
    if (!inspectedItem?.quad) return;
    const q = inspectedItem.quad;
    const flipped: CornerQuad = { tl: q.br, tr: q.bl, br: q.tl, bl: q.tr };
    rescanInspectedItem(flipped, inspectedItem.sensitivity);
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
    }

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
    setActionNotice('');
  };

  const handleExportBatchXlsx = () => {
    const validPapers = buildGradedPapersList();
    if (validPapers.length === 0) return;
    const filename = exportExamToXlsx(exam, validPapers);
    setActionNotice(
      `Đã xuất ${validPapers.length} bài thi ra tệp Excel "${filename}" (gồm 3 sheet: Bảng điểm, Chi tiết câu, Thống kê).`
    );
  };

  const handlePrintBatch = () => {
    window.print();
  };

  return (
    <div className="space-y-6">
      {/* Interactive Batch Workspace (hidden during A4 print) */}
      <div className="no-print space-y-5">
        {/* Top Setup Bar: Class Roster Matching + AI Handwriting OCR Toggle */}
        <section className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-[#0D5C63]/10 text-[#0D5C63] flex items-center justify-center shrink-0">
                <Users className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Nhận diện Họ và tên thí sinh
                  </h2>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span className="text-xs text-slate-600">
                    {rosterCount > 0
                      ? `Đã nạp danh sách ${rosterCount} thí sinh (ưu tiên khớp theo SBD)`
                      : 'Chưa nạp danh sách lớp Excel — dùng AI đọc chữ viết tay'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  Nếu nạp danh sách lớp Excel/CSV (cột SBD & Họ tên), tên được khớp chính xác 100%; phiếu chưa có trong danh sách sẽ tự động nhờ AI đọc dòng "4. Họ và tên thí sinh".
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <input
                ref={rosterInputRef}
                type="file"
                accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                onChange={handleRosterFileChange}
                className="hidden"
                aria-label="Tải danh sách lớp Excel hoặc CSV"
              />
              <button
                type="button"
                onClick={() => rosterInputRef.current?.click()}
                className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition whitespace-nowrap"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#0D5C63] shrink-0" aria-hidden="true" />
                <span>{rosterCount > 0 ? 'Đổi danh sách lớp' : 'Nạp danh sách lớp (.xlsx)'}</span>
              </button>

              <button
                type="button"
                onClick={() => downloadSampleRosterTemplate(exam.name)}
                className="min-h-[42px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>File mẫu</span>
              </button>

              {rosterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onUpdateRoster(undefined);
                    setRosterNotice('Đã gỡ danh sách lớp khỏi kỳ thi này.');
                  }}
                  className="min-h-[42px] px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50 rounded-xl transition whitespace-nowrap"
                >
                  Gỡ danh sách
                </button>
              )}

              <button
                type="button"
                role="switch"
                aria-checked={aiOcrEnabled}
                onClick={() => setAiOcrEnabled((v) => !v)}
                className={`min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border transition whitespace-nowrap ${
                  aiOcrEnabled
                    ? 'border-[#0D5C63]/35 bg-[#0D5C63]/8 text-[#0D5C63]'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>AI đọc tên viết tay: {aiOcrEnabled ? 'Bật' : 'Tắt'}</span>
              </button>
            </div>
          </div>

          {rosterNotice && (
            <p role="status" className="text-xs font-medium text-[#0D5C63]">
              {rosterNotice}
            </p>
          )}
        </section>

        {/* Upload Dropzone & Demo Batch Trigger (Compact once items are loaded) */}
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
          className={`bg-white border-2 border-dashed rounded-2xl transition ${
            isDragging
              ? 'border-[#0D5C63] bg-[#0D5C63]/[0.04]'
              : 'border-slate-300/90 hover:border-slate-400'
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
              <div className="w-14 h-14 rounded-2xl bg-[#0D5C63]/10 text-[#0D5C63] mx-auto flex items-center justify-center">
                <Layers className="w-7 h-7" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-lg sm:text-xl font-semibold text-slate-900">
                  Tải lên nhiều ảnh phiếu hoặc tệp PDF nhiều trang
                </h2>
                <p className="mt-1.5 text-xs sm:text-sm text-slate-600 leading-relaxed">
                  Hỗ trợ chấm cùng lúc 30–50 phiếu khác nhau với nhiều Mã đề và SBD khác nhau. Hệ thống tự tách trang PDF, khử nghiêng phối cảnh, xoay phiếu ngược 180°, chấm điểm và đọc Họ và tên thí sinh.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={processing.active}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] disabled:opacity-50 rounded-xl transition whitespace-nowrap shadow-sm"
                >
                  <Upload className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Chọn nhiều ảnh / file PDF</span>
                </button>
                <button
                  type="button"
                  data-testid="batch-demo-10-btn"
                  disabled={processing.active}
                  onClick={handleRunDemoBatch}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#0D5C63] bg-white border border-[#0D5C63]/35 hover:bg-[#0D5C63]/5 disabled:opacity-50 rounded-xl transition whitespace-nowrap"
                >
                  <Sparkles className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Chấm thử bộ 10 phiếu mẫu hỗn hợp</span>
                </button>
              </div>

              <p className="text-[11px] sm:text-xs text-slate-500">
                Kéo thả ảnh JPG/PNG hoặc PDF scan cả lớp trực tiếp vào khung này · Tương thích máy scan trường học & Camera iPhone.
              </p>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-[#0D5C63] flex items-center justify-center shrink-0">
                  <FileUp className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">
                    Thêm phiếu vào lô hiện tại ({items.length} phiếu đã nạp)
                  </p>
                  <p className="text-xs text-slate-500">
                    Kéo thả thêm ảnh JPG/PNG hoặc tệp PDF nhiều trang bất cứ lúc nào.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={processing.active}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[42px] inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-semibold text-[#0D5C63] bg-[#0D5C63]/8 hover:bg-[#0D5C63]/14 disabled:opacity-50 rounded-xl transition whitespace-nowrap"
                >
                  <Upload className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Thêm ảnh / PDF</span>
                </button>
                <button
                  type="button"
                  disabled={processing.active}
                  onClick={() => {
                    setItems([]);
                    setSavedSuccessCount(null);
                    setOcrNotice('');
                    setActionNotice('');
                  }}
                  className="min-h-[42px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-600 hover:text-rose-700 hover:bg-rose-50 disabled:opacity-50 rounded-xl transition whitespace-nowrap"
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
            className="bg-white border border-[#0D5C63]/30 rounded-2xl p-4 sm:p-5 space-y-3 shadow-sm"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Loader2 className="w-5 h-5 text-[#0D5C63] animate-spin shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 truncate">
                    {processing.phase === 'preparing'
                      ? 'Đang tách trang từ tệp tải lên...'
                      : processing.phase === 'ocr'
                        ? 'Đang nhận diện Họ và tên thí sinh bằng AI...'
                        : `Đang chấm OMR phiếu ${Math.min(processing.done + 1, processing.total)} / ${processing.total}`}
                  </div>
                  <div className="text-xs text-slate-500 truncate mt-0.5">{processing.label}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCancelProcessing}
                className="min-h-[40px] px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl whitespace-nowrap shrink-0"
              >
                Dừng
              </button>
            </div>

            <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#0D5C63] transition-all duration-200"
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

        {/* Inline Notices */}
        {ocrNotice && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-900"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{ocrNotice}</span>
            </div>
            {!processing.active && items.some((it) => !it.studentName.trim() && it.nameStripBase64) && (
              <button
                type="button"
                onClick={handleRetryMissingNamesOcr}
                className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-amber-950 bg-amber-200/70 hover:bg-amber-200 rounded-lg transition whitespace-nowrap self-start sm:self-auto"
              >
                Thử đọc lại tên AI
              </button>
            )}
          </div>
        )}

        {actionNotice && (
          <div
            role="status"
            className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-100 border border-slate-200 text-xs sm:text-sm text-slate-800"
          >
            <CheckCircle2 className="w-4 h-4 text-[#0D5C63] shrink-0 mt-0.5" aria-hidden="true" />
            <span>{actionNotice}</span>
          </div>
        )}

        {savedSuccessCount !== null && (
          <div
            role="status"
            data-testid="batch-saved-banner"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-900"
          >
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
              <span>
                Đã lưu thành công {savedSuccessCount} bài thi vào Bảng điểm kỳ thi "{exam.name}".
              </span>
            </div>
            <button
              type="button"
              onClick={onGoToResults}
              className="font-semibold text-[#0D5C63] underline whitespace-nowrap self-start sm:self-auto"
            >
              Mở Bảng điểm & thống kê
            </button>
          </div>
        )}

        {/* Batch Results Stage */}
        {items.length > 0 && (
          <>
            {/* 4-column KPI Summary Strip */}
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                <p className="text-xs text-slate-500">Tổng số phiếu</p>
                <p
                  data-testid="batch-total-count"
                  className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900"
                >
                  {summary.total}
                </p>
              </div>
              <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                <p className="text-xs text-slate-500">Hợp lệ / Cần kiểm tra</p>
                <p
                  data-testid="batch-review-summary"
                  className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums"
                >
                  <span className="text-emerald-700">{summary.okCount}</span>
                  <span className="text-slate-300 mx-1">/</span>
                  <span className={summary.reviewCount > 0 ? 'text-amber-600' : 'text-slate-400'}>
                    {summary.reviewCount}
                  </span>
                </p>
              </div>
              <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                <p className="text-xs text-slate-500">Điểm trung bình</p>
                <p className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[#0D5C63]">
                  {summary.gradedCount > 0 ? summary.average.toFixed(2) : '—'}
                </p>
              </div>
              <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                <p className="text-xs text-slate-500">Cao nhất / Thấp nhất</p>
                <p className="mt-1 text-lg sm:text-2xl font-bold font-mono tabular-nums text-slate-900 whitespace-nowrap">
                  {summary.gradedCount > 0
                    ? `${summary.highest.toFixed(2)} / ${summary.lowest.toFixed(2)}`
                    : '—'}
                </p>
              </div>
            </section>

            {/* Per-Exam-Code Breakdown Line (Zero-pill clean inline typography) */}
            {summary.codeStats.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 px-1">
                <span className="font-semibold text-slate-800">Phân bổ mã đề:</span>
                {summary.codeStats.map((cs) => (
                  <span key={cs.code} className="font-mono tabular-nums">
                    Đề <strong className="text-slate-900">{cs.code}</strong>: {cs.count} bài (TB{' '}
                    {cs.average.toFixed(2)})
                    {!cs.hasAnswerKey && (
                      <span className="text-amber-700 font-sans font-semibold ml-1">
                        · Chưa có đáp án
                      </span>
                    )}
                  </span>
                ))}
              </div>
            )}

            {/* Review Toolbar: Filter Tabs + Search + Duplicate Policy + Primary Save/Export/Print */}
            <section className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div className="p-4 border-b border-slate-100 space-y-3">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex p-1 bg-slate-100 rounded-xl text-xs">
                      <button
                        type="button"
                        onClick={() => setFilterMode('all')}
                        className={`min-h-[36px] px-3 py-1.5 rounded-lg font-medium transition whitespace-nowrap ${
                          filterMode === 'all'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Tất cả ({summary.total})
                      </button>
                      <button
                        type="button"
                        data-testid="batch-filter-review"
                        onClick={() => setFilterMode('review')}
                        className={`min-h-[36px] px-3 py-1.5 rounded-lg font-medium transition whitespace-nowrap ${
                          filterMode === 'review'
                            ? 'bg-white text-amber-800 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Cần kiểm tra ({summary.reviewCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFilterMode('ok')}
                        className={`min-h-[36px] px-3 py-1.5 rounded-lg font-medium transition whitespace-nowrap ${
                          filterMode === 'ok'
                            ? 'bg-white text-emerald-800 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Hợp lệ ({summary.okCount})
                      </button>
                    </div>

                    <div className="relative flex-1 min-w-[200px] sm:w-64">
                      <Search
                        className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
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
                        className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <label htmlFor="duplicate-policy" className="sr-only">
                      Xử lý trùng số báo danh khi lưu
                    </label>
                    <select
                      id="duplicate-policy"
                      value={duplicatePolicy}
                      onChange={(e) => setDuplicatePolicy(e.target.value as BatchDuplicatePolicy)}
                      className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-[#0D5C63]"
                    >
                      <option value="overwrite">Ghi đè bài trùng SBD</option>
                      <option value="keepBoth">Giữ cả hai nếu trùng SBD</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={processing.active || summary.gradedCount === 0}
                    onClick={handlePrintBatch}
                    className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-45 rounded-xl transition whitespace-nowrap"
                  >
                    <Printer className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>In bảng điểm</span>
                  </button>

                  <button
                    type="button"
                    data-testid="batch-export-xlsx-btn"
                    disabled={processing.active || summary.gradedCount === 0}
                    onClick={handleExportBatchXlsx}
                    className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-45 rounded-xl transition whitespace-nowrap"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-[#0D5C63] shrink-0" aria-hidden="true" />
                    <span>Xuất Excel (.xlsx)</span>
                  </button>

                  <button
                    type="button"
                    data-testid="batch-save-all-btn"
                    disabled={processing.active || summary.gradedCount === 0}
                    onClick={handleSaveAllToResults}
                    className="min-h-[42px] inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] disabled:opacity-45 rounded-xl transition whitespace-nowrap shadow-sm"
                  >
                    <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Lưu tất cả vào Bảng điểm ({summary.gradedCount})</span>
                  </button>
                </div>
              </div>

              {/* Desktop Review Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                      <th className="py-3 pl-4 pr-2 w-12">STT</th>
                      <th className="py-3 px-2 w-16">Phiếu</th>
                      <th className="py-3 px-2 w-32">Số báo danh</th>
                      <th className="py-3 px-2 min-w-[190px]">Họ và tên thí sinh</th>
                      <th className="py-3 px-2 w-40">Mã đề</th>
                      <th className="py-3 px-2 text-right font-mono">P.I / P.II / P.III</th>
                      <th className="py-3 px-2 text-right w-24">Tổng điểm</th>
                      <th className="py-3 px-2 w-36">Trạng thái</th>
                      <th className="py-3 pl-2 pr-4 text-right w-28">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredItems.map((item) => {
                      const cleanSbd = normalizeSbd(item.sbd);
                      const isDup = Boolean(cleanSbd && summary.duplicateSbdSet.has(cleanSbd));
                      const hasKey = exam.answerKeys.some((k) => k.code === item.examCode);
                      const sourceHint = formatNameSourceLabel(item.studentNameSource);

                      return (
                        <tr
                          key={item.id}
                          data-testid={`batch-row-${item.order}`}
                          className={`hover:bg-slate-50/70 transition ${
                            item.status !== 'ok' || isDup ? 'bg-amber-50/30' : ''
                          }`}
                        >
                          <td className="py-2.5 pl-4 pr-2 font-mono tabular-nums text-xs text-slate-500">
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
                                className="w-10 h-14 rounded-lg overflow-hidden border border-slate-200 bg-slate-100 block hover:border-[#0D5C63] transition"
                              >
                                <img
                                  src={item.thumbnailDataUrl}
                                  alt={item.sourceLabel}
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            ) : (
                              <div className="w-10 h-14 rounded-lg border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center text-[10px] text-slate-400">
                                Lỗi
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-2">
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={8}
                              aria-label={`Số báo danh dòng ${item.order}`}
                              value={item.sbd}
                              onChange={(e) => updateItemSbd(item.id, e.target.value)}
                              className={`w-28 min-h-[38px] px-2.5 py-1 text-sm font-mono tabular-nums font-semibold rounded-lg border focus:outline-none focus:border-[#0D5C63] ${
                                isDup || item.sbd.includes('?') || !item.sbd
                                  ? 'border-amber-400 bg-amber-50/60'
                                  : 'border-slate-200 bg-white'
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
                              className="w-full min-h-[38px] px-2.5 py-1 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#0D5C63]"
                            />
                            <div className="mt-0.5 text-[11px] text-slate-400 truncate max-w-[240px]">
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
                              className={`w-36 min-h-[38px] px-2.5 py-1 text-xs font-mono font-semibold rounded-lg border focus:outline-none focus:border-[#0D5C63] ${
                                !hasKey
                                  ? 'border-amber-500 bg-amber-50 text-amber-900'
                                  : 'border-slate-200 bg-white text-slate-900'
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
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
                            {item.breakdown
                              ? `${item.breakdown.part1Score.toFixed(2)} / ${item.breakdown.part2Score.toFixed(2)} / ${item.breakdown.part3Score.toFixed(2)}`
                              : '—'}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                            {item.breakdown ? (
                              <div>
                                <div className="text-base font-bold text-slate-900">
                                  {item.breakdown.totalScore.toFixed(2)}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  / {item.breakdown.totalMax.toFixed(2)}
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-xs">
                            {item.status === 'error' ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-rose-700">
                                <XCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                                <span>Lỗi đọc ảnh</span>
                              </span>
                            ) : item.status === 'missing_key' ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-amber-800">
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                                <span>Chưa có mã đề</span>
                              </span>
                            ) : isDup ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-amber-800">
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                                <span>Trùng SBD</span>
                              </span>
                            ) : item.status === 'warning' ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-amber-800">
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                                <span>Cần kiểm tra</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                                <span>Hợp lệ</span>
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 pl-2 pr-4 text-right">
                            <div className="inline-flex items-center gap-1">
                              {item.detected && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setInspectId(item.id);
                                    setInspectAlignMode(
                                      Boolean(item.cornerInfo && !item.cornerInfo.autoDetected)
                                    );
                                  }}
                                  aria-label={`Xem và sửa phiếu ${item.sbd || item.order}`}
                                  className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-600 hover:text-[#0D5C63] hover:bg-slate-100 rounded-lg transition"
                                >
                                  <Eye className="w-4 h-4" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => removeItem(item.id)}
                                aria-label={`Xóa phiếu dòng ${item.order}`}
                                className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile iPhone Touch Cards */}
              <div className="md:hidden divide-y divide-slate-100">
                {filteredItems.map((item) => {
                  const cleanSbd = normalizeSbd(item.sbd);
                  const isDup = Boolean(cleanSbd && summary.duplicateSbdSet.has(cleanSbd));
                  const hasKey = exam.answerKeys.some((k) => k.code === item.examCode);
                  const sourceHint = formatNameSourceLabel(item.studentNameSource);

                  return (
                    <div
                      key={item.id}
                      className={`p-4 space-y-3 ${
                        item.status !== 'ok' || isDup ? 'bg-amber-50/35' : 'bg-white'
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
                              className="w-12 h-16 rounded-lg overflow-hidden border border-slate-200 bg-slate-100 shrink-0"
                            >
                              <img
                                src={item.thumbnailDataUrl}
                                alt={item.sourceLabel}
                                className="w-full h-full object-cover"
                              />
                            </button>
                          ) : null}
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-xs text-slate-500">
                              <span className="font-mono font-semibold text-slate-700">
                                #{item.order}
                              </span>
                              <span aria-hidden="true">·</span>
                              {item.status === 'ok' && !isDup ? (
                                <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  Hợp lệ
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 font-medium text-amber-800">
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                                  {item.status === 'missing_key'
                                    ? 'Chưa có mã đề'
                                    : isDup
                                      ? 'Trùng SBD'
                                      : item.status === 'error'
                                        ? 'Lỗi đọc ảnh'
                                        : 'Cần kiểm tra'}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-xs text-slate-400 truncate">
                              {sourceHint ? `${sourceHint} · ` : ''}
                              {item.sourceLabel}
                            </p>
                          </div>
                        </div>

                        <div className="text-right shrink-0 font-mono tabular-nums">
                          <div className="text-xl font-bold text-slate-900">
                            {item.breakdown ? item.breakdown.totalScore.toFixed(2) : '—'}
                          </div>
                          {item.breakdown && (
                            <div className="text-[11px] text-slate-400">
                              / {item.breakdown.totalMax.toFixed(2)}đ
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Số báo danh
                          </label>
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={8}
                            value={item.sbd}
                            onChange={(e) => updateItemSbd(item.id, e.target.value)}
                            className="w-full min-h-[44px] px-3 py-2 text-sm font-mono font-semibold bg-white border border-slate-200 rounded-xl"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Mã đề
                          </label>
                          <select
                            value={hasKey ? item.examCode : ''}
                            onChange={(e) => {
                              if (e.target.value) updateItemExamCode(item.id, e.target.value);
                            }}
                            className={`w-full min-h-[44px] px-3 py-2 text-sm font-mono font-semibold rounded-xl border ${
                              !hasKey
                                ? 'border-amber-500 bg-amber-50 text-amber-900'
                                : 'border-slate-200 bg-white text-slate-900'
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
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">
                          Họ và tên thí sinh
                        </label>
                        <input
                          type="text"
                          value={item.studentName}
                          onChange={(e) => updateItemName(item.id, e.target.value)}
                          placeholder="Nhập họ tên thí sinh..."
                          className="w-full min-h-[44px] px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <div className="text-xs font-mono tabular-nums text-slate-500">
                          {item.breakdown
                            ? `P.I ${item.breakdown.part1Score.toFixed(2)} · P.II ${item.breakdown.part2Score.toFixed(2)} · P.III ${item.breakdown.part3Score.toFixed(2)}`
                            : item.errorMessage || ''}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {item.detected && (
                            <button
                              type="button"
                              onClick={() => {
                                setInspectId(item.id);
                                setInspectAlignMode(
                                  Boolean(item.cornerInfo && !item.cornerInfo.autoDetected)
                                );
                              }}
                              className="min-h-[40px] px-3 py-1.5 text-xs font-semibold text-[#0D5C63] bg-[#0D5C63]/8 rounded-xl"
                            >
                              Xem & sửa
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            aria-label={`Xóa phiếu #${item.order}`}
                            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-rose-600 rounded-xl"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {filteredItems.length === 0 && (
                <div className="p-8 text-center text-sm text-slate-500">
                  Không có phiếu nào khớp bộ lọc hiện tại.
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* Individual Paper Inspector & 4-Corner Re-Align Modal */}
      {inspectedItem && inspectedItem.detected && (
        <div
          className="no-print fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-sm p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="batch-inspect-title"
        >
          <div className="w-full sm:max-w-5xl max-h-[92vh] overflow-y-auto bg-white rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-xl space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-slate-500 font-mono">
                  Phiếu #{inspectedItem.order} · {inspectedItem.sourceLabel}
                </p>
                <h2 id="batch-inspect-title" className="mt-0.5 text-lg sm:text-xl font-bold text-slate-900">
                  SBD {inspectedItem.sbd || '--------'} · Đề {inspectedItem.examCode || '----'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setInspectId(null);
                  setInspectAlignMode(false);
                }}
                aria-label="Đóng kiểm tra chi tiết phiếu"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left: OMR Overlay OR CornerAlignCanvas */}
              <div className="lg:col-span-6 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-medium text-slate-600">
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
                      className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      <RotateCw className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setInspectAlignMode((v) => !v)}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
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
                        templates.find((t) => t.id === inspectedItem.detected?.templateIdUsed && !t.isBuiltIn)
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
                        const res = detectFiducialCorners(
                          imgData.data,
                          inspectSourceCanvas.width,
                          inspectSourceCanvas.height,
                          detectOptions
                        );
                        rescanInspectedItem(res.quad, inspectedItem.sensitivity);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (inspectedItem.quad) {
                          rescanInspectedItem(inspectedItem.quad, inspectedItem.sensitivity);
                        }
                        setInspectAlignMode(false);
                      }}
                      className="w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] rounded-xl"
                    >
                      Quét lại theo 4 góc mới
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-50">
                    <canvas ref={inspectOverlayRef} className="w-full h-auto block" />
                  </div>
                )}

                {inspectSourceCanvas && inspectedItem.quad && (
                  <div className="pt-2 border-t border-slate-100 space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="inspect-sensitivity" className="font-medium text-slate-700">
                        Ngưỡng nhận diện nét bút chì
                      </label>
                      <span className="font-mono tabular-nums font-semibold text-slate-900">
                        {Math.round(inspectedItem.sensitivity * 100)}%
                      </span>
                    </div>
                    <input
                      id="inspect-sensitivity"
                      type="range"
                      min={0.14}
                      max={0.36}
                      step={0.02}
                      value={inspectedItem.sensitivity}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        if (inspectedItem.quad) {
                          rescanInspectedItem(inspectedItem.quad, next);
                        }
                      }}
                      className="w-full accent-[#0D5C63]"
                    />
                  </div>
                )}
              </div>

              {/* Right: Score, Metadata, AI Name Re-Run, Per-Question Overrides */}
              <div className="lg:col-span-6 space-y-4">
                {inspectedItem.breakdown && (
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-xs text-slate-500">Tổng điểm</div>
                      <div className="text-3xl font-bold font-mono tabular-nums text-[#0D5C63]">
                        {inspectedItem.breakdown.totalScore.toFixed(2)}
                        <span className="text-sm font-normal text-slate-400">
                          {' '}
                          / {inspectedItem.breakdown.totalMax.toFixed(2)}
                        </span>
                      </div>
                    </div>
                    <div className="text-right text-xs font-mono tabular-nums text-slate-600 space-y-0.5">
                      <div>P.I: {inspectedItem.breakdown.part1Score.toFixed(2)}</div>
                      <div>P.II: {inspectedItem.breakdown.part2Score.toFixed(2)}</div>
                      <div>P.III: {inspectedItem.breakdown.part3Score.toFixed(2)}</div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Số báo danh
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={8}
                      value={inspectedItem.sbd}
                      onChange={(e) => updateItemSbd(inspectedItem.id, e.target.value)}
                      className="w-full min-h-[42px] px-3 py-1.5 text-sm font-mono font-semibold border border-slate-300 rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Mã đề thi
                    </label>
                    <select
                      value={
                        exam.answerKeys.some((k) => k.code === inspectedItem.examCode)
                          ? inspectedItem.examCode
                          : ''
                      }
                      onChange={(e) => {
                        if (e.target.value) updateItemExamCode(inspectedItem.id, e.target.value);
                      }}
                      className="w-full min-h-[42px] px-3 py-1.5 text-sm font-mono font-semibold border border-slate-300 rounded-xl bg-white"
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
                    <label className="text-xs font-medium text-slate-600">Họ và tên thí sinh</label>
                    {inspectedItem.nameStripBase64 && (
                      <button
                        type="button"
                        disabled={reRunningSingleOcr}
                        onClick={handleRerunSingleOcr}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#0D5C63] hover:underline disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{reRunningSingleOcr ? 'Đang đọc...' : 'AI đọc lại tên'}</span>
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={inspectedItem.studentName}
                    onChange={(e) => updateItemName(inspectedItem.id, e.target.value)}
                    placeholder="Nhập họ tên thí sinh..."
                    className="w-full min-h-[42px] px-3 py-1.5 text-sm border border-slate-300 rounded-xl"
                  />
                </div>

                {/* Per-Part Manual Overrides */}
                <div className="border border-slate-200 rounded-xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-slate-900">
                      Sửa nhanh đáp án thí sinh
                    </span>
                    <div className="inline-flex p-0.5 bg-slate-100 rounded-lg text-xs">
                      {exam.config.part1Count > 0 && (
                        <button
                          type="button"
                          onClick={() => setInspectSection('p1')}
                          className={`px-2.5 py-1 rounded-md font-medium ${
                            inspectSection === 'p1' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                          }`}
                        >
                          P.I
                        </button>
                      )}
                      {exam.config.part2Count > 0 && (
                        <button
                          type="button"
                          onClick={() => setInspectSection('p2')}
                          className={`px-2.5 py-1 rounded-md font-medium ${
                            inspectSection === 'p2' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                          }`}
                        >
                          P.II
                        </button>
                      )}
                      {exam.config.part3Count > 0 && (
                        <button
                          type="button"
                          onClick={() => setInspectSection('p3')}
                          className={`px-2.5 py-1 rounded-md font-medium ${
                            inspectSection === 'p3' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                          }`}
                        >
                          P.III
                        </button>
                      )}
                    </div>
                  </div>

                  {inspectSection === 'p1' && exam.config.part1Count > 0 && (
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 max-h-60 overflow-y-auto pr-1">
                      {Array.from({ length: exam.config.part1Count }, (_, idx) => {
                        const q = idx + 1;
                        const sel = inspectedItem.detected?.part1[q] ?? null;
                        return (
                          <div
                            key={q}
                            className="flex items-center justify-between gap-1 py-1 border-b border-slate-100"
                          >
                            <span className="text-xs font-mono font-semibold text-slate-600">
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
                                  className={`w-7 h-7 rounded-full text-[11px] font-semibold ${
                                    sel === ch
                                      ? 'bg-[#0D5C63] text-white'
                                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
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
                          <div key={q} className="rounded-lg border border-slate-200 p-2.5 space-y-1.5">
                            <div className="text-xs font-semibold text-slate-800">Câu {q}</div>
                            {P2_SUBS.map((sk) => (
                              <div key={sk} className="flex items-center gap-1.5 text-xs">
                                <span className="font-mono w-4 text-slate-600">{sk})</span>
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
                                    className={`flex-1 min-h-[30px] rounded-md font-semibold ${
                                      row[sk] === opt
                                        ? 'bg-[#0D5C63] text-white'
                                        : 'bg-slate-100 text-slate-700'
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
                            <label className="text-xs font-semibold text-slate-700">Câu {q}</label>
                            <input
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
                              className="w-full min-h-[38px] px-2.5 py-1 text-sm font-mono border border-slate-300 rounded-lg"
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setInspectId(null);
                      setInspectAlignMode(false);
                    }}
                    className="min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl"
                  >
                    Xong
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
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
    </div>
  );
};
