import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Camera, CheckCircle2, ClipboardPaste, Copy, FileUp, Plus, Trash2 } from 'lucide-react';
import type { AnswerKey, Exam, ExamConfig, Part1Choice, Part2Choice, Part2SubKey } from '../types/exam';
import { createEmptyAnswerKey } from '../data/presets';
import { parsePart1QuickInput, splitPart3ToColumns } from '../omr/scoring';
import { PdfAnswerImportModal } from './PdfAnswerImportModal';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Button } from './ui/Button';

interface AnswerKeysViewProps {
  exam: Exam;
  onUpsertKey: (key: AnswerKey) => void;
  onImportKeysBatch: (keys: AnswerKey[], updatedConfig?: ExamConfig) => void;
  onDeleteKey: (code: string) => void;
  onStartScanMasterKey: () => void;
}

const P1_CHOICES: Part1Choice[] = ['A', 'B', 'C', 'D'];
const P2_SUBS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

export const AnswerKeysView: React.FC<AnswerKeysViewProps> = ({
  exam,
  onUpsertKey,
  onImportKeysBatch,
  onDeleteKey,
  onStartScanMasterKey,
}) => {
  const [selectedCode, setSelectedCode] = useState<string>(exam.answerKeys[0]?.code ?? '');
  const [newCodeInput, setNewCodeInput] = useState('');
  const [codeError, setCodeError] = useState('');
  const [showQuickPaste, setShowQuickPaste] = useState(false);
  const [quickPasteText, setQuickPasteText] = useState('');
  const [pasteNotice, setPasteNotice] = useState('');
  const [showPdfImport, setShowPdfImport] = useState(false);
  const [importNotice, setImportNotice] = useState('');
  const [pendingDeleteCode, setPendingDeleteCode] = useState<string | null>(null);
  const [part3Drafts, setPart3Drafts] = useState<Record<number, string>>({});
  const part3TimersRef = useRef<Record<number, number>>({});

  const activeKey = useMemo(() => {
    const found = exam.answerKeys.find((k) => k.code === selectedCode);
    return found ?? exam.answerKeys[0] ?? null;
  }, [exam.answerKeys, selectedCode]);

  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;

  const commitPart3Answer = useCallback(
    (q: number, raw: string) => {
      const currentKey = activeKeyRef.current;
      if (!currentKey) return;
      const normalized = raw.replace(/\./g, ',').replace(/[^0-9,\-]/g, '').slice(0, 4);
      if ((currentKey.part3[q] ?? '') === normalized) return;
      onUpsertKey({
        ...currentKey,
        part3: {
          ...currentKey.part3,
          [q]: normalized,
        },
      });
    },
    [onUpsertKey]
  );

  const flushAllPart3Timers = useCallback(() => {
    const timers = part3TimersRef.current;
    for (const qStr of Object.keys(timers)) {
      const q = Number(qStr);
      window.clearTimeout(timers[q]);
      delete timers[q];
    }
  }, []);

  useEffect(() => {
    flushAllPart3Timers();
    setPart3Drafts(activeKey ? { ...activeKey.part3 } : {});
  }, [activeKey?.code, activeKey?.part3, flushAllPart3Timers]);

  useEffect(() => {
    return () => {
      flushAllPart3Timers();
    };
  }, [flushAllPart3Timers]);

  const handleAddKey = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newCodeInput.replace(/\D/g, '').slice(0, 4);
    if (cleaned.length !== 4) {
      setCodeError('Nhập đúng 4 chữ số của mã đề (ví dụ: 0305).');
      return;
    }
    if (exam.answerKeys.some((k) => k.code === cleaned)) {
      setCodeError(`Mã đề ${cleaned} đã tồn tại trong kỳ thi này.`);
      return;
    }
    const created = createEmptyAnswerKey(cleaned, exam.config);
    onUpsertKey(created);
    setSelectedCode(cleaned);
    setNewCodeInput('');
    setCodeError('');
  };

  const handleDuplicateKey = () => {
    if (!activeKey) return;
    let candidate = (Number(activeKey.code) + 1) % 10000;
    while (exam.answerKeys.some((k) => k.code === String(candidate).padStart(4, '0'))) {
      candidate = (candidate + 1) % 10000;
    }
    const nextCode = String(candidate).padStart(4, '0');
    const copy: AnswerKey = {
      code: nextCode,
      part1: { ...activeKey.part1 },
      part2: Object.fromEntries(
        Object.entries(activeKey.part2).map(([q, v]) => [Number(q), { ...v }])
      ),
      part3: { ...activeKey.part3 },
    };
    onUpsertKey(copy);
    setSelectedCode(nextCode);
  };

  const setPart1Answer = (q: number, choice: Part1Choice) => {
    if (!activeKey) return;
    const current = activeKey.part1[q];
    onUpsertKey({
      ...activeKey,
      part1: {
        ...activeKey.part1,
        [q]: current === choice ? null : choice,
      },
    });
  };

  const setPart2Answer = (q: number, sub: Part2SubKey, val: Part2Choice) => {
    if (!activeKey) return;
    const prevRow = activeKey.part2[q] ?? { a: null, b: null, c: null, d: null };
    onUpsertKey({
      ...activeKey,
      part2: {
        ...activeKey.part2,
        [q]: {
          ...prevRow,
          [sub]: prevRow[sub] === val ? null : val,
        },
      },
    });
  };

  const handlePart3DraftChange = (q: number, raw: string) => {
    if (!activeKey) return;
    // Allow '-', ',', '.', digits up to 4 chars (convert '.' to ',')
    const normalized = raw.replace(/\./g, ',').replace(/[^0-9,\-]/g, '').slice(0, 4);
    setPart3Drafts((prev) => ({ ...prev, [q]: normalized }));
    if (part3TimersRef.current[q]) {
      window.clearTimeout(part3TimersRef.current[q]);
    }
    part3TimersRef.current[q] = window.setTimeout(() => {
      delete part3TimersRef.current[q];
      commitPart3Answer(q, normalized);
    }, 400);
  };

  const handlePart3Blur = (q: number) => {
    if (part3TimersRef.current[q]) {
      window.clearTimeout(part3TimersRef.current[q]);
      delete part3TimersRef.current[q];
    }
    const draft = part3Drafts[q] ?? '';
    commitPart3Answer(q, draft);
  };

  const handleApplyQuickPaste = () => {
    if (!activeKey) return;
    const parsed = parsePart1QuickInput(quickPasteText, exam.config.part1Count);
    const count = Object.keys(parsed).length;
    if (count === 0) {
      setPasteNotice('Không tìm thấy ký tự đáp án A, B, C, D hợp lệ.');
      return;
    }
    onUpsertKey({
      ...activeKey,
      part1: { ...activeKey.part1, ...parsed },
    });
    setPasteNotice(`Đã điền nhanh ${count} câu Phần I cho mã đề ${activeKey.code}.`);
    setQuickPasteText('');
  };

  // Count completion stats for active key
  const filledP1 = activeKey
    ? Array.from({ length: exam.config.part1Count }, (_, i) => i + 1).filter((q) => activeKey.part1[q]).length
    : 0;
  const filledP2 = activeKey
    ? Array.from({ length: exam.config.part2Count }, (_, i) => i + 1).reduce((acc, q) => {
        const row = activeKey.part2[q];
        if (!row) return acc;
        return acc + P2_SUBS.filter((s) => row[s]).length;
      }, 0)
    : 0;
  const filledP3 = activeKey
    ? Array.from({ length: exam.config.part3Count }, (_, i) => i + 1).filter(
        (q) => (activeKey.part3[q] ?? '').trim().length > 0
      ).length
    : 0;

  const totalKeyUnits =
    exam.config.part1Count + exam.config.part2Count * 4 + exam.config.part3Count;
  const filledKeyUnits = filledP1 + filledP2 + filledP3;
  const keyCompletionPct =
    totalKeyUnits > 0 ? Math.min(100, Math.round((filledKeyUnits / totalKeyUnits) * 100)) : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs sm:text-sm text-ink-muted">
            {exam.name} · {exam.subject}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Bộ đáp án theo Mã đề
          </h1>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <Button
            type="button"
            variant="outline"
            size="md"
            data-testid="open-pdf-answer-import"
            onClick={() => {
              setImportNotice('');
              setShowPdfImport(true);
            }}
            icon={<FileUp className="w-4 h-4 text-brand-text" aria-hidden="true" />}
            className="text-brand-text hover:border-brand"
          >
            Import PDF đáp án
          </Button>

          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={onStartScanMasterKey}
            icon={<Camera className="w-4 h-4" aria-hidden="true" />}
          >
            Quét đáp án gốc
          </Button>
        </div>
      </div>

      {importNotice && (
        <div
          role="status"
          data-testid="pdf-import-success-notice"
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 text-xs sm:text-sm text-emerald-900 dark:text-emerald-200"
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            {importNotice}
          </span>
          <button
            type="button"
            onClick={() => setImportNotice('')}
            className="focus-ring text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:underline rounded px-1.5 py-0.5 shrink-0"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Sticky Exam Code Selector + Add Code Bar + Fill Progress */}
      <div className="sticky top-[54px] lg:top-[68px] z-20 bg-surface/95 backdrop-blur-md border border-border-subtle rounded-2xl p-4 sm:p-5 space-y-4 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-ink-secondary mr-1">Chọn mã đề:</span>
            {exam.answerKeys.map((k) => {
              const isSelected = activeKey?.code === k.code;
              return (
                <button
                  key={k.code}
                  type="button"
                  onClick={() => {
                    setSelectedCode(k.code);
                    setPasteNotice('');
                  }}
                  className={`focus-ring min-h-[44px] px-4 py-2 text-sm font-mono font-semibold rounded-xl transition whitespace-nowrap ${
                    isSelected
                      ? 'bg-brand text-white'
                      : 'bg-subtle text-ink-secondary hover:bg-border-subtle/70'
                  }`}
                >
                  {k.code}
                </button>
              );
            })}
          </div>

          <form onSubmit={handleAddKey} className="flex items-center gap-2">
            <label htmlFor="new-exam-code" className="sr-only">
              Mã đề mới (4 chữ số)
            </label>
            <input
              id="new-exam-code"
              type="text"
              inputMode="numeric"
              maxLength={4}
              value={newCodeInput}
              onChange={(e) => {
                setNewCodeInput(e.target.value.replace(/\D/g, '').slice(0, 4));
                setCodeError('');
              }}
              placeholder="Mã đề mới (4 số)"
              className="focus-ring w-36 min-h-[44px] px-3 py-2 text-base sm:text-sm font-mono tabular-nums bg-subtle text-ink border border-border-strong rounded-xl focus:bg-surface focus:border-brand"
            />
            <button
              type="submit"
              className="focus-ring inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 text-sm font-medium text-ink bg-subtle hover:bg-border-subtle/70 rounded-xl transition whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Thêm mã đề</span>
            </button>
          </form>
        </div>

        {codeError && (
          <p role="alert" className="text-sm text-rose-600 dark:text-rose-400 font-medium">
            {codeError}
          </p>
        )}

        {activeKey && (
          <div className="pt-3 border-t border-border-subtle space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-ink-secondary">
              <div className="flex items-center gap-3 flex-wrap font-mono tabular-nums">
                <span className="font-semibold text-ink">Mã đề {activeKey.code}</span>
                <span aria-hidden="true">·</span>
                <span>
                  P.I {filledP1}/{exam.config.part1Count}
                </span>
                {exam.config.part2Count > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      P.II {filledP2}/{exam.config.part2Count * 4} ý
                    </span>
                  </>
                )}
                {exam.config.part3Count > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      P.III {filledP3}/{exam.config.part3Count}
                    </span>
                  </>
                )}
                <span className="text-xs font-sans font-semibold text-brand-text">
                  ({keyCompletionPct}%)
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDuplicateKey}
                  className="focus-ring inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-subtle rounded-lg transition whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Nhân bản mã đề</span>
                </button>
                {exam.answerKeys.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setPendingDeleteCode(activeKey.code)}
                    aria-label={`Xóa mã đề ${activeKey.code}`}
                    className="focus-ring inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 rounded-lg transition whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Xóa mã đề</span>
                  </button>
                )}
              </div>
            </div>

            <div className="h-1.5 w-full rounded-full bg-subtle overflow-hidden">
              <motion.div
                className="h-full rounded-full bg-brand"
                initial={false}
                animate={{ width: `${keyCompletionPct}%` }}
                transition={{ duration: 0.3, ease: 'easeOut' }}
              />
            </div>
          </div>
        )}
      </div>

      {!activeKey ? (
        <div className="bg-surface border border-border-subtle rounded-2xl p-8 text-center text-sm text-ink-secondary">
          Thêm ít nhất một mã đề 4 chữ số ở trên để nhập đáp án.
        </div>
      ) : (
        <div className="space-y-6">
          {/* PHẦN I */}
          {exam.config.part1Count > 0 && (
            <section className="bg-surface border border-border-subtle rounded-2xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-ink">
                    Phần I — Trắc nghiệm nhiều phương án ({exam.config.part1Count} câu)
                  </h2>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Chạm trực tiếp vào A, B, C, D để đặt đáp án đúng ({exam.config.part1PointsPerQ} điểm/câu).
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setShowQuickPaste((v) => !v)}
                  className="focus-ring inline-flex items-center gap-1.5 min-h-[42px] px-3.5 py-2 text-xs sm:text-sm font-medium text-brand-text bg-brand-soft hover:opacity-90 rounded-xl transition whitespace-nowrap self-start sm:self-auto"
                >
                  <ClipboardPaste className="w-4 h-4" aria-hidden="true" />
                  <span>Nhập nhanh chuỗi đáp án</span>
                </button>
              </div>

              {showQuickPaste && (
                <div className="p-4 rounded-xl bg-subtle border border-border-subtle space-y-3">
                  <label htmlFor="quick-paste-p1" className="block text-xs font-medium text-ink-secondary">
                    Dán chuỗi đáp án (ví dụ: <code className="font-mono">ACBD ABCD DABC</code> hoặc{' '}
                    <code className="font-mono">1A 2C 3B 4D</code>)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="quick-paste-p1"
                      type="text"
                      value={quickPasteText}
                      onChange={(e) => setQuickPasteText(e.target.value)}
                      placeholder="Nhập hoặc dán chuỗi A B C D..."
                      className="focus-ring flex-1 min-h-[44px] px-3.5 py-2 text-base sm:text-sm font-mono bg-surface text-ink border border-border-strong rounded-xl focus:border-brand"
                    />
                    <Button type="button" variant="primary" size="md" onClick={handleApplyQuickPaste}>
                      Áp dụng
                    </Button>
                  </div>
                  {pasteNotice && <p className="text-xs font-medium text-brand-text">{pasteNotice}</p>}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-2.5">
                {Array.from({ length: exam.config.part1Count }, (_, idx) => {
                  const q = idx + 1;
                  const val = activeKey.part1[q] ?? null;
                  return (
                    <div
                      key={q}
                      className="flex items-center justify-between gap-2 py-1.5 border-b border-border-subtle"
                    >
                      <span className="w-9 text-sm font-mono tabular-nums font-semibold text-ink-secondary">
                        {String(q).padStart(2, '0')}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {P1_CHOICES.map((ch) => {
                          const isSelected = val === ch;
                          return (
                            <button
                              key={ch}
                              type="button"
                              aria-label={`Phần I Câu ${q} chọn ${ch}`}
                              aria-pressed={isSelected}
                              onClick={() => setPart1Answer(q, ch)}
                              className={`focus-ring min-h-[44px] min-w-[44px] rounded-full text-sm font-semibold transition flex items-center justify-center ${
                                isSelected
                                  ? 'bg-brand text-white'
                                  : 'bg-subtle text-ink-secondary hover:bg-border-subtle/70'
                              }`}
                            >
                              {ch}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* PHẦN II */}
          {exam.config.part2Count > 0 && (
            <section className="bg-surface border border-border-subtle rounded-2xl p-4 sm:p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-ink">
                  Phần II — Trắc nghiệm Đúng / Sai ({exam.config.part2Count} câu)
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Mỗi câu gồm 4 ý a, b, c, d. Thang điểm lũy tiến: 1 ý = 10% · 2 ý = 25% · 3 ý = 50% · 4 ý = 100%.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {Array.from({ length: exam.config.part2Count }, (_, idx) => {
                  const q = idx + 1;
                  const row = activeKey.part2[q] ?? { a: null, b: null, c: null, d: null };
                  return (
                    <div key={q} className="rounded-xl border border-border-subtle bg-subtle/40 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between border-b border-border-subtle pb-2">
                        <span className="text-sm font-semibold text-ink">Câu {q}</span>
                        <span className="text-xs text-ink-muted font-mono">Đúng / Sai</span>
                      </div>
                      {P2_SUBS.map((sub) => {
                        const val = row[sub];
                        return (
                          <div key={sub} className="flex items-center justify-between gap-2">
                            <span className="text-sm font-mono font-semibold text-ink-secondary w-6">
                              {sub})
                            </span>
                            <div className="grid grid-cols-2 gap-1.5 flex-1">
                              <button
                                type="button"
                                aria-label={`Phần II Câu ${q} ý ${sub} Đúng`}
                                aria-pressed={val === 'D'}
                                onClick={() => setPart2Answer(q, sub, 'D')}
                                className={`focus-ring min-h-[44px] rounded-lg text-xs font-semibold transition ${
                                  val === 'D'
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-surface border border-border-subtle text-ink-secondary hover:bg-subtle'
                                }`}
                              >
                                Đúng
                              </button>
                              <button
                                type="button"
                                aria-label={`Phần II Câu ${q} ý ${sub} Sai`}
                                aria-pressed={val === 'S'}
                                onClick={() => setPart2Answer(q, sub, 'S')}
                                className={`focus-ring min-h-[44px] rounded-lg text-xs font-semibold transition ${
                                  val === 'S'
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-surface border border-border-subtle text-ink-secondary hover:bg-subtle'
                                }`}
                              >
                                Sai
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* PHẦN III */}
          {exam.config.part3Count > 0 && (
            <section className="bg-surface border border-border-subtle rounded-2xl p-4 sm:p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-ink">
                  Phần III — Trả lời ngắn ({exam.config.part3Count} câu)
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Tối đa 4 ký tự gồm số 0–9, dấu âm (-) ở cột 1 và dấu phẩy (,) ở cột 2 hoặc 3 ({exam.config.part3PointsPerQ} điểm/câu).
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {Array.from({ length: exam.config.part3Count }, (_, idx) => {
                  const q = idx + 1;
                  const val = part3Drafts[q] ?? activeKey.part3[q] ?? '';
                  const cols = splitPart3ToColumns(val);
                  return (
                    <div key={q} className="rounded-xl border border-border-subtle bg-subtle/40 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`p3-key-q-${q}`}
                          className="text-sm font-semibold text-ink"
                        >
                          Câu {q}
                        </label>
                        <div className="flex items-center gap-1" aria-label={`Mô phỏng 4 cột tô câu ${q}`}>
                          {cols.map((c, ci) => (
                            <span
                              key={ci}
                              className={`w-6 h-6 rounded border text-xs font-mono font-semibold flex items-center justify-center ${
                                c
                                  ? 'border-brand bg-brand-soft text-brand-text'
                                  : 'border-border-subtle bg-surface text-ink-muted'
                              }`}
                            >
                              {c ?? '·'}
                            </span>
                          ))}
                        </div>
                      </div>
                      <input
                        id={`p3-key-q-${q}`}
                        type="text"
                        inputMode="decimal"
                        maxLength={4}
                        value={val}
                        onChange={(e) => handlePart3DraftChange(q, e.target.value)}
                        onBlur={() => handlePart3Blur(q)}
                        placeholder="Ví dụ: -1,5"
                        className="focus-ring w-full min-h-[44px] px-3.5 py-2 text-base font-mono tabular-nums bg-surface text-ink border border-border-strong rounded-xl focus:border-brand"
                      />
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {showPdfImport && (
        <PdfAnswerImportModal
          exam={exam}
          onClose={() => setShowPdfImport(false)}
          onConfirmImport={(importedKeys, updatedConfig) => {
            onImportKeysBatch(importedKeys, updatedConfig);
            if (importedKeys.length > 0) {
              setSelectedCode(importedKeys[0].code);
              const codesText = importedKeys.map((k) => k.code).join(', ');
              setImportNotice(
                `Đã import ${importedKeys.length} mã đề từ PDF (${codesText})${
                  updatedConfig
                    ? ` và đồng bộ cấu trúc ${updatedConfig.part1Count}/${updatedConfig.part2Count}/${updatedConfig.part3Count} câu.`
                    : '.'
                }`
              );
            }
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteCode)}
        title="Xóa mã đề?"
        description={
          pendingDeleteCode
            ? `Toàn bộ đáp án đã nhập cho mã đề ${pendingDeleteCode} sẽ bị xóa khỏi kỳ thi "${exam.name}".`
            : ''
        }
        confirmLabel="Xóa mã đề"
        onCancel={() => setPendingDeleteCode(null)}
        onConfirm={() => {
          if (pendingDeleteCode) {
            onDeleteKey(pendingDeleteCode);
          }
          setPendingDeleteCode(null);
        }}
      />
    </div>
  );
};
