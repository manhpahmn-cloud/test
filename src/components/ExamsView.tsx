import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BarChart3,
  Camera,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Layers,
  Plus,
  Settings,
  SlidersHorizontal,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  AnswerKey,
  AppTab,
  Exam,
  ExamConfig,
  SavedClassRoster,
  SheetTemplate,
} from '../types/exam';
import { SUBJECT_PRESETS, createEmptyAnswerKey } from '../data/presets';
import { computeExamStats, roundScore } from '../omr/scoring';
import { computeRosterProgress, mergeSavedClassRosters } from '../utils/rosterUtils';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { ModalSheet } from './ui/ModalSheet';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ForestMascot, type MascotMood } from './ui/ForestMascot';
import { NumberTicker } from './ui/NumberTicker';
import { StatusBadge } from './ui/StatusBadge';

interface ExamsViewProps {
  exams: Exam[];
  activeExam: Exam | null;
  templates?: SheetTemplate[];
  savedClassRosters?: SavedClassRoster[];
  onSelectExam: (id: string) => void;
  onCreateExam: (payload: {
    name: string;
    subject: string;
    date: string;
    presetId: string;
    templateId?: string;
    config: ExamConfig;
    initialKey: AnswerKey;
    roster?: Record<string, string>;
    classRosterIds?: string[];
  }) => void;
  onDeleteExam: (id: string) => void;
  onUpdateConfig: (examId: string, config: ExamConfig) => void;
  onUpdateTemplate?: (examId: string, templateId: string) => void;
  onNavigate: (tab: AppTab) => void;
  onOpenBatch: () => void;
  onOpenRoster: () => void;
  onOpenSettings: () => void;
}

