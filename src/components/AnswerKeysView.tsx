import React, { useMemo, useState } from 'react';
import { Camera, CheckCircle2, ClipboardPaste, Copy, FileUp, Plus, Trash2 } from 'lucide-react';
import type { AnswerKey, Exam, ExamConfig, Part1Choice, Part2Choice, Part2SubKey } from '../types/exam';
import { createEmptyAnswerKey } from '../data/presets';
import { parsePart1QuickInput, splitPart3ToColumns } from '../omr/scoring';
import { PdfAnswerImportModal } from './PdfAnswerImportModal';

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

  const activeKey = useMemo(() => {
    const found = exam.answerKeys.find((k) => k.code === selectedCode);
    return found ?? exam.answerKeys[0] ?? null;
  }, [exam.answerKeys, selectedCode]);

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
    const created = createEmptyAnswerKey(cleaned);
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

  const setPart3Answer = (q: number, raw: string) => {
    if (!activeKey) return;
    // Allow '-', ',', '.', digits up to 4 chars (convert '.' to ',')
    const normalized = raw.replace(/\./g, ',').replace(/[^0-9,\-]/g, '').slice(0, 4);
    onUpsertKey({
      ...activeKey,
      part3: {
        ...activeKey.part3,
        [q]: normalized,
      },
    });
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

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs sm:text-sm text-slate-500">
            {exam.name} · {exam.subject}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Bộ đáp án theo Mã đề
          </h1>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            data-testid="open-pdf-answer-import"
            onClick={() => {
              setImportNotice('');
              setShowPdfImport(true);
            }}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-[#0D5C63] bg-white border border-slate-200/80 hover:border-[#0D5C63] hover:bg-teal-50/40 rounded-xl transition whitespace-nowrap shrink-0"
          >
            <FileUp className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Import PDF đáp án</span>
          </button>

          <button
            type="button"
            onClick={onStartScanMasterKey}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition whitespace-nowrap shrink-0"
          >
            <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Quét đáp án gốc</span>
          </button>
        </div>
      </div>

      {importNotice && (
        <div
          role="status"
          data-testid="pdf-import-success-notice"
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200/80 text-xs sm:text-sm text-emerald-900"
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
            {importNotice}
          </span>
          <button
            type="button"
            onClick={() => setImportNotice('')}
            className="text-xs font-semibold text-emerald-800 hover:underline shrink-0"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Exam Code Selector + Add Code Bar */}
      <div className="bg-white border border-slate-200/75 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-slate-700 mr-1">Chọn mã đề:</span>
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
                  className={`min-h-[44px] px-4 py-2 text-sm font-mono font-semibold rounded-xl transition whitespace-nowrap ${
                    isSelected
                      ? 'bg-[#0D5C63] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80'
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
              className="w-36 min-h-[44px] px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0D5C63]"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 text-sm font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-xl transition whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Thêm mã đề</span>
            </button>
          </form>
        </div>

        {codeError && (
          <p role="alert" className="text-sm text-red-600 font-medium">
            {codeError}
          </p>
        )}

        {activeKey && (
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-slate-600">
            <div className="flex items-center gap-3 flex-wrap font-mono tabular-nums">
              <span className="font-semibold text-slate-900">Mã đề {activeKey.code}</span>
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
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDuplicateKey}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Nhân bản mã đề</span>
              </button>
              {exam.answerKeys.length > 1 && (
                <button
                  type="button"
                  onClick={() => onDeleteKey(activeKey.code)}
                  aria-label={`Xóa mã đề ${activeKey.code}`}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 rounded-lg transition whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Xóa mã đề</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {!activeKey ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-600">
          Thêm ít nhất một mã đề 4 chữ số ở trên để nhập đáp án.
        </div>
      ) : (
        <div className="space-y-6">
          {/* PHẦN I */}
          {exam.config.part1Count > 0 && (
            <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Phần I — Trắc nghiệm nhiều phương án ({exam.config.part1Count} câu)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Chạm trực tiếp vào A, B, C, D để đặt đáp án đúng ({exam.config.part1PointsPerQ} điểm/câu).
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setShowQuickPaste((v) => !v)}
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-3.5 py-2 text-xs sm:text-sm font-medium text-[#0D5C63] bg-[#0D5C63]/8 hover:bg-[#0D5C63]/14 rounded-xl transition whitespace-nowrap self-start sm:self-auto"
                >
                  <ClipboardPaste className="w-4 h-4" aria-hidden="true" />
                  <span>Nhập nhanh chuỗi đáp án</span>
                </button>
              </div>

              {showQuickPaste && (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  <label htmlFor="quick-paste-p1" className="block text-xs font-medium text-slate-700">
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
                      className="flex-1 min-h-[44px] px-3.5 py-2 text-sm font-mono bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0D5C63]"
                    />
                    <button
                      type="button"
                      onClick={handleApplyQuickPaste}
                      className="min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] rounded-xl whitespace-nowrap"
                    >
                      Áp dụng
                    </button>
                  </div>
                  {pasteNotice && <p className="text-xs font-medium text-[#0D5C63]">{pasteNotice}</p>}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-2.5">
                {Array.from({ length: exam.config.part1Count }, (_, idx) => {
                  const q = idx + 1;
                  const val = activeKey.part1[q] ?? null;
                  return (
                    <div
                      key={q}
                      className="flex items-center justify-between gap-2 py-1.5 border-b border-slate-100"
                    >
                      <span className="w-9 text-sm font-mono tabular-nums font-semibold text-slate-700">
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
                              className={`w-10 h-10 sm:w-9 sm:h-9 rounded-full text-sm font-semibold transition flex items-center justify-center ${
                                isSelected
                                  ? 'bg-[#0D5C63] text-white'
                                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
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
            <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Phần II — Trắc nghiệm Đúng / Sai ({exam.config.part2Count} câu)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Mỗi câu gồm 4 ý a, b, c, d. Thang điểm lũy tiến: 1 ý = 10% · 2 ý = 25% · 3 ý = 50% · 4 ý = 100%.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {Array.from({ length: exam.config.part2Count }, (_, idx) => {
                  const q = idx + 1;
                  const row = activeKey.part2[q] ?? { a: null, b: null, c: null, d: null };
                  return (
                    <div key={q} className="rounded-xl border border-slate-200 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                        <span className="text-sm font-semibold text-slate-900">Câu {q}</span>
                        <span className="text-xs text-slate-500 font-mono">Đúng / Sai</span>
                      </div>
                      {P2_SUBS.map((sub) => {
                        const val = row[sub];
                        return (
                          <div key={sub} className="flex items-center justify-between gap-2">
                            <span className="text-sm font-mono font-semibold text-slate-700 w-6">
                              {sub})
                            </span>
                            <div className="grid grid-cols-2 gap-1.5 flex-1">
                              <button
                                type="button"
                                aria-label={`Phần II Câu ${q} ý ${sub} Đúng`}
                                aria-pressed={val === 'D'}
                                onClick={() => setPart2Answer(q, sub, 'D')}
                                className={`min-h-[40px] rounded-lg text-xs font-semibold transition ${
                                  val === 'D'
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                                }`}
                              >
                                Đúng
                              </button>
                              <button
                                type="button"
                                aria-label={`Phần II Câu ${q} ý ${sub} Sai`}
                                aria-pressed={val === 'S'}
                                onClick={() => setPart2Answer(q, sub, 'S')}
                                className={`min-h-[40px] rounded-lg text-xs font-semibold transition ${
                                  val === 'S'
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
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
            <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Phần III — Trả lời ngắn ({exam.config.part3Count} câu)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Tối đa 4 ký tự gồm số 0–9, dấu âm (-) ở cột 1 và dấu phẩy (,) ở cột 2 hoặc 3 ({exam.config.part3PointsPerQ} điểm/câu).
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {Array.from({ length: exam.config.part3Count }, (_, idx) => {
                  const q = idx + 1;
                  const val = activeKey.part3[q] ?? '';
                  const cols = splitPart3ToColumns(val);
                  return (
                    <div key={q} className="rounded-xl border border-slate-200 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`p3-key-q-${q}`}
                          className="text-sm font-semibold text-slate-900"
                        >
                          Câu {q}
                        </label>
                        <div className="flex items-center gap-1" aria-label={`Mô phỏng 4 cột tô câu ${q}`}>
                          {cols.map((c, ci) => (
                            <span
                              key={ci}
                              className={`w-6 h-6 rounded border text-xs font-mono font-semibold flex items-center justify-center ${
                                c
                                  ? 'border-[#0D5C63] bg-[#0D5C63]/10 text-[#0D5C63]'
                                  : 'border-slate-200 bg-slate-50 text-slate-300'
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
                        onChange={(e) => setPart3Answer(q, e.target.value)}
                        placeholder="Ví dụ: -1,5"
                        className="w-full min-h-[44px] px-3.5 py-2 text-base font-mono tabular-nums bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0D5C63] focus:ring-2 focus:ring-[#0D5C63]/15"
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
    </div>
  );
};
