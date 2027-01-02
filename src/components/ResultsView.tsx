import React, { Suspense, lazy, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  Archive,
  BarChart3,
  Camera,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  ImageDown,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Users,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  AnswerKeyAnomaly,
  Exam,
  GradedPaper,
  Part1Choice,
  Part2Choice,
  Part2SubKey,
  SavedClassRoster,
  SheetTemplate,
} from '../types/exam';
import { BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID } from '../omr/standardTemplates';
import {
  buildGradesCsv,
  computeExamStats,
  computeQuestionAnalytics,
  detectAnswerKeyAnomalies,
} from '../omr/scoring';
import { exportExamToXlsx } from '../utils/excelExport';
import { downloadAllScoreSlipsZip, downloadSingleScoreSlipPng } from '../utils/scoreSlipRenderer';
import {
  auditExamPapers,
  buildUpdatedPaperWithRegrade,
  computeCrossExamComparison,
  computeMultiClassComparison,
  computeRosterProgress,
  countAnswerDiffs,
  isPhachSheetPaper,
  lookupRosterName,
  normalizeSbd,
  type PaperIssueCode,
  type PaperQuickEditPatch,
} from '../utils/rosterUtils';
import { useVirtualList } from '../hooks/useVirtualList';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { ModalSheet } from './ui/ModalSheet';
import { SegmentedTabs } from './ui/SegmentedTabs';
import { SkeletonBlock } from './ui/SkeletonBlock';
import { StatusBadge } from './ui/StatusBadge';
import { Button } from './ui/Button';
import { ForestMascot } from './ui/ForestMascot';
import { useToast } from './ui/ToastProvider';
import { RegradePaperModal } from './RegradePaperModal';

const PhachMatchModal = lazy(() =>
  import('./PhachMatchModal').then((m) => ({ default: m.PhachMatchModal }))
);
const BatchRegradeModal = lazy(() =>
  import('./BatchRegradeModal').then((m) => ({ default: m.BatchRegradeModal }))
);

interface ResultsViewProps {
  exam: Exam;
  allExams?: Exam[];
  templates?: SheetTemplate[];
  savedClassRosters?: SavedClassRoster[];
  linkedClassIds?: string[];
  dismissedAnomalies?: string[];
  onDeletePaper: (paperId: string) => void;
  onDeletePapersBatch?: (paperIds: string[]) => void;
  onRestorePapers?: (
    papers: GradedPaper[],
    thumbsById?: Record<string, string | null | undefined>
  ) => void;
  onUpdatePaperDetails: (paperId: string, patch: PaperQuickEditPatch) => GradedPaper | null;
  onUpdatePapersBatch?: (papers: GradedPaper[]) => void;
  onSavePaper?: (paper: GradedPaper, replacePaperId?: string) => void;
  onFixAnomaly: (anomaly: AnswerKeyAnomaly) => boolean;
  onDismissAnomaly?: (anomalyKey: string) => void;
  onRestoreAnomalies?: () => void;
  onLoadPaperThumbnail?: (paperId: string) => Promise<string | null>;
  vaultThumbRevision?: number;
  onOpenRoster: () => void;
  onStartScan: () => void;
}

const BUCKET_LABELS = ['0 – 2', '2 – 4', '4 – 6', '6 – 8', '8 – 10'];
const P1_CHOICES: Part1Choice[] = ['A', 'B', 'C', 'D'];
const P2_SUBS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

type ReviewFilterType = 'all' | PaperIssueCode;

function cyclePart2Choice(current: Part2Choice | 'MULTI' | null | undefined): Part2Choice | null {
  if (current === 'D') return 'S';
  if (current === 'S') return null;
  return 'D';
}

