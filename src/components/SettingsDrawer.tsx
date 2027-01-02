import React, { useRef, useState } from 'react';
import {
  Cloud,
  CloudOff,
  Download,
  ExternalLink,
  HardDrive,
  LayoutGrid,
  Loader2,
  LogIn,
  LogOut,
  Moon,
  RefreshCw,
  Sun,
  Upload,
} from 'lucide-react';
import type { CloudSyncStatus, SyncProgressState } from '../types/exam';
import type { BackupRestoreMode } from '../utils/backupRestore';
import type { ThemeMode } from '../hooks/useThemeMode';
import { PWAInstallButton } from './PWAInstallButton';
import { ModalSheet } from './ui/ModalSheet';
import { Button } from './ui/Button';
import { StatusBadge } from './ui/StatusBadge';

const TEMPLATE_PDF_URL = '/assets/aistudio/Bo___GD_2025_-_CV1239____en_tra__ng_TL_30aa5f3d.pdf';

interface SettingsDrawerProps {
  templateCount: number;
  vaultInfo: {
    imageCount: number;
    sourceCount?: number;
    approxMb: number;
    sourceApproxMb?: number;
  };
  cloudUserEmail: string | null;
  signingIn?: boolean;
  syncStatus: CloudSyncStatus;
  syncError: string;
  lastSyncedAt: string | null;
  syncProgress?: SyncProgressState | null;
  pendingSyncCount?: number;
  autoSyncEnabled?: boolean;
  syncThumbnailsToCloud?: boolean;
  quotaPausedUntil?: number;
  theme?: ThemeMode;
  onSetTheme?: (next: ThemeMode) => void;
  onSetAutoSyncEnabled?: (enabled: boolean) => void;
  onSetSyncThumbnailsToCloud?: (enabled: boolean) => void;
  onSignInGoogle: () => void;
  onSignOutCloud: () => void;
  onSyncNow: () => void;
  onForceFullSync?: () => void;
  onSyncThumbnailsNow?: () => Promise<{
    ok: boolean;
    uploadedCount: number;
    downloadedCount: number;
    skippedCount: number;
    skippedExams?: number;
    error?: string;
  }>;
  onExportBackup: () => string;
  onImportBackup: (
    rawText: string,
    mode?: BackupRestoreMode
  ) => Promise<{ ok: true; examCount: number; templateCount: number } | { ok: false; error: string }>;
  onCleanupVaultOrphans?: () => Promise<{ deletedCount: number; freedApproxMb: number }>;
  onCleanupVaultHighResSources?: (
    keepActiveExamOnly?: boolean
  ) => Promise<{ deletedCount: number; freedApproxMb: number }>;
  onOpenTemplateStudio: () => void;
  onClose: () => void;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  templateCount,
  vaultInfo,
  cloudUserEmail,
  signingIn = false,
  syncStatus,
  syncError,
  lastSyncedAt,
  syncProgress = null,
  pendingSyncCount = 0,
  autoSyncEnabled = true,
  syncThumbnailsToCloud = false,
  quotaPausedUntil = 0,
  theme = 'dark',
  onSetTheme,
  onSetAutoSyncEnabled,
  onSetSyncThumbnailsToCloud,
  onSignInGoogle,
  onSignOutCloud,
  onSyncNow,
  onForceFullSync,
  onSyncThumbnailsNow,
  onExportBackup,
  onImportBackup,
  onCleanupVaultOrphans,
  onCleanupVaultHighResSources,
  onOpenTemplateStudio,
  onClose,
}) => {
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const [restoreMode, setRestoreMode] = useState<BackupRestoreMode>('merge');
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [thumbSyncBusy, setThumbSyncBusy] = useState(false);
  const [thumbSyncNotice, setThumbSyncNotice] = useState('');
  const [backupNotice, setBackupNotice] = useState('');
  const [backupError, setBackupError] = useState('');
  const isDark = theme === 'dark';
  const isQuotaPaused = quotaPausedUntil > Date.now();

  return (
    <ModalSheet
      open
      onClose={onClose}
      size="drawer"
      headerTone="mint"
      title="Cài đặt & Dữ liệu"
      subtitle="Giao diện, đồng bộ, sao lưu và mẫu phiếu"
      closeLabel="Đóng Cài đặt"
      bodyClassName="p-0 divide-y divide-border-subtle"
    >
      {/* 0. Appearance / Low-Light Mode */}
      {onSetTheme && (
        <section className="p-6 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-ink">Giao diện phòng chấm</h3>
              <p className="mt-0.5 text-xs text-ink-muted leading-relaxed">
                Nền tối giúp giảm chói khi chấm bài trong phòng thiếu sáng.
              </p>
            </div>
            <StatusBadge tone={isDark ? 'ochre' : 'mint'} size="sm">
              {isDark ? 'Nền tối' : 'Nền sáng'}
            </StatusBadge>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="theme-toggle-btn"
              aria-pressed={isDark}
              onClick={() => onSetTheme(isDark ? 'light' : 'dark')}
              className="focus-ring flex-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-ink bg-subtle hover:bg-mint border border-border-subtle rounded-xl transition whitespace-nowrap cursor-pointer"
            >
              {isDark ? (
                <>
                  <Sun className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />
                  <span>Chuyển sang nền Sáng</span>
                </>
              ) : (
                <>
                  <Moon className="w-4 h-4 text-brand-text shrink-0" aria-hidden="true" />
                  <span>Bật chế độ Tối</span>
                </>
              )}
            </button>
          </div>
        </section>
      )}

      {/* 1. Cloud Sync */}
      <section data-testid="cloud-sync-card" className="p-6 space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-ink">
              Đồng bộ iPhone ↔ Máy tính
            </h3>
            <p className="mt-0.5 text-xs text-ink-muted leading-relaxed">
              {cloudUserEmail
                ? `Đang kết nối: ${cloudUserEmail}`
                : 'Đăng nhập Google để chấm trên điện thoại và xuất Excel trên máy tính.'}
            </p>
          </div>
          <span className="w-10 h-10 rounded-xl bg-mint border border-border-mint/60 flex items-center justify-center shrink-0 text-brand-text">
            {syncStatus === 'syncing' ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : cloudUserEmail ? (
              <Cloud className="w-4 h-4" aria-hidden="true" />
            ) : (
              <CloudOff className="w-4 h-4 text-ink-muted" aria-hidden="true" />
            )}
          </span>
        </div>

        {cloudUserEmail ? (
          <div className="space-y-3">
            <div className="text-xs text-ink-secondary flex items-center gap-2 flex-wrap">
              <StatusBadge
                tone={
                  isQuotaPaused || syncStatus === 'error'
                    ? 'danger'
                    : syncStatus === 'syncing'
                      ? 'brand'
                      : !autoSyncEnabled
                        ? 'ochre'
                        : 'success'
                }
              >
                {syncStatus === 'syncing'
                  ? 'Đang đồng bộ...'
                  : isQuotaPaused
                    ? 'Tạm ngưng (hết hạn mức)'
                    : syncStatus === 'error'
                      ? 'Tạm lỗi đồng bộ'
                      : !autoSyncEnabled
                        ? 'Chỉ đồng bộ thủ công'
                        : 'Đã đồng bộ đám mây'}
              </StatusBadge>
              {lastSyncedAt && (
                <span className="font-mono tabular-nums text-ink-muted">
                  {new Date(lastSyncedAt).toLocaleTimeString('vi-VN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}
              {pendingSyncCount > 0 && (
                <span className="font-mono tabular-nums text-warning font-semibold">
                  {pendingSyncCount} chờ đẩy
                </span>
              )}
            </div>

            {isQuotaPaused && (
              <p className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-xl px-3 py-2 leading-relaxed">
                Tạm ngưng tự động gọi Firestore đến{' '}
                <span className="font-mono font-semibold">
                  {new Date(quotaPausedUntil).toLocaleTimeString('vi-VN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>{' '}
                để bảo vệ hạn mức. Dữ liệu vẫn lưu đầy đủ trên máy.
              </p>
            )}

            {/* Quota-saving sync controls */}
            <div className="space-y-2 rounded-xl bg-subtle/80 border border-border-subtle p-3">
              {onSetAutoSyncEnabled && (
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-ink">
                      Tự động đồng bộ nền
                    </span>
                    <span className="block text-[11px] text-ink-muted leading-snug">
                      Tắt khi chấm xấp lớn để chỉ đẩy 1 lần khi bấm &ldquo;Đồng bộ ngay&rdquo;.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    data-testid="toggle-auto-sync"
                    checked={autoSyncEnabled}
                    onChange={(e) => onSetAutoSyncEnabled(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-brand shrink-0 cursor-pointer"
                  />
                </label>
              )}

              {onSetSyncThumbnailsToCloud && (
                <label className="flex items-start justify-between gap-3 pt-2 border-t border-border-subtle/70 cursor-pointer">
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-ink">
                      Gửi ảnh thu nhỏ lên đám mây
                    </span>
                    <span className="block text-[11px] text-ink-muted leading-snug">
                      Tắt (khuyên dùng) giúp giảm ~95% dung lượng &amp; tránh hết limit Firestore.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    data-testid="toggle-sync-thumbs"
                    checked={syncThumbnailsToCloud}
                    onChange={(e) => onSetSyncThumbnailsToCloud(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-brand shrink-0 cursor-pointer"
                  />
                </label>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="md"
                data-testid="sync-now-btn"
                onClick={onSyncNow}
                disabled={syncStatus === 'syncing'}
                loading={syncStatus === 'syncing'}
                icon={<RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
                className="flex-1 text-xs"
              >
                Đồng bộ ngay
              </Button>
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={onSignOutCloud}
                icon={<LogOut className="w-3.5 h-3.5" aria-hidden="true" />}
                className="text-xs"
              >
                Đăng xuất
              </Button>
            </div>

            {syncProgress && syncProgress.phase !== 'idle' && (() => {
              const hasTotal = syncProgress.total > 0;
              const pct =
                syncProgress.phase === 'done'
                  ? 100
                  : hasTotal
                    ? Math.min(100, Math.round((syncProgress.current / syncProgress.total) * 100))
                    : 0;
              const isIndeterminate =
                (syncProgress.phase === 'checking' ||
                  syncProgress.phase === 'pulling' ||
                  syncProgress.phase === 'pushing') &&
                !hasTotal;
              return (
                <div
                  data-testid="sync-progress-box"
                  role="status"
                  aria-live="polite"
                  className="rounded-xl bg-subtle/90 border border-border-subtle p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-ink truncate">
                      {syncProgress.label}
                    </span>
                    <span
                      className={`font-mono tabular-nums font-bold shrink-0 ${
                        syncProgress.phase === 'error'
                          ? 'text-danger'
                          : syncProgress.phase === 'done'
                            ? 'text-success'
                            : 'text-brand-text'
                      }`}
                    >
                      {isIndeterminate
                        ? '...'
                        : hasTotal && syncProgress.phase !== 'done'
                          ? `${pct}% (${syncProgress.current}/${syncProgress.total})`
                          : `${pct}%`}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-canvas/80 overflow-hidden border border-border-subtle/70">
                    {isIndeterminate ? (
                      <div className="h-full w-full scanning-bar-beam rounded-full" />
                    ) : (
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          syncProgress.phase === 'error'
                            ? 'bg-danger'
                            : syncProgress.phase === 'done'
                              ? 'bg-success'
                              : 'bg-lime'
                        }`}
                        style={{ width: `${Math.max(pct, syncProgress.phase === 'pushing' || syncProgress.phase === 'pulling' ? 4 : 0)}%` }}
                      />
                    )}
                  </div>
                  {(syncProgress.skipped || 0) > 0 && (
                    <p className="text-[11px] text-ink-muted">
                      Đã bỏ qua <span className="font-mono font-semibold text-ink-secondary">{syncProgress.skipped}</span> ảnh không thay đổi để đồng bộ nhanh hơn.
                    </p>
                  )}
                </div>
              );
            })()}

            {onSyncThumbnailsNow && (
              <div className="space-y-1.5">
                <button
                  type="button"
                  data-testid="manual-sync-thumbs-btn"
                  disabled={thumbSyncBusy || syncStatus === 'syncing' || isQuotaPaused}
                  onClick={async () => {
                    setThumbSyncBusy(true);
                    setThumbSyncNotice('');
                    try {
                      const res = await onSyncThumbnailsNow();
                      if (res.ok) {
                        const parts: string[] = [];
                        if (res.uploadedCount > 0) parts.push(`đẩy ${res.uploadedCount} ảnh mới`);
                        if (res.downloadedCount > 0) parts.push(`tải ${res.downloadedCount} ảnh từ máy khác`);
                        if ((res.skippedExams ?? 0) > 0) parts.push(`bỏ qua ${res.skippedExams} kỳ thi không đổi`);
                        if (res.skippedCount > 0) parts.push(`bỏ qua ${res.skippedCount} ảnh đã đồng bộ`);
                        setThumbSyncNotice(
                          parts.length > 0
                            ? `Xong: ${parts.join(' · ')}.`
                            : 'Tất cả ảnh giữa 2 thiết bị đã khớp, không có ảnh mới.'
                        );
                      } else if (res.error) {
                        setThumbSyncNotice(res.error);
                      }
                    } finally {
                      setThumbSyncBusy(false);
                    }
                  }}
                  className="focus-ring w-full inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 text-[11px] font-semibold text-ink-secondary hover:text-ink bg-subtle hover:bg-mint border border-border-subtle disabled:opacity-50 rounded-xl transition cursor-pointer"
                >
                  {thumbSyncBusy
                    ? 'Đang đồng bộ ảnh mới...'
                    : 'Đồng bộ ảnh mới / thay đổi (2 chiều)'}
                </button>
                {thumbSyncNotice && (
                  <p role="status" className="text-[11px] text-ink-secondary leading-snug">
                    {thumbSyncNotice}
                  </p>
                )}
                {onForceFullSync && (
                  <button
                    type="button"
                    data-testid="force-full-sync-btn"
                    disabled={thumbSyncBusy || syncStatus === 'syncing'}
                    onClick={onForceFullSync}
                    className="focus-ring w-full text-center py-1 text-[11px] font-medium text-ink-muted hover:text-ink underline underline-offset-2 disabled:opacity-50 transition cursor-pointer"
                  >
                    Tải lại toàn bộ kỳ thi từ đám mây (chỉ dùng khi nghi lệch dữ liệu)
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <Button
            type="button"
            variant="lime"
            size="md"
            fullWidth
            data-testid="google-signin-sync-btn"
            onClick={onSignInGoogle}
            loading={signingIn}
            icon={<LogIn className="w-4 h-4" aria-hidden="true" />}
          >
            {signingIn ? 'Đang kết nối Google...' : 'Đăng nhập Google'}
          </Button>
        )}

        {syncError && (
          <p role="alert" className="text-xs text-danger leading-relaxed font-medium">
            {syncError}
          </p>
        )}
      </section>

      {/* 2. Sheet Templates */}
      <section className="p-6 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-ink">
            Mẫu phiếu trả lời ({templateCount})
          </h3>
          <p className="mt-0.5 text-xs text-ink-muted leading-relaxed">
            Sẵn chuẩn CV 1239 và hỗ trợ nạp thêm mẫu phiếu riêng.
          </p>
        </div>

        <div className="space-y-2">
          <Button
            type="button"
            variant="mint"
            size="md"
            fullWidth
            data-testid="open-template-studio-btn"
            onClick={() => {
              onClose();
              onOpenTemplateStudio();
            }}
            icon={<LayoutGrid className="w-4 h-4 shrink-0" aria-hidden="true" />}
          >
            Nhập / Quản lý mẫu phiếu
          </Button>
          <a
            href={TEMPLATE_PDF_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="focus-ring w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2 text-sm font-semibold text-ink-secondary bg-subtle hover:bg-mint hover:text-ink border border-border-subtle rounded-xl transition whitespace-nowrap"
          >
            <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Xem / In mẫu gốc CV 1239</span>
          </a>
        </div>
      </section>

      {/* 3. Local Backup & Offline Storage */}
      <section className="p-6 space-y-3.5">
        <div className="space-y-2 text-xs text-ink-muted">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-ink-secondary">
              <HardDrive className="w-4 h-4 text-ink-muted" aria-hidden="true" />
              <span>Kho ảnh ngoại tuyến</span>
            </span>
            <span className="font-mono tabular-nums text-ink-secondary">
              {vaultInfo.imageCount} bài ({vaultInfo.approxMb.toFixed(2)} MB)
            </span>
          </div>
          {(vaultInfo.sourceCount ?? 0) > 0 && (
            <p className="text-[11px] text-ink-muted">
              Gồm{' '}
              <span className="font-mono font-semibold text-ink-secondary">
                {vaultInfo.sourceCount}
              </span>{' '}
              ảnh gốc độ phân giải cao dùng để chấm lại (
              <span className="font-mono">{(vaultInfo.sourceApproxMb ?? 0).toFixed(2)} MB</span>).
            </p>
          )}
          <div className="flex items-center gap-2 flex-wrap">
            {onCleanupVaultOrphans && (
              <button
                type="button"
                data-testid="cleanup-vault-orphans-btn"
                disabled={cleanupBusy}
                onClick={async () => {
                  setCleanupBusy(true);
                  setBackupError('');
                  try {
                    const res = await onCleanupVaultOrphans();
                    setBackupNotice(
                      res.deletedCount > 0
                        ? `Đã dọn ${res.deletedCount} mục mồ côi (${res.freedApproxMb.toFixed(2)} MB).`
                        : 'Kho ảnh sạch sẽ, không có ảnh mồ côi.'
                    );
                  } catch {
                    setBackupError('Không thể dọn kho ảnh lúc này.');
                  } finally {
                    setCleanupBusy(false);
                  }
                }}
                className="focus-ring flex-1 min-h-[34px] px-3 py-1 text-[11px] font-bold text-brand-text bg-mint hover:bg-mint-strong border border-border-mint/60 disabled:opacity-50 rounded-lg transition whitespace-nowrap cursor-pointer"
              >
                {cleanupBusy ? 'Đang dọn...' : 'Dọn ảnh mồ côi'}
              </button>
            )}
            {onCleanupVaultHighResSources && (vaultInfo.sourceCount ?? 0) > 0 && (
              <button
                type="button"
                data-testid="cleanup-vault-highres-btn"
                disabled={cleanupBusy}
                onClick={async () => {
                  setCleanupBusy(true);
                  setBackupError('');
                  try {
                    const res = await onCleanupVaultHighResSources(false);
                    setBackupNotice(
                      res.deletedCount > 0
                        ? `Đã dọn ${res.deletedCount} ảnh gốc chấm lại (giải phóng ${res.freedApproxMb.toFixed(2)} MB — ảnh xem trước vẫn giữ nguyên).`
                        : 'Không còn ảnh gốc nào cần dọn.'
                    );
                  } catch {
                    setBackupError('Không thể dọn ảnh gốc lúc này.');
                  } finally {
                    setCleanupBusy(false);
                  }
                }}
                className="focus-ring flex-1 min-h-[34px] px-3 py-1 text-[11px] font-bold text-ochre bg-ochre-soft hover:bg-ochre/20 border border-border-ochre disabled:opacity-50 rounded-lg transition whitespace-nowrap cursor-pointer"
              >
                Dọn ảnh gốc (giữ ảnh xem)
              </button>
            )}
          </div>
        </div>

        <input
          ref={backupFileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setBackupError('');
            setBackupNotice('');
            const text = await f.text();
            const res = await onImportBackup(text, restoreMode);
            if (res.ok) {
              setBackupNotice(
                `Đã khôi phục (${restoreMode === 'replace' ? 'thay thế' : 'gộp'}) ${res.examCount} kỳ thi và ${res.templateCount} mẫu phiếu.`
              );
            } else {
              setBackupError(res.error);
            }
          }}
        />

        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-ink-secondary font-medium">Chế độ khôi phục:</span>
          <div className="inline-flex p-0.5 bg-subtle rounded-xl border border-border-subtle">
            <button
              type="button"
              data-testid="restore-mode-merge"
              onClick={() => setRestoreMode('merge')}
              className={`focus-ring min-h-[32px] px-3 py-1 rounded-lg font-semibold transition cursor-pointer ${
                restoreMode === 'merge' ? 'bg-lime text-lime-ink shadow-card' : 'text-ink-secondary'
              }`}
            >
              Gộp thêm
            </button>
            <button
              type="button"
              data-testid="restore-mode-replace"
              onClick={() => setRestoreMode('replace')}
              className={`focus-ring min-h-[32px] px-3 py-1 rounded-lg font-semibold transition cursor-pointer ${
                restoreMode === 'replace'
                  ? 'bg-danger-soft text-danger shadow-card'
                  : 'text-ink-secondary'
              }`}
            >
              Thay thế
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="md"
            data-testid="export-backup-json-btn"
            onClick={() => {
              setBackupError('');
              const filename = onExportBackup();
              setBackupNotice(`Đã tải tệp sao lưu "${filename}".`);
            }}
            icon={<Download className="w-3.5 h-3.5" aria-hidden="true" />}
            className="flex-1 text-xs"
          >
            Sao lưu (.json)
          </Button>
          <Button
            type="button"
            variant="outline"
            size="md"
            data-testid="import-backup-json-btn"
            onClick={() => backupFileInputRef.current?.click()}
            icon={<Upload className="w-3.5 h-3.5" aria-hidden="true" />}
            className="flex-1 text-xs"
          >
            Khôi phục
          </Button>
        </div>

        {backupNotice && (
          <p role="status" className="text-xs text-success font-semibold">
            {backupNotice}
          </p>
        )}
        {backupError && (
          <p role="alert" className="text-xs text-danger font-semibold">
            {backupError}
          </p>
        )}

        <div className="pt-2">
          <PWAInstallButton />
        </div>
      </section>
    </ModalSheet>
  );
};
