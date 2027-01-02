import React, { useMemo, useRef, useState } from 'react';
import { CheckCircle2, ClipboardPaste, FileSpreadsheet, Upload, Users } from 'lucide-react';
import type { GradedPaper } from '../types/exam';
import {
  type PhachMappingRow,
  matchPhachMappingsToPapers,
  parsePhachMappingFile,
  parsePhachMappingText,
} from '../utils/phachMatcher';
import { ModalSheet } from './ui/ModalSheet';
import { Button } from './ui/Button';
import { StatusBadge } from './ui/StatusBadge';

interface PhachMatchModalProps {
  papers: GradedPaper[];
  onApplyBatch: (updatedPapers: GradedPaper[]) => void;
  onClose: () => void;
}

export const PhachMatchModal: React.FC<PhachMatchModalProps> = ({
  papers,
  onApplyBatch,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [fileMappings, setFileMappings] = useState<PhachMappingRow[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [overwriteSbd, setOverwriteSbd] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);

  const parsedText = useMemo(() => parsePhachMappingText(pasteText), [pasteText]);
  const activeMappings = fileMappings ?? parsedText.mappings;

  const matchResult = useMemo(
    () => matchPhachMappingsToPapers(papers, activeMappings, { overwriteSbd }),
    [activeMappings, overwriteSbd, papers]
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLoadingFile(true);
    setErrorMsg('');
    try {
      const res = await parsePhachMappingFile(file);
      if (res.mappings.length === 0) {
        setErrorMsg(
          'Không tìm thấy dòng đối chiếu hợp lệ. Hãy kiểm tra tệp có các cột: Số phách, STT, SBD, Họ và tên.'
        );
        setFileMappings(null);
        setFileName('');
      } else {
        setFileMappings(res.mappings);
        setFileName(file.name);
        setPasteText('');
      }
    } catch {
      setErrorMsg('Không đọc được tệp Excel/CSV. Hãy kiểm tra định dạng tệp hoặc copy-dán trực tiếp.');
    } finally {
      setLoadingFile(false);
    }
  };

  return (
    <ModalSheet
      open
      onClose={onClose}
      size="lg"
      headerTone="mint"
      title="Ghép phách tự động"
      subtitle="Nạp bảng đối chiếu (Số phách, STT) để điền SBD & Họ tên thật vào bảng điểm"
      closeLabel="Đóng ghép phách"
      footer={
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <span className="text-xs text-ink-muted">
            Khớp <strong className="font-mono text-ink">{matchResult.matchedCount}</strong> /{' '}
            <strong className="font-mono text-ink">{papers.length}</strong> bài
            {matchResult.unmatchedCount > 0 ? ` · ${matchResult.unmatchedCount} bài chưa khớp` : ''}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="md" onClick={onClose}>
              Hủy
            </Button>
            <Button
              type="button"
              variant="lime"
              size="md"
              data-testid="apply-phach-match-btn"
              disabled={matchResult.matchedCount === 0}
              onClick={() => {
                onApplyBatch(matchResult.updatedPapers);
                onClose();
              }}
              icon={<CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
            >
              Áp dụng ghép phách ({matchResult.matchedCount})
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Step 1: Upload Excel OR Paste */}
        <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-xl bg-subtle/80 border border-border-subtle">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-ink">
              Chọn tệp Excel (.xlsx / .csv) hoặc dán bảng phách từ Excel
            </p>
            <p className="text-[11px] text-ink-muted mt-0.5">
              Hỗ trợ các cột: <span className="font-mono">Số phách</span>,{' '}
              <span className="font-mono">STT</span>, <span className="font-mono">SBD</span>,{' '}
              <span className="font-mono">Họ và tên</span> (không phân biệt hoa thường hay số 0 đầu).
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={handleFileChange}
            />
            <Button
              type="button"
              variant="mint"
              size="sm"
              loading={loadingFile}
              onClick={() => fileInputRef.current?.click()}
              icon={<FileSpreadsheet className="w-4 h-4" aria-hidden="true" />}
            >
              Nạp tệp Excel
            </Button>
          </div>
        </div>

        {fileName && fileMappings && (
          <div className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-success-soft border border-success/30 text-xs">
            <span className="inline-flex items-center gap-1.5 text-ink font-medium truncate">
              <Upload className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
              Đã nạp <strong>{fileMappings.length}</strong> dòng từ{' '}
              <span className="font-mono truncate">{fileName}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setFileMappings(null);
                setFileName('');
              }}
              className="text-ink-secondary hover:text-ink underline text-[11px] shrink-0 cursor-pointer"
            >
              Xóa tệp
            </button>
          </div>
        )}

        {!fileMappings && (
          <div className="space-y-1.5">
            <label
              htmlFor="phach-paste-input"
              className="flex items-center gap-1.5 text-xs font-semibold text-ink-secondary"
            >
              <ClipboardPaste className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Hoặc dán trực tiếp từ Excel (Ctrl+C → Ctrl+V)</span>
            </label>
            <textarea
              id="phach-paste-input"
              rows={5}
              value={pasteText}
              onChange={(e) => {
                setErrorMsg('');
                setPasteText(e.target.value);
              }}
              placeholder={
                'Số phách\tSTT\tSBD\tHọ và tên\nX07\t01\t25001234\tTrần Thị Diệp Hải Dung\nX07\t02\t25001235\tNguyễn Văn An'
              }
              className="focus-ring w-full rounded-xl bg-subtle border border-border-subtle p-3 font-mono text-xs text-ink placeholder:text-ink-muted"
            />
          </div>
        )}

        <label className="flex items-center gap-2.5 text-xs text-ink-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={overwriteSbd}
            onChange={(e) => setOverwriteSbd(e.target.checked)}
            className="h-4 w-4 accent-brand cursor-pointer"
          />
          <span>
            Cập nhật cột <strong>Số báo danh</strong> bằng SBD thật từ bảng phách (vẫn giữ nguyên{' '}
            <strong>Số phách</strong> &amp; <strong>STT</strong> gốc khi xuất Excel)
          </span>
        </label>

        {errorMsg && (
          <p role="alert" className="text-xs font-semibold text-danger">
            {errorMsg}
          </p>
        )}

        {/* Preview matched rows */}
        {activeMappings.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-ink inline-flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-brand-text" aria-hidden="true" />
                <span>Xem trước kết quả ghép phách</span>
              </h4>
              <div className="flex items-center gap-1.5">
                <StatusBadge tone={matchResult.matchedCount > 0 ? 'success' : 'warning'} size="sm">
                  Khớp {matchResult.matchedCount} bài
                </StatusBadge>
                {matchResult.unmatchedCount > 0 && (
                  <StatusBadge tone="ochre" size="sm">
                    Chưa khớp {matchResult.unmatchedCount}
                  </StatusBadge>
                )}
              </div>
            </div>

            {matchResult.previewRows.length > 0 ? (
              <div className="max-h-56 overflow-y-auto rounded-xl border border-border-subtle">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-subtle text-ink-secondary border-b border-border-subtle">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Phách / STT</th>
                      <th className="px-3 py-2 font-semibold">SBD mới</th>
                      <th className="px-3 py-2 font-semibold">Họ và tên</th>
                      <th className="px-3 py-2 font-semibold text-right">Điểm</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle/70">
                    {matchResult.previewRows.map((row) => (
                      <tr key={row.paperId} className="hover:bg-subtle/40">
                        <td className="px-3 py-1.5 font-mono font-semibold text-ink">
                          {row.soPhach}
                          {row.soThuTu ? ` · #${row.soThuTu}` : ''}
                        </td>
                        <td className="px-3 py-1.5 font-mono text-brand-text font-semibold">
                          {row.newSbd}
                        </td>
                        <td className="px-3 py-1.5 text-ink">{row.newName || '—'}</td>
                        <td className="px-3 py-1.5 font-mono text-right font-bold text-ochre tabular-nums">
                          {row.score.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-ink-muted p-3 rounded-xl bg-subtle/60 border border-border-subtle">
                Chưa bài nào khớp với {activeMappings.length} dòng đã nạp. Hãy kiểm tra lại cột{' '}
                <strong>Số phách</strong> và <strong>STT</strong> có khớp với các bài đã chấm hay chưa.
              </p>
            )}
          </div>
        )}
      </div>
    </ModalSheet>
  );
};
