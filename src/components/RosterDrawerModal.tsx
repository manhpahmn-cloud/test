import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ClipboardPaste,
  Copy,
  FileSpreadsheet,
  FolderOpen,
  Pencil,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { Exam, SavedClassRoster } from '../types/exam';
import { parseClassRosterFile } from '../utils/excelExport';
import { computeRosterProgress, normalizeSbd, parseRosterText } from '../utils/rosterUtils';
import { useVirtualList } from '../hooks/useVirtualList';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { ModalSheet } from './ui/ModalSheet';
import { SegmentedTabs } from './ui/SegmentedTabs';
import { StatusBadge } from './ui/StatusBadge';
import { Button } from './ui/Button';

interface RosterDrawerModalProps {
  exam: Exam;
  savedClassRosters?: SavedClassRoster[];
  linkedClassIds?: string[];
  onUpdateRoster: (roster: Record<string, string> | undefined) => void;
  onUpsertSavedClass?: (
    name: string,
    students: Record<string, string>,
    existingId?: string
  ) => SavedClassRoster | null;
  onDeleteSavedClass?: (classId: string) => void;
  onApplySavedClasses?: (classIds: string[], applyMode?: 'merge' | 'replace') => void;
  onClose: () => void;
}

export const RosterDrawerModal: React.FC<RosterDrawerModalProps> = ({
  exam,
  savedClassRosters = [],
  linkedClassIds = [],
  onUpdateRoster,
  onUpsertSavedClass,
  onDeleteSavedClass,
  onApplySavedClasses,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'missing' | 'graded'>('all');
  const [editingSbd, setEditingSbd] = useState<string | null>(null);
  const [editDraftSbd, setEditDraftSbd] = useState('');
  const [editDraftName, setEditDraftName] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [newSbd, setNewSbd] = useState('');
  const [newName, setNewName] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedMissing, setCopiedMissing] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [saveClassName, setSaveClassName] = useState('');
  const [pendingDeleteClass, setPendingDeleteClass] = useState<SavedClassRoster | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const deferredSearch = useDeferredValue(search);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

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
    const q = deferredSearch.trim().toLowerCase();
    return Object.entries(roster)
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .filter(([sbd, name]) => {
        const isMissing = missingKeySet.has(sbd);
        if (statusFilter === 'missing' && !isMissing) return false;
        if (statusFilter === 'graded' && isMissing) return false;
        if (!q) return true;
        return sbd.toLowerCase().includes(q) || name.toLowerCase().includes(q);
      });
  }, [roster, deferredSearch, statusFilter, missingKeySet]);

  const rosterVirtual = useVirtualList(filteredEntries, {
    itemHeight: 52,
    overscan: 10,
    initialCount: 30,
  });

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
    if (editingSbd === sbd) {
      setEditingSbd(null);
    }
  };

  const handleStartInlineEdit = (sbd: string, name: string) => {
    setEditingSbd(sbd);
    setEditDraftSbd(sbd);
    setEditDraftName(name);
  };

  const handleSaveInlineEdit = (originalSbd: string) => {
    const cleanSbd = normalizeSbd(editDraftSbd);
    const cleanName = editDraftName.trim();
    if (cleanSbd.length < 2 || !cleanName) {
      setNotice('SBD phải có ít nhất 2 chữ số và Họ tên không được để trống.');
      return;
    }
    const next = { ...roster };
    if (cleanSbd !== originalSbd) {
      delete next[originalSbd];
    }
    next[cleanSbd] = cleanName;
    onUpdateRoster(next);
    setEditingSbd(null);
    setNotice(`Đã cập nhật ${cleanSbd} · ${cleanName}.`);
  };

  const handleSaveCurrentAsClass = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpsertSavedClass) return;
    const cleanName = saveClassName.trim();
    if (!cleanName) {
      setNotice('Nhập tên lớp trước khi lưu vào Kho (ví dụ: 12A1).');
      return;
    }
    if (progress.totalStudents === 0) {
      setNotice('Cần có ít nhất 1 học sinh trong danh sách hiện tại để lưu lớp.');
      return;
    }
    const existing = savedClassRosters.find(
      (c) => c.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    const saved = onUpsertSavedClass(cleanName, roster, existing?.id);
    if (saved) {
      if (onApplySavedClasses && !linkedClassIds.includes(saved.id)) {
        onApplySavedClasses([...linkedClassIds, saved.id], 'merge');
      }
      setSaveClassName('');
      setNotice(
        existing
          ? `Đã cập nhật lớp "${saved.name}" (${Object.keys(saved.students).length} HS) trong Kho Danh sách.`
          : `Đã lưu lớp "${saved.name}" (${Object.keys(saved.students).length} HS) vào Kho dùng chung cho mọi kỳ thi.`
      );
    }
  };

  const handleLoadSavedClass = (cls: SavedClassRoster, mode: 'merge' | 'replace') => {
    if (onApplySavedClasses) {
      const nextIds =
        mode === 'replace'
          ? [cls.id]
          : Array.from(new Set([...linkedClassIds, cls.id]));
      onApplySavedClasses(nextIds, mode);
    } else {
      onUpdateRoster(mode === 'replace' ? { ...cls.students } : { ...roster, ...cls.students });
    }
    setNotice(
      mode === 'replace'
        ? `Đã thay thế bằng danh sách lớp "${cls.name}" (${Object.keys(cls.students).length} HS).`
        : `Đã nạp gộp lớp "${cls.name}" (${Object.keys(cls.students).length} HS) vào kỳ thi này.`
    );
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
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedMissing(false);
      }, 2000);
    } catch {
      setNotice('Không thể sao chép tự động trên trình duyệt này.');
    }
  };

  return (
    <>
      <ModalSheet
        open
        onClose={onClose}
        size="lg"
        title="Danh sách lớp"
        subtitle={`${exam.name} · ${
          progress.totalStudents > 0
            ? `Đã chấm ${progress.gradedFromRosterCount}/${progress.totalStudents} học sinh`
            : 'Chưa nạp danh sách lớp'
        }`}
        closeLabel="Đóng quản lý danh sách lớp"
        bodyClassName="space-y-5"
      >
        {/* Import actions */}
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={(e) => void handleUploadFile(e)}
            className="hidden"
          />
          <Button
            type="button"
            variant="primary"
            size="md"
            data-testid="roster-upload-excel-btn"
            onClick={() => fileInputRef.current?.click()}
            icon={<FileSpreadsheet className="w-4 h-4" aria-hidden="true" />}
          >
            Tải file Excel / CSV
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="md"
            data-testid="roster-toggle-paste-btn"
            onClick={() => setShowPasteBox((v) => !v)}
            icon={<ClipboardPaste className="w-4 h-4" aria-hidden="true" />}
          >
            Dán danh sách nhanh
          </Button>

          {progress.missingStudents.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={() => void handleCopyMissing()}
              icon={
                copiedMissing ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                )
              }
              className="text-xs sm:ml-auto"
            >
              {copiedMissing ? 'Đã sao chép' : `Copy ${progress.missingStudents.length} em chưa chấm`}
            </Button>
          )}
        </div>

        {/* Quick paste box */}
        {showPasteBox && (
          <div className="p-4 rounded-xl bg-subtle border border-border-subtle space-y-3">
            <label htmlFor="roster-paste-area" className="block text-xs font-medium text-ink-secondary">
              Dán trực tiếp từ Excel hoặc nhập mỗi dòng dạng <span className="font-mono">SBD - Họ và tên</span>:
            </label>
            <textarea
              id="roster-paste-area"
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={'24010589 - Nguyễn Minh Anh\n24010590 - Trần Gia Bảo\n24010591 - Lê Thu Hà'}
              className="focus-ring w-full px-3 py-2 text-base sm:text-sm bg-surface text-ink border border-border-subtle rounded-xl focus:border-brand font-mono"
            />
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowPasteBox(false)}>
                Đóng
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="roster-apply-paste-btn"
                onClick={handleApplyPaste}
              >
                Áp dụng danh sách
              </Button>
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
            className="focus-ring sm:w-44 min-h-[44px] px-3.5 py-2 text-base sm:text-sm font-mono bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
          />
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Họ và tên học sinh..."
            aria-label="Họ và tên học sinh mới"
            className="focus-ring flex-1 min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
          />
          <button
            type="submit"
            className="focus-ring inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 text-sm font-semibold text-brand-text bg-brand-soft hover:opacity-90 rounded-xl transition whitespace-nowrap"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Thêm</span>
          </button>
        </form>

        {notice && (
          <p role="status" className="text-xs font-medium text-brand-text">
            {notice}
          </p>
        )}

        {/* Reusable Class Roster Library */}
        {(onUpsertSavedClass || savedClassRosters.length > 0) && (
          <div
            data-testid="saved-class-library"
            className="p-4 rounded-2xl bg-subtle/70 border border-border-subtle space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-brand-text" aria-hidden="true" />
                <div>
                  <h3 className="text-xs font-semibold text-ink">
                    Kho Danh sách Lớp dùng lại ({savedClassRosters.length})
                  </h3>
                  <p className="text-[11px] text-ink-muted">
                    Lưu lớp 12A1, 12A2... một lần để dùng chung cho mọi kỳ thi & so sánh điểm giữa các lớp.
                  </p>
                </div>
              </div>
            </div>

            {onUpsertSavedClass && progress.totalStudents > 0 && (
              <form onSubmit={handleSaveCurrentAsClass} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={saveClassName}
                  onChange={(e) => setSaveClassName(e.target.value)}
                  placeholder="Đặt tên lớp để lưu (vd: 12A1)..."
                  aria-label="Tên lớp lưu vào kho"
                  data-testid="save-class-name-input"
                  className="focus-ring flex-1 min-h-[40px] px-3 py-1.5 text-base sm:text-xs bg-surface text-ink border border-border-subtle rounded-xl focus:border-brand"
                />
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  data-testid="save-class-roster-btn"
                  icon={<BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />}
                >
                  Lưu lớp hiện tại ({progress.totalStudents} HS)
                </Button>
              </form>
            )}

            {savedClassRosters.length > 0 ? (
              <div className="space-y-1.5">
                {savedClassRosters.map((cls) => {
                  const count = Object.keys(cls.students).length;
                  const isLinked = linkedClassIds.includes(cls.id);
                  return (
                    <div
                      key={cls.id}
                      className="px-3 py-2 rounded-xl bg-surface border border-border-subtle flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold text-ink truncate">{cls.name}</span>
                        <span className="text-[11px] font-mono tabular-nums text-ink-muted">
                          {count} HS
                        </span>
                        {isLinked && <StatusBadge tone="brand">Đang gắn</StatusBadge>}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleLoadSavedClass(cls, 'merge')}
                          className="focus-ring min-h-[32px] px-2.5 py-1 text-[11px] font-semibold text-brand-text bg-brand-soft hover:opacity-90 rounded-lg transition whitespace-nowrap"
                        >
                          Nạp gộp
                        </button>
                        <button
                          type="button"
                          onClick={() => handleLoadSavedClass(cls, 'replace')}
                          className="focus-ring min-h-[32px] px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink bg-subtle hover:bg-subtle/80 rounded-lg transition whitespace-nowrap"
                        >
                          Thay thế
                        </button>
                        {onDeleteSavedClass && (
                          <button
                            type="button"
                            onClick={() => setPendingDeleteClass(cls)}
                            aria-label={`Xóa lớp ${cls.name} khỏi kho`}
                            className="focus-ring min-h-[32px] min-w-[32px] flex items-center justify-center text-ink-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px] text-ink-muted">
                Chưa có lớp nào trong kho. Nạp danh sách lớp ở trên rồi bấm &ldquo;Lưu lớp hiện tại&rdquo;.
              </p>
            )}
          </div>
        )}

        {/* Student list */}
        {progress.totalStudents === 0 ? (
          <div className="py-10 text-center space-y-2 border-t border-border-subtle">
            <Users className="w-8 h-8 text-ink-muted mx-auto" aria-hidden="true" />
            <p className="text-sm font-semibold text-ink">Chưa có danh sách lớp</p>
            <p className="text-xs text-ink-muted max-w-sm mx-auto leading-relaxed">
              Tải file Excel danh sách SBD & Họ tên để tự điền tên khi quét phiếu và biết ngay học sinh nào chưa nộp bài.
            </p>
          </div>
        ) : (
          <div className="space-y-3 border-t border-border-subtle pt-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <SegmentedTabs
                layoutId="roster-status-tabs"
                ariaLabel="Lọc trạng thái học sinh trong danh sách lớp"
                size="sm"
                value={statusFilter}
                onChange={setStatusFilter}
                tabs={[
                  { id: 'all', label: `Tất cả (${progress.totalStudents})`, testId: 'roster-filter-all' },
                  { id: 'missing', label: `Chưa chấm (${progress.missingStudents.length})`, testId: 'roster-filter-missing', tone: 'warning' },
                  { id: 'graded', label: `Đã chấm (${progress.gradedFromRosterCount})`, testId: 'roster-filter-graded' },
                ]}
              />
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="focus-ring min-h-[40px] text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 rounded-lg px-2.5 py-1.5 self-end sm:self-auto whitespace-nowrap transition"
              >
                Xóa toàn bộ
              </button>
            </div>

            <div className="relative">
              <Search
                className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Tìm trong ${progress.totalStudents} học sinh...`}
                className="focus-ring w-full min-h-[42px] pl-9 pr-3 py-1.5 text-base sm:text-sm bg-subtle text-ink border border-border-subtle rounded-xl focus:bg-surface focus:border-brand"
              />
            </div>

            <div
              ref={rosterVirtual.containerRef}
              onScroll={rosterVirtual.onScroll}
              className="divide-y divide-border-subtle border border-border-subtle rounded-xl overflow-hidden max-h-[320px] overflow-y-auto bg-surface"
            >
              {rosterVirtual.topPadding > 0 && (
                <div style={{ height: rosterVirtual.topPadding }} aria-hidden="true" />
              )}
              {rosterVirtual.virtualItems.map(({ item: [sbd, name] }) => {
                const isMissing = missingKeySet.has(sbd);
                const isEditing = editingSbd === sbd;
                return (
                  <div
                    key={sbd}
                    className="px-4 py-2.5 flex items-center justify-between gap-2.5 text-sm bg-surface"
                  >
                    {isEditing ? (
                      <div className="flex-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 min-w-0">
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label="Sửa SBD"
                          value={editDraftSbd}
                          onChange={(e) => setEditDraftSbd(e.target.value)}
                          className="focus-ring sm:w-28 min-h-[38px] px-2.5 py-1 text-base sm:text-xs font-mono bg-subtle text-ink border border-border-strong rounded-lg"
                        />
                        <input
                          type="text"
                          aria-label="Sửa Họ tên"
                          value={editDraftName}
                          onChange={(e) => setEditDraftName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSaveInlineEdit(sbd);
                            } else if (e.key === 'Escape') {
                              setEditingSbd(null);
                            }
                          }}
                          className="focus-ring flex-1 min-h-[38px] px-2.5 py-1 text-base sm:text-sm bg-subtle text-ink border border-border-strong rounded-lg"
                        />
                        <div className="flex items-center gap-1 justify-end shrink-0">
                          <button
                            type="button"
                            onClick={() => handleSaveInlineEdit(sbd)}
                            aria-label="Lưu sửa học sinh"
                            className="focus-ring min-h-[38px] min-w-[38px] flex items-center justify-center text-white bg-brand hover:bg-brand-hover rounded-lg transition"
                          >
                            <Check className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSbd(null)}
                            aria-label="Hủy sửa"
                            className="focus-ring min-h-[38px] min-w-[38px] flex items-center justify-center text-ink-muted hover:bg-subtle rounded-lg transition"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="min-w-0 flex items-center gap-3">
                          <span className="font-mono tabular-nums text-xs font-semibold text-ink-secondary w-24 shrink-0">
                            {sbd}
                          </span>
                          <span className="text-ink truncate">{name}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <StatusBadge tone={isMissing ? 'warning' : 'success'} className="mr-1">
                            {isMissing ? 'Chưa chấm' : 'Đã chấm'}
                          </StatusBadge>
                          <button
                            type="button"
                            onClick={() => handleStartInlineEdit(sbd, name)}
                            aria-label={`Sửa ${name}`}
                            className="focus-ring min-h-[36px] min-w-[36px] flex items-center justify-center text-ink-muted hover:text-brand-text hover:bg-brand-soft rounded-lg transition"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveOne(sbd)}
                            aria-label={`Xóa ${name} khỏi danh sách`}
                            className="focus-ring min-h-[36px] min-w-[36px] flex items-center justify-center text-ink-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
              {rosterVirtual.bottomPadding > 0 && (
                <div style={{ height: rosterVirtual.bottomPadding }} aria-hidden="true" />
              )}
              {filteredEntries.length === 0 && (
                <div className="p-6 text-center text-xs text-ink-muted bg-surface">
                  Không có học sinh nào khớp bộ lọc hiện tại.
                </div>
              )}
            </div>
          </div>
        )}
      </ModalSheet>

      <ConfirmDialog
        open={confirmClearAll}
        title="Xóa toàn bộ danh sách lớp?"
        description={`Toàn bộ ${progress.totalStudents} học sinh trong danh sách lớp của kỳ thi "${exam.name}" sẽ bị gỡ bỏ. Các bài đã chấm vẫn được giữ nguyên.`}
        confirmLabel="Xóa danh sách"
        onCancel={() => setConfirmClearAll(false)}
        onConfirm={() => {
          onUpdateRoster(undefined);
          if (onApplySavedClasses) {
            onApplySavedClasses([], 'replace');
          }
          setNotice('Đã xóa toàn bộ danh sách lớp của kỳ thi này.');
          setConfirmClearAll(false);
        }}
      />

      <ConfirmDialog
        open={pendingDeleteClass !== null}
        title="Xóa lớp khỏi Kho Danh sách?"
        description={
          pendingDeleteClass
            ? `Lớp "${pendingDeleteClass.name}" (${Object.keys(pendingDeleteClass.students).length} HS) sẽ bị xóa khỏi Kho dùng chung. Danh sách đã nạp vào các kỳ thi cũ vẫn được giữ nguyên.`
            : ''
        }
        confirmLabel="Xóa khỏi Kho"
        onCancel={() => setPendingDeleteClass(null)}
        onConfirm={() => {
          if (pendingDeleteClass && onDeleteSavedClass) {
            onDeleteSavedClass(pendingDeleteClass.id);
            setNotice(`Đã xóa lớp "${pendingDeleteClass.name}" khỏi Kho Danh sách.`);
          }
          setPendingDeleteClass(null);
        }}
      />
    </>
  );
};