export const ResultsView: React.FC<ResultsViewProps> = ({
  exam,
  allExams = [],
  templates = [],
  savedClassRosters = [],
  linkedClassIds = [],
  dismissedAnomalies = [],
  onDeletePaper,
  onDeletePapersBatch,
  onRestorePapers,
  onUpdatePaperDetails,
  onUpdatePapersBatch,
  onSavePaper,
  onFixAnomaly,
  onDismissAnomaly,
  onRestoreAnomalies,
  onLoadPaperThumbnail,
  vaultThumbRevision = 0,
  onOpenRoster,
  onStartScan,
}) => {
  const { showToast } = useToast();
  const [listView, setListView] = useState<'graded' | 'review' | 'missing'>('graded');
  const [displayMode, setDisplayMode] = useState<'list' | 'gallery'>('list');
  const [galleryThumbs, setGalleryThumbs] = useState<Record<string, string | null>>({});
  const [gallerySelectMode, setGallerySelectMode] = useState(false);
  const [selectedGalleryIds, setSelectedGalleryIds] = useState<string[]>([]);
  const [pendingBulkDeleteIds, setPendingBulkDeleteIds] = useState<string[] | null>(null);
  const [quickPreviewIndex, setQuickPreviewIndex] = useState<number | null>(null);
  const [regradePaperId, setRegradePaperId] = useState<string | null>(null);
  const [showPhachMatchModal, setShowPhachMatchModal] = useState(false);
  const [batchRegradeTargetIds, setBatchRegradeTargetIds] = useState<string[] | null>(null);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilterType>('all');
  const [codeFilter, setCodeFilter] = useState<string>('all');
  const [scoreRangeFilter, setScoreRangeFilter] = useState<'all' | 'lt5' | '5to8' | 'gte8'>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [sortBy, setSortBy] = useState<'recent' | 'scoreDesc' | 'sbdAsc'>('recent');
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);
  const [loadedDetailThumbUrl, setLoadedDetailThumbUrl] = useState<string | null>(null);
  const [pendingDeletePaper, setPendingDeletePaper] = useState<GradedPaper | null>(null);
  const [exportNotice, setExportNotice] = useState('');
  const [exportError, setExportError] = useState('');
  const [showMoreExport, setShowMoreExport] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [zipProgress, setZipProgress] = useState('');
  const [downloadingPaperId, setDownloadingPaperId] = useState<string | null>(null);
  const [copiedMissing, setCopiedMissing] = useState(false);
  const [comparisonMode, setComparisonMode] = useState<'classes' | 'exams'>('classes');
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  // Quick-edit & per-question re-evaluation draft state inside detail sheet
  const [draftSbd, setDraftSbd] = useState('');
  const [draftName, setDraftName] = useState('');
  const [draftExamCode, setDraftExamCode] = useState('');
  const [draftPart4, setDraftPart4] = useState('0');
  const [draftPart1, setDraftPart1] = useState<Record<number, Part1Choice | 'MULTI' | null>>({});
  const [draftPart2, setDraftPart2] = useState<
    Record<number, Partial<Record<Part2SubKey, Part2Choice | 'MULTI' | null>>>
  >({});
  const [draftPart3, setDraftPart3] = useState<Record<number, string>>({});
  const [draftClearWarnings, setDraftClearWarnings] = useState(false);
  const [activeP1Question, setActiveP1Question] = useState<number | null>(null);
  const [saveFeedback, setSaveFeedback] = useState('');

  const selectedPaper = useMemo(
    () => exam.papers.find((p) => p.id === selectedPaperId) ?? null,
    [exam.papers, selectedPaperId]
  );

  const regradePaper = useMemo(
    () => exam.papers.find((p) => p.id === regradePaperId) ?? null,
    [exam.papers, regradePaperId]
  );

  const classComparisonRows = useMemo(() => {
    if (exam.papers.length === 0 || savedClassRosters.length === 0) return [];
    const linkedSet = new Set(linkedClassIds);
    const paperSbdKeys = new Set<string>();
    for (const p of exam.papers) {
      const norm = normalizeSbd(p.sbd);
      if (norm) {
        paperSbdKeys.add(norm);
        paperSbdKeys.add(norm.replace(/^0+/, '') || '0');
      }
    }
    const relevantClasses = savedClassRosters.filter((cls) => {
      if (linkedSet.has(cls.id)) return true;
      return Object.keys(cls.students).some((rawSbd) => {
        const norm = normalizeSbd(rawSbd);
        return (
          paperSbdKeys.has(norm) ||
          paperSbdKeys.has(norm.replace(/^0+/, '') || '0')
        );
      });
    });
    if (relevantClasses.length === 0) return [];
    return computeMultiClassComparison(exam.papers, relevantClasses);
  }, [exam.papers, savedClassRosters, linkedClassIds]);

  const crossExamRows = useMemo(
    () => computeCrossExamComparison(allExams),
    [allExams]
  );

  const hasClassComparison =
    classComparisonRows.filter((r) => r.classId !== '__unassigned__').length >= 2 ||
    (classComparisonRows.length >= 2 && classComparisonRows.some((r) => r.gradedCount > 0));
  const hasExamComparison = crossExamRows.length >= 2;
  const activeComparisonMode: 'classes' | 'exams' =
    comparisonMode === 'classes' && hasClassComparison
      ? 'classes'
      : hasExamComparison
        ? 'exams'
        : 'classes';
  const activeComparisonRows =
    activeComparisonMode === 'classes' ? classComparisonRows : crossExamRows;

  const resetDraftFromPaper = (paper: GradedPaper) => {
    setDraftSbd(paper.sbd);
    setDraftName(paper.studentName ?? '');
    setDraftExamCode(paper.examCode);
    setDraftPart4(String(paper.part4Score ?? 0));
    setDraftPart1({ ...(paper.detected.part1 ?? {}) });
    const clonedP2: Record<number, Partial<Record<Part2SubKey, Part2Choice | 'MULTI' | null>>> = {};
    for (const [qStr, subs] of Object.entries(paper.detected.part2 ?? {})) {
      clonedP2[Number(qStr)] = { ...(subs ?? {}) };
    }
    setDraftPart2(clonedP2);
    setDraftPart3({ ...(paper.detected.part3 ?? {}) });
    setDraftClearWarnings(false);
    setActiveP1Question(null);
    setSaveFeedback('');
  };

  const [thumbLoading, setThumbLoading] = useState(false);
  const lastDraftPaperIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedPaper) {
      lastDraftPaperIdRef.current = null;
      setLoadedDetailThumbUrl(null);
      setThumbLoading(false);
      return;
    }
    if (lastDraftPaperIdRef.current !== selectedPaper.id) {
      lastDraftPaperIdRef.current = selectedPaper.id;
      resetDraftFromPaper(selectedPaper);
    }
    const immediateThumb =
      selectedPaper.thumbnailDataUrl || galleryThumbs[selectedPaper.id] || null;
    if (immediateThumb || !onLoadPaperThumbnail) {
      setLoadedDetailThumbUrl(immediateThumb);
      setThumbLoading(false);
      return;
    }
    let cancelled = false;
    setThumbLoading(true);
    void onLoadPaperThumbnail(selectedPaper.id)
      .then((thumb) => {
        if (!cancelled) {
          setLoadedDetailThumbUrl(thumb);
          setGalleryThumbs((prev) =>
            prev[selectedPaper.id] === thumb ? prev : { ...prev, [selectedPaper.id]: thumb }
          );
          setThumbLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setThumbLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPaper?.id, selectedPaper?.thumbnailDataUrl, onLoadPaperThumbnail, vaultThumbRevision]);

  useEffect(() => {
    if (!showMoreExport) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreExport(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showMoreExport]);

  const stats = useMemo(() => computeExamStats(exam.papers), [exam.papers]);
  const rosterProgress = useMemo(
    () => computeRosterProgress(exam.roster, exam.papers),
    [exam.roster, exam.papers]
  );
  const reviewSummary = useMemo(
    () => auditExamPapers(exam),
    [exam.papers, exam.answerKeys, exam.config, exam.roster]
  );
  const questionAnalytics = useMemo(
    () => computeQuestionAnalytics(exam),
    [exam.papers, exam.answerKeys, exam.config]
  );
  const anomalies = useMemo(
    () => detectAnswerKeyAnomalies(exam, 3),
    [exam.papers, exam.answerKeys, exam.config]
  );
  const dismissedAnomalySet = useMemo(() => new Set(dismissedAnomalies), [dismissedAnomalies]);
  const visibleAnomalies = useMemo(
    () => anomalies.filter((an) => !dismissedAnomalySet.has(an.id)),
    [anomalies, dismissedAnomalySet]
  );
  const hiddenAnomalyCount = anomalies.length - visibleAnomalies.length;
  const hardestQuestions = useMemo(
    () => questionAnalytics.filter((q) => q.accuracyPercent < 100).slice(0, 5),
    [questionAnalytics]
  );

  // Reset sub-filter back to 'all' if the active sub-filter category reaches 0
  useEffect(() => {
    if (reviewFilter !== 'all' && reviewSummary.countsByType[reviewFilter] === 0) {
      setReviewFilter('all');
    }
  }, [reviewFilter, reviewSummary.countsByType]);

  const availableExamCodes = useMemo(() => {
    const set = new Set<string>();
    for (const k of exam.answerKeys) set.add(k.code);
    for (const p of exam.papers) {
      if (p.examCode) set.add(p.examCode);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [exam.answerKeys, exam.papers]);

  const filteredPapers = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const list = exam.papers.filter((p) => {
      if (codeFilter !== 'all' && p.examCode !== codeFilter) return false;
      if (scoreRangeFilter === 'lt5' && p.breakdown.totalScore >= 5) return false;
      if (scoreRangeFilter === '5to8' && (p.breakdown.totalScore < 5 || p.breakdown.totalScore >= 8)) {
        return false;
      }
      if (scoreRangeFilter === 'gte8' && p.breakdown.totalScore < 8) return false;
      if (!q) return true;
      return (
        p.sbd.toLowerCase().includes(q) ||
        p.examCode.toLowerCase().includes(q) ||
        (p.studentName ?? '').toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'scoreDesc') return b.breakdown.totalScore - a.breakdown.totalScore;
      if (sortBy === 'sbdAsc') return a.sbd.localeCompare(b.sbd, undefined, { numeric: true });
      return new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime();
    });
  }, [exam.papers, deferredQuery, sortBy, codeFilter, scoreRangeFilter]);

  const gradedVirtual = useVirtualList(filteredPapers, {
    itemHeight: 74,
    overscan: 8,
    initialCount: 40,
  });
  const useGradedVirtual = filteredPapers.length > 40;

  // Batch-preload thumbnails for Gallery Quick Review & Quick Flip Lightbox
  const galleryThumbsRef = useRef(galleryThumbs);
  galleryThumbsRef.current = galleryThumbs;

  // Purge stale `null` thumbnail entries whenever cloud sync brings in new thumbnails
  useEffect(() => {
    if (vaultThumbRevision === 0) return;
    setGalleryThumbs((prev) => {
      let removedNull = false;
      const next: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v !== null) next[k] = v;
        else removedNull = true;
      }
      return removedNull ? next : prev;
    });
  }, [vaultThumbRevision]);

  useEffect(() => {
    if (
      !onLoadPaperThumbnail ||
      (displayMode !== 'gallery' && quickPreviewIndex === null) ||
      filteredPapers.length === 0
    ) {
      return;
    }
    const missingIds = filteredPapers
      .filter(
        (p) => !p.thumbnailDataUrl && !galleryThumbsRef.current[p.id]
      )
      .map((p) => p.id);
    if (missingIds.length === 0) return;

    let cancelled = false;
    const loadBatch = async () => {
      const CONCURRENCY = 6;
      for (let i = 0; i < missingIds.length; i += CONCURRENCY) {
        if (cancelled) return;
        const chunk = missingIds.slice(i, i + CONCURRENCY);
        const loaded = await Promise.all(
          chunk.map(async (id) => {
            try {
              const url = await onLoadPaperThumbnail(id);
              return [id, url] as const;
            } catch {
              return [id, null] as const;
            }
          })
        );
        if (cancelled) return;
        setGalleryThumbs((prev) => {
          const next = { ...prev };
          for (const [id, url] of loaded) {
            next[id] = url;
          }
          return next;
        });
      }
    };
    void loadBatch();
    return () => {
      cancelled = true;
    };
  }, [displayMode, filteredPapers, onLoadPaperThumbnail, quickPreviewIndex, vaultThumbRevision]);

  // Clamp & keyboard-navigate Quick Flip Lightbox (ArrowLeft / ArrowRight)
  const quickPreviewPaper =
    quickPreviewIndex !== null && quickPreviewIndex >= 0 && quickPreviewIndex < filteredPapers.length
      ? filteredPapers[quickPreviewIndex]
      : null;

  useEffect(() => {
    if (quickPreviewIndex === null) return;
    if (filteredPapers.length === 0) {
      setQuickPreviewIndex(null);
      return;
    }
    if (quickPreviewIndex >= filteredPapers.length) {
      setQuickPreviewIndex(filteredPapers.length - 1);
    }
  }, [filteredPapers.length, quickPreviewIndex]);

  // Reset bulk gallery selection when switching exams or leaving gallery view
  useEffect(() => {
    setGallerySelectMode(false);
    setSelectedGalleryIds([]);
  }, [exam.id, displayMode, listView]);

  // Prune any deleted paper IDs from bulk selection
  useEffect(() => {
    if (selectedGalleryIds.length === 0) return;
    const validIds = new Set(exam.papers.map((p) => p.id));
    setSelectedGalleryIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [exam.papers, selectedGalleryIds.length]);

  const toggleGallerySelection = (paperId: string) => {
    setSelectedGalleryIds((prev) =>
      prev.includes(paperId) ? prev.filter((id) => id !== paperId) : [...prev, paperId]
    );
  };

  useEffect(() => {
    if (quickPreviewIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (selectedPaperId || pendingDeletePaper || pendingBulkDeleteIds) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setQuickPreviewIndex((idx) =>
          idx === null ? null : Math.min(filteredPapers.length - 1, idx + 1)
        );
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setQuickPreviewIndex((idx) => (idx === null ? null : Math.max(0, idx - 1)));
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (quickPreviewPaper) {
          e.preventDefault();
          setPendingDeletePaper(quickPreviewPaper);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    filteredPapers.length,
    pendingBulkDeleteIds,
    pendingDeletePaper,
    quickPreviewIndex,
    quickPreviewPaper,
    selectedPaperId,
  ]);

  const filteredReviewRecords = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return reviewSummary.flaggedRecords.filter((rec) => {
      if (reviewFilter !== 'all' && !rec.issues.some((i) => i.code === reviewFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        rec.paper.sbd.toLowerCase().includes(q) ||
        rec.paper.examCode.toLowerCase().includes(q) ||
        (rec.paper.studentName ?? '').toLowerCase().includes(q) ||
        rec.issues.some((i) => i.label.toLowerCase().includes(q))
      );
    });
  }, [reviewSummary.flaggedRecords, reviewFilter, deferredQuery]);

  const duplicateReviewGroups = useMemo(() => {
    const groups = new Map<string, typeof filteredReviewRecords>();
    for (const rec of filteredReviewRecords) {
      if (rec.duplicateGroupSize >= 2 && rec.canonicalSbd) {
        const list = groups.get(rec.canonicalSbd) ?? [];
        list.push(rec);
        groups.set(rec.canonicalSbd, list);
      }
    }
    return Array.from(groups.entries()).filter(([, list]) => list.length >= 2);
  }, [filteredReviewRecords]);

  const duplicatePairPaperIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [, group] of duplicateReviewGroups) {
      for (const rec of group) ids.add(rec.paper.id);
    }
    return ids;
  }, [duplicateReviewGroups]);

  const nonPairReviewRecords = useMemo(
    () => filteredReviewRecords.filter((rec) => !duplicatePairPaperIds.has(rec.paper.id)),
    [filteredReviewRecords, duplicatePairPaperIds]
  );

  const filteredMissing = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return rosterProgress.missingStudents.filter((s) => {
      if (!q) return true;
      return s.sbd.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
    });
  }, [rosterProgress.missingStudents, deferredQuery]);

  // Decoupled from draftSbd / draftName so typing metadata does not trigger re-grading
  const previewPaper = useMemo(() => {
    if (!selectedPaper) return null;
    const parsedPart4 = Number(draftPart4.replace(',', '.'));
    return buildUpdatedPaperWithRegrade(selectedPaper, exam, {
      sbd: selectedPaper.sbd,
      studentName: selectedPaper.studentName,
      examCode: draftExamCode,
      part4Score: Number.isFinite(parsedPart4) ? parsedPart4 : selectedPaper.part4Score,
      part1Overrides: draftPart1,
      part2Overrides: draftPart2,
      part3Overrides: draftPart3,
      clearScanWarnings: draftClearWarnings,
    });
  }, [
    selectedPaper,
    exam.answerKeys,
    exam.config,
    draftExamCode,
    draftPart4,
    draftPart1,
    draftPart2,
    draftPart3,
    draftClearWarnings,
  ]);

  const modifiedQuestionCount = useMemo(() => {
    if (!selectedPaper || !previewPaper) return 0;
    return countAnswerDiffs(selectedPaper.detected, previewPaper.detected, exam.config);
  }, [selectedPaper, previewPaper, exam.config]);

  const scoreDelta = useMemo(() => {
    if (!selectedPaper || !previewPaper) return 0;
    return Math.round((previewPaper.breakdown.totalScore - selectedPaper.breakdown.totalScore) * 100) / 100;
  }, [selectedPaper, previewPaper]);

  const hasQuickEditChanges = useMemo(() => {
    if (!selectedPaper) return false;
    const parsedPart4 = Number(draftPart4.replace(',', '.'));
    const safePart4 = Number.isFinite(parsedPart4) ? parsedPart4 : selectedPaper.part4Score;
    return (
      draftSbd.trim() !== selectedPaper.sbd ||
      draftName.trim() !== (selectedPaper.studentName ?? '') ||
      draftExamCode.trim() !== selectedPaper.examCode ||
      Math.abs(safePart4 - (selectedPaper.part4Score ?? 0)) > 0.001 ||
      modifiedQuestionCount > 0 ||
      (draftClearWarnings && (selectedPaper.detected.warnings?.length ?? 0) > 0)
    );
  }, [
    selectedPaper,
    draftSbd,
    draftName,
    draftExamCode,
    draftPart4,
    modifiedQuestionCount,
    draftClearWarnings,
  ]);

  const matchedDraftRosterName = useMemo(
    () => lookupRosterName(exam.roster, draftSbd),
    [exam.roster, draftSbd]
  );

  const handleSaveQuickEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPaper) return;
    const parsedPart4 = Number(draftPart4.replace(',', '.'));
    const updated = onUpdatePaperDetails(selectedPaper.id, {
      sbd: draftSbd,
      studentName: draftName,
      examCode: draftExamCode,
      part4Score: Number.isFinite(parsedPart4) ? parsedPart4 : selectedPaper.part4Score,
      part1Overrides: draftPart1,
      part2Overrides: draftPart2,
      part3Overrides: draftPart3,
      clearScanWarnings: draftClearWarnings,
    });
    if (updated) {
      setSaveFeedback(
        `Đã lưu & chấm lại: ${updated.breakdown.totalScore.toFixed(2)}/${updated.breakdown.totalMax.toFixed(2)}đ${
          modifiedQuestionCount > 0 ? ` (đã sửa ${modifiedQuestionCount} câu)` : ''
        }.`
      );
    }
  };

  const handleExportXlsx = async () => {
    if (exam.papers.length === 0) return;
    setExportError('');
    try {
      const filename = await exportExamToXlsx(exam);
      setExportNotice(
        `Đã xuất ${exam.papers.length} bài thi ra file Excel "${filename}" (3 sheet: Bảng điểm, Chi tiết câu, Thống kê).`
      );
    } catch {
      setExportNotice('');
      setExportError('Không thể xuất file Excel lúc này. Vui lòng thử lại.');
    }
  };

  const handleExportCsv = () => {
    setExportError('');
    const csv = buildGradesCsv(exam);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const safeName = exam.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40);
    link.download = `BangDiem_${safeName || 'CV1239'}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setShowMoreExport(false);
    setExportNotice(`Đã xuất ${exam.papers.length} bài thi ra file CSV.`);
  };

  const handleDownloadSingleSlip = async (paper: GradedPaper) => {
    setDownloadingPaperId(paper.id);
    setExportError('');
    try {
      const filename = await downloadSingleScoreSlipPng(paper, exam);
      setExportNotice(`Đã tải ảnh phiếu trả bài "${filename}".`);
    } catch {
      setExportNotice('');
      setExportError(`Không thể tạo ảnh phiếu trả bài cho SBD ${paper.sbd}. Vui lòng thử lại.`);
    } finally {
      setDownloadingPaperId(null);
    }
  };

  const handleDownloadAllZip = async () => {
    if (exam.papers.length === 0 || zipBusy) return;
    setShowMoreExport(false);
    setZipBusy(true);
    setZipProgress(`0/${exam.papers.length}`);
    setExportError('');
    try {
      const filename = await downloadAllScoreSlipsZip(exam, (done, total) => {
        setZipProgress(`${done}/${total}`);
      });
      setExportNotice(`Đã xuất gói ${exam.papers.length} ảnh phiếu trả bài "${filename}".`);
    } catch {
      setExportNotice('');
      setExportError('Không thể nén gói ảnh (.zip) lúc này. Vui lòng thử lại hoặc tải lẻ từng phiếu.');
    } finally {
      setZipBusy(false);
      setZipProgress('');
    }
  };

  const handleCopyMissingList = async () => {
    if (rosterProgress.missingStudents.length === 0) return;
    const text = [
      `Danh sách chưa chấm bài — ${exam.name} (còn ${rosterProgress.missingStudents.length}/${rosterProgress.totalStudents} học sinh):`,
      ...rosterProgress.missingStudents.map((s, idx) => `${idx + 1}. ${s.sbd} - ${s.name}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMissing(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedMissing(false);
      }, 2000);
    } catch {
      setExportNotice('Không thể sao chép tự động trên trình duyệt này.');
    }
  };

  const maxBucket = Math.max(1, ...stats.distribution);
  const hasPhachPapers = useMemo(
    () => exam.papers.some((p) => isPhachSheetPaper(p)),
    [exam.papers]
  );

  const performDeleteWithUndo = async (papersToRemove: GradedPaper[]) => {
    if (papersToRemove.length === 0) return;
    // Capture cached thumbnails before deleting so Undo restores both metadata & preview photo
    const capturedThumbs: Record<string, string | null> = {};
    for (const p of papersToRemove) {
      const thumb =
        p.thumbnailDataUrl ||
        galleryThumbsRef.current[p.id] ||
        (onLoadPaperThumbnail ? await onLoadPaperThumbnail(p.id) : null);
      if (thumb) capturedThumbs[p.id] = thumb;
    }

    const ids = papersToRemove.map((p) => p.id);
    if (ids.length === 1) {
      onDeletePaper(ids[0]);
    } else if (onDeletePapersBatch) {
      onDeletePapersBatch(ids);
    } else {
      for (const id of ids) onDeletePaper(id);
    }

    for (const id of ids) {
      if (selectedPaperId === id) setSelectedPaperId(null);
    }

    if (onRestorePapers) {
      const label =
        papersToRemove.length === 1
          ? `Đã xóa bài ${papersToRemove[0].sbd || 'không SBD'} (${papersToRemove[0].breakdown.totalScore.toFixed(2)}đ).`
          : `Đã xóa ${papersToRemove.length} bài chấm khỏi kỳ thi.`;
      showToast({
        message: label,
        tone: 'warning',
        durationMs: 6000,
        actionLabel: 'Hoàn tác',
        onAction: () => {
          onRestorePapers(papersToRemove, capturedThumbs);
          setGalleryThumbs((prev) => ({ ...prev, ...capturedThumbs }));
          showToast({
            message: `Đã khôi phục ${papersToRemove.length} bài chấm.`,
            tone: 'success',
          });
        },
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Clean Header: 1 Primary Export CTA + Compact More Menu + Roster Button */}
      <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs sm:text-sm text-ink-muted">
            {exam.name} — {exam.subject}
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-semibold tracking-tight text-ink">
            Bảng điểm
          </h1>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {exam.papers.length > 0 && (
            <Button
              type="button"
              variant={displayMode === 'gallery' && listView === 'graded' ? 'ochre' : 'mint'}
              size="md"
              data-testid="results-toggle-gallery-btn"
              onClick={() => {
                setListView('graded');
                setDisplayMode((prev) => (prev === 'gallery' ? 'list' : 'gallery'));
              }}
              icon={
                displayMode === 'gallery' && listView === 'graded' ? (
                  <List className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <LayoutGrid className="w-4 h-4" aria-hidden="true" />
                )
              }
            >
              {displayMode === 'gallery' && listView === 'graded'
                ? 'Xem dạng danh sách'
                : 'Xem nhanh tất cả bài'}
            </Button>
          )}

          {hasPhachPapers && onUpdatePapersBatch && (
            <Button
              type="button"
              variant="ochre"
              size="md"
              data-testid="results-open-phach-match-btn"
              onClick={() => setShowPhachMatchModal(true)}
              icon={<Users className="w-4 h-4" aria-hidden="true" />}
            >
              Ghép phách
            </Button>
          )}

          <Button
            type="button"
            variant="mint"
            size="md"
            data-testid="results-open-roster-btn"
            onClick={onOpenRoster}
            icon={<Users className="w-4 h-4" aria-hidden="true" />}
          >
            {rosterProgress.totalStudents > 0
              ? `Danh sách lớp (${rosterProgress.totalStudents})`
              : 'Danh sách lớp'}
          </Button>

          <Button
            type="button"
            variant="lime"
            size="md"
            data-testid="results-export-xlsx-btn"
            disabled={exam.papers.length === 0}
            onClick={() => void handleExportXlsx()}
            icon={<FileSpreadsheet className="w-4 h-4" aria-hidden="true" />}
          >
            Xuất Excel
          </Button>

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              disabled={exam.papers.length === 0 || zipBusy}
              onClick={() => setShowMoreExport((v) => !v)}
              aria-expanded={showMoreExport}
              className="focus-ring inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-sm font-semibold text-ink-secondary bg-surface border border-border-subtle hover:bg-subtle disabled:opacity-45 rounded-xl transition whitespace-nowrap cursor-pointer"
            >
              {zipBusy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-brand-text" aria-hidden="true" />
                  <span>{zipProgress}</span>
                </>
              ) : (
                <>
                  <span>Xuất khác</span>
                  <ChevronDown className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                </>
              )}
            </button>

            {showMoreExport && (
              <div className="absolute right-0 mt-2 w-60 bg-surface rounded-card-sm border border-border-subtle shadow-modal py-1.5 z-30">
                {onUpdatePapersBatch && (
                  <button
                    type="button"
                    data-testid="results-batch-regrade-btn"
                    onClick={() => {
                      setShowMoreExport(false);
                      setBatchRegradeTargetIds(exam.papers.map((p) => p.id));
                    }}
                    className="focus-ring w-full px-4 py-2.5 text-left text-sm text-ink-secondary hover:bg-subtle hover:text-ink flex items-center gap-2.5 cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4 text-ochre" aria-hidden="true" />
                    <span>Chấm lại hàng loạt từ ảnh gốc</span>
                  </button>
                )}
                {onUpdatePapersBatch && !hasPhachPapers && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreExport(false);
                      setShowPhachMatchModal(true);
                    }}
                    className="focus-ring w-full px-4 py-2.5 text-left text-sm text-ink-secondary hover:bg-subtle hover:text-ink flex items-center gap-2.5 cursor-pointer"
                  >
                    <Users className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                    <span>Ghép phách (Excel / Dán)</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="results-export-zip-btn"
                  onClick={() => void handleDownloadAllZip()}
                  className="focus-ring w-full px-4 py-2.5 text-left text-sm text-ink-secondary hover:bg-subtle hover:text-ink flex items-center gap-2.5 cursor-pointer"
                >
                  <Archive className="w-4 h-4 text-brand-text" aria-hidden="true" />
                  <span>Tải ảnh bài chấm (.zip)</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="focus-ring w-full px-4 py-2.5 text-left text-sm text-ink-secondary hover:bg-subtle hover:text-ink flex items-center gap-2.5 cursor-pointer"
                >
                  <Download className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                  <span>Xuất tệp CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreExport(false);
                    window.print();
                  }}
                  className="focus-ring w-full px-4 py-2.5 text-left text-sm text-ink-secondary hover:bg-subtle hover:text-ink flex items-center gap-2.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                  <span>In bảng điểm A4</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {exportNotice && (
        <p role="status" className="text-xs sm:text-sm font-semibold text-success">
          {exportNotice}
        </p>
      )}
      {exportError && (
        <p role="alert" className="text-xs sm:text-sm font-semibold text-danger">
          {exportError}
        </p>
      )}

      {/* Answer-Key Anomaly Inspector */}
      {visibleAnomalies.length > 0 && (
        <section
          data-testid="answer-key-anomaly-panel"
          className="no-print bg-warning-soft border border-warning/30 rounded-card p-4 sm:p-5 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <AlertTriangle className="w-5 h-5 text-warning shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-ink">
                  Nghi ngờ sai đáp án gốc ({visibleAnomalies.length} câu)
                </h2>
                <p className="text-xs text-ink-secondary mt-0.5">
                  Đa số học sinh cùng mã đề chọn khác đáp án đang lưu.
                </p>
              </div>
            </div>
            {hiddenAnomalyCount > 0 && onRestoreAnomalies && (
              <button
                type="button"
                onClick={onRestoreAnomalies}
                className="focus-ring text-xs font-semibold text-warning hover:underline rounded-full px-2 py-0.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Hiện lại ({hiddenAnomalyCount})
              </button>
            )}
          </div>

          <div className="divide-y divide-border-subtle bg-surface rounded-card-sm border border-warning/25 overflow-hidden">
            {visibleAnomalies.map((an) => (
              <div
                key={an.id}
                data-testid={`anomaly-row-${an.id}`}
                className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink">{an.label}</p>
                  <p className="text-xs text-ink-secondary mt-0.5 font-mono tabular-nums">
                    Đang lưu: <strong className="text-danger">{an.currentAnswer}</strong> ({an.correctCount}/{an.sampleSize} đúng) · Đa số chọn:{' '}
                    <strong className="text-success">{an.suggestedAnswer}</strong> ({an.suggestedPercent}%)
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {onDismissAnomaly && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid={`dismiss-anomaly-${an.id}`}
                      onClick={() => onDismissAnomaly(an.id)}
                      className="text-xs"
                    >
                      Bỏ qua
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="forest"
                    size="sm"
                    data-testid={`fix-anomaly-${an.id}`}
                    onClick={() => {
                      const ok = onFixAnomaly(an);
                      if (ok) {
                        setExportNotice(
                          `Đã đổi đáp án ${an.label} sang "${an.suggestedAnswer}" và chấm lại toàn bộ Mã đề ${an.examCode}.`
                        );
                      }
                    }}
                    icon={<Wrench className="w-3.5 h-3.5" aria-hidden="true" />}
                    className="text-xs"
                  >
                    Đổi sang {an.suggestedAnswer} & chấm lại
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {visibleAnomalies.length === 0 && hiddenAnomalyCount > 0 && onRestoreAnomalies && (
        <div className="no-print flex items-center justify-between gap-2 px-4 py-2.5 rounded-full bg-subtle border border-border-subtle text-xs text-ink-secondary">
          <span>Đã ẩn {hiddenAnomalyCount} cảnh báo đáp án gốc.</span>
          <button
            type="button"
            onClick={onRestoreAnomalies}
            className="focus-ring font-semibold text-brand-text hover:underline rounded-full px-2 py-0.5 whitespace-nowrap cursor-pointer"
          >
            Hiện lại
          </button>
        </div>
      )}

      {/* 4-KPI Summary Cards */}
      <section className="no-print grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-surface border border-border-subtle rounded-card p-4 sm:p-5 shadow-card">
          <p className="text-xs font-medium text-ink-muted">
            {rosterProgress.totalStudents > 0 ? 'Tiến độ lớp' : 'Đã chấm'}
          </p>
          <p
            data-testid="results-total-count"
            className="mt-1.5 text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-ink"
          >
            {rosterProgress.totalStudents > 0
              ? `${rosterProgress.gradedFromRosterCount}/${rosterProgress.totalStudents}`
              : stats.count}
          </p>
        </div>
        <div className="bg-ochre-soft border border-border-ochre rounded-card p-4 sm:p-5">
          <p className="text-xs font-semibold text-ochre">Điểm trung bình</p>
          <p className="mt-1.5 text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-ink">
            {stats.count > 0 ? stats.average.toFixed(2) : '—'}
          </p>
        </div>
        <div className="bg-surface border border-border-subtle rounded-card p-4 sm:p-5 shadow-card">
          <p className="text-xs font-medium text-ink-muted">Cao / Thấp nhất</p>
          <p className="mt-1.5 text-lg sm:text-2xl font-extrabold font-mono tabular-nums text-ink whitespace-nowrap">
            {stats.count > 0 ? `${stats.highest.toFixed(2)} / ${stats.lowest.toFixed(2)}` : '—'}
          </p>
        </div>
        <div className="bg-forest-banner border border-border-mint/40 rounded-card p-4 sm:p-5 shadow-soft">
          <p className="text-xs font-medium text-[#C6C1B5]">Đạt từ trung bình</p>
          <p className="mt-1.5 text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-[#88E55E]">
            {stats.count > 0 ? `${stats.passRate}%` : '—'}
          </p>
        </div>
      </section>

      {/* Main Content Split: Graded/Missing List (expands full-width in Gallery mode) + Compact Analytics */}
      <div className="no-print grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section
          className={`${
            listView === 'graded' && displayMode === 'gallery' ? 'lg:col-span-12' : 'lg:col-span-8'
          } bg-surface border border-border-subtle rounded-card overflow-hidden shadow-card`}
        >
          {/* Segmented Tabs + Search Bar */}
          <div className="p-4 border-b border-border-subtle space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedTabs
                layoutId="results-list-tabs"
                ariaLabel="Chế độ xem danh sách kết quả"
                value={listView}
                onChange={setListView}
                tabs={[
                  { id: 'graded', label: `Đã chấm (${exam.papers.length})`, testId: 'results-tab-graded' },
                  {
                    id: 'review',
                    label: `Cần rà soát (${reviewSummary.totalFlagged})`,
                    testId: 'results-tab-review',
                    tone: reviewSummary.totalFlagged > 0 ? 'warning' : 'default',
                  },
                  {
                    id: 'missing',
                    label: `Chưa chấm (${rosterProgress.missingStudents.length})`,
                    testId: 'results-tab-missing',
                  },
                ]}
              />

              {listView === 'graded' && exam.papers.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Lọc theo mã đề"
                    data-testid="results-code-filter"
                    value={codeFilter}
                    onChange={(e) => setCodeFilter(e.target.value)}
                    className="focus-ring min-h-[38px] px-3 py-1 text-base sm:text-xs font-semibold text-ink-secondary bg-subtle border border-border-subtle rounded-lg cursor-pointer"
                  >
                    <option value="all">Mọi mã đề</option>
                    {availableExamCodes.map((c) => (
                      <option key={c} value={c}>
                        Đề {c}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Lọc theo khoảng điểm"
                    data-testid="results-score-filter"
                    value={scoreRangeFilter}
                    onChange={(e) =>
                      setScoreRangeFilter(e.target.value as 'all' | 'lt5' | '5to8' | 'gte8')
                    }
                    className="focus-ring min-h-[38px] px-3 py-1 text-base sm:text-xs font-semibold text-ink-secondary bg-subtle border border-border-subtle rounded-lg cursor-pointer"
                  >
                    <option value="all">Mọi mức điểm</option>
                    <option value="lt5">&lt; 5.0 điểm</option>
                    <option value="5to8">5.0 – &lt; 8.0</option>
                    <option value="gte8">&ge; 8.0 điểm</option>
                  </select>
                  <div
                    role="group"
                    aria-label="Kiểu hiển thị bài chấm"
                    className="flex items-center gap-1 p-1 bg-subtle rounded-xl border border-border-subtle"
                  >
                    <button
                      type="button"
                      data-testid="results-mode-list"
                      onClick={() => setDisplayMode('list')}
                      title="Dạng danh sách"
                      aria-pressed={displayMode === 'list'}
                      className={`focus-ring min-h-[32px] px-2.5 py-1 text-xs font-semibold rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer ${
                        displayMode === 'list'
                          ? 'bg-lime text-lime-ink shadow-card'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      <List className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="hidden sm:inline">Danh sách</span>
                    </button>
                    <button
                      type="button"
                      data-testid="results-mode-gallery"
                      onClick={() => setDisplayMode('gallery')}
                      title="Xem tất cả bài dạng lưới ảnh"
                      aria-pressed={displayMode === 'gallery'}
                      className={`focus-ring min-h-[32px] px-2.5 py-1 text-xs font-semibold rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer ${
                        displayMode === 'gallery'
                          ? 'bg-ochre-soft text-ochre border border-border-ochre shadow-card'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="hidden sm:inline">Lưới ảnh</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1 p-1 bg-subtle rounded-xl border border-border-subtle">
                    {(
                      [
                        ['recent', 'Mới nhất'],
                        ['scoreDesc', 'Điểm cao'],
                        ['sbdAsc', 'SBD'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSortBy(key)}
                        className={`focus-ring min-h-[32px] px-3 py-1 text-xs font-semibold rounded-lg transition whitespace-nowrap cursor-pointer ${
                          sortBy === key
                            ? 'bg-lime text-lime-ink shadow-card'
                            : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {listView === 'missing' && rosterProgress.missingStudents.length > 0 && (
                <button
                  type="button"
                  data-testid="copy-missing-students-btn"
                  onClick={() => void handleCopyMissingList()}
                  className="focus-ring inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-brand-text bg-mint hover:bg-mint-strong rounded-full transition whitespace-nowrap cursor-pointer"
                >
                  {copiedMissing ? (
                    <Check className="w-3.5 h-3.5 text-success" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedMissing ? 'Đã sao chép' : 'Copy danh sách thiếu'}</span>
                </button>
              )}
            </div>

            {/* Interactive sub-filters inside Cần rà soát tab */}
            {listView === 'review' && reviewSummary.totalFlagged > 0 && (
              <div
                data-testid="review-subfilters"
                className="flex items-center gap-1.5 flex-wrap"
              >
                {(
                  [
                    ['all', `Tất cả (${reviewSummary.totalFlagged})`, reviewSummary.totalFlagged],
                    ['duplicate_sbd', `Trùng SBD (${reviewSummary.countsByType.duplicate_sbd})`, reviewSummary.countsByType.duplicate_sbd],
                    ['missing_key', `Sai mã đề (${reviewSummary.countsByType.missing_key})`, reviewSummary.countsByType.missing_key],
                    ['invalid_sbd', `SBD mờ (${reviewSummary.countsByType.invalid_sbd})`, reviewSummary.countsByType.invalid_sbd],
                    ['unlisted_sbd', `Ngoài danh sách (${reviewSummary.countsByType.unlisted_sbd})`, reviewSummary.countsByType.unlisted_sbd],
                    ['scan_warning', `Tô mờ/đúp (${reviewSummary.countsByType.scan_warning})`, reviewSummary.countsByType.scan_warning],
                  ] as const
                )
                  .filter(([code, , count]) => code === 'all' || count > 0)
                  .map(([code, label]) => (
                    <button
                      key={code}
                      type="button"
                      data-testid={`review-filter-${code}`}
                      onClick={() => setReviewFilter(code)}
                      className={`focus-ring min-h-[36px] px-3.5 py-1 text-xs font-semibold rounded-full border transition whitespace-nowrap cursor-pointer ${
                        reviewFilter === code
                          ? 'border-transparent bg-lime text-lime-ink shadow-card'
                          : 'border-border-subtle bg-subtle text-ink-secondary hover:bg-mint/70 hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
              </div>
            )}

            {/* Quiet 1-line jump notice when graded tab has flagged papers */}
            {listView === 'graded' && reviewSummary.totalFlagged > 0 && (
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-card-sm bg-warning-soft border border-warning/30 text-xs text-ink">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Có <strong>{reviewSummary.totalFlagged}</strong> bài cần rà soát
                    {reviewSummary.countsByType.duplicate_sbd > 0
                      ? ` · ${reviewSummary.countsByType.duplicate_sbd} trùng SBD`
                      : ''}
                    {reviewSummary.countsByType.missing_key > 0
                      ? ` · ${reviewSummary.countsByType.missing_key} sai mã đề`
                      : ''}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setListView('review')}
                  className="focus-ring font-bold text-brand-text hover:underline rounded-full px-2 py-0.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Rà soát ngay
                </button>
              </div>
            )}

            {((listView === 'graded' && exam.papers.length > 0) ||
              (listView === 'review' && reviewSummary.totalFlagged > 0) ||
              (listView === 'missing' && rosterProgress.missingStudents.length > 0)) && (
              <div className="relative">
                <Search
                  className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <label htmlFor="search-papers" className="sr-only">
                  Tìm kiếm theo số báo danh, họ tên hoặc mã đề
                </label>
                <input
                  id="search-papers"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    listView === 'graded'
                      ? 'Tìm SBD, họ tên, mã đề...'
                      : listView === 'review'
                        ? 'Tìm bài cần rà soát...'
                        : 'Tìm học sinh chưa chấm...'
                  }
                  className="focus-ring w-full min-h-[42px] pl-10 pr-4 py-2 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-full focus:bg-surface focus:border-brand"
                />
              </div>
            )}
          </div>

          {/* VIEW 1: GRADED PAPERS */}
          {listView === 'graded' ? (
            exam.papers.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <div className="flex justify-center">
                  <ForestMascot mood="sleeping" size="md" interactive />
                </div>
                <p className="text-base font-bold text-ink">Chưa có bài chấm</p>
                <p className="text-sm text-ink-muted max-w-sm mx-auto">
                  Quét phiếu bằng camera hoặc chấm hàng loạt để xem bảng điểm.
                </p>
                <Button
                  type="button"
                  variant="lime"
                  size="md"
                  onClick={onStartScan}
                  icon={<Camera className="w-4 h-4" aria-hidden="true" />}
                >
                  Quét phiếu ngay
                </Button>
              </div>
            ) : displayMode === 'gallery' ? (
              <div className="p-4 space-y-3.5">
                {/* Gallery Quick Delete & Multi-select Toolbar */}
                {filteredPapers.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-subtle/80 border border-border-subtle">
                    {gallerySelectMode ? (
                      <>
                        <div className="flex items-center gap-2 flex-wrap text-xs">
                          <span className="font-semibold text-ink">
                            Đã chọn{' '}
                            <strong className="font-mono text-danger">
                              {selectedGalleryIds.length}
                            </strong>
                            /{filteredPapers.length} bài
                          </span>
                          <button
                            type="button"
                            onClick={() => setSelectedGalleryIds(filteredPapers.map((p) => p.id))}
                            className="focus-ring px-2.5 py-1 rounded-lg bg-surface hover:bg-mint border border-border-subtle text-ink-secondary hover:text-ink font-semibold transition cursor-pointer"
                          >
                            Chọn tất cả
                          </button>
                          {selectedGalleryIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setSelectedGalleryIds([])}
                              className="focus-ring px-2.5 py-1 rounded-lg bg-surface hover:bg-mint border border-border-subtle text-ink-secondary hover:text-ink font-semibold transition cursor-pointer"
                            >
                              Bỏ chọn
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {onUpdatePapersBatch && (
                            <Button
                              type="button"
                              variant="ochre"
                              size="sm"
                              disabled={selectedGalleryIds.length === 0}
                              onClick={() => setBatchRegradeTargetIds([...selectedGalleryIds])}
                              icon={<RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
                            >
                              Chấm lại ({selectedGalleryIds.length})
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            data-testid="gallery-bulk-delete-btn"
                            disabled={selectedGalleryIds.length === 0}
                            onClick={() => setPendingBulkDeleteIds([...selectedGalleryIds])}
                            icon={<Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                          >
                            Xóa ({selectedGalleryIds.length})
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setGallerySelectMode(false);
                              setSelectedGalleryIds([]);
                            }}
                          >
                            Xong
                          </Button>
                        </div>
                      </>
                    ) : (
                      <>
                        <span className="text-xs text-ink-muted">
                          Bấm ảnh để phóng to (dùng phím <kbd className="px-1 py-0.5 rounded bg-surface border border-border-subtle font-mono text-[10px]">←</kbd>{' '}
                          <kbd className="px-1 py-0.5 rounded bg-surface border border-border-subtle font-mono text-[10px]">→</kbd> lật bài,{' '}
                          <kbd className="px-1 py-0.5 rounded bg-surface border border-border-subtle font-mono text-[10px]">Del</kbd> xóa nhanh).
                        </span>
                        <button
                          type="button"
                          data-testid="gallery-toggle-select-mode-btn"
                          onClick={() => setGallerySelectMode(true)}
                          className="focus-ring inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1 rounded-lg bg-surface hover:bg-danger-soft border border-border-subtle hover:border-danger/35 text-xs font-semibold text-ink-secondary hover:text-danger transition whitespace-nowrap cursor-pointer"
                        >
                          <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Chọn xóa nhiều</span>
                        </button>
                      </>
                    )}
                  </div>
                )}

                <div
                  data-testid="results-gallery-grid"
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
                >
                {filteredPapers.map((paper, idx) => {
                  const audit = reviewSummary.recordsByPaperId[paper.id];
                  const missingKey = audit?.issues.some((i) => i.code === 'missing_key');
                  const isDuplicate = (audit?.duplicateGroupSize ?? 0) >= 2;
                  const issueCount = audit?.issues.length ?? 0;
                  const isPhachPaper =
                    paper.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
                    Boolean(paper.detected?.soPhach);
                  const hasThumbEntry =
                    Boolean(paper.thumbnailDataUrl) ||
                    Object.prototype.hasOwnProperty.call(galleryThumbs, paper.id);
                  const thumbUrl = paper.thumbnailDataUrl || galleryThumbs[paper.id] || null;
                  const isSelectedForDelete =
                    gallerySelectMode && selectedGalleryIds.includes(paper.id);

                  return (
                    <article
                      key={paper.id}
                      data-testid={`gallery-card-${paper.sbd}`}
                      className={`rounded-card-sm border overflow-hidden flex flex-col justify-between bg-canvas/50 transition hover:border-border-strong hover:shadow-soft ${
                        isSelectedForDelete
                          ? 'border-danger ring-2 ring-danger/35 bg-danger-soft/20'
                          : issueCount > 0
                            ? 'border-warning/45'
                            : 'border-border-subtle'
                      }`}
                    >
                      {/* Top Header: SBD/Phách, Code & Score */}
                      <div className="px-3.5 py-2.5 border-b border-border-subtle/80 flex items-start justify-between gap-2 bg-surface/80">
                        <div className="min-w-0 flex items-start gap-2">
                          {gallerySelectMode && (
                            <button
                              type="button"
                              onClick={() => toggleGallerySelection(paper.id)}
                              aria-label={isSelectedForDelete ? 'Bỏ chọn bài này' : 'Chọn bài này để xóa'}
                              className="mt-0.5 text-danger shrink-0 cursor-pointer"
                            >
                              {isSelectedForDelete ? (
                                <CheckSquare className="w-4 h-4 text-danger" aria-hidden="true" />
                              ) : (
                                <Square className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                              )}
                            </button>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-sm font-bold text-ink">
                              <span className="text-[11px] font-mono text-ink-muted">#{idx + 1}</span>
                              {isPhachPaper && (
                                <span className="px-1.5 py-0.5 rounded bg-brand-soft text-brand-text text-[10px] font-semibold">
                                  Phách
                                </span>
                              )}
                              <span className="font-mono tabular-nums truncate">
                                {paper.sbd || '—'}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-ink-muted truncate">
                              {paper.studentName ? `${paper.studentName} · ` : ''}
                              <span className={missingKey ? 'text-warning font-semibold' : 'font-mono'}>
                                Đề {paper.examCode || '????'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 text-right">
                          <div className="px-2 py-0.5 rounded-lg bg-ochre-soft border border-border-ochre text-sm font-extrabold font-mono tabular-nums text-ochre">
                            {paper.breakdown.totalScore.toFixed(2)}đ
                          </div>
                          <div className="mt-0.5 text-[10px] font-mono text-ink-muted">
                            /{paper.breakdown.totalMax.toFixed(1)}
                          </div>
                        </div>
                      </div>

                      {/* Visual Sheet Preview (Photo or Compact Answer Map Fallback) */}
                      <button
                        type="button"
                        onClick={() =>
                          gallerySelectMode
                            ? toggleGallerySelection(paper.id)
                            : setQuickPreviewIndex(idx)
                        }
                        className="focus-ring relative group w-full text-left cursor-pointer bg-subtle/40 flex-1 flex flex-col"
                      >
                        {!hasThumbEntry ? (
                          <div className="aspect-[3/4] w-full p-3 flex flex-col justify-center">
                            <SkeletonBlock className="w-full h-full rounded-lg" />
                          </div>
                        ) : thumbUrl ? (
                          <div className="relative aspect-[3/4] w-full overflow-hidden bg-forest-deep/10">
                            <img
                              src={thumbUrl}
                              alt={`Bài chấm ${paper.sbd || idx + 1}`}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
                            />
                            <span className="absolute bottom-2 right-2 px-2 py-1 rounded-lg bg-forest-deep/85 text-[#F2EFE9] text-[11px] font-semibold inline-flex items-center gap-1 opacity-0 group-hover:opacity-100 transition">
                              <Eye className="w-3 h-3 text-[#88E55E]" aria-hidden="true" />
                              Phóng to
                            </span>
                          </div>
                        ) : (
                          <div className="p-3 space-y-2.5 flex-1">
                            <div className="flex items-center justify-between text-[11px] text-ink-muted">
                              <span className="font-semibold text-ink-secondary">
                                Tóm tắt đáp án đã chấm
                              </span>
                              <span className="font-mono">
                                {paper.breakdown.part1CorrectCount}/{paper.breakdown.part1Items.length} P.I
                              </span>
                            </div>
                            {paper.breakdown.part1Items.length > 0 && (
                              <div className="grid grid-cols-5 gap-1 font-mono text-[10px]">
                                {paper.breakdown.part1Items.slice(0, 20).map((it) => (
                                  <span
                                    key={it.question}
                                    className={`px-1 py-0.5 rounded text-center font-semibold border ${
                                      it.isCorrect
                                        ? 'bg-success-soft text-success border-success/25'
                                        : it.selected
                                          ? 'bg-danger-soft text-danger border-danger/25'
                                          : 'bg-subtle text-ink-muted border-border-subtle'
                                    }`}
                                  >
                                    {it.question}.{it.selected === 'MULTI' ? '?' : (it.selected ?? '–')}
                                  </span>
                                ))}
                                {paper.breakdown.part1Items.length > 20 && (
                                  <span className="col-span-5 text-center text-ink-muted pt-0.5">
                                    +{paper.breakdown.part1Items.length - 20} câu khác…
                                  </span>
                                )}
                              </div>
                            )}
                            {paper.breakdown.part2Items.length > 0 && (
                              <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                                {paper.breakdown.part2Items.map((it) => {
                                  const seq = P2_SUBS.map((s) =>
                                    it.subResults[s].selected === 'D'
                                      ? 'Đ'
                                      : it.subResults[s].selected === 'S'
                                        ? 'S'
                                        : '·'
                                  ).join('');
                                  return (
                                    <span
                                      key={it.question}
                                      className={`px-1.5 py-0.5 rounded border ${
                                        it.correctSubCount === 4
                                          ? 'bg-success-soft text-success border-success/25'
                                          : 'bg-ochre-soft text-ochre border-border-ochre'
                                      }`}
                                    >
                                      C{it.question}:{seq}
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                            {paper.breakdown.part3Items.length > 0 && (
                              <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                                {paper.breakdown.part3Items.map((it) => (
                                  <span
                                    key={it.question}
                                    className={`px-1.5 py-0.5 rounded border ${
                                      it.isCorrect
                                        ? 'bg-success-soft text-success border-success/25'
                                        : 'bg-subtle text-ink-secondary border-border-subtle'
                                    }`}
                                  >
                                    TL{it.question}:{it.detected || '–'}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </button>

                      {/* Status + Footer Quick Actions */}
                      <div className="px-3 py-2 border-t border-border-subtle/80 bg-surface/85 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-ink-muted">
                          <span>
                            I:{paper.breakdown.part1Score.toFixed(2)}
                            {exam.config.part2Count > 0 ? ` · II:${paper.breakdown.part2Score.toFixed(2)}` : ''}
                            {exam.config.part3Count > 0 ? ` · III:${paper.breakdown.part3Score.toFixed(2)}` : ''}
                          </span>
                          {issueCount === 0 ? (
                            <span className="inline-flex items-center gap-1 font-sans font-semibold text-success">
                              <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                              Chuẩn
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-sans font-semibold text-warning truncate">
                              <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                              {isDuplicate
                                ? 'Trùng SBD'
                                : missingKey
                                  ? 'Thiếu đề'
                                  : `${issueCount} lưu ý`}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setQuickPreviewIndex(idx)}
                            className="focus-ring flex-1 min-h-[34px] px-2 py-1 rounded-lg bg-subtle hover:bg-mint text-xs font-semibold text-ink-secondary hover:text-ink inline-flex items-center justify-center gap-1 transition cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Xem</span>
                          </button>
                          {onSavePaper && (
                            <button
                              type="button"
                              onClick={() => setRegradePaperId(paper.id)}
                              title="Chấm lại trực tiếp từ ảnh bài này"
                              className="focus-ring flex-1 min-h-[34px] px-2 py-1 rounded-lg bg-mint hover:bg-mint-strong text-xs font-semibold text-brand-text inline-flex items-center justify-center gap-1 transition cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3" aria-hidden="true" />
                              <span>Chấm lại</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSelectedPaperId(paper.id)}
                            className="focus-ring flex-1 min-h-[34px] px-2 py-1 rounded-lg bg-ochre-soft hover:bg-ochre/20 border border-border-ochre text-xs font-semibold text-ochre inline-flex items-center justify-center gap-1 transition cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" aria-hidden="true" />
                            <span>Sửa</span>
                          </button>
                          <button
                            type="button"
                            data-testid={`gallery-delete-${paper.id}`}
                            onClick={() => setPendingDeletePaper(paper)}
                            title="Xóa bài chấm này"
                            aria-label={`Xóa bài ${paper.sbd || idx + 1}`}
                            className="focus-ring min-h-[34px] w-9 px-2 py-1 rounded-lg bg-subtle hover:bg-danger-soft border border-border-subtle hover:border-danger/40 text-ink-muted hover:text-danger inline-flex items-center justify-center shrink-0 transition cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
                </div>
              </div>
            ) : (
              <div
                ref={useGradedVirtual ? gradedVirtual.containerRef : undefined}
                onScroll={useGradedVirtual ? gradedVirtual.onScroll : undefined}
                className={`divide-y divide-border-subtle ${
                  useGradedVirtual ? 'max-h-[640px] overflow-y-auto' : ''
                }`}
              >
                {useGradedVirtual && gradedVirtual.topPadding > 0 && (
                  <div style={{ height: gradedVirtual.topPadding }} aria-hidden="true" />
                )}
                {(useGradedVirtual
                  ? gradedVirtual.virtualItems.map((v) => v.item)
                  : filteredPapers
                ).map((paper) => {
                  const audit = reviewSummary.recordsByPaperId[paper.id];
                  const missingKey = audit?.issues.some((i) => i.code === 'missing_key');
                  const isDuplicate = (audit?.duplicateGroupSize ?? 0) >= 2;
                  const isPhachPaper =
                    paper.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
                    Boolean(paper.detected?.soPhach);
                  return (
                    <div
                      key={paper.id}
                      className="flex items-center justify-between gap-2.5 px-4 py-3.5 hover:bg-subtle/60 transition"
                    >
                      <button
                        type="button"
                        data-testid={`paper-row-${paper.sbd}`}
                        onClick={() => setSelectedPaperId(paper.id)}
                        className="focus-ring rounded-xl flex-1 min-w-0 text-left flex items-center justify-between gap-4 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-sm font-bold text-ink">
                            {isPhachPaper && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-brand-soft text-brand-text text-[10px] font-semibold">
                                Phách
                              </span>
                            )}
                            <span className="font-mono tabular-nums">{paper.sbd || '—'}</span>
                            {paper.studentName && (
                              <>
                                <span aria-hidden="true" className="text-border-strong">·</span>
                                <span className="truncate font-medium text-ink-secondary">
                                  {paper.studentName}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="mt-0.5 text-xs text-ink-muted font-mono tabular-nums flex flex-wrap items-center gap-x-2">
                            <span className={missingKey ? 'text-warning font-semibold' : ''}>
                              Đề {paper.examCode}
                              {missingKey ? ' (thiếu đáp án)' : ''}
                            </span>
                            {isDuplicate && (
                              <>
                                <span aria-hidden="true" className="text-border-strong">·</span>
                                <span className="text-danger font-sans font-semibold">
                                  Trùng SBD
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-border-strong">·</span>
                            <span>P.I {paper.breakdown.part1Score.toFixed(2)}</span>
                            {exam.config.part2Count > 0 && (
                              <span>· P.II {paper.breakdown.part2Score.toFixed(2)}</span>
                            )}
                            {exam.config.part3Count > 0 && (
                              <span>· P.III {paper.breakdown.part3Score.toFixed(2)}</span>
                            )}
                            {paper.part4Score > 0 && (
                              <span className="text-brand-text font-semibold">
                                · TL +{paper.part4Score.toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-lg font-extrabold font-mono tabular-nums text-ink">
                            {paper.breakdown.totalScore.toFixed(2)}
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-ink-muted">
                            / {paper.breakdown.totalMax.toFixed(2)}đ
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setSelectedPaperId(paper.id)}
                          aria-label={`Sửa nhanh bài thi SBD ${paper.sbd}`}
                          title="Sửa nhanh & Phúc khảo từng câu"
                          className="focus-ring hidden sm:flex w-10 h-10 items-center justify-center text-ink-muted hover:text-brand-text hover:bg-mint rounded-full transition cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          data-testid={`download-slip-${paper.sbd}`}
                          disabled={downloadingPaperId === paper.id}
                          onClick={() => void handleDownloadSingleSlip(paper)}
                          aria-label={`Tải ảnh bài chấm SBD ${paper.sbd}`}
                          title="Tải ảnh phiếu trả bài (.png)"
                          className="focus-ring w-10 h-10 flex items-center justify-center text-ink-muted hover:text-brand-text hover:bg-mint rounded-full transition cursor-pointer"
                        >
                          {downloadingPaperId === paper.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <ImageDown className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeletePaper(paper)}
                          aria-label={`Xóa bài thi SBD ${paper.sbd}`}
                          className="focus-ring w-10 h-10 flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-soft rounded-full transition cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {useGradedVirtual && gradedVirtual.bottomPadding > 0 && (
                  <div style={{ height: gradedVirtual.bottomPadding }} aria-hidden="true" />
                )}
              </div>
            )
          ) : listView === 'review' ? (
            /* VIEW 2: NEEDS REVIEW (DUPLICATE SBD, MISSING KEY, UNLISTED, OMR WARNINGS) */
            reviewSummary.totalFlagged === 0 ? (
              <div className="p-10 text-center space-y-2">
                <CheckCircle2 className="w-8 h-8 text-success mx-auto" aria-hidden="true" />
                <p className="text-base font-bold text-ink">
                  Không có bài cần rà soát
                </p>
                <p className="text-sm text-ink-muted max-w-md mx-auto">
                  Mọi bài chấm đều khớp mã đề, không trùng SBD và không có cảnh báo tô mờ.
                </p>
              </div>
            ) : filteredReviewRecords.length === 0 ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                Không có bài phù hợp bộ lọc đang chọn.
              </div>
            ) : (
              <div className="divide-y divide-border-subtle">
                {duplicateReviewGroups.map(([canonicalSbd, group]) => (
                  <div
                    key={`dup-${canonicalSbd}`}
                    data-testid={`duplicate-sbd-group-${canonicalSbd}`}
                    className="p-4 bg-danger-soft/60 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-danger">
                        <AlertTriangle className="w-4 h-4 text-danger shrink-0" aria-hidden="true" />
                        <span>
                          Trùng SBD <span className="font-mono">{group[0]?.paper.sbd || canonicalSbd}</span> ({group.length} bài) — chọn 1 bài giữ lại
                        </span>
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {group.map((rec) => {
                        const p = rec.paper;
                        const scanTime = new Date(p.scannedAt).toLocaleTimeString('vi-VN', {
                          hour: '2-digit',
                          minute: '2-digit',
                        });
                        return (
                          <div
                            key={p.id}
                            className="bg-surface border border-danger/30 rounded-card-sm p-3.5 flex flex-col justify-between gap-3"
                          >
                            <div className="flex items-start gap-3">
                              {p.thumbnailDataUrl && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedPaperId(p.id)}
                                  className="focus-ring w-12 h-16 rounded-lg overflow-hidden border border-border-subtle bg-subtle shrink-0 cursor-pointer"
                                >
                                  <img
                                    src={p.thumbnailDataUrl}
                                    alt={`Phiếu ${p.sbd}`}
                                    className="w-full h-full object-cover"
                                  />
                                </button>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-baseline justify-between gap-2">
                                  <span className="font-mono text-lg font-extrabold text-ink tabular-nums">
                                    {p.breakdown.totalScore.toFixed(2)}đ
                                  </span>
                                  <span className="font-mono text-xs text-ink-muted">
                                    Đề {p.examCode} · {scanTime}
                                  </span>
                                </div>
                                <p className="text-xs text-ink-secondary truncate mt-0.5">
                                  {p.studentName || 'Chưa có họ tên'}
                                </p>
                                <p className="text-[11px] text-ink-muted font-mono tabular-nums mt-0.5">
                                  P.I {p.breakdown.part1Score.toFixed(2)} · P.II {p.breakdown.part2Score.toFixed(2)} · P.III {p.breakdown.part3Score.toFixed(2)}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                variant="forest"
                                size="sm"
                                data-testid={`keep-dup-paper-${p.id}`}
                                onClick={() => {
                                  for (const other of group) {
                                    if (other.paper.id !== p.id) {
                                      onDeletePaper(other.paper.id);
                                    }
                                  }
                                  setExportNotice(
                                    `Đã giữ lại bài SBD ${p.sbd} (${p.breakdown.totalScore.toFixed(2)}đ) và xóa ${group.length - 1} bản trùng.`
                                  );
                                }}
                                className="flex-1"
                              >
                                Giữ bài này
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setSelectedPaperId(p.id)}
                              >
                                Xem
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}

                {nonPairReviewRecords.map((rec) => {
                  const { paper, issues, duplicateGroupSize } = rec;
                  const scanTime = new Date(paper.scannedAt).toLocaleTimeString('vi-VN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  });
                  return (
                    <div
                      key={paper.id}
                      data-testid={`review-row-${paper.id}`}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 hover:bg-subtle/60 transition"
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedPaperId(paper.id)}
                        className="focus-ring rounded-xl flex-1 min-w-0 text-left space-y-1 cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-sm font-bold text-ink">
                          <span className="font-mono tabular-nums">{paper.sbd}</span>
                          {paper.studentName && (
                            <>
                              <span aria-hidden="true" className="text-border-strong">·</span>
                              <span className="truncate font-medium text-ink-secondary">
                                {paper.studentName}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-border-strong">·</span>
                          <span className="font-mono tabular-nums text-xs font-medium text-ink-muted">
                            Đề {paper.examCode}
                          </span>
                          <span aria-hidden="true" className="text-border-strong">·</span>
                          <span className="font-mono tabular-nums text-xs text-ink-muted">
                            {scanTime}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                          {issues.map((issue, idx) => (
                            <React.Fragment key={issue.code}>
                              {idx > 0 && (
                                <span aria-hidden="true" className="text-border-strong">·</span>
                              )}
                              <span
                                className={
                                  issue.severity === 'error'
                                    ? 'font-semibold text-danger'
                                    : 'font-semibold text-warning'
                                }
                              >
                                {issue.label}
                              </span>
                            </React.Fragment>
                          ))}
                        </div>
                      </button>

                      <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                        <span className="font-mono tabular-nums text-base font-extrabold text-ink">
                          {paper.breakdown.totalScore.toFixed(2)}đ
                        </span>
                        <Button
                          type="button"
                          variant="mint"
                          size="sm"
                          onClick={() => setSelectedPaperId(paper.id)}
                        >
                          Sửa bài
                        </Button>
                        <button
                          type="button"
                          onClick={() => setPendingDeletePaper(paper)}
                          aria-label={
                            duplicateGroupSize >= 2
                              ? `Xóa bản trùng SBD ${paper.sbd}`
                              : `Xóa bài thi SBD ${paper.sbd}`
                          }
                          className={`focus-ring min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-full transition whitespace-nowrap inline-flex items-center gap-1 cursor-pointer ${
                            duplicateGroupSize >= 2
                              ? 'text-danger bg-danger-soft hover:brightness-95'
                              : 'text-ink-muted hover:text-danger hover:bg-danger-soft'
                          }`}
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          {duplicateGroupSize >= 2 && <span>Xóa trùng</span>}
                        </button>
                      </div>
                    </div>
                  );
                })}
                {useGradedVirtual && gradedVirtual.bottomPadding > 0 && (
                  <div style={{ height: gradedVirtual.bottomPadding }} aria-hidden="true" />
                )}
              </div>
            )
          ) : (
            /* VIEW 3: MISSING / UNGRADED STUDENTS FROM ROSTER */
            <div>
              {rosterProgress.totalStudents === 0 ? (
                <div className="p-10 text-center space-y-3">
                  <div className="w-12 h-12 rounded-full bg-mint text-brand-text flex items-center justify-center mx-auto">
                    <Users className="w-6 h-6" aria-hidden="true" />
                  </div>
                  <p className="text-base font-bold text-ink">
                    Chưa có danh sách lớp
                  </p>
                  <p className="text-sm text-ink-muted max-w-md mx-auto">
                    Nạp danh sách SBD & Họ tên để tự ghép tên và báo học sinh thiếu bài.
                  </p>
                  <Button
                    type="button"
                    variant="lime"
                    size="md"
                    onClick={onOpenRoster}
                    icon={<Users className="w-4 h-4" aria-hidden="true" />}
                  >
                    Nạp danh sách lớp
                  </Button>
                </div>
              ) : rosterProgress.missingStudents.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-success mx-auto" aria-hidden="true" />
                  <p className="text-base font-bold text-ink">
                    Đã chấm đủ {rosterProgress.totalStudents}/{rosterProgress.totalStudents} học sinh
                  </p>
                  <p className="text-sm text-ink-muted">
                    Không còn học sinh thiếu bài trong danh sách lớp.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-border-subtle">
                  {filteredMissing.map((student) => (
                    <div
                      key={student.sbd}
                      className="px-4 py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5 text-sm">
                          <span className="font-mono tabular-nums font-bold text-ink">
                            {student.sbd}
                          </span>
                          <span aria-hidden="true" className="text-border-strong">·</span>
                          <span className="text-ink-secondary truncate">{student.name}</span>
                        </div>
                      </div>
                      <StatusBadge tone="warning">Chưa có bài</StatusBadge>
                    </div>
                  ))}
                </div>
              )}

              {rosterProgress.unlistedPapers.length > 0 && (
                <div className="px-4 py-3 bg-subtle border-t border-border-subtle text-xs text-ink-secondary">
                  Có {rosterProgress.unlistedPapers.length} bài mang SBD ngoài danh sách lớp (
                  {rosterProgress.unlistedPapers
                    .slice(0, 4)
                    .map((p) => p.sbd)
                    .join(', ')}
                  {rosterProgress.unlistedPapers.length > 4 ? '...' : ''}). Chạm bài ở tab Đã chấm để sửa SBD.
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right: Compact Distribution + Hardest Questions */}
        <aside className="lg:col-span-4 space-y-5">
          {exam.papers.length > 0 && (
            <div className="bg-surface border border-border-subtle rounded-card p-5 space-y-4 shadow-card">
              <div>
                <h2 className="text-sm font-bold text-ink">Phổ điểm (thang 10)</h2>
                <p className="text-xs text-ink-muted mt-0.5">Phân bố theo 5 mức điểm.</p>
              </div>

              <div className="space-y-2.5">
                {stats.distribution.map((count, i) => {
                  const pct = Math.round((count / maxBucket) * 100);
                  return (
                    <div key={BUCKET_LABELS[i]} className="space-y-1">
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                        <span className="text-ink-secondary">{BUCKET_LABELS[i]}</span>
                        <span className="font-bold text-ink">{count} bài</span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-subtle overflow-hidden">
                        <motion.div
                          className="h-full rounded-full bg-brand"
                          initial={{ width: 0 }}
                          animate={{ width: `${count > 0 ? Math.max(8, pct) : 0}%` }}
                          transition={{ duration: 0.4, ease: 'easeOut' }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {hardestQuestions.length > 0 && (
            <div
              data-testid="item-analysis-card"
              className="bg-surface border border-border-subtle rounded-card p-5 space-y-3.5 shadow-card"
            >
              <div>
                <h2 className="text-sm font-bold text-ink">
                  Câu hay sai nhất
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Tỷ lệ đúng trên {exam.papers.length} bài.
                </p>
              </div>

              <div className="space-y-2.5">
                {hardestQuestions.map((q) => (
                  <div key={q.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-ink">{q.label}</span>
                      <span className="font-mono tabular-nums text-ink-secondary">
                        {q.correctCount}/{q.totalCount} ({q.accuracyPercent}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-subtle overflow-hidden">
                      <motion.div
                        className={`h-full rounded-full ${
                          q.accuracyPercent < 50 ? 'bg-danger' : 'bg-warning'
                        }`}
                        initial={{ width: 0 }}
                        animate={{ width: `${Math.max(6, q.accuracyPercent)}%` }}
                        transition={{ duration: 0.4, ease: 'easeOut' }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Multi-class / Cross-exam Score Comparison */}
      {(hasClassComparison || hasExamComparison) && (
        <section
          data-testid="multi-class-comparison-card"
          className="bg-surface border border-border-subtle rounded-card p-5 sm:p-6 space-y-4 shadow-card"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-10 h-10 rounded-full bg-mint text-brand-text flex items-center justify-center shrink-0">
                <BarChart3 className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-bold text-ink">
                  {activeComparisonMode === 'classes'
                    ? 'So sánh điểm giữa các lớp'
                    : 'So sánh giữa các kỳ thi'}
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  {activeComparisonMode === 'classes'
                    ? 'Điểm TB, tỷ lệ đạt ≥5.0 và phổ điểm theo từng lớp.'
                    : 'Tổng hợp điểm TB và phổ điểm các kỳ thi đã chấm.'}
                </p>
              </div>
            </div>

            {hasClassComparison && hasExamComparison && (
              <SegmentedTabs
                layoutId="results-comparison-mode"
                ariaLabel="Chế độ so sánh điểm"
                size="sm"
                value={activeComparisonMode}
                onChange={setComparisonMode}
                tabs={[
                  { id: 'classes', label: 'Theo lớp' },
                  { id: 'exams', label: 'Giữa kỳ thi' },
                ]}
              />
            )}
          </div>

          <div className="overflow-x-auto -mx-2 px-2">
            <table className="w-full min-w-[600px] text-left border-collapse">
              <thead>
                <tr className="border-b border-border-subtle text-xs font-semibold text-ink-muted">
                  <th className="py-2 pr-3">
                    {activeComparisonMode === 'classes' ? 'Lớp' : 'Kỳ thi'}
                  </th>
                  <th className="py-2 px-2 text-right">Đã chấm</th>
                  <th className="py-2 px-2 text-right">Điểm TB</th>
                  <th className="py-2 px-2 text-right">Đạt ≥5.0</th>
                  <th className="py-2 px-2 text-right">Cao / Thấp</th>
                  <th className="py-2 pl-3 w-48">Phổ điểm (0–10)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle text-sm">
                {(() => {
                  const topAvg = Math.max(
                    ...activeComparisonRows
                      .filter((r) => r.gradedCount > 0 && r.classId !== '__unassigned__')
                      .map((r) => r.averageScore),
                    -1
                  );
                  const BUCKET_COLORS = [
                    'bg-danger',
                    'bg-warning/70',
                    'bg-warning',
                    'bg-info',
                    'bg-success',
                  ];
                  return activeComparisonRows.map((row) => {
                    const isTop =
                      topAvg >= 0 &&
                      row.gradedCount > 0 &&
                      row.classId !== '__unassigned__' &&
                      row.averageScore === topAvg;
                    const isCurrentExamRow =
                      activeComparisonMode === 'exams' && row.classId === exam.id;
                    return (
                      <tr key={row.classId} className="hover:bg-subtle/50 transition-colors">
                        <td className="py-3 pr-3">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-semibold text-ink truncate max-w-[200px]">
                              {row.className}
                            </span>
                            {isTop && <StatusBadge tone="lime" size="sm">Cao nhất</StatusBadge>}
                            {isCurrentExamRow && <StatusBadge tone="brand" size="sm">Đang xem</StatusBadge>}
                          </div>
                        </td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums text-xs text-ink-secondary">
                          {row.totalStudents > 0
                            ? `${row.gradedCount}/${row.totalStudents}`
                            : `${row.gradedCount} bài`}
                        </td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums font-bold text-ink">
                          {row.gradedCount > 0 ? row.averageScore.toFixed(2) : '—'}
                        </td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums text-xs text-ink-secondary">
                          {row.gradedCount > 0 ? `${row.passRate.toFixed(0)}%` : '—'}
                        </td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums text-xs text-ink-secondary">
                          {row.gradedCount > 0
                            ? `${row.highestScore.toFixed(2)} / ${row.lowestScore.toFixed(2)}`
                            : '—'}
                        </td>
                        <td className="py-3 pl-3">
                          {row.gradedCount > 0 ? (
                            <div
                              className="h-2.5 w-full rounded-full bg-subtle overflow-hidden flex"
                              title={row.distribution
                                .map((c, idx) => `${BUCKET_LABELS[idx]}: ${c} bài`)
                                .join(' · ')}
                            >
                              {row.distribution.map((count, idx) => {
                                if (count === 0) return null;
                                const pct = (count / row.gradedCount) * 100;
                                return (
                                  <div
                                    key={BUCKET_LABELS[idx]}
                                    style={{ width: `${pct}%` }}
                                    className={`h-full ${BUCKET_COLORS[idx]}`}
                                  />
                                );
                              })}
                            </div>
                          ) : (
                            <span className="text-xs text-ink-muted">Chưa có bài</span>
                          )}
                        </td>
                      </tr>
                    );
                  });
                })()}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-muted pt-1">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-danger" /> 0–2
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-warning/70" /> 2–4
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-warning" /> 4–6
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-info" /> 6–8
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-success" /> 8–10
            </span>
          </div>
        </section>
      )}

      {/* Quick Flip Lightbox — Rapid Keyboard Check Across All Filtered Papers */}
      {quickPreviewPaper && quickPreviewIndex !== null && (
        <ModalSheet
          open
          onClose={() => setQuickPreviewIndex(null)}
          size="xl"
          headerTone="ochre"
          title={`Kiểm tra nhanh bài ${quickPreviewIndex + 1} / ${filteredPapers.length}`}
          subtitle={`${quickPreviewPaper.sbd || 'Chưa có SBD/Phách'}${
            quickPreviewPaper.studentName ? ` · ${quickPreviewPaper.studentName}` : ''
          } · Đề ${quickPreviewPaper.examCode || '????'} · Dùng phím ← / → để lật bài`}
          closeLabel="Đóng chế độ xem nhanh"
          footer={
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={quickPreviewIndex <= 0}
                  onClick={() =>
                    setQuickPreviewIndex((i) => (i === null ? null : Math.max(0, i - 1)))
                  }
                  icon={<ChevronLeft className="w-4 h-4" aria-hidden="true" />}
                >
                  Bài trước
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={quickPreviewIndex >= filteredPapers.length - 1}
                  onClick={() =>
                    setQuickPreviewIndex((i) =>
                      i === null ? null : Math.min(filteredPapers.length - 1, i + 1)
                    )
                  }
                >
                  <span>Bài tiếp</span>
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </Button>
              </div>

              <div className="flex items-center gap-2 ml-auto flex-wrap">
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  data-testid="lightbox-delete-paper-btn"
                  onClick={() => setPendingDeletePaper(quickPreviewPaper)}
                  icon={<Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                >
                  Xóa bài
                </Button>
                {onSavePaper && (
                  <Button
                    type="button"
                    variant="ochre"
                    size="sm"
                    onClick={() => {
                      const targetId = quickPreviewPaper.id;
                      setQuickPreviewIndex(null);
                      setRegradePaperId(targetId);
                    }}
                    icon={<RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
                  >
                    Chấm lại từ ảnh
                  </Button>
                )}
                <Button
                  type="button"
                  variant="mint"
                  size="sm"
                  onClick={() => void handleDownloadSingleSlip(quickPreviewPaper)}
                  icon={<ImageDown className="w-4 h-4" aria-hidden="true" />}
                >
                  Tải PNG
                </Button>
                <Button
                  type="button"
                  variant="lime"
                  size="sm"
                  onClick={() => {
                    const targetId = quickPreviewPaper.id;
                    setQuickPreviewIndex(null);
                    setSelectedPaperId(targetId);
                  }}
                  icon={<Pencil className="w-4 h-4" aria-hidden="true" />}
                >
                  Mở sửa / Phúc khảo
                </Button>
              </div>
            </div>
          }
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-7">
              {quickPreviewPaper.thumbnailDataUrl || galleryThumbs[quickPreviewPaper.id] ? (
                <div className="rounded-xl overflow-hidden border border-border-subtle bg-subtle/40">
                  <img
                    src={
                      quickPreviewPaper.thumbnailDataUrl ||
                      galleryThumbs[quickPreviewPaper.id] ||
                      ''
                    }
                    alt={`Phiếu đã chấm ${quickPreviewPaper.sbd}`}
                    referrerPolicy="no-referrer"
                    className="w-full h-auto max-h-[68vh] object-contain mx-auto block"
                  />
                </div>
              ) : (
                <div className="p-6 rounded-xl bg-subtle/70 border border-border-subtle text-sm text-ink-secondary space-y-2">
                  <p className="font-semibold text-ink">Chưa có ảnh chụp phiếu trên máy này</p>
                  <p className="text-xs text-ink-muted leading-relaxed">
                    Nếu bài được quét ở điện thoại trước đây, hãy mở điện thoại và bấm{' '}
                    <strong>Cài đặt → Đồng bộ ngay</strong> để đẩy ảnh bài chấm lên laptop.
                  </p>
                </div>
              )}
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div className="p-4 rounded-xl bg-ochre-soft border border-border-ochre flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-ochre">Tổng điểm</p>
                  <p className="text-3xl font-extrabold font-mono tabular-nums text-ink">
                    {quickPreviewPaper.breakdown.totalScore.toFixed(2)}
                    <span className="text-sm font-normal text-ink-muted">
                      {' '}
                      / {quickPreviewPaper.breakdown.totalMax.toFixed(2)}đ
                    </span>
                  </p>
                </div>
                <div className="text-right text-xs font-mono tabular-nums text-ink-secondary space-y-0.5">
                  <div>P.I: {quickPreviewPaper.breakdown.part1Score.toFixed(2)}đ</div>
                  {exam.config.part2Count > 0 && (
                    <div>P.II: {quickPreviewPaper.breakdown.part2Score.toFixed(2)}đ</div>
                  )}
                  {exam.config.part3Count > 0 && (
                    <div>P.III: {quickPreviewPaper.breakdown.part3Score.toFixed(2)}đ</div>
                  )}
                  {quickPreviewPaper.part4Score > 0 && (
                    <div>P.IV: {quickPreviewPaper.part4Score.toFixed(2)}đ</div>
                  )}
                </div>
              </div>

              {quickPreviewPaper.detected.warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-warning-soft border border-warning/35 text-xs text-ink space-y-1">
                  <p className="font-semibold text-warning">
                    {quickPreviewPaper.detected.warnings.length} cảnh báo cần chú ý:
                  </p>
                  <ul className="list-disc pl-4 space-y-0.5 text-ink-secondary">
                    {quickPreviewPaper.detected.warnings.slice(0, 4).map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {quickPreviewPaper.breakdown.part1Items.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-ink-secondary">
                    Phần I ({quickPreviewPaper.breakdown.part1CorrectCount}/
                    {quickPreviewPaper.breakdown.part1Items.length} đúng)
                  </h4>
                  <div className="grid grid-cols-5 gap-1.5 font-mono text-[11px]">
                    {quickPreviewPaper.breakdown.part1Items.map((it) => (
                      <div
                        key={it.question}
                        className={`px-1.5 py-1 rounded-lg border text-center font-semibold ${
                          it.isCorrect
                            ? 'bg-success-soft text-success border-success/25'
                            : it.selected
                              ? 'bg-danger-soft text-danger border-danger/25'
                              : 'bg-subtle text-ink-muted border-border-subtle'
                        }`}
                      >
                        {it.question}.{it.selected === 'MULTI' ? '?' : (it.selected ?? '–')}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {quickPreviewPaper.breakdown.part2Items.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-ink-secondary">Phần II (Đúng / Sai)</h4>
                  <div className="grid grid-cols-2 gap-1.5 font-mono text-xs">
                    {quickPreviewPaper.breakdown.part2Items.map((it) => {
                      const seq = P2_SUBS.map((s) =>
                        it.subResults[s].selected === 'D'
                          ? 'Đ'
                          : it.subResults[s].selected === 'S'
                            ? 'S'
                            : '·'
                      ).join('');
                      return (
                        <div
                          key={it.question}
                          className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between ${
                            it.correctSubCount === 4
                              ? 'bg-success-soft text-success border-success/25'
                              : 'bg-subtle text-ink border-border-subtle'
                          }`}
                        >
                          <span className="font-semibold">Câu {it.question}: {seq}</span>
                          <span className="text-[11px]">{it.correctSubCount}/4</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {quickPreviewPaper.breakdown.part3Items.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-ink-secondary">Phần III (Điền số)</h4>
                  <div className="grid grid-cols-3 gap-1.5 font-mono text-xs">
                    {quickPreviewPaper.breakdown.part3Items.map((it) => (
                      <div
                        key={it.question}
                        className={`px-2 py-1.5 rounded-lg border text-center ${
                          it.isCorrect
                            ? 'bg-success-soft text-success border-success/25'
                            : 'bg-subtle text-ink border-border-subtle'
                        }`}
                      >
                        <div className="text-[10px] text-ink-muted">C{it.question}</div>
                        <div className="font-bold">{it.detected || '—'}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </ModalSheet>
      )}

      {regradePaper && onSavePaper && (
        <RegradePaperModal
          paper={regradePaper}
          exam={exam}
          templates={templates}
          onLoadPaperThumbnail={onLoadPaperThumbnail}
          onClose={() => setRegradePaperId(null)}
          onCommitRegrade={(updatedPaper) => {
            onSavePaper(updatedPaper, regradePaper.id);
            setGalleryThumbs((prev) =>
              updatedPaper.thumbnailDataUrl
                ? { ...prev, [updatedPaper.id]: updatedPaper.thumbnailDataUrl }
                : prev
            );
            setExportNotice(
              `Đã chấm lại bài ${updatedPaper.sbd || '—'} · Điểm mới ${updatedPaper.breakdown.totalScore.toFixed(2)}/${updatedPaper.breakdown.totalMax.toFixed(2)}đ.`
            );
          }}
        />
      )}

      {/* Graded Paper Detail & Post-Grading Re-Evaluation Sheet / Modal */}
      {selectedPaper && previewPaper && (
        <ModalSheet
          open
          onClose={() => setSelectedPaperId(null)}
          size="lg"
          headerTone="mint"
          title="Chi tiết & Phúc khảo"
          subtitle={`Chấm lúc ${new Date(selectedPaper.scannedAt).toLocaleString('vi-VN')}`}
          closeLabel="Đóng chi tiết bài chấm"
          footer={
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                {onSavePaper && (
                  <Button
                    type="button"
                    variant="ochre"
                    size="md"
                    data-testid="detail-regrade-from-image-btn"
                    onClick={() => {
                      const targetId = selectedPaper.id;
                      setSelectedPaperId(null);
                      setRegradePaperId(targetId);
                    }}
                    icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                  >
                    Chấm lại từ ảnh
                  </Button>
                )}
                <Button
                  type="button"
                  variant="mint"
                  size="md"
                  onClick={() => void handleDownloadSingleSlip(selectedPaper)}
                  icon={<ImageDown className="w-4 h-4" aria-hidden="true" />}
                >
                  Tải ảnh (.png)
                </Button>
              </div>

              <div className="flex items-center gap-2 ml-auto">
                {hasQuickEditChanges && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="md"
                    data-testid="quick-edit-reset-btn"
                    onClick={() => resetDraftFromPaper(selectedPaper)}
                    icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />}
                  >
                    Khôi phục
                  </Button>
                )}

                <Button
                  type="submit"
                  variant="lime"
                  size="md"
                  form="quick-edit-paper-form"
                  data-testid="quick-edit-save-btn"
                  disabled={!hasQuickEditChanges}
                  icon={<Check className="w-4 h-4" aria-hidden="true" />}
                >
                  Lưu thay đổi
                </Button>
              </div>
            </div>
          }
        >
          <form
            id="quick-edit-paper-form"
            onSubmit={handleSaveQuickEdit}
            className="space-y-5"
          >
            {/* Quick Metadata Fields: SBD, Name, Exam Code, Part IV Essay */}
            <div className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="quick-edit-sbd" className="block text-xs font-medium text-ink-secondary">
                    {selectedPaper.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
                    Boolean(selectedPaper.detected?.soPhach)
                      ? 'Số phách'
                      : 'Số báo danh (SBD)'}
                  </label>
                  <input
                    id="quick-edit-sbd"
                    data-testid="quick-edit-sbd-input"
                    type="text"
                    inputMode={
                      selectedPaper.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
                      Boolean(selectedPaper.detected?.soPhach)
                        ? 'text'
                        : 'numeric'
                    }
                    placeholder={
                      selectedPaper.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
                      Boolean(selectedPaper.detected?.soPhach)
                        ? 'VD: X07'
                        : undefined
                    }
                    value={draftSbd}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftSbd(val);
                      setSaveFeedback('');
                      const rosterHit = lookupRosterName(exam.roster, val);
                      if (rosterHit && (!draftName.trim() || selectedPaper.studentNameSource === 'roster')) {
                        setDraftName(rosterHit);
                      }
                    }}
                    className="focus-ring mt-1 w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                  />
                  {matchedDraftRosterName && matchedDraftRosterName !== draftName && (
                    <button
                      type="button"
                      onClick={() => setDraftName(matchedDraftRosterName)}
                      className="focus-ring mt-1 text-xs text-brand-text hover:underline rounded px-1"
                    >
                      Khớp danh sách lớp: {matchedDraftRosterName} (bấm để điền)
                    </button>
                  )}
                </div>

                <div>
                  <label htmlFor="detail-student-name" className="block text-xs font-medium text-ink-secondary">
                    {selectedPaper.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
                    Boolean(selectedPaper.detected?.soPhach)
                      ? 'Số thứ tự (STT) / Ghi chú'
                      : 'Họ và tên học sinh'}
                  </label>
                  <input
                    id="detail-student-name"
                    data-testid="quick-edit-name-input"
                    type="text"
                    value={draftName}
                    onChange={(e) => {
                      setDraftName(e.target.value);
                      setSaveFeedback('');
                    }}
                    placeholder={
                      selectedPaper.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
                      Boolean(selectedPaper.detected?.soPhach)
                        ? 'VD: STT 01'
                        : 'Nhập họ tên...'
                    }
                    className="focus-ring mt-1 w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="quick-edit-code" className="block text-xs font-medium text-ink-secondary">
                    Mã đề (đổi mã sẽ tự chấm lại điểm)
                  </label>
                  <div className="mt-1 flex items-center gap-2 flex-wrap">
                    <input
                      id="quick-edit-code"
                      data-testid="quick-edit-code-input"
                      type="text"
                      inputMode="numeric"
                      maxLength={4}
                      value={draftExamCode}
                      onChange={(e) => {
                        setDraftExamCode(e.target.value.replace(/\D/g, '').slice(0, 4));
                        setSaveFeedback('');
                      }}
                      className="focus-ring w-24 min-h-[42px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                    />
                    {exam.answerKeys.length > 0 && (
                      <div className="flex items-center gap-1 flex-wrap">
                        {exam.answerKeys.slice(0, 5).map((k) => (
                          <button
                            key={k.code}
                            type="button"
                            onClick={() => {
                              setDraftExamCode(k.code);
                              setSaveFeedback('');
                            }}
                            className={`focus-ring min-h-[38px] px-3 py-1 text-xs font-mono rounded-full border transition cursor-pointer ${
                              draftExamCode === k.code
                                ? 'border-transparent bg-lime text-lime-ink font-bold'
                                : 'border-border-subtle bg-subtle text-ink-secondary hover:bg-mint/70'
                            }`}
                          >
                            {k.code}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <label htmlFor="quick-edit-part4" className="block text-xs font-medium text-ink-secondary">
                    Điểm tự luận (Phần IV){' '}
                    {exam.config.includePart4Essay ? `(tối đa ${exam.config.part4MaxPoints}đ)` : '(tùy chọn)'}
                  </label>
                  <input
                    id="quick-edit-part4"
                    data-testid="quick-edit-part4-input"
                    type="number"
                    step="0.25"
                    min={0}
                    max={exam.config.includePart4Essay ? exam.config.part4MaxPoints : 10}
                    value={draftPart4}
                    onChange={(e) => {
                      setDraftPart4(e.target.value);
                      setSaveFeedback('');
                    }}
                    className="focus-ring mt-1 w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                  />
                </div>
              </div>
            </div>

            {/* Live Score Preview Bar with Delta & Diff Summary */}
            <div className="space-y-2">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                <div className="p-3 rounded-card-sm bg-mint border border-border-mint">
                  <div className="text-xs font-semibold text-brand-text">Tổng điểm</div>
                  <div
                    data-testid="quick-edit-preview-total"
                    className="mt-0.5 text-xl font-extrabold font-mono tabular-nums text-ink"
                  >
                    {previewPaper.breakdown.totalScore.toFixed(2)}
                  </div>
                  {Math.abs(scoreDelta) > 0.001 && (
                    <div
                      data-testid="quick-edit-score-delta"
                      className={`text-[11px] font-mono tabular-nums font-bold ${
                        scoreDelta > 0 ? 'text-success' : 'text-danger'
                      }`}
                    >
                      {scoreDelta > 0 ? `+${scoreDelta.toFixed(2)}đ` : `${scoreDelta.toFixed(2)}đ`}
                    </div>
                  )}
                </div>
                <div className="p-3 rounded-card-sm bg-subtle">
                  <div className="text-xs text-ink-muted">Phần I</div>
                  <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-ink">
                    {previewPaper.breakdown.part1Score.toFixed(2)}/{previewPaper.breakdown.part1Max.toFixed(2)}
                  </div>
                </div>
                <div className="p-3 rounded-card-sm bg-subtle">
                  <div className="text-xs text-ink-muted">Phần II</div>
                  <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-ink">
                    {previewPaper.breakdown.part2Score.toFixed(2)}/{previewPaper.breakdown.part2Max.toFixed(2)}
                  </div>
                </div>
                <div className="p-3 rounded-card-sm bg-subtle">
                  <div className="text-xs text-ink-muted">Phần III</div>
                  <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-ink">
                    {previewPaper.breakdown.part3Score.toFixed(2)}/{previewPaper.breakdown.part3Max.toFixed(2)}
                  </div>
                </div>
              </div>

              {modifiedQuestionCount > 0 && (
                <p className="text-xs text-brand-text font-semibold">
                  Sửa nháp {modifiedQuestionCount} câu ·{' '}
                  <span className="font-mono tabular-nums">
                    {selectedPaper.breakdown.totalScore.toFixed(2)}đ
                  </span>{' '}
                  →{' '}
                  <span className="font-mono tabular-nums font-bold">
                    {previewPaper.breakdown.totalScore.toFixed(2)}đ
                  </span>
                </p>
              )}
            </div>

            {/* OMR Scan Warnings with 1-Tap Clear Toggle */}
            {(selectedPaper.detected.warnings?.length ?? 0) > 0 && (
              <div className="p-3.5 rounded-card-sm bg-warning-soft border border-warning/30 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-ink inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0" aria-hidden="true" />
                    <span>Cảnh báo quét ({selectedPaper.detected.warnings.length})</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftClearWarnings((v) => !v);
                      setSaveFeedback('');
                    }}
                    className={`focus-ring min-h-[32px] px-3 py-1 rounded-full font-semibold transition whitespace-nowrap cursor-pointer ${
                      draftClearWarnings
                        ? 'bg-lime text-lime-ink'
                        : 'bg-surface border border-warning/35 text-warning hover:bg-warning-soft'
                    }`}
                  >
                    {draftClearWarnings ? 'Sẽ xóa khi lưu' : 'Đã kiểm tra'}
                  </button>
                </div>
                {!draftClearWarnings && (
                  <ul className="list-disc pl-4 space-y-0.5 text-ink-secondary">
                    {selectedPaper.detected.warnings.slice(0, 4).map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                    {selectedPaper.detected.warnings.length > 4 && (
                      <li>và {selectedPaper.detected.warnings.length - 4} cảnh báo khác...</li>
                    )}
                  </ul>
                )}
              </div>
            )}

            {saveFeedback && (
              <p role="status" className="text-xs font-semibold text-success">
                {saveFeedback}
              </p>
            )}

            {thumbLoading && !selectedPaper.thumbnailDataUrl && !loadedDetailThumbUrl ? (
              <SkeletonBlock className="h-44 rounded-xl" />
            ) : (selectedPaper.thumbnailDataUrl || loadedDetailThumbUrl) ? (
              <div className="rounded-xl overflow-hidden border border-border-subtle">
                <img
                  src={selectedPaper.thumbnailDataUrl || loadedDetailThumbUrl || ''}
                  alt={`Ảnh phiếu đã chấm của SBD ${selectedPaper.sbd}`}
                  referrerPolicy="no-referrer"
                  className="w-full h-auto block"
                />
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-subtle/70 border border-border-subtle text-xs text-ink-secondary space-y-1">
                <p className="font-semibold text-ink">Chưa có ảnh chụp phiếu trên thiết bị này</p>
                <p className="text-ink-muted leading-relaxed">
                  Nếu bài này được quét từ điện thoại trước bản cập nhật, hãy mở điện thoại và bấm{' '}
                  <strong>Cài đặt → Đồng bộ ngay</strong> để tự động đẩy ảnh phiếu lên laptop. Bạn vẫn có thể xem và sửa toàn bộ đáp án ở ngay bên dưới.
                </p>
              </div>
            )}

            {/* Interactive Per-Question Override Section (Part I, II, III) */}
            <div className="space-y-5 text-xs pt-3 border-t border-border-subtle">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-ink">
                    Sửa trực tiếp từng câu bài làm (Phúc khảo)
                  </h3>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Chạm vào câu bị tô mờ hoặc máy đọc nhầm để đổi đáp án và tự chấm lại ngay.
                  </p>
                </div>
              </div>

              {/* PART I */}
              {previewPaper.breakdown.part1Items.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-ink-secondary">
                      Phần I ({previewPaper.breakdown.part1CorrectCount}/{previewPaper.breakdown.part1Items.length} đúng)
                    </h4>
                    <span className="text-[11px] text-ink-muted">Chạm ô câu để chọn A/B/C/D</span>
                  </div>

                  {activeP1Question !== null && (() => {
                    const activeItem = previewPaper.breakdown.part1Items.find(
                      (it) => it.question === activeP1Question
                    );
                    if (!activeItem) return null;
                    return (
                      <div
                        data-testid="part1-inline-chooser"
                        className="p-3.5 rounded-xl bg-subtle border border-brand/35 space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-ink font-mono tabular-nums">
                            Câu {activeItem.question} · Đáp án chuẩn:{' '}
                            <span className="text-brand-text">{activeItem.correct ?? 'Chưa có'}</span>
                          </span>
                          <div className="flex items-center gap-2">
                            {activeItem.question < previewPaper.breakdown.part1Items.length && (
                              <button
                                type="button"
                                onClick={() => setActiveP1Question(activeItem.question + 1)}
                                className="focus-ring text-xs font-semibold text-brand-text hover:underline rounded px-1"
                              >
                                Câu tiếp
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setActiveP1Question(null)}
                              className="focus-ring text-xs text-ink-muted hover:text-ink rounded px-1"
                            >
                              Đóng
                            </button>
                          </div>
                        </div>
                        <div className="grid grid-cols-5 gap-1.5">
                          {P1_CHOICES.map((ch) => {
                            const isPicked = activeItem.selected === ch;
                            return (
                              <button
                                key={ch}
                                type="button"
                                data-testid={`p1-pick-${activeItem.question}-${ch}`}
                                onClick={() => {
                                  setDraftPart1((prev) => ({
                                    ...prev,
                                    [activeItem.question]: ch,
                                  }));
                                  setSaveFeedback('');
                                }}
                                className={`focus-ring min-h-[44px] rounded-xl font-mono text-sm font-bold border transition ${
                                  isPicked
                                    ? 'border-brand bg-brand text-[#F2EFE9]'
                                    : 'border-border-subtle bg-surface text-ink hover:border-brand'
                                }`}
                              >
                                {ch}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            data-testid={`p1-pick-${activeItem.question}-blank`}
                            onClick={() => {
                              setDraftPart1((prev) => ({
                                ...prev,
                                [activeItem.question]: null,
                              }));
                              setSaveFeedback('');
                            }}
                            className={`focus-ring min-h-[44px] rounded-xl text-xs font-semibold border transition ${
                              activeItem.selected === null
                                ? 'border-ink bg-ink text-canvas'
                                : 'border-border-subtle bg-surface text-ink-secondary hover:border-border-strong'
                            }`}
                          >
                            Trống
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 font-mono tabular-nums">
                    {previewPaper.breakdown.part1Items.map((it) => {
                      const isSelected = activeP1Question === it.question;
                      const origVal = selectedPaper.detected.part1?.[it.question] ?? null;
                      const isModified = origVal !== it.selected;
                      return (
                        <button
                          key={it.question}
                          type="button"
                          data-testid={`p1-cell-${it.question}`}
                          onClick={() =>
                            setActiveP1Question((cur) => (cur === it.question ? null : it.question))
                          }
                          className={`focus-ring min-h-[44px] px-2.5 py-2 rounded-xl border flex items-center justify-between transition text-left cursor-pointer ${
                            isSelected
                              ? 'ring-2 ring-brand border-brand bg-surface text-ink'
                              : it.isCorrect
                                ? 'bg-success-soft border-success/25 text-ink hover:border-success'
                                : 'bg-danger-soft border-danger/25 text-ink hover:border-danger'
                          }`}
                        >
                          <span className="truncate">
                            {it.question}. <strong>{it.selected ?? '—'}</strong>
                            {isModified ? '*' : ''}
                          </span>
                          {it.isCorrect ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-danger shrink-0" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* PART II */}
              {previewPaper.breakdown.part2Items.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-ink-secondary">Phần II (Đúng / Sai)</h4>
                    <span className="text-[11px] text-ink-muted">Chạm từng ý để đổi Đ / S / Trống</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono tabular-nums">
                    {previewPaper.breakdown.part2Items.map((it) => (
                      <div
                        key={it.question}
                        className="p-3 rounded-xl border border-border-subtle bg-surface space-y-2"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-ink">Câu {it.question}</span>
                          <span className="font-semibold text-brand-text">
                            +{it.points.toFixed(2)}đ ({it.correctSubCount}/4)
                          </span>
                        </div>
                        <div className="grid grid-cols-4 gap-1.5">
                          {P2_SUBS.map((sub) => {
                            const subRes = it.subResults[sub];
                            const displayVal = subRes.selected === 'D' ? 'Đ' : subRes.selected === 'S' ? 'S' : '—';
                            return (
                              <button
                                key={sub}
                                type="button"
                                data-testid={`p2-cell-${it.question}-${sub}`}
                                onClick={() => {
                                  const nextChoice = cyclePart2Choice(subRes.selected);
                                  setDraftPart2((prev) => ({
                                    ...prev,
                                    [it.question]: {
                                      ...(prev[it.question] ?? {}),
                                      [sub]: nextChoice,
                                    },
                                  }));
                                  setSaveFeedback('');
                                }}
                                className={`focus-ring min-h-[42px] rounded-full border text-xs font-bold transition cursor-pointer ${
                                  subRes.isCorrect
                                    ? 'bg-success-soft border-success/25 text-success hover:border-success'
                                    : 'bg-danger-soft border-danger/25 text-danger hover:border-danger'
                                }`}
                              >
                                {sub}:{displayVal}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* PART III */}
              {previewPaper.breakdown.part3Items.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-ink-secondary">Phần III (Trả lời ngắn)</h4>
                    <span className="text-[11px] text-ink-muted">Sửa trực tiếp số học sinh tô</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono tabular-nums">
                    {previewPaper.breakdown.part3Items.map((it) => (
                      <div
                        key={it.question}
                        className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                          it.isCorrect
                            ? 'bg-success-soft border-success/25'
                            : 'bg-danger-soft border-danger/25'
                        }`}
                      >
                        <label
                          htmlFor={`p3-input-${it.question}`}
                          className="font-semibold text-ink whitespace-nowrap"
                        >
                          C{it.question}
                        </label>
                        <input
                          id={`p3-input-${it.question}`}
                          data-testid={`p3-input-${it.question}`}
                          type="text"
                          inputMode="decimal"
                          maxLength={6}
                          value={draftPart3[it.question] ?? ''}
                          onChange={(e) => {
                            const cleaned = e.target.value.replace(/[^0-9,.-]/g, '').slice(0, 6);
                            setDraftPart3((prev) => ({
                              ...prev,
                              [it.question]: cleaned,
                            }));
                            setSaveFeedback('');
                          }}
                          placeholder="Trống"
                          className="focus-ring w-24 min-h-[38px] px-2.5 py-1 text-base sm:text-sm font-mono bg-surface text-ink border border-border-subtle rounded-lg focus:border-brand"
                        />
                        <span className="text-[11px] text-ink-secondary whitespace-nowrap">
                          {it.isCorrect ? (
                            <span className="text-success font-bold">+{it.points}đ</span>
                          ) : (
                            <span>ĐA: {it.correct || '—'}</span>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </form>
        </ModalSheet>
      )}

      {/* Clean A4 Printable Exam Results Table */}
      <div className="print-only">
        <h1 style={{ fontSize: '18px', fontWeight: 700, marginBottom: '4px' }}>
          BẢNG ĐIỂM KỲ THI — {exam.name}
        </h1>
        <p style={{ fontSize: '12px', marginBottom: '12px' }}>
          Môn: {exam.subject} · Ngày thi: {exam.date} · Số bài: {stats.count} · Điểm TB:{' '}
          {stats.count > 0 ? stats.average.toFixed(2) : '—'} · Cao nhất:{' '}
          {stats.count > 0 ? stats.highest.toFixed(2) : '—'} · Thấp nhất:{' '}
          {stats.count > 0 ? stats.lowest.toFixed(2) : '—'}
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
              {exam.config.includePart4Essay && <th>Tự luận (P.IV)</th>}
              <th>Tổng điểm</th>
            </tr>
          </thead>
          <tbody>
            {filteredPapers.map((p, idx) => (
              <tr key={p.id}>
                <td>{idx + 1}</td>
                <td>{p.sbd}</td>
                <td>{p.studentName || ''}</td>
                <td>{p.examCode}</td>
                <td>{p.breakdown.part1Score.toFixed(2)}</td>
                <td>{p.breakdown.part2Score.toFixed(2)}</td>
                <td>{p.breakdown.part3Score.toFixed(2)}</td>
                {exam.config.includePart4Essay && (
                  <td>{(p.part4Score ?? 0).toFixed(2)}</td>
                )}
                <td>
                  <strong>{p.breakdown.totalScore.toFixed(2)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDeletePaper)}
        title="Xóa bài chấm?"
        description={
          pendingDeletePaper
            ? `Bài thi SBD ${pendingDeletePaper.sbd}${
                pendingDeletePaper.studentName ? ` (${pendingDeletePaper.studentName})` : ''
              } · ${pendingDeletePaper.breakdown.totalScore.toFixed(2)} điểm sẽ bị xóa khỏi kỳ thi này.`
            : ''
        }
        confirmLabel="Xóa bài chấm"
        onCancel={() => setPendingDeletePaper(null)}
        onConfirm={() => {
          const target = pendingDeletePaper;
          setPendingDeletePaper(null);
          if (target) {
            void performDeleteWithUndo([target]);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingBulkDeleteIds && pendingBulkDeleteIds.length > 0)}
        title={`Xóa ${pendingBulkDeleteIds?.length ?? 0} bài chấm đã chọn?`}
        description="Các bài chấm đã chọn sẽ bị xóa khỏi kỳ thi (có thể bấm Hoàn tác trong 6 giây nếu xóa nhầm)."
        confirmLabel={`Xóa ${pendingBulkDeleteIds?.length ?? 0} bài`}
        onCancel={() => setPendingBulkDeleteIds(null)}
        onConfirm={() => {
          const ids = pendingBulkDeleteIds;
          setPendingBulkDeleteIds(null);
          setSelectedGalleryIds([]);
          setGallerySelectMode(false);
          if (ids && ids.length > 0) {
            const idSet = new Set(ids);
            const targets = exam.papers.filter((p) => idSet.has(p.id));
            void performDeleteWithUndo(targets);
          }
        }}
      />

      {showPhachMatchModal && onUpdatePapersBatch && (
        <Suspense fallback={null}>
          <PhachMatchModal
            papers={exam.papers}
            onApplyBatch={(updatedPapers) => {
              onUpdatePapersBatch(updatedPapers);
              showToast({
                message: `Đã ghép phách thành công cho ${updatedPapers.length} bài.`,
                tone: 'success',
              });
            }}
            onClose={() => setShowPhachMatchModal(false)}
          />
        </Suspense>
      )}

      {batchRegradeTargetIds && onUpdatePapersBatch && (
        <Suspense fallback={null}>
          <BatchRegradeModal
            papers={exam.papers.filter((p) => batchRegradeTargetIds.includes(p.id))}
            exam={exam}
            templates={templates}
            onCommitBatch={(updatedPapers) => {
              onUpdatePapersBatch(updatedPapers);
              setGallerySelectMode(false);
              setSelectedGalleryIds([]);
              showToast({
                message: `Đã cập nhật điểm mới cho ${updatedPapers.length} bài chấm lại.`,
                tone: 'success',
              });
            }}
            onClose={() => setBatchRegradeTargetIds(null)}
          />
        </Suspense>
      )}
    </div>
  );
};
