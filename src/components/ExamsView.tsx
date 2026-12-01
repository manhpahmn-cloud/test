import React, { useMemo, useState } from 'react';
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
  X,
} from 'lucide-react';
import type { AnswerKey, AppTab, Exam, ExamConfig } from '../types/exam';
import { SUBJECT_PRESETS, createEmptyAnswerKey } from '../data/presets';
import { computeExamStats, roundScore } from '../omr/scoring';
import { computeRosterProgress } from '../utils/rosterUtils';

interface ExamsViewProps {
  exams: Exam[];
  activeExam: Exam | null;
  onSelectExam: (id: string) => void;
  onCreateExam: (payload: {
    name: string;
    subject: string;
    date: string;
    presetId: string;
    config: ExamConfig;
    initialKey: AnswerKey;
  }) => void;
  onDeleteExam: (id: string) => void;
  onUpdateConfig: (examId: string, config: ExamConfig) => void;
  onNavigate: (tab: AppTab) => void;
  onOpenBatch: () => void;
  onOpenRoster: () => void;
  onOpenSettings: () => void;
}

export const ExamsView: React.FC<ExamsViewProps> = ({
  exams,
  activeExam,
  onSelectExam,
  onCreateExam,
  onDeleteExam,
  onUpdateConfig,
  onNavigate,
  onOpenBatch,
  onOpenRoster,
  onOpenSettings,
}) => {
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showCreateAdvanced, setShowCreateAdvanced] = useState(false);
  const [showConfigModal, setShowConfigModal] = useState(false);

  const [name, setName] = useState('');
  const [subject, setSubject] = useState('Toán học');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [presetId, setPresetId] = useState(SUBJECT_PRESETS[0].id);
  const [configDraft, setConfigDraft] = useState<ExamConfig>(SUBJECT_PRESETS[0].config);
  const [firstKeyCode, setFirstKeyCode] = useState('0101');
  const [formError, setFormError] = useState('');

  const [editConfig, setEditConfig] = useState<ExamConfig>(
    activeExam?.config ?? SUBJECT_PRESETS[0].config
  );

  const openCreateModal = () => {
    setName('');
    setSubject('Toán học');
    setDate(new Date().toISOString().slice(0, 10));
    setPresetId(SUBJECT_PRESETS[0].id);
    setConfigDraft({ ...SUBJECT_PRESETS[0].config });
    setFirstKeyCode('0101');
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
    onCreateExam({
      name: name.trim(),
      subject: subject.trim() || 'Trắc nghiệm',
      date,
      presetId,
      config: configDraft,
      initialKey: createEmptyAnswerKey(cleanCode),
    });
    setShowCreateModal(false);
  };

  const openConfigModal = () => {
    if (!activeExam) return;
    setEditConfig({ ...activeExam.config });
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
        <section className="bg-white rounded-3xl border border-slate-200/75 p-6 sm:p-8 space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2.5 max-w-2xl">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs sm:text-sm text-slate-500">
                <span className="font-medium text-[#0D5C63] whitespace-nowrap">Kỳ thi đang chấm</span>
                <span aria-hidden="true">·</span>
                <span className="whitespace-nowrap">{activeExam.subject}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums whitespace-nowrap">{activeExam.date}</span>
              </div>

              <h1
                className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900"
                style={{ textWrap: 'balance' }}
              >
                {activeExam.name}
              </h1>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm text-slate-600 font-mono tabular-nums pt-0.5">
                <span>{activeExam.answerKeys.length} mã đề</span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>
                  {rosterProgress && rosterProgress.totalStudents > 0
                    ? `${rosterProgress.gradedFromRosterCount}/${rosterProgress.totalStudents} học sinh`
                    : `${activeStats.count} bài đã chấm`}
                </span>
                {activeStats.count > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="font-semibold text-slate-900">
                      TB {activeStats.average.toFixed(2)}
                    </span>
                  </>
                )}
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>Thang {computeTotalMax(activeExam.config).toFixed(2)}đ</span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => onNavigate('scan')}
                className="min-h-[50px] inline-flex items-center justify-center gap-2.5 px-6 py-3 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] active:scale-[0.98] rounded-xl transition whitespace-nowrap"
              >
                <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Quét phiếu ngay</span>
                <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-testid="hero-open-batch-btn"
                onClick={onOpenBatch}
                className="min-h-[50px] inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 active:scale-[0.98] rounded-xl transition whitespace-nowrap"
              >
                <Layers className="w-4 h-4 shrink-0 text-slate-600" aria-hidden="true" />
                <span>Chấm hàng loạt</span>
              </button>
            </div>
          </div>

          {/* Roster progress strip + quiet contextual actions */}
          <div className="pt-5 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            {rosterProgress && rosterProgress.totalStudents > 0 ? (
              <div className="flex-1 max-w-md space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700">
                    Tiến độ sĩ số lớp ({completionPct}%)
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {rosterProgress.missingStudents.length > 0
                      ? `Còn ${rosterProgress.missingStudents.length} em chưa chấm`
                      : 'Đã chấm đủ cả lớp'}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#0D5C63] transition-all duration-300"
                    style={{ width: `${Math.min(100, completionPct)}%` }}
                  />
                </div>
              </div>
            ) : (
              <p className="text-xs sm:text-sm text-slate-500">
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
                className="inline-flex items-center gap-1.5 min-h-[40px] font-medium text-[#0D5C63] hover:text-[#09474D] transition whitespace-nowrap"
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
                className="inline-flex items-center gap-1.5 min-h-[40px] font-medium text-slate-600 hover:text-slate-900 transition whitespace-nowrap"
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Cấu trúc điểm</span>
              </button>

              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 min-h-[40px] font-medium text-slate-600 hover:text-slate-900 transition whitespace-nowrap"
              >
                <Settings className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Đồng bộ & Mẫu phiếu</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Clean Hairline-Divided Exam List */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-slate-900">
              Danh sách kỳ thi ({exams.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Chạm để chuyển nhanh kỳ thi đang chấm.
            </p>
          </div>

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 text-sm font-semibold text-[#0D5C63] bg-white border border-slate-200 hover:border-[#0D5C63] active:scale-[0.98] rounded-xl transition whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Tạo kỳ thi</span>
          </button>
        </div>

        {exams.length === 0 ? (
          <div className="bg-white border border-slate-200/75 rounded-2xl p-10 text-center space-y-3">
            <p className="text-base font-semibold text-slate-900">Chưa có kỳ thi nào</p>
            <p className="text-sm text-slate-500 max-w-sm mx-auto">
              Tạo kỳ thi đầu tiên để nhập đáp án và quét phiếu ngay bằng camera iPhone.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition"
            >
              <Plus className="w-4 h-4" />
              <span>Tạo kỳ thi đầu tiên</span>
            </button>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200/75 divide-y divide-slate-100 overflow-hidden">
            {exams.map((exam) => {
              const isSelected = exam.id === activeExam?.id;
              const stats = computeExamStats(exam.papers);
              const rProg = computeRosterProgress(exam.roster, exam.papers);

              return (
                <div
                  key={exam.id}
                  className={`flex items-center justify-between gap-3 px-4 sm:px-6 py-4 transition ${
                    isSelected ? 'bg-[#0D5C63]/[0.03]' : 'hover:bg-slate-50/70'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectExam(exam.id)}
                    className="flex-1 min-w-0 text-left focus-visible:outline-none"
                  >
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-medium text-slate-700">{exam.subject}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{exam.date}</span>
                      {isSelected && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#0D5C63]">Đang chọn</span>
                        </>
                      )}
                    </div>
                    <h3 className="mt-0.5 text-sm sm:text-base font-semibold text-slate-900 truncate">
                      {exam.name}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-500 font-mono tabular-nums">
                      <span>{exam.answerKeys.length} mã đề</span>
                      <span aria-hidden="true" className="text-slate-300">/</span>
                      <span>
                        {rProg.totalStudents > 0
                          ? `${rProg.gradedFromRosterCount}/${rProg.totalStudents} HS`
                          : `${stats.count} bài`}
                      </span>
                      {stats.count > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">/</span>
                          <span className="font-semibold text-slate-800">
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
                      className="min-h-[42px] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[#0D5C63] hover:bg-[#0D5C63]/8 rounded-xl transition whitespace-nowrap"
                    >
                      Quét
                    </button>
                    {exams.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onDeleteExam(exam.id)}
                        aria-label={`Xóa kỳ thi ${exam.name}`}
                        className="min-h-[42px] min-w-[42px] flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition"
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
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/45 backdrop-blur-xs p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-exam-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowCreateModal(false);
          }}
        >
          <div className="w-full sm:max-w-lg max-h-[90vh] overflow-y-auto bg-white rounded-t-3xl sm:rounded-2xl p-6 shadow-2xl">
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mb-4 sm:hidden" />
            <div className="flex items-center justify-between gap-4">
              <h2 id="create-exam-title" className="text-lg font-bold text-slate-900">
                Tạo kỳ thi mới
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                aria-label="Đóng biểu mẫu tạo kỳ thi"
                className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="mt-4 space-y-4">
              <div>
                <label htmlFor="exam-name-input" className="block text-sm font-medium text-slate-700">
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
                  className="mt-1.5 w-full min-h-[46px] px-3.5 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                />
              </div>

              <div>
                <span className="block text-sm font-medium text-slate-700 mb-2">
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
                        className={`text-left p-3 rounded-xl border transition ${
                          active
                            ? 'border-[#0D5C63] bg-[#0D5C63]/5 text-slate-900'
                            : 'border-slate-200 hover:border-slate-300 text-slate-700'
                        }`}
                      >
                        <div className="text-sm font-semibold">{preset.label}</div>
                        <div className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                          {preset.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Collapsible advanced configuration */}
              <div className="border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => setShowCreateAdvanced((v) => !v)}
                  className="w-full min-h-[40px] flex items-center justify-between text-xs font-semibold text-slate-600 hover:text-slate-900"
                >
                  <span>
                    Tùy chỉnh số câu, thang điểm ({computeTotalMax(configDraft).toFixed(2)}đ) & mã đề đầu
                  </span>
                  {showCreateAdvanced ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>

                {showCreateAdvanced && (
                  <div className="mt-3 space-y-3 pt-2">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="exam-subject-input" className="block text-xs font-medium text-slate-600">
                          Môn thi
                        </label>
                        <input
                          id="exam-subject-input"
                          type="text"
                          value={subject}
                          onChange={(e) => setSubject(e.target.value)}
                          className="mt-1 w-full min-h-[42px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                        />
                      </div>
                      <div>
                        <label htmlFor="exam-date-input" className="block text-xs font-medium text-slate-600">
                          Ngày thi
                        </label>
                        <input
                          id="exam-date-input"
                          type="date"
                          value={date}
                          onChange={(e) => setDate(e.target.value)}
                          className="mt-1 w-full min-h-[42px] px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <label className="block">
                        <span className="text-slate-600">P.I: Số câu (0–40)</span>
                        <input
                          type="number"
                          min={0}
                          max={40}
                          value={configDraft.part1Count}
                          onChange={(e) =>
                            setConfigDraft({
                              ...configDraft,
                              part1Count: Math.max(0, Math.min(40, Number(e.target.value) || 0)),
                            })
                          }
                          className="mt-1 w-full min-h-[40px] px-3 py-1.5 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                        />
                      </label>
                      <label className="block">
                        <span className="text-slate-600">P.I: Điểm / câu</span>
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
                          className="mt-1 w-full min-h-[40px] px-3 py-1.5 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                        />
                      </label>
                      <label className="block">
                        <span className="text-slate-600">P.II Đ/S: Số câu (0–8)</span>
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
                          className="mt-1 w-full min-h-[40px] px-3 py-1.5 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                        />
                      </label>
                      <label className="block">
                        <span className="text-slate-600">P.II: Điểm tối đa / câu</span>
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
                          className="mt-1 w-full min-h-[40px] px-3 py-1.5 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                        />
                      </label>
                      <label className="block">
                        <span className="text-slate-600">P.III TLN: Số câu (0–6)</span>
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
                          className="mt-1 w-full min-h-[40px] px-3 py-1.5 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                        />
                      </label>
                      <label className="block">
                        <span className="text-slate-600">P.III: Điểm / câu</span>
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
                          className="mt-1 w-full min-h-[40px] px-3 py-1.5 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                        />
                      </label>
                    </div>

                    <div className="flex items-center justify-between gap-3 pt-1">
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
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
                          className="w-4 h-4 accent-[#0D5C63]"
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
                          className="w-24 min-h-[38px] px-2.5 py-1 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg"
                        />
                      )}
                    </div>

                    <div>
                      <label htmlFor="first-code-input" className="block text-xs font-medium text-slate-600">
                        Mã đề đầu tiên (4 chữ số)
                      </label>
                      <input
                        id="first-code-input"
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        value={firstKeyCode}
                        onChange={(e) => setFirstKeyCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        className="mt-1 w-32 min-h-[40px] px-3 py-1.5 text-sm font-mono bg-slate-50 border border-slate-200 rounded-xl"
                      />
                    </div>
                  </div>
                )}
              </div>

              {formError && (
                <p role="alert" className="text-xs font-medium text-rose-600">
                  {formError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition"
                >
                  Tạo kỳ thi
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Active Exam Score Config Modal */}
      {showConfigModal && activeExam && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/45 backdrop-blur-xs p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="config-exam-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowConfigModal(false);
          }}
        >
          <div className="w-full sm:max-w-md max-h-[90vh] overflow-y-auto bg-white rounded-t-3xl sm:rounded-2xl p-6 shadow-2xl space-y-5">
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto sm:hidden" />
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 id="config-exam-title" className="text-lg font-bold text-slate-900">
                  Cấu trúc điểm
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 truncate">{activeExam.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowConfigModal(false)}
                aria-label="Đóng cấu trúc điểm"
                className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="block">
                <span className="text-slate-600">Phần I: Số câu</span>
                <input
                  type="number"
                  min={0}
                  max={50}
                  value={editConfig.part1Count}
                  onChange={(e) =>
                    setEditConfig({
                      ...editConfig,
                      part1Count: Math.max(0, Math.min(50, Number(e.target.value) || 0)),
                    })
                  }
                  className="mt-1 w-full min-h-[42px] px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">Phần I: Điểm / câu</span>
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
                  className="mt-1 w-full min-h-[42px] px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">Phần II (Đ/S): Số câu</span>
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
                  className="mt-1 w-full min-h-[42px] px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">Phần II: Điểm tối đa / câu</span>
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
                  className="mt-1 w-full min-h-[42px] px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">Phần III (TLN): Số câu</span>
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
                  className="mt-1 w-full min-h-[42px] px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">Phần III: Điểm / câu</span>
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
                  className="mt-1 w-full min-h-[42px] px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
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
                  className="w-4 h-4 accent-[#0D5C63]"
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
                  className="w-24 min-h-[40px] px-3 py-1.5 text-sm font-mono bg-slate-50 border border-slate-200 rounded-xl"
                />
              )}
            </div>

            <div className="flex items-center justify-between text-sm pt-2 border-t border-slate-100">
              <span className="text-slate-600">Tổng thang điểm</span>
              <span className="font-mono tabular-nums font-bold text-[#0D5C63]">
                {computeTotalMax(editConfig).toFixed(2)} điểm
              </span>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowConfigModal(false)}
                className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-xl"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateConfig(activeExam.id, editConfig);
                  setShowConfigModal(false);
                }}
                className="min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl"
              >
                Lưu & chấm lại
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
