import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { AnswerKey, Exam, ExamConfig, Part2SubKey } from '../types/exam';
import type { ParsedPdfAnswerKey } from '../omr/pdfAnswerParser';
import {
  fetchSampleAnswerPdfFile,
  importAnswerKeysFromPdfFiles,
} from '../utils/pdfAnswerImporter';

interface PdfAnswerImportModalProps {
  exam: Exam;
  onClose: () => void;
  onConfirmImport: (keys: AnswerKey[], updatedConfig?: ExamConfig) => void;
}

interface EditableImportedKey extends ParsedPdfAnswerKey {
  selected: boolean;
  editedCode: string;
}

const SUB_KEYS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

function formatPart1Preview(key: AnswerKey): string {
  const entries = Object.entries(key.part1)
    .filter(([, v]) => v !== null)
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  if (entries.length === 0) return 'Không có';
  const shown = entries.slice(0, 14).map(([q, v]) => `${q}${v}`).join(' · ');
  return entries.length > 14 ? `${shown} … (+${entries.length - 14})` : shown;
}

function formatPart2Preview(key: AnswerKey): string {
  const entries = Object.entries(key.part2)
    .filter(([, row]) => SUB_KEYS.some((s) => row?.[s] != null))
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  if (entries.length === 0) return 'Không có';
  return entries
    .map(([q, row]) => {
      const seq = SUB_KEYS.map((s) => (row[s] === 'D' ? 'Đ' : row[s] === 'S' ? 'S' : '·')).join('');
      return `C${q}(${seq})`;
    })
    .join(' · ');
}

function formatPart3Preview(key: AnswerKey): string {
  const entries = Object.entries(key.part3)
    .filter(([, v]) => v && v.trim().length > 0)
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  if (entries.length === 0) return 'Không có';
  return entries.map(([q, v]) => `C${q}: ${v}`).join(' · ');
}

