import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Camera, CheckCircle2, ClipboardPaste, Copy, FileSpreadsheet, FileUp, Plus, Trash2 } from 'lucide-react';
import type { AnswerKey, Exam, ExamConfig, Part1Choice, Part2Choice, Part2SubKey } from '../types/exam';
import { createEmptyAnswerKey } from '../data/presets';
import { splitPart3ToColumns } from '../omr/scoring';
import { parseUnifiedQuickPaste } from '../utils/answerKeyImport';
import { PdfAnswerImportModal } from './PdfAnswerImportModal';
import { ExcelAnswerImportModal } from './ExcelAnswerImportModal';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Button } from './ui/Button';
import { ForestMascot } from './ui/ForestMascot';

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
  const [syncPasteConfig, setSyncPasteConfig] = useState(exam.papers.length === 0);
  const [pasteNotice, setPasteNotice] = useState('');
  const [showPdfImport, setShowPdfImport] = useState(false);
  const [showExcelImport, setShowExcelImport] = useState(false);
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

  const quickPastePreview = useMemo(() => {
    if (!quickPasteText.trim()) return null;
    return parseUnifiedQuickPaste(quickPasteText, exam.config);
  }, [quickPasteText, exam.config]);

  const pasteStructureDiffers = useMemo(() => {
    if (!quickPastePreview) return false;
    const s = quickPastePreview.structure;
    const hasAny = s.maxP1 > 0 || s.maxP2 > 0 || s.maxP3 > 0;
    if (!hasAny) return false;
    if (quickPastePreview.mode === 'multi') {
      return (
        s.maxP1 !== exam.config.part1Count ||
        s.maxP2 !== exam.config.part2Count ||
        s.maxP3 !== exam.config.part3Count
      );
    }
    // In single mode, only offer config sync when multiple parts were pasted or count exceeds current
    const partKinds =
      (s.maxP1 > 0 ? 1 : 0) + (s.maxP2 > 0 ? 1 : 0) + (s.maxP3 > 0 ? 1 : 0);
    if (partKinds >= 2) {
      return (
        s.maxP1 !== exam.config.part1Count ||
        s.maxP2 !== exam.config.part2Count ||
        s.maxP3 !== exam.config.part3Count
      );
    }
    return (
      s.maxP1 > exam.config.part1Count ||
      s.maxP2 > exam.config.part2Count ||
      s.maxP3 > exam.config.part3Count
    );
  }, [exam.config, quickPastePreview]);

  const handleApplyQuickPaste = () => {
    if (!quickPastePreview) {
      setPasteNotice('Hãy dán chuỗi đáp án (ABCD, ĐSĐS, điền số) hoặc bảng copy từ Excel.');
      return;
    }

    if (quickPastePreview.mode === 'multi') {
      const s = quickPastePreview.structure;
      const nextConfig: ExamConfig | undefined =
        syncPasteConfig && pasteStructureDiffers
          ? {
              ...exam.config,
              part1Count: s.maxP1,
              part2Count: s.maxP2,
              part3Count: s.maxP3,
            }
          : undefined;
      onImportKeysBatch(quickPastePreview.keys, nextConfig);
      if (quickPastePreview.keys.length > 0) {
        setSelectedCode(quickPastePreview.keys[0].code);
      }
      const codesText = quickPastePreview.keys.map((k) => k.code).join(', ');
      setImportNotice(
        `Đã dán bảng ${quickPastePreview.keys.length} mã đề (${codesText}) · ${s.maxP1} P.I, ${s.maxP2} P.II, ${s.maxP3} P.III${
          nextConfig ? ' và đồng bộ số câu kỳ thi.' : '.'
        }`
      );
      setPasteNotice('');
      setQuickPasteText('');
      setShowQuickPaste(false);
      return;
    }

    if (!activeKey) return;
    const { counts, part1, part2, part3, structure } = quickPastePreview;
    if (counts.p1 === 0 && counts.p2 === 0 && counts.p3 === 0) {
      setPasteNotice(
        'Không tìm thấy đáp án hợp lệ (A/B/C/D, ĐSĐS hoặc số). Vui lòng kiểm tra lại định dạng.'
      );
      return;
    }

    const updatedKey: AnswerKey = {
      ...activeKey,
      part1: { ...activeKey.part1, ...part1 },
      part2: { ...activeKey.part2, ...part2 },
      part3: { ...activeKey.part3, ...part3 },
    };

    const nextConfig: ExamConfig | undefined =
      syncPasteConfig && pasteStructureDiffers
        ? {
            ...exam.config,
            part1Count: structure.maxP1 > 0 ? structure.maxP1 : exam.config.part1Count,
            part2Count: structure.maxP2 > 0 ? structure.maxP2 : exam.config.part2Count,
            part3Count: structure.maxP3 > 0 ? structure.maxP3 : exam.config.part3Count,
          }
        : undefined;

    if (nextConfig) {
      onImportKeysBatch([updatedKey], nextConfig);
    } else {
      onUpsertKey(updatedKey);
    }

    const partsText = [
      counts.p1 > 0 ? `${counts.p1} câu P.I` : '',
      counts.p2 > 0 ? `${counts.p2} câu P.II (Đ/S)` : '',
      counts.p3 > 0 ? `${counts.p3} câu P.III (số)` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    setPasteNotice(`Đã điền nhanh ${partsText} cho mã đề ${activeKey.code}.`);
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
            {exam.name} — {exam.subject}
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-semibold tracking-tight text-ink">
            Đáp án theo mã đề
          </h1>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <Button
            type="button"
            variant="mint"
            size="md"
            data-testid="open-excel-answer-import"
            onClick={() => {
              setImportNotice('');
              setShowExcelImport(true);
            }}
            icon={<FileSpreadsheet className="w-4 h-4" aria-hidden="true" />}
          >
            Import Excel
          </Button>

          <Button
            type="button"
            variant="mint"
            size="md"
            data-testid="open-quick-paste-panel"
            onClick={() => setShowQuickPaste((v) => !v)}
            icon={<ClipboardPaste className="w-4 h-4" aria-hidden="true" />}
          >
            Dán chuỗi đáp án
          </Button>

          <Button
            type="button"
            variant="surface"
            size="md"
            data-testid="open-pdf-answer-import"
            onClick={() => {
              setImportNotice('');
              setShowPdfImport(true);
            }}
            icon={<FileUp className="w-4 h-4" aria-hidden="true" />}
          >
            Import PDF
          </Button>

          <Button
            type="button"
            variant="lime"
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
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-card-sm bg-success-soft border border-success/25 text-xs sm:text-sm text-ink"
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 text-success shrink-0" aria-hidden="true" />
            {importNotice}
          </span>
          <button
            type="button"
            onClick={() => setImportNotice('')}
            className="focus-ring text-xs font-semibold text-success hover:underline rounded-full px-2 py-1 shrink-0 cursor-pointer"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Sticky Exam Code Selector + Add Code Bar + Fill Progress */}
      <div className="sticky top-[62px] lg:top-[76px] z-20 bg-surface/95 backdrop-blur-md border border-border-subtle rounded-card p-4 sm:p-5 space-y-4 shadow-soft">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-ink-muted mr-1">Mã đề:</span>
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
                  className={`focus-ring min-h-[40px] px-4 py-1.5 text-sm font-mono font-bold rounded-lg border transition active:scale-[0.98] whitespace-nowrap cursor-pointer ${
                    isSelected
                      ? 'bg-ochre-soft text-ochre border-border-ochre shadow-card'
                      : 'bg-subtle text-ink-secondary border-border-subtle hover:bg-mint hover:text-ink'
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
              placeholder="Mã đề 4 số"
              className="focus-ring w-32 min-h-[42px] px-3.5 py-2 text-base sm:text-sm font-mono tabular-nums bg-subtle text-ink border border-border-subtle rounded-lg focus:bg-surface focus:border-brand"
            />
            <Button
              type="submit"
              variant="forest"
              size="sm"
              icon={<Plus className="w-4 h-4" aria-hidden="true" />}
            >
              Thêm mã
            </Button>
          </form>
        </div>

        {codeError && (
          <p role="alert" className="text-sm text-danger font-medium">
            {codeError}
          </p>
        )}

        {activeKey && (
          <div className="pt-3 border-t border-border-subtle space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-ink-secondary">
              <div className="flex items-center gap-3 flex-wrap font-mono tabular-nums">
                <span className="font-bold text-ink">Mã đề {activeKey.code}</span>
                <span>
                  P.I {filledP1}/{exam.config.part1Count}
                </span>
                {exam.config.part2Count > 0 && (
                  <span>
                    P.II {filledP2}/{exam.config.part2Count * 4} ý
                  </span>
                )}
                {exam.config.part3Count > 0 && (
                  <span>
                    P.III {filledP3}/{exam.config.part3Count}
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-lg bg-ochre-soft text-ochre border border-border-ochre text-xs font-sans font-bold">
                  {keyCompletionPct}%
                </span>
                <ForestMascot
                  size="sm"
                  interactive
                  mood={
                    keyCompletionPct === 100
                      ? 'celebrating'
                      : keyCompletionPct === 0
                        ? 'thinking'
                        : 'idle'
                  }
                  className="-my-2"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleDuplicateKey}
                  className="focus-ring inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-subtle hover:text-ink rounded-lg transition whitespace-nowrap cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Nhân bản</span>
                </button>
                {exam.answerKeys.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setPendingDeleteCode(activeKey.code)}
                    aria-label={`Xóa mã đề ${activeKey.code}`}
                    className="focus-ring inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold text-danger hover:bg-danger-soft rounded-lg transition whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Xóa mã</span>
                  </button>
                )}
              </div>
            </div>

            <div className="h-1.5 w-full rounded-full bg-subtle overflow-hidden">
              <motion.div
                className="h-full rounded-full bg-lime"
                initial={false}
                animate={{ width: `${keyCompletionPct}%` }}
                transition={{ duration: 0.3, ease: 'easeOut' }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Unified Quick Paste Panel (supports Phần I ABCD + Phần II ĐSĐS + Phần III số + full Excel table paste) */}
      {showQuickPaste && (
        <section className="p-4 sm:p-5 rounded-card bg-mint/60 border border-border-mint/80 space-y-3 shadow-card">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-ink">
                Dán nhanh chuỗi đáp án (ABCD · Đúng/Sai · Điền số · hoặc nguyên bảng Excel)
              </h2>
              <p className="mt-0.5 text-xs text-ink-secondary">
                Hỗ trợ dán cả 3 phần cùng lúc cho mã đề đang chọn (vd:{' '}
                <code className="font-mono font-semibold text-ink">
                  1.D 2.C … 13.ĐSĐS 14.ĐSSĐ … 17.2 18.13 19.6,2 20.3
                </code>
                ) hoặc copy trực tiếp nguyên bảng nhiều mã đề từ Excel (
                <code className="font-mono font-semibold text-ink">Câu\Đề | 1201 | 1202…</code>).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowQuickPaste(false)}
              className="focus-ring text-xs font-semibold text-ink-muted hover:text-ink px-2 py-1 rounded-full shrink-0 cursor-pointer"
            >
              Ẩn
            </button>
          </div>

          <label htmlFor="quick-paste-unified" className="sr-only">
            Chuỗi đáp án hoặc bảng copy từ Excel
          </label>
          <textarea
            id="quick-paste-unified"
            data-testid="unified-quick-paste-textarea"
            rows={5}
            value={quickPasteText}
            onChange={(e) => {
              setQuickPasteText(e.target.value);
              setPasteNotice('');
            }}
            placeholder={
              'Dán chuỗi đáp án (1.D 2.C ... 13.ĐSĐS ... 17.2 18.13 19.6,2) hoặc Ctrl+C nguyên bảng từ Excel rồi dán vào đây...'
            }
            className="focus-ring w-full px-3.5 py-2.5 text-sm font-mono bg-surface text-ink border border-border-strong rounded-input focus:border-brand resize-y"
          />

          {quickPastePreview && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface/90 border border-border-subtle text-xs">
              {quickPastePreview.mode === 'multi' ? (
                <span className="font-medium text-ink">
                  Phát hiện bảng{' '}
                  <strong className="text-brand-text">
                    {quickPastePreview.keys.length} mã đề (
                    {quickPastePreview.keys.map((k) => k.code).join(', ')})
                  </strong>{' '}
                  · {quickPastePreview.structure.maxP1} P.I · {quickPastePreview.structure.maxP2}{' '}
                  P.II · {quickPastePreview.structure.maxP3} P.III
                </span>
              ) : quickPastePreview.counts.p1 +
                  quickPastePreview.counts.p2 +
                  quickPastePreview.counts.p3 >
                0 ? (
                <span className="font-medium text-ink">
                  Nhận diện cho mã đề{' '}
                  <strong className="font-mono text-brand-text">{activeKey?.code || '—'}</strong>:{' '}
                  {quickPastePreview.counts.p1} P.I (ABCD) · {quickPastePreview.counts.p2} P.II
                  (Đ/S) · {quickPastePreview.counts.p3} P.III (số)
                </span>
              ) : (
                <span className="text-warning font-medium">
                  Chưa nhận diện được ký tự đáp án hợp lệ.
                </span>
              )}
            </div>
          )}

          {pasteStructureDiffers && quickPastePreview && (
            <label className="flex items-center gap-2 text-xs text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={syncPasteConfig}
                onChange={(e) => setSyncPasteConfig(e.target.checked)}
                className="rounded border-border-strong accent-forest"
              />
              <span>
                Đồng bộ số câu kỳ thi theo dữ liệu dán (
                <span className="font-mono font-semibold">
                  {quickPastePreview.structure.maxP1 || exam.config.part1Count}/
                  {quickPastePreview.structure.maxP2 || exam.config.part2Count}/
                  {quickPastePreview.structure.maxP3 || exam.config.part3Count}
                </span>
                )
              </span>
            </label>
          )}

          <div className="flex items-center justify-between gap-3 flex-wrap">
            {pasteNotice ? (
              <p className="text-xs font-semibold text-brand-text">{pasteNotice}</p>
            ) : (
              <span className="text-[11px] text-ink-muted">
                Hỗ trợ số thập phân dùng dấu phẩy (<code className="font-mono">6,2</code>) hoặc dấu chấm (<code className="font-mono">6.2</code>).
              </span>
            )}
            <div className="flex items-center gap-2 ml-auto">
              {quickPasteText && (
                <Button
                  type="button"
                  variant="surface"
                  size="sm"
                  onClick={() => {
                    setQuickPasteText('');
                    setPasteNotice('');
                  }}
                >
                  Xóa ô dán
                </Button>
              )}
              <Button
                type="button"
                variant="forest"
                size="md"
                data-testid="apply-unified-quick-paste"
                onClick={handleApplyQuickPaste}
              >
                {quickPastePreview?.mode === 'multi'
                  ? `Nhập ${quickPastePreview.keys.length} mã đề`
                  : 'Áp dụng đáp án'}
              </Button>
            </div>
          </div>
        </section>
      )}

      {!activeKey ? (
        <div className="bg-surface border border-border-subtle rounded-card p-8 text-center text-sm text-ink-secondary shadow-card">
          Thêm một mã đề 4 chữ số ở trên để nhập đáp án.
        </div>
      ) : (
        <div className="space-y-6">
          {/* PHẦN I */}
          {exam.config.part1Count > 0 && (
            <section className="bg-surface border border-border-subtle rounded-card p-4 sm:p-6 space-y-4 shadow-card">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-ink">
                    Phần I — Nhiều phương án ({exam.config.part1Count} câu)
                  </h2>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Chọn A, B, C hoặc D ({exam.config.part1PointsPerQ} điểm/câu).
                  </p>
                </div>

                <Button
                  type="button"
                  variant="mint"
                  size="sm"
                  onClick={() => setShowQuickPaste(true)}
                  icon={<ClipboardPaste className="w-3.5 h-3.5" aria-hidden="true" />}
                  className="self-start sm:self-auto"
                >
                  Dán nhanh P.I / II / III
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-2.5">
                {Array.from({ length: exam.config.part1Count }, (_, idx) => {
                  const q = idx + 1;
                  const val = activeKey.part1[q] ?? null;
                  return (
                    <div
                      key={q}
                      className="flex items-center justify-between gap-2 py-1.5 border-b border-border-subtle"
                    >
                      <span className="w-9 text-sm font-mono tabular-nums font-bold text-ink-secondary">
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
                              className={`focus-ring min-h-[42px] min-w-[42px] rounded-lg text-sm font-bold transition active:scale-[0.95] flex items-center justify-center cursor-pointer ${
                                isSelected
                                  ? 'bg-forest text-[#F2EFE9] border border-border-mint/60 shadow-card'
                                  : 'bg-subtle text-ink-secondary hover:bg-mint hover:text-ink'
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
            <section className="bg-surface border border-border-subtle rounded-card p-4 sm:p-6 space-y-4 shadow-card">
              <div>
                <h2 className="text-base font-bold text-ink">
                  Phần II — Đúng / Sai ({exam.config.part2Count} câu)
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Lũy tiến: 1 ý = 10% · 2 ý = 25% · 3 ý = 50% · 4 ý = 100%.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                {Array.from({ length: exam.config.part2Count }, (_, idx) => {
                  const q = idx + 1;
                  const row = activeKey.part2[q] ?? { a: null, b: null, c: null, d: null };
                  return (
                    <div key={q} className="rounded-card-sm border border-border-subtle bg-subtle/50 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between border-b border-border-subtle pb-2">
                        <span className="text-sm font-bold text-ink">Câu {q}</span>
                        <span className="text-xs text-ink-muted font-mono">Đ / S</span>
                      </div>
                      {P2_SUBS.map((sub) => {
                        const val = row[sub];
                        return (
                          <div key={sub} className="flex items-center justify-between gap-2">
                            <span className="text-sm font-mono font-bold text-ink-secondary w-6">
                              {sub})
                            </span>
                            <div className="grid grid-cols-2 gap-1.5 flex-1">
                              <button
                                type="button"
                                aria-label={`Phần II Câu ${q} ý ${sub} Đúng`}
                                aria-pressed={val === 'D'}
                                onClick={() => setPart2Answer(q, sub, 'D')}
                                className={`focus-ring min-h-[40px] rounded-lg text-xs font-bold transition active:scale-[0.97] cursor-pointer ${
                                  val === 'D'
                                    ? 'bg-lime text-lime-ink shadow-card'
                                    : 'bg-surface border border-border-subtle text-ink-secondary hover:bg-mint/70'
                                }`}
                              >
                                Đúng
                              </button>
                              <button
                                type="button"
                                aria-label={`Phần II Câu ${q} ý ${sub} Sai`}
                                aria-pressed={val === 'S'}
                                onClick={() => setPart2Answer(q, sub, 'S')}
                                className={`focus-ring min-h-[40px] rounded-lg text-xs font-bold transition active:scale-[0.97] cursor-pointer ${
                                  val === 'S'
                                    ? 'bg-danger text-[#F2EFE9] dark:text-[#1C0609] shadow-card'
                                    : 'bg-surface border border-border-subtle text-ink-secondary hover:bg-danger-soft/60'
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
            <section className="bg-surface border border-border-subtle rounded-card p-4 sm:p-6 space-y-4 shadow-card">
              <div>
                <h2 className="text-base font-bold text-ink">
                  Phần III — Trả lời ngắn ({exam.config.part3Count} câu)
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Tối đa 4 ký tự: số 0–9, dấu (-) cột 1, dấu (,) cột 2–3 ({exam.config.part3PointsPerQ} điểm/câu).
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {Array.from({ length: exam.config.part3Count }, (_, idx) => {
                  const q = idx + 1;
                  const val = part3Drafts[q] ?? activeKey.part3[q] ?? '';
                  const cols = splitPart3ToColumns(val);
                  return (
                    <div key={q} className="rounded-card-sm border border-border-subtle bg-subtle/50 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`p3-key-q-${q}`}
                          className="text-sm font-bold text-ink"
                        >
                          Câu {q}
                        </label>
                        <div className="flex items-center gap-1" aria-label={`Mô phỏng 4 cột tô câu ${q}`}>
                          {cols.map((c, ci) => (
                            <span
                              key={ci}
                              className={`w-6 h-6 rounded-md border text-xs font-mono font-bold flex items-center justify-center ${
                                c
                                  ? 'border-border-mint bg-mint text-brand-text'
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
                        className="focus-ring w-full min-h-[44px] px-3.5 py-2 text-base font-mono tabular-nums bg-surface text-ink border border-border-strong rounded-input focus:border-brand"
                      />
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {showExcelImport && (
        <ExcelAnswerImportModal
          exam={exam}
          onClose={() => setShowExcelImport(false)}
          onConfirmImport={(importedKeys, updatedConfig) => {
            onImportKeysBatch(importedKeys, updatedConfig);
            if (importedKeys.length > 0) {
              setSelectedCode(importedKeys[0].code);
              const codesText = importedKeys.map((k) => k.code).join(', ');
              setImportNotice(
                `Đã import ${importedKeys.length} mã đề từ Excel (${codesText})${
                  updatedConfig
                    ? ` và đồng bộ cấu trúc ${updatedConfig.part1Count}/${updatedConfig.part2Count}/${updatedConfig.part3Count} câu.`
                    : '.'
                }`
              );
            }
          }}
        />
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
