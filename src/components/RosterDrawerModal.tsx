import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  FileSpreadsheet,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { Exam } from '../types/exam';
import { normalizeSbd, parseClassRosterFile } from '../utils/excelExport';
import { computeRosterProgress, parseRosterText } from '../utils/rosterUtils';

interface RosterDrawerModalProps {
  exam: Exam;
  onUpdateRoster: (roster: Record<string, string> | undefined) => void;
  onClose: () => void;
}

export const RosterDrawerModal: React.FC<RosterDrawerModalProps> = ({
  exam,
  onUpdateRoster,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [search, setSearch] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [newSbd, setNewSbd] = useState('');
  const [newName, setNewName] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedMissing, setCopiedMissing] = useState(false);

  const roster = exam.roster ?? {};
  const progress = useMemo(
    () => computeRosterProgress(exam.roster, exam.papers),
    [exam.roster, exam.papers]
  );

  const missingKeySet = useMemo(
    () => new Set(progress.missingStudents.map((m) => m.sbd)),
    [progress.missingStudents]
  );

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return Object.entries(roster)
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .filter(([sbd, name]) => {
        if (!q) return true;
        return sbd.toLowerCase().includes(q) || name.toLowerCase().includes(q);
      });
  }, [roster, search]);

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = await parseClassRosterFile(file);
      const count = Object.keys(parsed.roster).length;
      if (count === 0) {
        setNotice('Không đọc được cột SBD và Họ tên trong tệp này.');
        return;
      }
      onUpdateRoster({ ...roster, ...parsed.roster });
      setNotice(`Đã nạp ${count} học sinh từ "${file.name}" và tự động ghép tên vào các bài đã chấm.`);
    } catch {
      setNotice('Không thể đọc tệp Excel/CSV này. Vui lòng thử lưu dạng .xlsx hoặc dán danh sách.');
    }
  };

  const handleApplyPaste = () => {
    const parsed = parseRosterText(pasteText);
    const count = Object.keys(parsed).length;
    if (count === 0) {
      setNotice('Không tìm thấy dòng hợp lệ. Hãy nhập dạng "SBD - Họ và tên" trên mỗi dòng.');
      return;
    }
    onUpdateRoster({ ...roster, ...parsed });
    setPasteText('');
    setShowPasteBox(false);
    setNotice(`Đã thêm ${count} học sinh từ danh sách dán nhanh.`);
  };

  const handleAddSingle = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSbd = normalizeSbd(newSbd);
    const cleanName = newName.trim();
    if (cleanSbd.length < 2 || !cleanName) {
      setNotice('Nhập SBD (ít nhất 2 chữ số) và Họ tên học sinh.');
      return;
    }
    onUpdateRoster({ ...roster, [cleanSbd]: cleanName });
    setNewSbd('');
    setNewName('');
    setNotice(`Đã thêm ${cleanSbd} · ${cleanName}.`);
  };

  const handleRemoveOne = (sbd: string) => {
    const next = { ...roster };
    delete next[sbd];
    onUpdateRoster(Object.keys(next).length > 0 ? next : undefined);
  };

  const handleCopyMissing = async () => {
    if (progress.missingStudents.length === 0) return;
    const text = [
      `Danh sách chưa chấm bài (${exam.name} — còn ${progress.missingStudents.length}/${progress.totalStudents}):`,
      ...progress.missingStudents.map((s, idx) => `${idx + 1}. ${s.sbd} - ${s.name}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMissing(true);
      window.setTimeout(() => setCopiedMissing(false), 2000);
    } catch {
      setNotice('Không thể sao chép tự động trên trình duyệt này.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/45 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="roster-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-2xl max-h-[90vh] bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 sm:hidden shrink-0" />

        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 id="roster-modal-title" className="text-base sm:text-lg font-bold text-slate-900">
              Danh sách lớp
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {exam.name} ·{' '}
              {progress.totalStudents > 0
                ? `Đã chấm ${progress.gradedFromRosterCount}/${progress.totalStudents} học sinh`
                : 'Chưa nạp danh sách lớp'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng quản lý danh sách lớp"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Import actions */}
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => void handleUploadFile(e)}
              className="hidden"
            />
            <button
              type="button"
              data-testid="roster-upload-excel-btn"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition whitespace-nowrap"
            >
              <FileSpreadsheet className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Tải file Excel / CSV</span>
            </button>
            <button
              type="button"
              data-testid="roster-toggle-paste-btn"
              onClick={() => setShowPasteBox((v) => !v)}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition whitespace-nowrap"
            >
              <ClipboardPaste className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Dán danh sách nhanh</span>
            </button>

            {progress.missingStudents.length > 0 && (
              <button
                type="button"
                onClick={() => void handleCopyMissing()}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition whitespace-nowrap sm:ml-auto"
              >
                {copiedMissing ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{copiedMissing ? 'Đã sao chép' : `Copy ${progress.missingStudents.length} em chưa chấm`}</span>
              </button>
            )}
          </div>

          {/* Quick paste box */}
          {showPasteBox && (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-3">
              <label htmlFor="roster-paste-area" className="block text-xs font-medium text-slate-700">
                Dán trực tiếp từ Excel hoặc nhập mỗi dòng dạng <span className="font-mono">SBD - Họ và tên</span>:
              </label>
              <textarea
                id="roster-paste-area"
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={'24010589 - Nguyễn Minh Anh\n24010590 - Trần Gia Bảo\n24010591 - Lê Thu Hà'}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-[#0D5C63] font-mono"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowPasteBox(false)}
                  className="min-h-[40px] px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/60 rounded-lg"
                >
                  Đóng
                </button>
                <button
                  type="button"
                  data-testid="roster-apply-paste-btn"
                  onClick={handleApplyPaste}
                  className="min-h-[40px] px-4 py-1.5 text-xs font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-lg"
                >
                  Áp dụng danh sách
                </button>
              </div>
            </div>
          )}

          {/* Add single student inline */}
          <form onSubmit={handleAddSingle} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              inputMode="numeric"
              value={newSbd}
              onChange={(e) => setNewSbd(e.target.value)}
              placeholder="SBD (vd: 24010592)"
              aria-label="Số báo danh học sinh mới"
              className="sm:w-44 min-h-[44px] px-3.5 py-2 text-sm font-mono bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
            />
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Họ và tên học sinh..."
              aria-label="Họ và tên học sinh mới"
              className="flex-1 min-h-[44px] px-3.5 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 text-sm font-semibold text-[#0D5C63] bg-[#0D5C63]/8 hover:bg-[#0D5C63]/14 rounded-xl transition whitespace-nowrap"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Thêm</span>
            </button>
          </form>

          {notice && (
            <p role="status" className="text-xs font-medium text-[#0D5C63]">
              {notice}
            </p>
          )}

          {/* Student list */}
          {progress.totalStudents === 0 ? (
            <div className="py-10 text-center space-y-2 border-t border-slate-100">
              <Users className="w-8 h-8 text-slate-300 mx-auto" aria-hidden="true" />
              <p className="text-sm font-semibold text-slate-800">Chưa có danh sách lớp</p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                Tải file Excel danh sách SBD & Họ tên để tự điền tên khi quét phiếu và biết ngay học sinh nào chưa nộp bài.
              </p>
            </div>
          ) : (
            <div className="space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="relative flex-1">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={`Tìm trong ${progress.totalStudents} học sinh...`}
                    className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0D5C63]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateRoster(undefined);
                    setNotice('Đã xóa toàn bộ danh sách lớp của kỳ thi này.');
                  }}
                  className="text-xs font-medium text-rose-600 hover:text-rose-700 px-2 py-1.5 self-end sm:self-auto whitespace-nowrap"
                >
                  Xóa toàn bộ
                </button>
              </div>

              <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl overflow-hidden max-h-[320px] overflow-y-auto">
                {filteredEntries.map(([sbd, name]) => {
                  const isMissing = missingKeySet.has(sbd);
                  return (
                    <div
                      key={sbd}
                      className="px-4 py-2.5 flex items-center justify-between gap-3 text-sm bg-white"
                    >
                      <div className="min-w-0 flex items-center gap-3">
                        <span className="font-mono tabular-nums text-xs font-semibold text-slate-700 w-24 shrink-0">
                          {sbd}
                        </span>
                        <span className="text-slate-900 truncate">{name}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-xs font-medium whitespace-nowrap ${
                            isMissing ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {isMissing ? 'Chưa chấm' : 'Đã chấm'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveOne(sbd)}
                          aria-label={`Xóa ${name} khỏi danh sách`}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-rose-600 rounded-lg transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