export const ExamsView: React.FC<ExamsViewProps> = ({
  exams,
  activeExam,
  templates = [],
  savedClassRosters = [],
  onSelectExam,
  onCreateExam,
  onDeleteExam,
  onUpdateConfig,
  onUpdateTemplate,
  onNavigate,
  onOpenBatch,
  onOpenRoster,
  onOpenSettings,
}) => {
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showCreateAdvanced, setShowCreateAdvanced] = useState(false);
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [pendingDeleteExam, setPendingDeleteExam] = useState<Exam | null>(null);
  const [cardRipple, setCardRipple] = useState<{
    examId: string;
    x: number;
    y: number;
    key: number;
  } | null>(null);
  const [scanHovered, setScanHovered] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  const prevPaperSnapshotRef = useRef<{ examId: string; count: number } | null>(null);

  useEffect(() => {
    if (!activeExam) return;
    const prev = prevPaperSnapshotRef.current;
    const currCount = activeExam.papers.length;
    if (prev && prev.examId === activeExam.id && currCount > prev.count) {
      setCelebrating(true);
      const timer = window.setTimeout(() => setCelebrating(false), 2200);
      prevPaperSnapshotRef.current = { examId: activeExam.id, count: currCount };
      return () => window.clearTimeout(timer);
    }
    prevPaperSnapshotRef.current = { examId: activeExam.id, count: currCount };
  }, [activeExam?.id, activeExam?.papers.length]);

  const [name, setName] = useState('');
  const [subject, setSubject] = useState('Toán học');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [presetId, setPresetId] = useState(SUBJECT_PRESETS[0].id);
  const [createTemplateId, setCreateTemplateId] = useState('auto');
  const [configDraft, setConfigDraft] = useState<ExamConfig>(SUBJECT_PRESETS[0].config);
  const [firstKeyCode, setFirstKeyCode] = useState('0101');
  const [selectedClassIds, setSelectedClassIds] = useState<string[]>([]);
  const [formError, setFormError] = useState('');

  const [editConfig, setEditConfig] = useState<ExamConfig>(
    activeExam?.config ?? SUBJECT_PRESETS[0].config
  );
  const [editTemplateId, setEditTemplateId] = useState<string>(activeExam?.templateId ?? 'auto');

  const openCreateModal = () => {
    setName('');
    setSubject('Toán học');
    setDate(new Date().toISOString().slice(0, 10));
    setPresetId(SUBJECT_PRESETS[0].id);
    setCreateTemplateId('auto');
    setConfigDraft({ ...SUBJECT_PRESETS[0].config });
    setFirstKeyCode('0101');
    setSelectedClassIds([]);
    setShowCreateAdvanced(false);
    setFormError('');
    setShowCreateModal(true);
  };

  const handlePresetSelect = (id: string) => {
    setPresetId(id);
    const found = SUBJECT_PRESETS.find((p) => p.id === id);
    if (found) {
      setConfigDraft({ ...found.config });
      if (id === 'toan-2025') setSubject('Toán học');
      else if (id === 'anh-2025') setSubject('Tiếng Anh');
      else if (id === 'khtn-2025') setSubject('Vật lý');
      else if (id === 'khxh-2025') setSubject('Lịch sử');
    }
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Vui lòng nhập tên kỳ thi hoặc bài kiểm tra.');
      return;
    }
    const cleanCode = firstKeyCode.replace(/\D/g, '').slice(0, 4).padStart(4, '0');
    const totalActive = configDraft.part1Count + configDraft.part2Count + configDraft.part3Count;
    if (totalActive === 0) {
      setFormError('Cần ít nhất 1 câu hỏi trắc nghiệm ở Phần I, II hoặc III.');
      return;
    }
    const selectedClasses = savedClassRosters.filter((c) => selectedClassIds.includes(c.id));
    const mergedRoster =
      selectedClasses.length > 0 ? mergeSavedClassRosters(selectedClasses) : undefined;
    onCreateExam({
      name: name.trim(),
      subject: subject.trim() || 'Trắc nghiệm',
      date,
      presetId,
      templateId: createTemplateId,
      config: configDraft,
      initialKey: createEmptyAnswerKey(cleanCode, configDraft),
      roster: mergedRoster && Object.keys(mergedRoster).length > 0 ? mergedRoster : undefined,
      classRosterIds: selectedClassIds.length > 0 ? selectedClassIds : undefined,
    });
    setShowCreateModal(false);
  };

  const toggleCreateClassId = (classId: string) => {
    setSelectedClassIds((prev) =>
      prev.includes(classId) ? prev.filter((id) => id !== classId) : [...prev, classId]
    );
  };

  const selectedCreateRosterCount = useMemo(() => {
    if (selectedClassIds.length === 0) return 0;
    const chosen = savedClassRosters.filter((c) => selectedClassIds.includes(c.id));
    return Object.keys(mergeSavedClassRosters(chosen)).length;
  }, [savedClassRosters, selectedClassIds]);

  const openConfigModal = () => {
    if (!activeExam) return;
    setEditConfig({ ...activeExam.config });
    setEditTemplateId(activeExam.templateId || 'auto');
    setShowConfigModal(true);
  };

  const computeTotalMax = (cfg: ExamConfig) =>
    roundScore(
      cfg.part1Count * cfg.part1PointsPerQ +
        cfg.part2Count * cfg.part2MaxPointsPerQ +
        cfg.part3Count * cfg.part3PointsPerQ +
        (cfg.includePart4Essay ? cfg.part4MaxPoints : 0)
    );

  const activeStats = useMemo(
    () => (activeExam ? computeExamStats(activeExam.papers) : null),
    [activeExam]
  );

  const rosterProgress = useMemo(
    () => (activeExam ? computeRosterProgress(activeExam.roster, activeExam.papers) : null),
    [activeExam]
  );

  const completionPct =
    rosterProgress && rosterProgress.totalStudents > 0
      ? Math.round((rosterProgress.gradedFromRosterCount / rosterProgress.totalStudents) * 100)
      : 0;

  return (
    <div className="space-y-6">
      {/* Warm Twilight Hero Card + Key Stats Strip (Fade-up on exam change) */}
      <AnimatePresence mode="wait">
        {activeExam && activeStats && (
          <motion.div
            key={activeExam.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
            className="space-y-3.5"
          >
            <div className="bg-twilight-canvas border border-border-mint/50 rounded-card p-5 sm:p-7 shadow-soft text-[#F2EFE9] space-y-5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
                <div className="space-y-2 max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2.5 text-xs">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-[#E2B15B]/18 text-[#F0C878] border border-[#E2B15B]/45 text-[11px] font-medium whitespace-nowrap">
                      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[#E2B15B]" />
                      <span>Kỳ thi đang chấm</span>
                    </span>
                    <span className="font-semibold text-[#F2EFE9]/90">{activeExam.subject}</span>
                    <span className="font-mono tabular-nums text-[#C6C1B5]">{activeExam.date}</span>
                  </div>

                  <h1
                    className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#F2EFE9] leading-tight"
                    style={{ textWrap: 'balance' }}
                  >
                    {activeExam.name}
                  </h1>

                  <p className="text-xs sm:text-sm text-[#C6C1B5] font-mono tabular-nums">
                    {activeExam.answerKeys.length} mã đề — P.I {activeExam.config.part1Count}, P.II{' '}
                    {activeExam.config.part2Count}, P.III {activeExam.config.part3Count}
                    {activeExam.config.includePart4Essay
                      ? `, Tự luận ${activeExam.config.part4MaxPoints}đ`
                      : ''}{' '}
                    (Thang {computeTotalMax(activeExam.config).toFixed(2)}đ)
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
                  <Button
                    type="button"
                    variant="lime"
                    size="lg"
                    laserScan
                    onMouseEnter={() => setScanHovered(true)}
                    onMouseLeave={() => setScanHovered(false)}
                    onFocus={() => setScanHovered(true)}
                    onBlur={() => setScanHovered(false)}
                    onClick={() => onNavigate('scan')}
                    icon={<Camera className="w-4 h-4" aria-hidden="true" />}
                  >
                    Quét phiếu ngay
                  </Button>
                  <Button
                    type="button"
                    variant="surface"
                    size="lg"
                    data-testid="hero-open-batch-btn"
                    onClick={onOpenBatch}
                    icon={<Layers className="w-4 h-4 text-brand-text" aria-hidden="true" />}
                  >
                    Chấm hàng loạt
                  </Button>
                </div>
              </div>

              {/* Quiet contextual quick actions */}
              <div className="pt-4 border-t border-[#F2EFE9]/15 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    data-testid="exams-open-roster-btn"
                    onClick={onOpenRoster}
                    className="focus-ring btn-spring inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#F2EFE9]/10 hover:bg-[#F2EFE9]/18 border border-[#F2EFE9]/20 text-xs font-semibold text-[#F2EFE9] whitespace-nowrap cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5 shrink-0 text-[#88E55E]" aria-hidden="true" />
                    <span>
                      {rosterProgress && rosterProgress.totalStudents > 0
                        ? `Danh sách lớp (${rosterProgress.totalStudents})`
                        : 'Nạp danh sách lớp'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={openConfigModal}
                    className="focus-ring btn-spring inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#F2EFE9]/8 hover:bg-[#F2EFE9]/16 border border-[#F2EFE9]/15 text-xs font-medium text-[#C6C1B5] hover:text-[#F2EFE9] whitespace-nowrap cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Cấu trúc điểm</span>
                  </button>

                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="focus-ring btn-spring inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#F2EFE9]/8 hover:bg-[#F2EFE9]/16 border border-[#F2EFE9]/15 text-xs font-medium text-[#C6C1B5] hover:text-[#F2EFE9] whitespace-nowrap cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Đồng bộ & Mẫu phiếu</span>
                  </button>
                </div>

                {templates.length > 0 && onUpdateTemplate && (
                  <div className="inline-flex items-center gap-2">
                    <label htmlFor="active-exam-template-select" className="text-xs font-medium text-[#C6C1B5] whitespace-nowrap">
                      Mẫu phiếu:
                    </label>
                    <select
                      id="active-exam-template-select"
                      data-testid="active-exam-template-select"
                      value={activeExam.templateId || 'auto'}
                      onChange={(e) => onUpdateTemplate(activeExam.id, e.target.value)}
                      className="focus-ring min-h-[38px] max-w-[200px] px-3 py-1 text-base sm:text-xs font-semibold text-ink bg-surface border border-border-subtle rounded-lg cursor-pointer"
                    >
                      <option value="auto">Tự nhận diện ({templates.length})</option>
                      {templates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>

            {/* Key Stats Banner with Number Ticker + Interactive Perched Monochrome Companion */}
            <div className="relative pt-2">
              <div className="absolute -top-[34px] right-4 sm:right-6 z-20">
                <ForestMascot
                  interactive
                  mood={
                    (celebrating
                      ? 'celebrating'
                      : scanHovered
                        ? 'scanning'
                        : activeStats.count === 0
                          ? 'sleeping'
                          : 'idle') as MascotMood
                  }
                  size="md"
                />
              </div>
              <Card tone="surface" padding="md" radius="sm" spotlight="ochre" className="border-border-ochre/60 space-y-3">
              <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
                    <span className="w-2 h-2 rounded-full bg-ochre shrink-0" aria-hidden="true" />
                    <span>
                      {rosterProgress && rosterProgress.totalStudents > 0
                        ? `Tiến độ lớp (${completionPct}%)`
                        : 'Thống kê kỳ thi đang chấm'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono tabular-nums">
                    <span className="text-xl sm:text-2xl font-extrabold text-ink tracking-tight">
                      {rosterProgress && rosterProgress.totalStudents > 0 ? (
                        <>
                          <NumberTicker
                            value={rosterProgress.gradedFromRosterCount}
                            durationMs={600}
                            triggerKey={activeExam.id}
                          />
                          /{rosterProgress.totalStudents} HS
                        </>
                      ) : (
                        <NumberTicker
                          value={activeStats.count}
                          durationMs={600}
                          suffix=" bài đã chấm"
                          triggerKey={activeExam.id}
                        />
                      )}
                    </span>
                    {activeStats.count > 0 ? (
                      <span className="px-2.5 py-0.5 rounded-lg bg-ochre-soft text-ochre border border-border-ochre text-sm sm:text-base font-bold">
                        <NumberTicker
                          value={activeStats.average}
                          decimals={2}
                          durationMs={600}
                          prefix="TB "
                          suffix="đ"
                          triggerKey={activeExam.id}
                        />
                      </span>
                    ) : (
                      <span className="text-xs sm:text-sm text-ink-muted font-sans">
                        {activeExam.answerKeys.length} mã đề sẵn sàng
                      </span>
                    )}
                    {rosterProgress && rosterProgress.totalStudents > 0 && (
                      <span className="text-xs text-ink-muted font-sans">
                        {rosterProgress.missingStudents.length > 0
                          ? `Còn ${rosterProgress.missingStudents.length} em`
                          : 'Đủ sĩ số'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {activeStats.count > 0 ? (
                    <Button
                      type="button"
                      variant="ochre"
                      size="sm"
                      onClick={() => onNavigate('results')}
                      icon={<BarChart3 className="w-3.5 h-3.5" aria-hidden="true" />}
                    >
                      Xem bảng điểm
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ochre"
                      size="sm"
                      onClick={() => onNavigate('keys')}
                      icon={<KeyRound className="w-3.5 h-3.5" aria-hidden="true" />}
                    >
                      Nhập đáp án
                    </Button>
                  )}
                </div>
              </div>

              {rosterProgress && rosterProgress.totalStudents > 0 && (
                <div className="relative z-10 h-1.5 w-full rounded-full bg-subtle overflow-hidden">
                  <motion.div
                    className="h-full rounded-full bg-lime"
                    initial={{ width: 0 }}
                    animate={{ width: `${Math.min(100, completionPct)}%` }}
                    transition={{ duration: 0.45, ease: 'easeOut' }}
                  />
                </div>
              )}
              </Card>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Exam List Section */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg sm:text-xl font-semibold text-ink tracking-tight">
              Danh sách kỳ thi ({exams.length})
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Chọn kỳ thi để chấm hoặc tạo mới.
            </p>
          </div>

          <Button
            type="button"
            variant="forest"
            size="sm"
            onClick={openCreateModal}
            icon={<Plus className="w-4 h-4" aria-hidden="true" />}
          >
            Tạo kỳ thi
          </Button>
        </div>

        {exams.length === 0 ? (
          <EmptyState
            surface="mint"
            icon={<Plus className="w-6 h-6" aria-hidden="true" />}
            title="Chưa có kỳ thi nào"
            description="Tạo kỳ thi đầu tiên để nhập đáp án và quét phiếu ngay."
            actionLabel="Tạo kỳ thi đầu tiên"
            actionIcon={<Plus className="w-4 h-4" aria-hidden="true" />}
            onAction={openCreateModal}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {exams.map((exam) => {
              const isSelected = exam.id === activeExam?.id;
              const stats = computeExamStats(exam.papers);
              const rProg = computeRosterProgress(exam.roster, exam.papers);

              return (
                <Card
                  key={exam.id}
                  tone={isSelected ? 'ochre' : 'surface'}
                  padding="md"
                  radius="card"
                  interactive
                  spotlight={isSelected ? 'ochre' : 'lime'}
                  className="overflow-hidden flex flex-col justify-between gap-4"
                >
                  {cardRipple?.examId === exam.id && (
                    <span
                      key={cardRipple.key}
                      aria-hidden="true"
                      className="card-ripple-wave"
                      style={{ left: cardRipple.x, top: cardRipple.y }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      const cardEl = e.currentTarget.parentElement;
                      if (cardEl) {
                        const rect = cardEl.getBoundingClientRect();
                        setCardRipple({
                          examId: exam.id,
                          x: e.clientX - rect.left,
                          y: e.clientY - rect.top,
                          key: Date.now(),
                        });
                      }
                      onSelectExam(exam.id);
                    }}
                    className="focus-ring relative z-10 rounded-card-sm flex-1 min-w-0 text-left space-y-2 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 text-xs text-ink-muted min-w-0">
                        <span className="font-semibold text-ink-secondary truncate">{exam.subject}</span>
                        <span className="font-mono tabular-nums shrink-0">{exam.date}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {stats.count === 0 && (
                          <ForestMascot mood="sleeping" size="sm" className="-my-2" />
                        )}
                        <AnimatePresence>
                          {isSelected && (
                            <motion.span
                              key={`selected-${exam.id}`}
                              initial={{ scale: 0.72, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={{ scale: 0.8, opacity: 0 }}
                              transition={{ type: 'spring', stiffness: 520, damping: 24 }}
                              className="inline-flex shrink-0"
                            >
                              <StatusBadge tone="ochre" size="sm">
                                Đang chọn
                              </StatusBadge>
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </div>
                    </div>

                    <h3 className="font-display text-base sm:text-lg font-semibold text-ink tracking-tight line-clamp-2">
                      {exam.name}
                    </h3>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs font-mono tabular-nums text-ink-secondary">
                      <span className="px-2.5 py-0.5 rounded-lg bg-surface/85 border border-border-subtle">
                        {exam.answerKeys.length} mã đề
                      </span>
                      <span className="px-2.5 py-0.5 rounded-lg bg-surface/85 border border-border-subtle">
                        {rProg.totalStudents > 0
                          ? `${rProg.gradedFromRosterCount}/${rProg.totalStudents} HS`
                          : `${stats.count} bài`}
                      </span>
                      {stats.count > 0 && (
                        <span className="px-2.5 py-0.5 rounded-lg bg-ochre-soft font-bold text-ochre border border-border-ochre">
                          TB {stats.average.toFixed(2)}đ
                        </span>
                      )}
                    </div>
                  </button>

                  <div className="relative z-10 flex items-center justify-between gap-2 pt-3 border-t border-border-subtle/70">
                    <span className="text-xs text-ink-muted font-mono tabular-nums">
                      Thang {computeTotalMax(exam.config).toFixed(2)}đ
                    </span>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {exams.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setPendingDeleteExam(exam)}
                          aria-label={`Xóa kỳ thi ${exam.name}`}
                          className="focus-ring w-10 h-10 flex items-center justify-center text-ink-muted hover:text-danger hover:bg-danger-soft rounded-lg transition cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                      <Button
                        type="button"
                        variant="forest"
                        size="sm"
                        onClick={() => {
                          onSelectExam(exam.id);
                          onNavigate('scan');
                        }}
                        icon={<Camera className="w-3.5 h-3.5" aria-hidden="true" />}
                      >
                        Quét phiếu
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* Streamlined 1-Step Create New Exam Modal */}
      <ModalSheet
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        size="md"
        title="Tạo kỳ thi mới"
        closeLabel="Đóng biểu mẫu tạo kỳ thi"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <div>
            <label htmlFor="exam-name-input" className="block text-sm font-medium text-ink-secondary">
              Tên kỳ thi / Bài kiểm tra
            </label>
            <input
              id="exam-name-input"
              type="text"
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setFormError('');
              }}
              placeholder="Ví dụ: Kiểm tra giữa kỳ II — Toán 12A1"
              className="focus-ring mt-1.5 w-full min-h-[46px] px-3.5 py-2 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
            />
          </div>

          <div>
            <span className="block text-sm font-medium text-ink-secondary mb-2">
              Chọn nhanh cấu trúc môn
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {SUBJECT_PRESETS.map((preset) => {
                const active = presetId === preset.id;
                return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handlePresetSelect(preset.id)}
                      className={`focus-ring text-left p-3.5 rounded-card-sm border transition cursor-pointer ${
                        active
                          ? 'border-border-mint bg-mint text-ink'
                          : 'border-border-subtle hover:border-border-strong text-ink-secondary bg-surface'
                      }`}
                    >
                      <div className="text-sm font-bold">{preset.label}</div>
                      <div className="text-xs text-ink-muted mt-0.5 line-clamp-1">
                        {preset.description}
                      </div>
                    </button>
                );
              })}
            </div>
          </div>

          {savedClassRosters.length > 0 && (
            <div className="space-y-2" data-testid="create-exam-class-picker">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink-secondary">
                  Gán lớp từ Kho Danh sách (tùy chọn)
                </span>
                {selectedClassIds.length > 0 && (
                  <span className="text-xs font-mono tabular-nums text-ochre font-semibold">
                    Đã chọn {selectedClassIds.length} lớp ({selectedCreateRosterCount} HS)
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {savedClassRosters.map((cls) => {
                  const selected = selectedClassIds.includes(cls.id);
                  const count = Object.keys(cls.students).length;
                  return (
                    <button
                      key={cls.id}
                      type="button"
                      onClick={() => toggleCreateClassId(cls.id)}
                      aria-pressed={selected}
                      className={`focus-ring min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-semibold transition inline-flex items-center gap-1.5 cursor-pointer ${
                        selected
                          ? 'border-border-ochre bg-ochre-soft text-ochre'
                          : 'border-border-subtle bg-subtle text-ink-secondary hover:bg-mint/70 hover:text-ink'
                      }`}
                    >
                      <Users className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{cls.name}</span>
                      <span className="font-mono tabular-nums opacity-75">({count})</span>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-ink-muted">
                Chọn nhiều lớp thi chung 1 đề để tự ghép họ tên và bật bảng so sánh phổ điểm giữa các lớp.
              </p>
            </div>
          )}

          {/* Collapsible advanced configuration */}
          <div className="border-t border-border-subtle pt-3">
            <button
              type="button"
              onClick={() => setShowCreateAdvanced((v) => !v)}
              className="focus-ring w-full min-h-[40px] flex items-center justify-between text-xs font-semibold text-ink-secondary hover:text-ink rounded-lg px-1"
            >
              <span>
                Tùy chỉnh số câu, thang điểm ({computeTotalMax(configDraft).toFixed(2)}đ) & mã đề đầu
              </span>
              {showCreateAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            {showCreateAdvanced && (
              <div className="mt-3 space-y-3 pt-2">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="exam-subject-input" className="block text-xs font-medium text-ink-secondary">
                      Môn thi
                    </label>
                    <input
                      id="exam-subject-input"
                      type="text"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      className="focus-ring mt-1 w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                    />
                  </div>
                  <div>
                    <label htmlFor="exam-date-input" className="block text-xs font-medium text-ink-secondary">
                      Ngày thi
                    </label>
                    <input
                      id="exam-date-input"
                      type="date"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className="focus-ring mt-1 w-full min-h-[42px] px-3 py-1.5 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <label className="block">
                    <span className="text-ink-secondary">P.I: Số câu (0–120)</span>
                    <input
                      type="number"
                      min={0}
                      max={120}
                      value={configDraft.part1Count}
                      onChange={(e) =>
                        setConfigDraft({
                          ...configDraft,
                          part1Count: Math.max(0, Math.min(120, Number(e.target.value) || 0)),
                        })
                      }
                      className="focus-ring mt-1 w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
                    />
                  </label>
                  <label className="block">
                    <span className="text-ink-secondary">P.I: Điểm / câu</span>
                    <input
                      type="number"
                      step="0.05"
                      min={0}
                      max={5}
                      value={configDraft.part1PointsPerQ}
                      onChange={(e) =>
                        setConfigDraft({
                          ...configDraft,
                          part1PointsPerQ: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="focus-ring mt-1 w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
                    />
                  </label>
                  <label className="block">
                    <span className="text-ink-secondary">P.II Đ/S: Số câu (0–8)</span>
                    <input
                      type="number"
                      min={0}
                      max={8}
                      value={configDraft.part2Count}
                      onChange={(e) =>
                        setConfigDraft({
                          ...configDraft,
                          part2Count: Math.max(0, Math.min(8, Number(e.target.value) || 0)),
                        })
                      }
                      className="focus-ring mt-1 w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
                    />
                  </label>
                  <label className="block">
                    <span className="text-ink-secondary">P.II: Điểm tối đa / câu</span>
                    <input
                      type="number"
                      step="0.25"
                      min={0}
                      max={5}
                      value={configDraft.part2MaxPointsPerQ}
                      onChange={(e) =>
                        setConfigDraft({
                          ...configDraft,
                          part2MaxPointsPerQ: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="focus-ring mt-1 w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
                    />
                  </label>
                  <label className="block">
                    <span className="text-ink-secondary">P.III TLN: Số câu (0–6)</span>
                    <input
                      type="number"
                      min={0}
                      max={6}
                      value={configDraft.part3Count}
                      onChange={(e) =>
                        setConfigDraft({
                          ...configDraft,
                          part3Count: Math.max(0, Math.min(6, Number(e.target.value) || 0)),
                        })
                      }
                      className="focus-ring mt-1 w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
                    />
                  </label>
                  <label className="block">
                    <span className="text-ink-secondary">P.III: Điểm / câu</span>
                    <input
                      type="number"
                      step="0.05"
                      min={0}
                      max={5}
                      value={configDraft.part3PointsPerQ}
                      onChange={(e) =>
                        setConfigDraft({
                          ...configDraft,
                          part3PointsPerQ: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="focus-ring mt-1 w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <label className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={configDraft.includePart4Essay}
                      onChange={(e) =>
                        setConfigDraft({
                          ...configDraft,
                          includePart4Essay: e.target.checked,
                          part4MaxPoints: e.target.checked ? configDraft.part4MaxPoints || 2 : 0,
                        })
                      }
                      className="w-4 h-4 accent-brand"
                    />
                    <span>Có Phần IV Tự luận</span>
                  </label>
                  {configDraft.includePart4Essay && (
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      max={10}
                      value={configDraft.part4MaxPoints}
                      onChange={(e) =>
                        setConfigDraft({
                          ...configDraft,
                          part4MaxPoints: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      aria-label="Điểm tối đa Phần IV tự luận"
                      className="focus-ring w-24 min-h-[38px] px-2.5 py-1 text-base sm:text-xs font-mono bg-subtle text-ink border border-border-subtle rounded-lg"
                    />
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="first-code-input" className="block text-xs font-medium text-ink-secondary">
                      Mã đề đầu tiên (4 chữ số)
                    </label>
                    <input
                      id="first-code-input"
                      type="text"
                      inputMode="numeric"
                      maxLength={4}
                      value={firstKeyCode}
                      onChange={(e) => setFirstKeyCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      className="focus-ring mt-1 w-full sm:w-32 min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
                    />
                  </div>
                  {templates.length > 0 && (
                    <div>
                      <label htmlFor="create-template-select" className="block text-xs font-medium text-ink-secondary">
                        Mẫu phiếu mặc định
                      </label>
                      <select
                        id="create-template-select"
                        value={createTemplateId}
                        onChange={(e) => setCreateTemplateId(e.target.value)}
                        className="focus-ring mt-1 w-full min-h-[40px] px-3 py-1.5 text-base sm:text-xs font-medium bg-subtle text-ink border border-border-subtle rounded-xl"
                      >
                        <option value="auto">Tự nhận diện mẫu</option>
                        {templates.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {formError && (
            <p role="alert" className="text-xs font-medium text-danger">
              {formError}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <Button type="button" variant="ghost" size="md" onClick={() => setShowCreateModal(false)}>
              Hủy
            </Button>
            <Button type="submit" variant="lime" size="md">
              Tạo kỳ thi
            </Button>
          </div>
        </form>
      </ModalSheet>

      {/* Active Exam Score Config Modal */}
      {activeExam && (
        <ModalSheet
          open={showConfigModal}
          onClose={() => setShowConfigModal(false)}
          size="sm"
          title="Cấu trúc điểm"
          subtitle={activeExam.name}
          closeLabel="Đóng cấu trúc điểm"
          bodyClassName="space-y-5"
        >
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="block">
              <span className="text-ink-secondary">Phần I: Số câu (0–120)</span>
              <input
                type="number"
                min={0}
                max={120}
                value={editConfig.part1Count}
                onChange={(e) =>
                  setEditConfig({
                    ...editConfig,
                    part1Count: Math.max(0, Math.min(120, Number(e.target.value) || 0)),
                  })
                }
                className="focus-ring mt-1 w-full min-h-[42px] px-3 py-2 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
              />
            </label>
            <label className="block">
              <span className="text-ink-secondary">Phần I: Điểm / câu</span>
              <input
                type="number"
                step="0.05"
                min={0}
                max={5}
                value={editConfig.part1PointsPerQ}
                onChange={(e) =>
                  setEditConfig({
                    ...editConfig,
                    part1PointsPerQ: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="focus-ring mt-1 w-full min-h-[42px] px-3 py-2 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
              />
            </label>
            <label className="block">
              <span className="text-ink-secondary">Phần II (Đ/S): Số câu</span>
              <input
                type="number"
                min={0}
                max={8}
                value={editConfig.part2Count}
                onChange={(e) =>
                  setEditConfig({
                    ...editConfig,
                    part2Count: Math.max(0, Math.min(8, Number(e.target.value) || 0)),
                  })
                }
                className="focus-ring mt-1 w-full min-h-[42px] px-3 py-2 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
              />
            </label>
            <label className="block">
              <span className="text-ink-secondary">Phần II: Điểm tối đa / câu</span>
              <input
                type="number"
                step="0.25"
                min={0}
                max={5}
                value={editConfig.part2MaxPointsPerQ}
                onChange={(e) =>
                  setEditConfig({
                    ...editConfig,
                    part2MaxPointsPerQ: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="focus-ring mt-1 w-full min-h-[42px] px-3 py-2 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
              />
            </label>
            <label className="block">
              <span className="text-ink-secondary">Phần III (TLN): Số câu</span>
              <input
                type="number"
                min={0}
                max={6}
                value={editConfig.part3Count}
                onChange={(e) =>
                  setEditConfig({
                    ...editConfig,
                    part3Count: Math.max(0, Math.min(6, Number(e.target.value) || 0)),
                  })
                }
                className="focus-ring mt-1 w-full min-h-[42px] px-3 py-2 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
              />
            </label>
            <label className="block">
              <span className="text-ink-secondary">Phần III: Điểm / câu</span>
              <input
                type="number"
                step="0.05"
                min={0}
                max={5}
                value={editConfig.part3PointsPerQ}
                onChange={(e) =>
                  setEditConfig({
                    ...editConfig,
                    part3PointsPerQ: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="focus-ring mt-1 w-full min-h-[42px] px-3 py-2 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-3 pt-2 border-t border-border-subtle">
            <label className="flex items-center gap-2 text-sm font-medium text-ink-secondary">
              <input
                type="checkbox"
                checked={editConfig.includePart4Essay}
                onChange={(e) =>
                  setEditConfig({
                    ...editConfig,
                    includePart4Essay: e.target.checked,
                    part4MaxPoints: e.target.checked ? editConfig.part4MaxPoints || 2 : 0,
                  })
                }
                className="w-4 h-4 accent-brand"
              />
              <span>Có Phần IV Tự luận</span>
            </label>
            {editConfig.includePart4Essay && (
              <input
                type="number"
                step="0.5"
                min={0}
                max={10}
                value={editConfig.part4MaxPoints}
                onChange={(e) =>
                  setEditConfig({
                    ...editConfig,
                    part4MaxPoints: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                aria-label="Điểm tối đa Phần IV"
                className="focus-ring w-24 min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl"
              />
            )}
          </div>

          {templates.length > 0 && onUpdateTemplate && (
            <div className="pt-2 border-t border-border-subtle">
              <label htmlFor="config-template-select" className="block text-xs font-medium text-ink-secondary mb-1">
                Mẫu phiếu mặc định
              </label>
              <select
                id="config-template-select"
                value={editTemplateId}
                onChange={(e) => setEditTemplateId(e.target.value)}
                className="focus-ring w-full min-h-[42px] px-3 py-2 text-base sm:text-sm font-medium bg-subtle text-ink border border-border-subtle rounded-xl"
              >
                <option value="auto">Tự nhận diện ({templates.length} mẫu)</option>
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex items-center justify-between text-sm pt-2 border-t border-border-subtle">
            <span className="text-ink-secondary">Tổng thang điểm</span>
            <span className="font-mono tabular-nums font-bold text-brand-text">
              {computeTotalMax(editConfig).toFixed(2)} điểm
            </span>
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" size="md" onClick={() => setShowConfigModal(false)}>
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={() => {
                onUpdateConfig(activeExam.id, editConfig);
                if (onUpdateTemplate && editTemplateId !== (activeExam.templateId || 'auto')) {
                  onUpdateTemplate(activeExam.id, editTemplateId);
                }
                setShowConfigModal(false);
              }}
            >
              Lưu & chấm lại
            </Button>
          </div>
        </ModalSheet>
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteExam)}
        title="Xóa kỳ thi?"
        description={
          pendingDeleteExam
            ? `Kỳ thi "${pendingDeleteExam.name}" (${pendingDeleteExam.papers.length} bài đã chấm, ${pendingDeleteExam.answerKeys.length} mã đề) sẽ bị xóa khỏi thiết bị.`
            : ''
        }
        confirmLabel="Xóa kỳ thi"
        onCancel={() => setPendingDeleteExam(null)}
        onConfirm={() => {
          if (pendingDeleteExam) {
            onDeleteExam(pendingDeleteExam.id);
          }
          setPendingDeleteExam(null);
        }}
      />
    </div>
  );
};