export const PdfAnswerImportModal: React.FC<PdfAnswerImportModalProps> = ({
  exam,
  onClose,
  onConfirmImport,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [items, setItems] = useState<EditableImportedKey[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [syncExamConfig, setSyncExamConfig] = useState(exam.papers.length === 0);

  const existingCodes = useMemo(
    () => new Set(exam.answerKeys.map((k) => k.code)),
    [exam.answerKeys]
  );

  const processFiles = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    setLoading(true);
    setProgressLabel(`Đang chuẩn bị đọc ${fileList.length} tệp PDF...`);
    try {
      const res = await importAnswerKeysFromPdfFiles(fileList, (label) => {
        setProgressLabel(label);
      });
      if (res.keys.length > 0) {
        const mapped: EditableImportedKey[] = res.keys.map((k) => ({
          ...k,
          selected: true,
          editedCode: k.code,
        }));
        setItems((prev) => [...prev, ...mapped]);
      }
      if (res.errors.length > 0) {
        setErrors((prev) => [...prev, ...res.errors]);
      }
    } finally {
      setLoading(false);
      setProgressLabel('');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    void processFiles(files);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (files.length === 0) {
      setErrors((prev) => [...prev, 'Vui lòng chọn hoặc thả tệp định dạng .pdf.']);
      return;
    }
    void processFiles(files);
  };

  const handleTrySamplePdf = async () => {
    setLoading(true);
    setProgressLabel('Đang tải file PDF đáp án mẫu (Mã đề 307)...');
    try {
      const file = await fetchSampleAnswerPdfFile();
      await processFiles([file]);
    } catch {
      setErrors((prev) => [...prev, 'Không thể tải file PDF đáp án mẫu lúc này.']);
      setLoading(false);
      setProgressLabel('');
    }
  };

  const updateItemCode = (id: string, raw: string) => {
    const cleaned = raw.replace(/\D/g, '').slice(0, 4);
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, editedCode: cleaned } : it))
    );
  };

  const toggleItemSelected = (id: string) => {
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, selected: !it.selected } : it))
    );
  };

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
  };

  const selectedItems = useMemo(() => items.filter((it) => it.selected), [items]);

  // Detect duplicate codes inside the current import batch
  const duplicateBatchCodes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of selectedItems) {
      if (it.editedCode.length === 4) {
        counts.set(it.editedCode, (counts.get(it.editedCode) ?? 0) + 1);
      }
    }
    const dups = new Set<string>();
    counts.forEach((cnt, code) => {
      if (cnt > 1) dups.add(code);
    });
    return dups;
  }, [selectedItems]);

  const invalidCodeCount = useMemo(
    () => selectedItems.filter((it) => it.editedCode.length !== 4).length,
    [selectedItems]
  );

  // Detect max question counts across selected imported keys
  const detectedStructure = useMemo(() => {
    let maxP1 = 0;
    let maxP2 = 0;
    let maxP3 = 0;
    for (const it of selectedItems) {
      for (const [q, val] of Object.entries(it.key.part1)) {
        if (val) maxP1 = Math.max(maxP1, Number(q));
      }
      for (const [q, row] of Object.entries(it.key.part2)) {
        if (SUB_KEYS.some((s) => row?.[s] != null)) maxP2 = Math.max(maxP2, Number(q));
      }
      for (const [q, val] of Object.entries(it.key.part3)) {
        if (val && val.trim().length > 0) maxP3 = Math.max(maxP3, Number(q));
      }
    }
    return { maxP1, maxP2, maxP3 };
  }, [selectedItems]);

  const structureDiffers =
    selectedItems.length > 0 &&
    (detectedStructure.maxP1 !== exam.config.part1Count ||
      detectedStructure.maxP2 !== exam.config.part2Count ||
      detectedStructure.maxP3 !== exam.config.part3Count);

  const canConfirm =
    selectedItems.length > 0 && invalidCodeCount === 0 && !loading;

  const handleConfirm = () => {
    if (!canConfirm) return;
    const finalKeys: AnswerKey[] = selectedItems.map((it) => ({
      ...it.key,
      code: it.editedCode,
    }));

    let nextConfig: ExamConfig | undefined;
    if (syncExamConfig && structureDiffers) {
      nextConfig = {
        ...exam.config,
        part1Count: detectedStructure.maxP1,
        part2Count: detectedStructure.maxP2,
        part3Count: detectedStructure.maxP3,
      };
    }

    onConfirmImport(finalKeys, nextConfig);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-import-modal-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 p-0 sm:p-4"
    >
      <div className="bg-white w-full sm:max-w-3xl max-h-[92vh] sm:max-h-[88vh] rounded-t-2xl sm:rounded-2xl shadow-xl border border-slate-200 flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 id="pdf-import-modal-title" className="text-lg font-bold text-slate-900">
              Import đáp án từ file PDF
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              Hỗ trợ tải nhiều file PDF cùng lúc và tự tách nhiều Mã đề trong cùng 1 file (Phần I, II, III).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cửa sổ import PDF"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Upload Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            className={`rounded-2xl border-2 border-dashed p-5 text-center transition ${
              dragActive
                ? 'border-[#0D5C63] bg-[#0D5C63]/5'
                : 'border-slate-300 bg-slate-50/70 hover:border-slate-400'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              onChange={handleFileChange}
              data-testid="pdf-answer-file-input"
              className="hidden"
              aria-label="Chọn một hoặc nhiều file PDF đáp án"
            />
            <div className="w-11 h-11 rounded-xl bg-[#0D5C63]/10 text-[#0D5C63] mx-auto flex items-center justify-center">
              {loading ? (
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              ) : (
                <FileUp className="w-5 h-5" aria-hidden="true" />
              )}
            </div>
            <p className="mt-2.5 text-sm font-semibold text-slate-900">
              {loading
                ? progressLabel || 'Đang phân tích file PDF...'
                : 'Chọn hoặc kéo thả một hay nhiều file PDF bảng đáp án'}
            </p>
            <p className="mt-1 text-xs text-slate-500 max-w-lg mx-auto leading-relaxed">
              Đọc trực tiếp bảng đáp án Phần I (A/B/C/D), Phần II (Đúng/Sai), Phần III (Trả lời ngắn) và lời giải chi tiết; tự dùng AI nếu là PDF ảnh scan.
            </p>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                disabled={loading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] disabled:opacity-50 rounded-xl transition whitespace-nowrap"
              >
                <FileUp className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{items.length > 0 ? 'Thêm file PDF khác' : 'Chọn nhiều file PDF'}</span>
              </button>

              <button
                type="button"
                disabled={loading}
                data-testid="try-sample-answer-pdf"
                onClick={handleTrySamplePdf}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 text-sm font-medium text-[#0D5C63] bg-white border border-[#0D5C63]/30 hover:bg-[#0D5C63]/5 disabled:opacity-50 rounded-xl transition whitespace-nowrap"
              >
                <Sparkles className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Thử file PDF mẫu (Mã đề 307)</span>
              </button>
            </div>
          </div>

          {/* Errors */}
          {errors.length > 0 && (
            <div
              role="alert"
              className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 space-y-1.5 text-xs sm:text-sm text-amber-900"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold inline-flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                  Lưu ý khi đọc file PDF
                </span>
                <button
                  type="button"
                  onClick={() => setErrors([])}
                  className="text-xs font-medium text-amber-800 hover:underline"
                >
                  Ẩn
                </button>
              </div>
              <ul className="list-disc pl-5 space-y-0.5 text-xs">
                {errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Parsed Exam Codes Preview */}
          {items.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Đã đọc {items.length} mã đề ({selectedItems.length} mã đề được chọn lưu)
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setItems([]);
                    setErrors([]);
                  }}
                  className="text-xs font-medium text-slate-500 hover:text-red-600 transition"
                >
                  Xóa danh sách
                </button>
              </div>

              <div className="space-y-3" data-testid="parsed-pdf-keys-list">
                {items.map((item) => {
                  const isOverwrite =
                    item.editedCode.length === 4 && existingCodes.has(item.editedCode);
                  const isDupInBatch =
                    item.selected &&
                    item.editedCode.length === 4 &&
                    duplicateBatchCodes.has(item.editedCode);
                  const isCodeInvalid = item.selected && item.editedCode.length !== 4;

                  return (
                    <article
                      key={item.id}
                      data-testid={`parsed-pdf-key-${item.editedCode || 'unknown'}`}
                      className={`rounded-2xl border p-4 space-y-3 transition ${
                        item.selected
                          ? isCodeInvalid
                            ? 'border-red-300 bg-red-50/30'
                            : 'border-slate-200 bg-white'
                          : 'border-slate-200/70 bg-slate-50/60 opacity-65'
                      }`}
                    >
                      {/* Top row: checkbox + editable 4-digit code + source metadata + delete */}
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 flex-wrap">
                          <input
                            type="checkbox"
                            checked={item.selected}
                            onChange={() => toggleItemSelected(item.id)}
                            aria-label={`Chọn lưu mã đề ${item.editedCode || item.sourceFile}`}
                            className="w-5 h-5 accent-[#0D5C63] rounded cursor-pointer"
                          />
                          <div className="flex items-center gap-2">
                            <label
                              htmlFor={`code-${item.id}`}
                              className="text-xs font-medium text-slate-600"
                            >
                              Mã đề (4 số):
                            </label>
                            <input
                              id={`code-${item.id}`}
                              type="text"
                              inputMode="numeric"
                              maxLength={4}
                              value={item.editedCode}
                              onChange={(e) => updateItemCode(item.id, e.target.value)}
                              placeholder="0307"
                              className={`w-24 min-h-[38px] px-2.5 py-1 text-sm font-mono font-bold tabular-nums rounded-lg border focus:outline-none ${
                                isCodeInvalid
                                  ? 'border-red-400 bg-white text-red-700'
                                  : 'border-slate-300 bg-white text-slate-900 focus:border-[#0D5C63]'
                              }`}
                            />
                          </div>

                          <div className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap">
                            <FileText className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                            <span className="truncate max-w-[200px] sm:max-w-[260px]">
                              {item.sourceFile}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{item.pageRange}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium">
                            {isCodeInvalid ? (
                              <span className="text-red-600">Cần đủ 4 chữ số</span>
                            ) : isDupInBatch ? (
                              <span className="text-amber-700">Trùng mã trong đợt tải</span>
                            ) : isOverwrite ? (
                              <span className="text-amber-700">Ghi đè mã đề cũ</span>
                            ) : (
                              <span className="text-emerald-700 inline-flex items-center gap-1">
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                Mã đề mới
                              </span>
                            )}
                          </span>

                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            aria-label={`Bỏ mã đề ${item.editedCode || item.sourceFile}`}
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Compact Answer Summary Grid */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-100 text-xs">
                        <div className="rounded-xl bg-slate-50 p-2.5">
                          <div className="font-semibold text-slate-700 tabular-nums">
                            Phần I ({item.counts.part1} câu)
                          </div>
                          <div className="mt-1 font-mono text-slate-900 leading-relaxed break-words">
                            {formatPart1Preview(item.key)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-2.5">
                          <div className="font-semibold text-slate-700 tabular-nums">
                            Phần II ({item.counts.part2Questions} câu · {item.counts.part2Subs} ý)
                          </div>
                          <div className="mt-1 font-mono text-slate-900 leading-relaxed break-words">
                            {formatPart2Preview(item.key)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-2.5">
                          <div className="font-semibold text-slate-700 tabular-nums">
                            Phần III ({item.counts.part3} câu)
                          </div>
                          <div className="mt-1 font-mono text-slate-900 leading-relaxed break-words">
                            {formatPart3Preview(item.key)}
                          </div>
                        </div>
                      </div>

                      {item.warnings.length > 0 && (
                        <p className="text-[11px] text-slate-500">
                          {item.warnings.join(' ')}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>

              {/* Optional Exam Config Sync Banner */}
              {structureDiffers && (
                <label className="flex items-start gap-3 p-3.5 rounded-xl bg-[#0D5C63]/[0.04] border border-[#0D5C63]/20 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncExamConfig}
                    onChange={(e) => setSyncExamConfig(e.target.checked)}
                    data-testid="sync-exam-config-checkbox"
                    className="mt-0.5 w-4 h-4 accent-[#0D5C63] rounded"
                  />
                  <span className="text-xs sm:text-sm text-slate-700 leading-relaxed">
                    <strong className="text-slate-900">
                      Đồng bộ số câu của kỳ thi theo file PDF
                    </strong>{' '}
                    (Phần I: <span className="font-mono font-semibold">{detectedStructure.maxP1}</span> ·
                    Phần II: <span className="font-mono font-semibold">{detectedStructure.maxP2}</span> ·
                    Phần III: <span className="font-mono font-semibold">{detectedStructure.maxP3}</span> câu — hiện tại đang là{' '}
                    <span className="font-mono">
                      {exam.config.part1Count}/{exam.config.part2Count}/{exam.config.part3Count}
                    </span>
                    ).
                  </span>
                </label>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            {invalidCodeCount > 0
              ? `Còn ${invalidCodeCount} mã đề chưa đủ 4 chữ số.`
              : selectedItems.length > 0
                ? `Sẵn sàng nhập ${selectedItems.length} mã đề vào "${exam.name}".`
                : 'Chọn file PDF để xem trước đáp án trước khi lưu.'}
          </p>
          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl transition"
            >
              Hủy
            </button>
            <button
              type="button"
              disabled={!canConfirm}
              data-testid="confirm-import-pdf-keys"
              onClick={handleConfirm}
              className="min-h-[44px] px-5 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] disabled:opacity-45 rounded-xl transition whitespace-nowrap"
            >
              Lưu {selectedItems.length > 0 ? `${selectedItems.length} ` : ''}mã đề
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
