import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Upload,
} from 'lucide-react';
import type { AnswerKey, Exam, ExamConfig, Part2SubKey } from '../types/exam';
import {
  type ParsedExcelSheetResult,
  type ParsedExcelWorkbookResult,
  downloadSampleAnswerKeyExcel,
  parseAnswerKeysFromExcelFile,
} from '../utils/answerKeyImport';
import { ModalSheet } from './ui/ModalSheet';
import { Button } from './ui/Button';
import { StatusBadge } from './ui/StatusBadge';

interface ExcelAnswerImportModalProps {
  exam: Exam;
  onClose: () => void;
  onConfirmImport: (keys: AnswerKey[], updatedConfig?: ExamConfig) => void;
}

interface EditableExcelKey {
  key: AnswerKey;
  selected: boolean;
  editedCode: string;
}

const SUB_KEYS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

function formatPart1Preview(key: AnswerKey): string {
  const entries = Object.entries(key.part1)
    .filter(([, v]) => v !== null)
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  if (entries.length === 0) return 'Không có';
  const head = entries
    .slice(0, 12)
    .map(([q, v]) => `${q}.${v}`)
    .join(' ');
  return entries.length > 12 ? `${head} … (+${entries.length - 12})` : head;
}

function formatPart2Preview(key: AnswerKey): string {
  const entries = Object.entries(key.part2)
    .filter(([, row]) => row && SUB_KEYS.some((s) => row[s] !== null))
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  if (entries.length === 0) return 'Không có';
  return entries
    .map(([q, row]) => {
      const seq = SUB_KEYS.map((s) => (row[s] === 'D' ? 'Đ' : row[s] === 'S' ? 'S' : '·')).join('');
      return `C${q}: ${seq}`;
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

export const ExcelAnswerImportModal: React.FC<ExcelAnswerImportModalProps> = ({
  exam,
  onClose,
  onConfirmImport,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [workbook, setWorkbook] = useState<ParsedExcelWorkbookResult | null>(null);
  const [activeSheetName, setActiveSheetName] = useState('');
  const [fileName, setFileName] = useState('');
  const [items, setItems] = useState<EditableExcelKey[]>([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [syncExamConfig, setSyncExamConfig] = useState(exam.papers.length === 0);

  const existingCodes = useMemo(
    () => new Set(exam.answerKeys.map((k) => k.code)),
    [exam.answerKeys]
  );

  const applySheetToItems = (sheet: ParsedExcelSheetResult) => {
    setActiveSheetName(sheet.sheetName);
    setItems(
      sheet.keys.map((k) => ({
        key: k,
        selected: true,
        editedCode: k.code,
      }))
    );
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    setErrorMsg('');
    setFileName(file.name);
    try {
      const parsed = await parseAnswerKeysFromExcelFile(file, exam.config);
      setWorkbook(parsed);
      if (parsed.keys.length === 0) {
        setItems([]);
        setActiveSheetName('');
        setErrorMsg(
          parsed.warnings[0] ||
            'Không đọc được bảng mã đề từ file Excel. Hãy kiểm tra lại định dạng bảng.'
        );
      } else {
        const defaultSheet =
          parsed.sheets.find((s) => s.sheetName === parsed.selectedSheetName) ?? parsed.sheets[0];
        if (defaultSheet) {
          applySheetToItems(defaultSheet);
        }
      }
    } catch (err: unknown) {
      setWorkbook(null);
      setItems([]);
      setErrorMsg(
        err instanceof Error
          ? `Không thể đọc file Excel: ${err.message}`
          : 'Không thể đọc file Excel. Vui lòng chọn tệp .xlsx, .xls hoặc .csv hợp lệ.'
      );
    } finally {
      setLoading(false);
    }
  };

  const selectedSheet = useMemo(
    () => workbook?.sheets.find((s) => s.sheetName === activeSheetName) ?? null,
    [activeSheetName, workbook]
  );

  const selectedItems = useMemo(() => items.filter((it) => it.selected), [items]);

  const detectedStructure = useMemo(() => {
    if (selectedSheet) return selectedSheet.structure;
    return { maxP1: 0, maxP2: 0, maxP3: 0 };
  }, [selectedSheet]);

  const structureDiffers =
    selectedItems.length > 0 &&
    (detectedStructure.maxP1 !== exam.config.part1Count ||
      detectedStructure.maxP2 !== exam.config.part2Count ||
      detectedStructure.maxP3 !== exam.config.part3Count);

  const hasInvalidCode = selectedItems.some(
    (it) => it.editedCode.replace(/\D/g, '').length !== 4
  );

  const handleConfirm = () => {
    if (selectedItems.length === 0 || hasInvalidCode) return;

    const finalKeys: AnswerKey[] = selectedItems.map((it) => ({
      ...it.key,
      code: it.editedCode.replace(/\D/g, '').slice(0, 4),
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
    <ModalSheet
      open
      onClose={onClose}
      size="lg"
      headerTone="mint"
      title="Import đáp án từ Excel"
      subtitle="Hỗ trợ bảng nhiều mã đề (.xlsx, .xls, .csv) gồm Phần I (ABCD), Phần II (ĐSĐS) và Phần III (điền số)."
      closeLabel="Đóng cửa sổ import Excel"
      footer={
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-ink-muted">
            {selectedItems.length > 0
              ? `Sẵn sàng nhập ${selectedItems.length} mã đề (${selectedItems
                  .map((i) => i.editedCode)
                  .join(', ')})`
              : 'Chọn file Excel chứa bảng đáp án theo cột mã đề.'}
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" size="md" onClick={onClose}>
              Hủy
            </Button>
            <Button
              type="button"
              variant="forest"
              size="md"
              data-testid="confirm-excel-answer-import"
              disabled={selectedItems.length === 0 || hasInvalidCode || loading}
              onClick={handleConfirm}
              icon={<Check className="w-4 h-4" aria-hidden="true" />}
            >
              Nhập {selectedItems.length > 0 ? `${selectedItems.length} mã đề` : 'đáp án'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        {/* Upload Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) void handleFile(dropped);
          }}
          className={`rounded-card border-2 border-dashed p-5 text-center transition ${
            dragActive
              ? 'border-brand bg-mint/70'
              : 'border-border-strong bg-subtle/50 hover:bg-subtle'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void handleFile(f);
            }}
          />

          <div className="mx-auto w-11 h-11 rounded-2xl bg-mint text-brand-text flex items-center justify-center">
            <FileSpreadsheet className="w-5 h-5" aria-hidden="true" />
          </div>
          <p className="mt-3 text-sm font-semibold text-ink">
            {fileName ? `Tệp đang chọn: ${fileName}` : 'Kéo thả file Excel (.xlsx, .xls, .csv) vào đây'}
          </p>
          <p className="mt-1 text-xs text-ink-muted">
            Tự động bỏ qua sheet trống, tách tất cả cột mã đề (1201, 1202…) và phân loại ABCD / ĐSĐS / điền số.
          </p>

          <div className="mt-4 flex items-center justify-center gap-2.5 flex-wrap">
            <Button
              type="button"
              variant="forest"
              size="sm"
              loading={loading}
              onClick={() => fileInputRef.current?.click()}
              icon={<Upload className="w-4 h-4" aria-hidden="true" />}
            >
              Chọn file Excel
            </Button>
            <Button
              type="button"
              variant="surface"
              size="sm"
              onClick={() => void downloadSampleAnswerKeyExcel()}
              icon={<Download className="w-4 h-4" aria-hidden="true" />}
            >
              Tải file Excel mẫu
            </Button>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2.5 p-3.5 rounded-card-sm bg-danger-soft border border-danger/25 text-xs sm:text-sm text-danger font-medium"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Sheet Selector (if multiple non-empty sheets found) */}
        {workbook && workbook.sheets.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-card-sm bg-mint/50 border border-border-mint/70 text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              <CheckCircle2 className="w-4 h-4 text-success shrink-0" aria-hidden="true" />
              <span className="font-semibold text-ink">
                Sheet: <span className="font-mono">{activeSheetName}</span>
              </span>
              <span aria-hidden="true" className="text-border-strong">·</span>
              <span className="text-ink-secondary font-mono tabular-nums">
                {detectedStructure.maxP1} P.I · {detectedStructure.maxP2} P.II · {detectedStructure.maxP3} P.III
              </span>
            </div>

            {workbook.sheets.length > 1 && (
              <div className="flex items-center gap-2">
                <label htmlFor="excel-sheet-select" className="text-ink-secondary font-medium">
                  Đổi sheet:
                </label>
                <select
                  id="excel-sheet-select"
                  value={activeSheetName}
                  onChange={(e) => {
                    const target = workbook.sheets.find((s) => s.sheetName === e.target.value);
                    if (target) applySheetToItems(target);
                  }}
                  className="focus-ring px-2.5 py-1.5 rounded-lg bg-surface border border-border-strong text-xs font-semibold text-ink"
                >
                  {workbook.sheets.map((s) => (
                    <option key={s.sheetName} value={s.sheetName}>
                      {s.sheetName} ({s.keys.length} mã đề)
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        {/* Structure Sync Option */}
        {structureDiffers && (
          <label className="flex items-start gap-2.5 p-3.5 rounded-card-sm bg-warning-soft/70 border border-warning/30 text-xs text-ink cursor-pointer">
            <input
              type="checkbox"
              checked={syncExamConfig}
              onChange={(e) => setSyncExamConfig(e.target.checked)}
              className="mt-0.5 rounded border-border-strong accent-forest"
            />
            <span>
              <strong>Đồng bộ số câu kỳ thi theo file Excel:</strong> đổi từ{' '}
              <span className="font-mono">
                {exam.config.part1Count}/{exam.config.part2Count}/{exam.config.part3Count}
              </span>{' '}
              sang{' '}
              <span className="font-mono font-bold text-brand-text">
                {detectedStructure.maxP1}/{detectedStructure.maxP2}/{detectedStructure.maxP3}
              </span>{' '}
              câu (P.I / P.II / P.III).
            </span>
          </label>
        )}

        {/* Preview List of Parsed Answer Keys */}
        {items.length > 0 && (
          <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
            {items.map((item, idx) => {
              const cleanCode = item.editedCode.replace(/\D/g, '');
              const isExisting = existingCodes.has(cleanCode);
              const isValidCode = cleanCode.length === 4;
              return (
                <div
                  key={`${item.key.code}-${idx}`}
                  className={`rounded-card-sm border p-3.5 space-y-2 transition ${
                    item.selected
                      ? 'border-border-mint bg-surface shadow-card'
                      : 'border-border-subtle bg-subtle/40 opacity-65'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={item.selected}
                        aria-label={`Chọn mã đề ${item.editedCode}`}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setItems((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, selected: checked } : row
                            )
                          );
                        }}
                        className="rounded border-border-strong accent-forest"
                      />
                      <span className="text-xs font-medium text-ink-secondary">Mã đề:</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        value={item.editedCode}
                        onChange={(e) => {
                          const next = e.target.value.replace(/\D/g, '').slice(0, 4);
                          setItems((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, editedCode: next } : row
                            )
                          );
                        }}
                        className={`focus-ring w-20 px-2.5 py-1 text-sm font-mono font-bold rounded-lg border ${
                          isValidCode
                            ? 'border-border-strong bg-subtle text-ink'
                            : 'border-danger bg-danger-soft text-danger'
                        }`}
                      />
                    </div>

                    <StatusBadge tone={isExisting ? 'warning' : 'success'}>
                      {isExisting ? 'Cập nhật mã cũ' : 'Mã đề mới'}
                    </StatusBadge>
                  </div>

                  <div className="text-xs text-ink-secondary space-y-1 font-mono leading-relaxed">
                    <div>
                      <span className="font-sans font-semibold text-ink">P.I:</span>{' '}
                      {formatPart1Preview(item.key)}
                    </div>
                    {detectedStructure.maxP2 > 0 && (
                      <div>
                        <span className="font-sans font-semibold text-ink">P.II:</span>{' '}
                        {formatPart2Preview(item.key)}
                      </div>
                    )}
                    {detectedStructure.maxP3 > 0 && (
                      <div>
                        <span className="font-sans font-semibold text-ink">P.III:</span>{' '}
                        {formatPart3Preview(item.key)}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </ModalSheet>
  );
};
