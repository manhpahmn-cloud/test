import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Camera,
  ChevronDown,
  ChevronUp,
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
    <div className="space-y-8">
      {/* Focused Active Exam Spotlight — Clean, airy, 1 dominant CTA */}
      {activeExam && activeStats && (
        <section className="bg-surface rounded-3xl border border-border-subtle border-l-4 border-l-brand p-6 sm:p-8 space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2.5 max-w-2xl">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs sm:text-sm text-ink-muted">
                <span className="font-semibold text-brand-text whitespace-nowrap">Kỳ thi đang chấm</span>
                <span aria-hidden="true">·</span>
                <span className="whitespace-nowrap text-ink-secondary">{activeExam.subject}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums whitespace-nowrap">{activeExam.date}</span>
              </div>

              <h1
                className="text-2xl sm:text-3xl font-bold tracking-tight text-ink"
                style={{ textWrap: 'balance' }}
              >
                {activeExam.name}
              </h1>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm text-ink-secondary font-mono tabular-nums pt-0.5">
                <span>{activeExam.answerKeys.length} mã đề</span>
                <span aria-hidden="true" className="text-border-strong">·</span>
                <span>
                  {rosterProgress && rosterProgress.totalStudents > 0
                    ? `${rosterProgress.gradedFromRosterCount}/${rosterProgress.totalStudents} học sinh`
                    : `${activeStats.count} bài đã chấm`}
                </span>
                {activeStats.count > 0 && (
                  <>
                    <span aria-hidden="true" className="text-border-strong">·</span>
                    <span className="font-semibold text-ink">
                      TB {activeStats.average.toFixed(2)}
                    </span>
                  </>
                )}
                <span aria-hidden="true" className="text-border-strong">·</span>
                <span>Thang {computeTotalMax(activeExam.config).toFixed(2)}đ</span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
              <Button
                type="button"
                variant="primary"
                size="lg"
                onClick={() => onNavigate('scan')}
                icon={<Camera className="w-4 h-4" aria-hidden="true" />}
              >
                <span>Quét phiếu ngay</span>
                <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                data-testid="hero-open-batch-btn"
                onClick={onOpenBatch}
                icon={<Layers className="w-4 h-4 text-ink-secondary" aria-hidden="true" />}
              >
                Chấm hàng loạt
              </Button>
            </div>
          </div>

          {/* Roster progress strip + quiet contextual actions */}
          <div className="pt-5 border-t border-border-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            {rosterProgress && rosterProgress.totalStudents > 0 ? (
              <div className="flex-1 max-w-md space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink-secondary">
                    Tiến độ sĩ số lớp ({completionPct}%)
                  </span>
                  <span className="font-mono tabular-nums text-ink-muted">
                    {rosterProgress.missingStudents.length > 0
                      ? `Còn ${rosterProgress.missingStudents.length} em chưa chấm`
                      : 'Đã chấm đủ cả lớp'}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-subtle overflow-hidden">
                  <motion.div
                    className="h-full rounded-full bg-brand"
                    initial={{ width: 0 }}
                    animate={{ width: `${Math.min(100, completionPct)}%` }}
                    transition={{ duration: 0.45, ease: 'easeOut' }}
                  />
                </div>
              </div>
            ) : (
              <p className="text-xs sm:text-sm text-ink-muted">
                P.I: {activeExam.config.part1Count} câu · P.II: {activeExam.config.part2Count} câu · P.III:{' '}
                {activeExam.config.part3Count} câu
                {activeExam.config.includePart4Essay
                  ? ` · P.IV Tự luận: ${activeExam.config.part4MaxPoints}đ`
                  : ''}
              </p>
            )}

            <div className="flex items-center gap-4 flex-wrap text-xs sm:text-sm">
              <button
                type="button"
                data-testid="exams-open-roster-btn"
                onClick={onOpenRoster}
                className="focus-ring inline-flex items-center gap-1.5 min-h-[40px] px-1 rounded-lg font-medium text-brand-text hover:opacity-80 transition whitespace-nowrap"
              >
                <Users className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  {rosterProgress && rosterProgress.totalStudents > 0
                    ? `Danh sách lớp (${rosterProgress.totalStudents})`
                    : 'Nạp danh sách lớp'}
                </span>
              </button>

              <button
                type="button"
                onClick={openConfigModal}
                className="focus-ring inline-flex items-center gap-1.5 min-h-[40px] px-1 rounded-lg font-medium text-ink-secondary hover:text-ink transition whitespace-nowrap"
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Cấu trúc điểm</span>
              </button>

              <button
                type="button"
                onClick={onOpenSettings}
                className="focus-ring inline-flex items-center gap-1.5 min-h-[40px] px-1 rounded-lg font-medium text-ink-secondary hover:text-ink transition whitespace-nowrap"
              >
                <Settings className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Đồng bộ & Mẫu phiếu</span>
              </button>

              {templates.length > 0 && onUpdateTemplate && (
                <div className="inline-flex items-center gap-1.5">
                  <label htmlFor="active-exam-template-select" className="text-xs text-ink-muted whitespace-nowrap">
                    Mẫu phiếu:
                  </label>
                  <select
                    id="active-exam-template-select"
                    data-testid="active-exam-template-select"
                    value={activeExam.templateId || 'auto'}
                    onChange={(e) => onUpdateTemplate(activeExam.id, e.target.value)}
                    className="focus-ring min-h-[38px] max-w-[200px] px-2.5 py-1 text-base sm:text-xs font-medium text-ink bg-subtle border border-border-subtle rounded-lg"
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
        </section>
      )}

      {/* Clean Hairline-Divided Exam List */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-ink">
              Danh sách kỳ thi ({exams.length})
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Chạm để chuyển nhanh kỳ thi đang chấm.
            </p>
          </div>

          <Button
            type="button"
            variant="outline"
            size="md"
            onClick={openCreateModal}
            icon={<Plus className="w-4 h-4 text-brand-text" aria-hidden="true" />}
            className="text-brand-text hover:border-brand"
          >
            Tạo kỳ thi
          </Button>
        </div>

        {exams.length === 0 ? (
          <div className="bg-surface border border-border-subtle rounded-2xl p-10 text-center space-y-3">
            <p className="text-base font-semibold text-ink">Chưa có kỳ thi nào</p>
            <p className="text-sm text-ink-muted max-w-sm mx-auto">
              Tạo kỳ thi đầu tiên để nhập đáp án và quét phiếu ngay bằng camera iPhone.
            </p>
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={openCreateModal}
              icon={<Plus className="w-4 h-4" aria-hidden="true" />}
            >
              Tạo kỳ thi đầu tiên
            </Button>
          </div>
        ) : (
          <div className="bg-surface rounded-2xl border border-border-subtle divide-y divide-border-subtle overflow-hidden">
            {exams.map((exam) => {
              const isSelected = exam.id === activeExam?.id;
              const stats = computeExamStats(exam.papers);
              const rProg = computeRosterProgress(exam.roster, exam.papers);

              return (
                <div
                  key={exam.id}
                  className={`flex items-center justify-between gap-3 px-4 sm:px-6 py-4 transition ${
                    isSelected ? 'bg-brand-soft/60' : 'hover:bg-subtle/60'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectExam(exam.id)}
                    className="focus-ring rounded-xl flex-1 min-w-0 text-left"
                  >
                    <div className="flex items-center gap-2 text-xs text-ink-muted">
                      <span className="font-medium text-ink-secondary">{exam.subject}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{exam.date}</span>
                      {isSelected && (
                        <>
                          <span aria-hidden="true">·</span>
                          <StatusBadge tone="brand">Đang chọn</StatusBadge>
                        </>
                      )}
                    </div>
                    <h3 className="mt-0.5 text-sm sm:text-base font-semibold text-ink truncate">
                      {exam.name}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-ink-muted font-mono tabular-nums">
                      <span>{exam.answerKeys.length} mã đề</span>
                      <span aria-hidden="true" className="text-border-strong">/</span>
                      <span>
                        {rProg.totalStudents > 0
                          ? `${rProg.gradedFromRosterCount}/${rProg.totalStudents} HS`
                          : `${stats.count} bài`}
                      </span>
                      {stats.count > 0 && (
                        <>
                          <span aria-hidden="true" className="text-border-strong">/</span>
                          <span className="font-semibold text-ink">
                            TB {stats.average.toFixed(2)}
                          </span>
                        </>
                      )}
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectExam(exam.id);
                        onNavigate('scan');
                      }}
                      className="focus-ring min-h-[42px] px-3.5 py-2 text-xs sm:text-sm font-semibold text-brand-text hover:bg-brand-soft rounded-xl transition whitespace-nowrap"
                    >
                      Quét
                    </button>
                    {exams.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPendingDeleteExam(exam)}
                        aria-label={`Xóa kỳ thi ${exam.name}`}
                        className="focus-ring min-h-[44px] min-w-[44px] flex items-center justify-center text-ink-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 rounded-xl transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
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
                    className={`focus-ring text-left p-3 rounded-xl border transition ${
                      active
                        ? 'border-brand bg-brand-soft text-ink'
                        : 'border-border-subtle hover:border-border-strong text-ink-secondary'
                    }`}
                  >
                    <div className="text-sm font-semibold">{preset.label}</div>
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
                  <span className="text-xs font-mono tabular-nums text-brand-text font-semibold">
                    Đã chọn {selectedClassIds.length} lớp · {selectedCreateRosterCount} HS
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
                      className={`focus-ring min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-semibold transition inline-flex items-center gap-1.5 ${
                        selected
                          ? 'border-brand bg-brand-soft text-brand-text'
                          : 'border-border-subtle bg-subtle text-ink-secondary hover:border-border-strong hover:text-ink'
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
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {formError}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <Button type="button" variant="ghost" size="md" onClick={() => setShowCreateModal(false)}>
              Hủy
            </Button>
            <Button type="submit" variant="primary" size="md">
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
