import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  FileSpreadsheet,
  ImageDown,
  Loader2,
  Pencil,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  Users,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AnswerKeyAnomaly,
  Exam,
  GradedPaper,
  Part1Choice,
  Part2Choice,
  Part2SubKey,
} from '../types/exam';
import {
  buildGradesCsv,
  computeExamStats,
  computeQuestionAnalytics,
  detectAnswerKeyAnomalies,
} from '../omr/scoring';
import { exportExamToXlsx, lookupRosterName } from '../utils/excelExport';
import { downloadAllScoreSlipsZip, downloadSingleScoreSlipPng } from '../utils/scoreSlipRenderer';
import {
  auditExamPapers,
  buildUpdatedPaperWithRegrade,
  computeRosterProgress,
  countAnswerDiffs,
  type PaperIssueCode,
  type PaperQuickEditPatch,
} from '../utils/rosterUtils';

interface ResultsViewProps {
  exam: Exam;
  onDeletePaper: (paperId: string) => void;
  onUpdatePaperDetails: (paperId: string, patch: PaperQuickEditPatch) => GradedPaper | null;
  onFixAnomaly: (anomaly: AnswerKeyAnomaly) => boolean;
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
  onDeletePaper,
  onUpdatePaperDetails,
  onFixAnomaly,
  onOpenRoster,
  onStartScan,
}) => {
  const [listView, setListView] = useState<'graded' | 'review' | 'missing'>('graded');
  const [reviewFilter, setReviewFilter] = useState<ReviewFilterType>('all');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<'recent' | 'scoreDesc' | 'sbdAsc'>('recent');
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState('');
  const [showMoreExport, setShowMoreExport] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [zipProgress, setZipProgress] = useState('');
  const [downloadingPaperId, setDownloadingPaperId] = useState<string | null>(null);
  const [copiedMissing, setCopiedMissing] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!selectedPaper) return;
    resetDraftFromPaper(selectedPaper);
  }, [selectedPaper]);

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
  const reviewSummary = useMemo(() => auditExamPapers(exam), [exam]);
  const questionAnalytics = useMemo(() => computeQuestionAnalytics(exam), [exam]);
  const anomalies = useMemo(() => detectAnswerKeyAnomalies(exam, 3), [exam]);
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

  const filteredPapers = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = exam.papers.filter((p) => {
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
  }, [exam.papers, query, sortBy]);

  const filteredReviewRecords = useMemo(() => {
    const q = query.trim().toLowerCase();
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
  }, [reviewSummary.flaggedRecords, reviewFilter, query]);

  const filteredMissing = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rosterProgress.missingStudents.filter((s) => {
      if (!q) return true;
      return s.sbd.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
    });
  }, [rosterProgress.missingStudents, query]);

  const previewPaper = useMemo(() => {
    if (!selectedPaper) return null;
    const parsedPart4 = Number(draftPart4.replace(',', '.'));
    return buildUpdatedPaperWithRegrade(selectedPaper, exam, {
      sbd: draftSbd,
      studentName: draftName,
      examCode: draftExamCode,
      part4Score: Number.isFinite(parsedPart4) ? parsedPart4 : selectedPaper.part4Score,
      part1Overrides: draftPart1,
      part2Overrides: draftPart2,
      part3Overrides: draftPart3,
      clearScanWarnings: draftClearWarnings,
    });
  }, [
    selectedPaper,
    exam,
    draftSbd,
    draftName,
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

  const handleExportXlsx = () => {
    if (exam.papers.length === 0) return;
    const filename = exportExamToXlsx(exam);
    setExportNotice(
      `Đã xuất ${exam.papers.length} bài thi ra file Excel "${filename}" (3 sheet: Bảng điểm, Chi tiết câu, Thống kê).`
    );
  };

  const handleExportCsv = () => {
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
    try {
      const filename = await downloadSingleScoreSlipPng(paper, exam);
      setExportNotice(`Đã tải ảnh phiếu trả bài "${filename}".`);
    } finally {
      setDownloadingPaperId(null);
    }
  };

  const handleDownloadAllZip = async () => {
    if (exam.papers.length === 0 || zipBusy) return;
    setShowMoreExport(false);
    setZipBusy(true);
    setZipProgress(`0/${exam.papers.length}`);
    try {
      const filename = await downloadAllScoreSlipsZip(exam, (done, total) => {
        setZipProgress(`${done}/${total}`);
      });
      setExportNotice(`Đã xuất gói ${exam.papers.length} ảnh phiếu trả bài "${filename}".`);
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
      window.setTimeout(() => setCopiedMissing(false), 2000);
    } catch {
      setExportNotice('Không thể sao chép tự động trên trình duyệt này.');
    }
  };

  const maxBucket = Math.max(1, ...stats.distribution);

  return (
    <div className="space-y-6">
      {/* Clean Header: 1 Primary Export CTA + Compact More Menu + Roster Button */}
      <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs sm:text-sm text-slate-500">
            {exam.name} · {exam.subject}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Bảng điểm
          </h1>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            data-testid="results-open-roster-btn"
            onClick={onOpenRoster}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-xl transition whitespace-nowrap"
          >
            <Users className="w-4 h-4 text-[#0D5C63] shrink-0" aria-hidden="true" />
            <span>
              {rosterProgress.totalStudents > 0
                ? `Danh sách lớp (${rosterProgress.totalStudents})`
                : 'Danh sách lớp'}
            </span>
          </button>

          <button
            type="button"
            data-testid="results-export-xlsx-btn"
            disabled={exam.papers.length === 0}
            onClick={handleExportXlsx}
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] disabled:opacity-45 rounded-xl transition whitespace-nowrap"
          >
            <FileSpreadsheet className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Xuất Excel</span>
          </button>

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              disabled={exam.papers.length === 0 || zipBusy}
              onClick={() => setShowMoreExport((v) => !v)}
              aria-expanded={showMoreExport}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-45 rounded-xl transition whitespace-nowrap"
            >
              {zipBusy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#0D5C63]" aria-hidden="true" />
                  <span>{zipProgress}</span>
                </>
              ) : (
                <>
                  <span>Xuất khác</span>
                  <ChevronDown className="w-4 h-4 text-slate-400" aria-hidden="true" />
                </>
              )}
            </button>

            {showMoreExport && (
              <div className="absolute right-0 mt-1.5 w-56 bg-white rounded-xl border border-slate-200 shadow-lg py-1.5 z-30">
                <button
                  type="button"
                  data-testid="results-export-zip-btn"
                  onClick={() => void handleDownloadAllZip()}
                  className="w-full px-4 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
                >
                  <Archive className="w-4 h-4 text-[#0D5C63]" aria-hidden="true" />
                  <span>Tải ảnh bài chấm (.zip)</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="w-full px-4 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
                >
                  <Download className="w-4 h-4 text-slate-500" aria-hidden="true" />
                  <span>Xuất tệp CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreExport(false);
                    window.print();
                  }}
                  className="w-full px-4 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
                >
                  <Printer className="w-4 h-4 text-slate-500" aria-hidden="true" />
                  <span>In bảng điểm A4</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {exportNotice && (
        <p role="status" className="text-xs sm:text-sm font-medium text-emerald-700">
          {exportNotice}
        </p>
      )}

      {/* Answer-Key Anomaly Inspector */}
      {anomalies.length > 0 && (
        <section
          data-testid="answer-key-anomaly-panel"
          className="no-print bg-amber-50/80 border border-amber-200 rounded-2xl p-4 sm:p-5 space-y-3"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-amber-950">
                Nghi ngờ sai đáp án gốc ({anomalies.length} câu bất thường)
              </h2>
              <p className="text-xs text-amber-900/80 mt-0.5">
                Đa số học sinh cùng mã đề chọn chung đáp án khác với đáp án đang lưu.
              </p>
            </div>
          </div>

          <div className="divide-y divide-amber-200/70 bg-white rounded-xl border border-amber-200/70 overflow-hidden">
            {anomalies.map((an) => (
              <div
                key={an.id}
                data-testid={`anomaly-row-${an.id}`}
                className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">{an.label}</p>
                  <p className="text-xs text-slate-600 mt-0.5 font-mono tabular-nums">
                    Đang lưu: <strong className="text-rose-700">{an.currentAnswer}</strong> ({an.correctCount}/{an.sampleSize} đúng) · Đa số chọn:{' '}
                    <strong className="text-emerald-700">{an.suggestedAnswer}</strong> ({an.suggestedPercent}%)
                  </p>
                </div>
                <button
                  type="button"
                  data-testid={`fix-anomaly-${an.id}`}
                  onClick={() => {
                    const ok = onFixAnomaly(an);
                    if (ok) {
                      setExportNotice(
                        `Đã đổi đáp án ${an.label} sang "${an.suggestedAnswer}" và tự chấm lại toàn bộ bài Mã đề ${an.examCode}.`
                      );
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition whitespace-nowrap shrink-0"
                >
                  <Wrench className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Đổi sang {an.suggestedAnswer} & chấm lại</span>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Clean Single-Surface 4-KPI Summary Strip */}
      <section className="no-print bg-white rounded-2xl border border-slate-200/75 grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-100 overflow-hidden">
        <div className="p-4 sm:p-5">
          <p className="text-xs text-slate-500">
            {rosterProgress.totalStudents > 0 ? 'Tiến độ lớp' : 'Đã chấm'}
          </p>
          <p
            data-testid="results-total-count"
            className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900"
          >
            {rosterProgress.totalStudents > 0
              ? `${rosterProgress.gradedFromRosterCount}/${rosterProgress.totalStudents}`
              : stats.count}
          </p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-xs text-slate-500">Điểm trung bình</p>
          <p className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[#0D5C63]">
            {stats.count > 0 ? stats.average.toFixed(2) : '—'}
          </p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-xs text-slate-500">Cao / Thấp nhất</p>
          <p className="mt-1 text-lg sm:text-2xl font-bold font-mono tabular-nums text-slate-900 whitespace-nowrap">
            {stats.count > 0 ? `${stats.highest.toFixed(2)} / ${stats.lowest.toFixed(2)}` : '—'}
          </p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-xs text-slate-500">Đạt từ trung bình</p>
          <p className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-emerald-700">
            {stats.count > 0 ? `${stats.passRate}%` : '—'}
          </p>
        </div>
      </section>

      {/* Main Content Split: Graded/Missing List + Compact Analytics */}
      <div className="no-print grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-8 bg-white border border-slate-200/75 rounded-2xl overflow-hidden">
          {/* Segmented Tabs + Search Bar */}
          <div className="p-4 border-b border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl overflow-x-auto max-w-full">
                <button
                  type="button"
                  data-testid="results-tab-graded"
                  onClick={() => setListView('graded')}
                  className={`min-h-[38px] px-3 py-1.5 text-xs sm:text-sm font-medium rounded-lg transition whitespace-nowrap shrink-0 ${
                    listView === 'graded'
                      ? 'bg-white text-slate-900 font-semibold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Đã chấm ({exam.papers.length})
                </button>
                <button
                  type="button"
                  data-testid="results-tab-review"
                  onClick={() => setListView('review')}
                  className={`min-h-[38px] px-3 py-1.5 text-xs sm:text-sm font-medium rounded-lg transition whitespace-nowrap shrink-0 ${
                    listView === 'review'
                      ? 'bg-white text-slate-900 font-semibold shadow-xs'
                      : reviewSummary.totalFlagged > 0
                        ? 'text-amber-700 hover:text-amber-900 font-medium'
                        : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Cần rà soát ({reviewSummary.totalFlagged})
                </button>
                <button
                  type="button"
                  data-testid="results-tab-missing"
                  onClick={() => setListView('missing')}
                  className={`min-h-[38px] px-3 py-1.5 text-xs sm:text-sm font-medium rounded-lg transition whitespace-nowrap shrink-0 ${
                    listView === 'missing'
                      ? 'bg-white text-slate-900 font-semibold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Chưa chấm ({rosterProgress.missingStudents.length})
                </button>
              </div>

              {listView === 'graded' && exam.papers.length > 0 && (
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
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
                      className={`min-h-[34px] px-2.5 py-1 text-xs font-medium rounded-lg transition whitespace-nowrap ${
                        sortBy === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {listView === 'missing' && rosterProgress.missingStudents.length > 0 && (
                <button
                  type="button"
                  data-testid="copy-missing-students-btn"
                  onClick={() => void handleCopyMissingList()}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#0D5C63] bg-[#0D5C63]/8 hover:bg-[#0D5C63]/14 rounded-xl transition whitespace-nowrap"
                >
                  {copiedMissing ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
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
                      className={`min-h-[36px] px-3 py-1 text-xs font-medium rounded-lg border transition whitespace-nowrap ${
                        reviewFilter === code
                          ? 'border-[#0D5C63] bg-[#0D5C63] text-white font-semibold'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
              </div>
            )}

            {/* Quiet 1-line jump notice when graded tab has flagged papers */}
            {listView === 'graded' && reviewSummary.totalFlagged > 0 && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-50/75 text-xs text-amber-900">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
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
                  className="font-semibold text-[#0D5C63] hover:underline whitespace-nowrap shrink-0"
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
                  className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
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
                      ? 'Tìm SBD, họ tên, mã đề... (chạm dòng để sửa nhanh & phúc khảo)'
                      : listView === 'review'
                        ? 'Tìm trong danh sách bài cần rà soát...'
                        : 'Tìm học sinh chưa chấm theo SBD hoặc họ tên...'
                  }
                  className="w-full min-h-[42px] pl-10 pr-3.5 py-2 text-sm bg-slate-50 border border-slate-200/80 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                />
              </div>
            )}
          </div>

          {/* VIEW 1: GRADED PAPERS */}
          {listView === 'graded' ? (
            exam.papers.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-base font-semibold text-slate-900">Chưa có bài chấm nào</p>
                <p className="text-sm text-slate-500 max-w-sm mx-auto">
                  Quét phiếu bằng camera iPhone hoặc chấm hàng loạt để kết quả hiển thị ngay tại đây.
                </p>
                <button
                  type="button"
                  onClick={onStartScan}
                  className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition"
                >
                  <Camera className="w-4 h-4" />
                  <span>Bắt đầu quét phiếu</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredPapers.map((paper) => {
                  const audit = reviewSummary.recordsByPaperId[paper.id];
                  const missingKey = audit?.issues.some((i) => i.code === 'missing_key');
                  const isDuplicate = (audit?.duplicateGroupSize ?? 0) >= 2;
                  return (
                    <div
                      key={paper.id}
                      className="flex items-center justify-between gap-2.5 px-4 py-3.5 hover:bg-slate-50/75 transition"
                    >
                      <button
                        type="button"
                        data-testid={`paper-row-${paper.sbd}`}
                        onClick={() => setSelectedPaperId(paper.id)}
                        className="flex-1 min-w-0 text-left flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                            <span className="font-mono tabular-nums">{paper.sbd}</span>
                            {paper.studentName && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">·</span>
                                <span className="truncate font-normal text-slate-700">
                                  {paper.studentName}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums flex flex-wrap items-center gap-x-2">
                            <span className={missingKey ? 'text-amber-700 font-medium' : ''}>
                              Đề {paper.examCode}
                              {missingKey ? ' (thiếu đáp án)' : ''}
                            </span>
                            {isDuplicate && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">·</span>
                                <span className="text-rose-700 font-sans font-medium">
                                  Trùng SBD
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span>P.I {paper.breakdown.part1Score.toFixed(2)}</span>
                            {exam.config.part2Count > 0 && (
                              <span>· P.II {paper.breakdown.part2Score.toFixed(2)}</span>
                            )}
                            {exam.config.part3Count > 0 && (
                              <span>· P.III {paper.breakdown.part3Score.toFixed(2)}</span>
                            )}
                            {paper.part4Score > 0 && (
                              <span className="text-[#0D5C63] font-medium">
                                · TL +{paper.part4Score.toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-lg font-bold font-mono tabular-nums text-slate-900">
                            {paper.breakdown.totalScore.toFixed(2)}
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-400">
                            / {paper.breakdown.totalMax.toFixed(2)}đ
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setSelectedPaperId(paper.id)}
                          aria-label={`Sửa nhanh bài thi SBD ${paper.sbd}`}
                          title="Sửa nhanh & Phúc khảo từng câu"
                          className="hidden sm:flex min-h-[42px] min-w-[42px] items-center justify-center text-slate-400 hover:text-[#0D5C63] hover:bg-[#0D5C63]/8 rounded-xl transition"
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
                          className="min-h-[42px] min-w-[42px] flex items-center justify-center text-slate-400 hover:text-[#0D5C63] hover:bg-[#0D5C63]/8 rounded-xl transition"
                        >
                          {downloadingPaperId === paper.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <ImageDown className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePaper(paper.id)}
                          aria-label={`Xóa bài thi SBD ${paper.sbd}`}
                          className="min-h-[42px] min-w-[42px] flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : listView === 'review' ? (
            /* VIEW 2: NEEDS REVIEW (DUPLICATE SBD, MISSING KEY, UNLISTED, OMR WARNINGS) */
            reviewSummary.totalFlagged === 0 ? (
              <div className="p-10 text-center space-y-2">
                <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" aria-hidden="true" />
                <p className="text-base font-semibold text-slate-900">
                  Không còn bài nào cần rà soát
                </p>
                <p className="text-sm text-slate-500 max-w-md mx-auto">
                  Toàn bộ bài đã chấm không bị trùng SBD, khớp mã đề đáp án và không có cảnh báo tô mờ.
                </p>
              </div>
            ) : filteredReviewRecords.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Không tìm thấy bài phù hợp với từ khóa hoặc bộ lọc đang chọn.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredReviewRecords.map((rec) => {
                  const { paper, issues, duplicateGroupSize } = rec;
                  const scanTime = new Date(paper.scannedAt).toLocaleTimeString('vi-VN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  });
                  return (
                    <div
                      key={paper.id}
                      data-testid={`review-row-${paper.id}`}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 hover:bg-slate-50/75 transition"
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedPaperId(paper.id)}
                        className="flex-1 min-w-0 text-left space-y-1"
                      >
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                          <span className="font-mono tabular-nums">{paper.sbd}</span>
                          {paper.studentName && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="truncate font-normal text-slate-700">
                                {paper.studentName}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono tabular-nums text-xs font-medium text-slate-500">
                            Đề {paper.examCode}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono tabular-nums text-xs text-slate-400">
                            {scanTime}
                          </span>
                        </div>

                        {/* Clean unboxed semantic reasons separated by middot */}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                          {issues.map((issue, idx) => (
                            <React.Fragment key={issue.code}>
                              {idx > 0 && (
                                <span aria-hidden="true" className="text-slate-300">·</span>
                              )}
                              <span
                                className={
                                  issue.severity === 'error'
                                    ? 'font-medium text-rose-700'
                                    : 'font-medium text-amber-700'
                                }
                              >
                                {issue.label}
                              </span>
                            </React.Fragment>
                          ))}
                        </div>
                      </button>

                      <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                        <span className="font-mono tabular-nums text-base font-bold text-slate-900">
                          {paper.breakdown.totalScore.toFixed(2)}đ
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedPaperId(paper.id)}
                          className="min-h-[40px] px-3 py-1.5 text-xs font-semibold text-[#0D5C63] bg-teal-50 hover:bg-teal-100/80 rounded-xl transition whitespace-nowrap"
                        >
                          Sửa bài
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePaper(paper.id)}
                          aria-label={
                            duplicateGroupSize >= 2
                              ? `Xóa bản trùng SBD ${paper.sbd}`
                              : `Xóa bài thi SBD ${paper.sbd}`
                          }
                          className={`min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-xl transition whitespace-nowrap inline-flex items-center gap-1 ${
                            duplicateGroupSize >= 2
                              ? 'text-rose-700 bg-rose-50 hover:bg-rose-100/80'
                              : 'text-slate-500 hover:text-rose-600 hover:bg-rose-50'
                          }`}
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          {duplicateGroupSize >= 2 && <span>Xóa trùng</span>}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            /* VIEW 3: MISSING / UNGRADED STUDENTS FROM ROSTER */
            <div>
              {rosterProgress.totalStudents === 0 ? (
                <div className="p-10 text-center space-y-3">
                  <Users className="w-8 h-8 text-slate-300 mx-auto" aria-hidden="true" />
                  <p className="text-base font-semibold text-slate-900">
                    Chưa nạp danh sách lớp cho kỳ thi này
                  </p>
                  <p className="text-sm text-slate-500 max-w-md mx-auto">
                    Nạp danh sách SBD & Họ tên từ Excel hoặc dán nhanh để hệ thống tự báo học sinh nào chưa nộp bài và tự ghép tên khi quét.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenRoster}
                    className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition"
                  >
                    <Users className="w-4 h-4" />
                    <span>Nạp danh sách lớp ngay</span>
                  </button>
                </div>
              ) : rosterProgress.missingStudents.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" aria-hidden="true" />
                  <p className="text-base font-semibold text-slate-900">
                    Đã chấm đủ {rosterProgress.totalStudents}/{rosterProgress.totalStudents} học sinh
                  </p>
                  <p className="text-sm text-slate-500">
                    Không còn học sinh nào trong danh sách lớp bị thiếu bài thi.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {filteredMissing.map((student) => (
                    <div
                      key={student.sbd}
                      className="px-4 py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5 text-sm">
                          <span className="font-mono tabular-nums font-semibold text-slate-900">
                            {student.sbd}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-slate-800 truncate">{student.name}</span>
                        </div>
                      </div>
                      <span className="text-xs font-medium text-amber-700 whitespace-nowrap shrink-0">
                        Chưa có bài
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {rosterProgress.unlistedPapers.length > 0 && (
                <div className="px-4 py-3 bg-slate-50 border-t border-slate-100 text-xs text-slate-600">
                  Lưu ý: Có {rosterProgress.unlistedPapers.length} bài đã chấm mang SBD chưa nằm trong danh sách lớp (
                  {rosterProgress.unlistedPapers
                    .slice(0, 4)
                    .map((p) => p.sbd)
                    .join(', ')}
                  {rosterProgress.unlistedPapers.length > 4 ? '...' : ''}). Chạm vào bài ở tab Đã chấm để sửa SBD nếu tô nhầm.
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right: Compact Distribution + Hardest Questions */}
        <aside className="lg:col-span-4 space-y-5">
          {exam.papers.length > 0 && (
            <div className="bg-white border border-slate-200/75 rounded-2xl p-5 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Phổ điểm (thang 10)</h2>
                <p className="text-xs text-slate-500 mt-0.5">Phân bố số lượng bài theo 5 mức điểm.</p>
              </div>

              <div className="space-y-2.5">
                {stats.distribution.map((count, i) => {
                  const pct = Math.round((count / maxBucket) * 100);
                  return (
                    <div key={BUCKET_LABELS[i]} className="space-y-1">
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                        <span className="text-slate-600">{BUCKET_LABELS[i]}</span>
                        <span className="font-semibold text-slate-900">{count} bài</span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#0D5C63] transition-all duration-300"
                          style={{ width: `${count > 0 ? Math.max(8, pct) : 0}%` }}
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
              className="bg-white border border-slate-200/75 rounded-2xl p-5 space-y-3.5"
            >
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Câu hay sai nhất
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Tỷ lệ làm đúng trên {exam.papers.length} bài để ôn tập lại trên lớp.
                </p>
              </div>

              <div className="space-y-2.5">
                {hardestQuestions.map((q) => (
                  <div key={q.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800">{q.label}</span>
                      <span className="font-mono tabular-nums text-slate-600">
                        {q.correctCount}/{q.totalCount} ({q.accuracyPercent}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          q.accuracyPercent < 50 ? 'bg-rose-500' : 'bg-amber-500'
                        }`}
                        style={{ width: `${Math.max(6, q.accuracyPercent)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Graded Paper Detail & Post-Grading Re-Evaluation Sheet / Modal */}
      {selectedPaper && previewPaper && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/45 backdrop-blur-xs p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="paper-detail-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedPaperId(null);
          }}
        >
          <div className="w-full sm:max-w-2xl max-h-[92vh] flex flex-col bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden">
            {/* Sheet Top Header */}
            <div className="px-6 pt-4 pb-3 border-b border-slate-100 shrink-0">
              <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mb-3 sm:hidden" />
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs text-slate-500 font-mono">
                    Chấm lúc {new Date(selectedPaper.scannedAt).toLocaleString('vi-VN')}
                  </p>
                  <h2 id="paper-detail-title" className="mt-0.5 text-lg font-bold text-slate-900">
                    Chi tiết & Phúc khảo bài chấm
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedPaperId(null)}
                  aria-label="Đóng chi tiết bài chấm"
                  className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-xl"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <form
              id="quick-edit-paper-form"
              onSubmit={handleSaveQuickEdit}
              className="flex-1 overflow-y-auto px-6 py-5 space-y-5"
            >
              {/* Quick Metadata Fields: SBD, Name, Exam Code, Part IV Essay */}
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="quick-edit-sbd" className="block text-xs font-medium text-slate-600">
                      Số báo danh (SBD)
                    </label>
                    <input
                      id="quick-edit-sbd"
                      data-testid="quick-edit-sbd-input"
                      type="text"
                      inputMode="numeric"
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
                      className="mt-1 w-full min-h-[42px] px-3 py-1.5 text-sm font-mono bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                    />
                    {matchedDraftRosterName && matchedDraftRosterName !== draftName && (
                      <button
                        type="button"
                        onClick={() => setDraftName(matchedDraftRosterName)}
                        className="mt-1 text-xs text-[#0D5C63] hover:underline"
                      >
                        Khớp danh sách lớp: {matchedDraftRosterName} (bấm để điền)
                      </button>
                    )}
                  </div>

                  <div>
                    <label htmlFor="detail-student-name" className="block text-xs font-medium text-slate-600">
                      Họ và tên học sinh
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
                      placeholder="Nhập họ tên..."
                      className="mt-1 w-full min-h-[42px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="quick-edit-code" className="block text-xs font-medium text-slate-600">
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
                        className="w-24 min-h-[42px] px-3 py-1.5 text-sm font-mono bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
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
                              className={`min-h-[38px] px-2.5 py-1 text-xs font-mono rounded-lg border transition ${
                                draftExamCode === k.code
                                  ? 'border-[#0D5C63] bg-[#0D5C63] text-white font-semibold'
                                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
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
                    <label htmlFor="quick-edit-part4" className="block text-xs font-medium text-slate-600">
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
                      className="mt-1 w-full min-h-[42px] px-3 py-1.5 text-sm font-mono bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                    />
                  </div>
                </div>
              </div>

              {/* Live Score Preview Bar with Delta & Diff Summary */}
              <div className="space-y-2">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                  <div className="p-3 rounded-xl bg-[#0D5C63]/6 border border-[#0D5C63]/15">
                    <div className="text-xs text-slate-600">Tổng điểm</div>
                    <div
                      data-testid="quick-edit-preview-total"
                      className="mt-0.5 text-xl font-bold font-mono tabular-nums text-[#0D5C63]"
                    >
                      {previewPaper.breakdown.totalScore.toFixed(2)}
                    </div>
                    {Math.abs(scoreDelta) > 0.001 && (
                      <div
                        data-testid="quick-edit-score-delta"
                        className={`text-[11px] font-mono tabular-nums font-semibold ${
                          scoreDelta > 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {scoreDelta > 0 ? `+${scoreDelta.toFixed(2)}đ` : `${scoreDelta.toFixed(2)}đ`}
                      </div>
                    )}
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50">
                    <div className="text-xs text-slate-500">Phần I</div>
                    <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-slate-900">
                      {previewPaper.breakdown.part1Score.toFixed(2)}/{previewPaper.breakdown.part1Max.toFixed(2)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50">
                    <div className="text-xs text-slate-500">Phần II</div>
                    <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-slate-900">
                      {previewPaper.breakdown.part2Score.toFixed(2)}/{previewPaper.breakdown.part2Max.toFixed(2)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50">
                    <div className="text-xs text-slate-500">Phần III</div>
                    <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-slate-900">
                      {previewPaper.breakdown.part3Score.toFixed(2)}/{previewPaper.breakdown.part3Max.toFixed(2)}
                    </div>
                  </div>
                </div>

                {modifiedQuestionCount > 0 && (
                  <p className="text-xs text-[#0D5C63] font-medium">
                    Đang sửa nháp {modifiedQuestionCount} câu bài làm · Điểm cũ{' '}
                    <span className="font-mono tabular-nums">
                      {selectedPaper.breakdown.totalScore.toFixed(2)}đ
                    </span>{' '}
                    → mới{' '}
                    <span className="font-mono tabular-nums font-semibold">
                      {previewPaper.breakdown.totalScore.toFixed(2)}đ
                    </span>
                  </p>
                )}
              </div>

              {/* OMR Scan Warnings with 1-Tap Clear Toggle */}
              {(selectedPaper.detected.warnings?.length ?? 0) > 0 && (
                <div className="p-3.5 rounded-xl bg-amber-50/80 border border-amber-200/80 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-amber-950 inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                      <span>Cảnh báo khi quét ({selectedPaper.detected.warnings.length})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setDraftClearWarnings((v) => !v);
                        setSaveFeedback('');
                      }}
                      className={`min-h-[32px] px-2.5 py-1 rounded-lg font-semibold transition whitespace-nowrap ${
                        draftClearWarnings
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white border border-amber-300 text-amber-900 hover:bg-amber-100/60'
                      }`}
                    >
                      {draftClearWarnings ? 'Sẽ xóa cảnh báo khi lưu' : 'Đánh dấu đã kiểm tra'}
                    </button>
                  </div>
                  {!draftClearWarnings && (
                    <ul className="list-disc pl-4 space-y-0.5 text-amber-900/90">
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
                <p role="status" className="text-xs font-medium text-emerald-700">
                  {saveFeedback}
                </p>
              )}

              {selectedPaper.thumbnailDataUrl && (
                <div className="rounded-xl overflow-hidden border border-slate-200/80">
                  <img
                    src={selectedPaper.thumbnailDataUrl}
                    alt={`Ảnh phiếu đã chấm của SBD ${selectedPaper.sbd}`}
                    referrerPolicy="no-referrer"
                    className="w-full h-auto block"
                  />
                </div>
              )}

              {/* Interactive Per-Question Override Section (Part I, II, III) */}
              <div className="space-y-5 text-xs pt-3 border-t border-slate-100">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Sửa trực tiếp từng câu bài làm (Phúc khảo)
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Chạm vào câu bị tô mờ hoặc máy đọc nhầm để đổi đáp án và tự chấm lại ngay.
                    </p>
                  </div>
                </div>

                {/* PART I: Tap question -> Inline safe 5-button chooser */}
                {previewPaper.breakdown.part1Items.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-slate-700">
                        Phần I ({previewPaper.breakdown.part1CorrectCount}/{previewPaper.breakdown.part1Items.length} đúng)
                      </h4>
                      <span className="text-[11px] text-slate-400">Chạm ô câu để chọn A/B/C/D</span>
                    </div>

                    {activeP1Question !== null && (() => {
                      const activeItem = previewPaper.breakdown.part1Items.find(
                        (it) => it.question === activeP1Question
                      );
                      if (!activeItem) return null;
                      return (
                        <div
                          data-testid="part1-inline-chooser"
                          className="p-3.5 rounded-xl bg-slate-50 border border-[#0D5C63]/30 space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-900 font-mono tabular-nums">
                              Câu {activeItem.question} · Đáp án chuẩn:{' '}
                              <span className="text-[#0D5C63]">{activeItem.correct ?? 'Chưa có'}</span>
                            </span>
                            <div className="flex items-center gap-2">
                              {activeItem.question < previewPaper.breakdown.part1Items.length && (
                                <button
                                  type="button"
                                  onClick={() => setActiveP1Question(activeItem.question + 1)}
                                  className="text-xs font-semibold text-[#0D5C63] hover:underline"
                                >
                                  Câu tiếp →
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setActiveP1Question(null)}
                                className="text-xs text-slate-500 hover:text-slate-800"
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
                                  className={`min-h-[44px] rounded-xl font-mono text-sm font-bold border transition ${
                                    isPicked
                                      ? 'border-[#0D5C63] bg-[#0D5C63] text-white'
                                      : 'border-slate-200 bg-white text-slate-800 hover:border-[#0D5C63]'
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
                              className={`min-h-[44px] rounded-xl text-xs font-semibold border transition ${
                                activeItem.selected === null
                                  ? 'border-slate-700 bg-slate-800 text-white'
                                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'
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
                            className={`min-h-[44px] px-2.5 py-2 rounded-xl border flex items-center justify-between transition text-left ${
                              isSelected
                                ? 'ring-2 ring-[#0D5C63] border-[#0D5C63] bg-white text-slate-900'
                                : it.isCorrect
                                  ? 'bg-emerald-50/70 border-emerald-200/80 text-emerald-950 hover:border-emerald-400'
                                  : 'bg-rose-50/70 border-rose-200/80 text-rose-950 hover:border-rose-400'
                            }`}
                          >
                            <span className="truncate">
                              {it.question}. <strong>{it.selected ?? '—'}</strong>
                              {isModified ? '*' : ''}
                            </span>
                            {it.isCorrect ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" aria-hidden="true" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* PART II: Tap a/b/c/d directly to cycle Đ / S / — */}
                {previewPaper.breakdown.part2Items.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-slate-700">Phần II (Đúng / Sai)</h4>
                      <span className="text-[11px] text-slate-400">Chạm từng ý để đổi Đ / S / Trống</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono tabular-nums">
                      {previewPaper.breakdown.part2Items.map((it) => (
                        <div
                          key={it.question}
                          className="p-3 rounded-xl border border-slate-200/80 bg-white space-y-2"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-900">Câu {it.question}</span>
                            <span className="font-semibold text-[#0D5C63]">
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
                                  className={`min-h-[42px] rounded-lg border text-xs font-semibold transition ${
                                    subRes.isCorrect
                                      ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900 hover:border-emerald-400'
                                      : 'bg-rose-50/70 border-rose-200 text-rose-900 hover:border-rose-400'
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

                {/* PART III: Inline decimal quick-input */}
                {previewPaper.breakdown.part3Items.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-slate-700">Phần III (Trả lời ngắn)</h4>
                      <span className="text-[11px] text-slate-400">Sửa trực tiếp số học sinh tô</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono tabular-nums">
                      {previewPaper.breakdown.part3Items.map((it) => (
                        <div
                          key={it.question}
                          className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                            it.isCorrect
                              ? 'bg-emerald-50/60 border-emerald-200/80'
                              : 'bg-rose-50/50 border-rose-200/80'
                          }`}
                        >
                          <label
                            htmlFor={`p3-input-${it.question}`}
                            className="font-semibold text-slate-800 whitespace-nowrap"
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
                            className="w-24 min-h-[38px] px-2.5 py-1 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#0D5C63]"
                          />
                          <span className="text-[11px] text-slate-600 whitespace-nowrap">
                            {it.isCorrect ? (
                              <span className="text-emerald-700 font-semibold">+{it.points}đ</span>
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

            {/* Sticky Thumb-Zone Footer Action Bar */}
            <div className="px-6 py-3.5 border-t border-slate-100 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleDownloadSingleSlip(selectedPaper)}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition whitespace-nowrap"
              >
                <ImageDown className="w-4 h-4" aria-hidden="true" />
                <span>Tải ảnh (.png)</span>
              </button>

              <div className="flex items-center gap-2 ml-auto">
                {hasQuickEditChanges && (
                  <button
                    type="button"
                    data-testid="quick-edit-reset-btn"
                    onClick={() => resetDraftFromPaper(selectedPaper)}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Khôi phục</span>
                  </button>
                )}

                <button
                  type="submit"
                  form="quick-edit-paper-form"
                  data-testid="quick-edit-save-btn"
                  disabled={!hasQuickEditChanges}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] disabled:opacity-45 rounded-xl transition whitespace-nowrap"
                >
                  <Check className="w-4 h-4" aria-hidden="true" />
                  <span>Lưu thay đổi</span>
                </button>
              </div>
            </div>
          </div>
        </div>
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
                <td>
                  <strong>{p.breakdown.totalScore.toFixed(2)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
