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
import type { CloudSyncStatus } from '../types/exam';
import type { BackupRestoreMode } from '../utils/backupRestore';
import type { ThemeMode } from '../hooks/useThemeMode';
import { PWAInstallButton } from './PWAInstallButton';
import { ModalSheet } from './ui/ModalSheet';
import { Button } from './ui/Button';
import { StatusBadge } from './ui/StatusBadge';

const TEMPLATE_PDF_URL = '/assets/aistudio/Bo___GD_2025_-_CV1239____en_tra__ng_TL_30aa5f3d.pdf';

interface SettingsDrawerProps {
  templateCount: number;
  vaultInfo: { imageCount: number; approxMb: number };
  cloudUserEmail: string | null;
  signingIn?: boolean;
  syncStatus: CloudSyncStatus;
  syncError: string;
  lastSyncedAt: string | null;
  theme?: ThemeMode;
  onSetTheme?: (next: ThemeMode) => void;
  onSignInGoogle: () => void;
  onSignOutCloud: () => void;
  onSyncNow: () => void;
  onExportBackup: () => string;
  onImportBackup: (
    rawText: string,
    mode?: BackupRestoreMode
  ) => Promise<{ ok: true; examCount: number; templateCount: number } | { ok: false; error: string }>;
  onCleanupVaultOrphans?: () => Promise<{ deletedCount: number; freedApproxMb: number }>;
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
  theme = 'light',
  onSetTheme,
  onSignInGoogle,
  onSignOutCloud,
  onSyncNow,
  onExportBackup,
  onImportBackup,
  onCleanupVaultOrphans,
  onOpenTemplateStudio,
  onClose,
}) => {
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const [restoreMode, setRestoreMode] = useState<BackupRestoreMode>('merge');
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState('');
  const [backupError, setBackupError] = useState('');
  const isDark = theme === 'dark';

  return (
    <ModalSheet
      open
      onClose={onClose}
      size="drawer"
      title="Cài đặt & Dữ liệu"
      subtitle="Giao diện, đồng bộ, sao lưu và mẫu phiếu trả lời"
      closeLabel="Đóng Cài đặt"
      bodyClassName="p-0 divide-y divide-border-subtle"
    >
      {/* 0. Appearance / Low-Light Mode */}
      {onSetTheme && (
        <section className="p-6 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-ink">Giao diện phòng chấm</h3>
              <p className="mt-0.5 text-xs text-ink-muted leading-relaxed">
                Chế độ Tối giảm chói mắt khi quét phiếu ban đêm hoặc trong phòng thiếu sáng.
              </p>
            </div>
            <StatusBadge tone={isDark ? 'brand' : 'neutral'}>
              {isDark ? 'Nền tối' : 'Nền sáng'}
            </StatusBadge>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="theme-toggle-btn"
              aria-pressed={isDark}
              onClick={() => onSetTheme(isDark ? 'light' : 'dark')}
              className="focus-ring flex-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-ink bg-subtle hover:bg-border-subtle/70 border border-border-subtle rounded-xl transition whitespace-nowrap"
            >
              {isDark ? (
                <>
                  <Sun className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
                  <span>Chuyển sang nền Sáng</span>
                </>
              ) : (
                <>
                  <Moon className="w-4 h-4 text-brand-text shrink-0" aria-hidden="true" />
                  <span>Bật chế độ Tối (Thiếu sáng)</span>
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
            <h3 className="text-sm font-semibold text-ink">
              Đồng bộ iPhone ↔ Máy tính
            </h3>
            <p className="mt-0.5 text-xs text-ink-muted leading-relaxed">
              {cloudUserEmail
                ? `Đang kết nối: ${cloudUserEmail}`
                : 'Đăng nhập Google để chấm trên iPhone và xuất Excel ngay trên máy tính.'}
            </p>
          </div>
          <span className="w-9 h-9 rounded-xl bg-subtle flex items-center justify-center shrink-0 text-brand-text">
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
                  syncStatus === 'error'
                    ? 'danger'
                    : syncStatus === 'syncing'
                      ? 'brand'
                      : 'success'
                }
              >
                {syncStatus === 'syncing'
                  ? 'Đang đồng bộ...'
                  : syncStatus === 'error'
                    ? 'Tạm lỗi đồng bộ'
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
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="md"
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
          </div>
        ) : (
          <Button
            type="button"
            variant="primary"
            size="md"
            data-testid="google-signin-sync-btn"
            onClick={onSignInGoogle}
            loading={signingIn}
            icon={<LogIn className="w-4 h-4" aria-hidden="true" />}
            className="w-full"
          >
            {signingIn ? 'Đang kết nối Google...' : 'Đăng nhập Google'}
          </Button>
        )}

        {syncError && (
          <p role="alert" className="text-xs text-rose-700 dark:text-rose-300 leading-relaxed">
            {syncError}
          </p>
        )}
      </section>

      {/* 2. Sheet Templates */}
      <section className="p-6 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">
            Mẫu phiếu trả lời ({templateCount})
          </h3>
          <p className="mt-0.5 text-xs text-ink-muted leading-relaxed">
            Sẵn chuẩn Bộ GD 2025 (CV 1239) và hỗ trợ nhập thêm mẫu phiếu riêng tự căn chỉnh.
          </p>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            data-testid="open-template-studio-btn"
            onClick={() => {
              onClose();
              onOpenTemplateStudio();
            }}
            className="focus-ring w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-brand-text bg-brand-soft hover:opacity-90 rounded-xl transition whitespace-nowrap"
          >
            <LayoutGrid className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Nhập / Quản lý mẫu phiếu</span>
          </button>
          <a
            href={TEMPLATE_PDF_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="focus-ring w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-medium text-ink-secondary bg-subtle hover:bg-border-subtle/70 rounded-xl transition whitespace-nowrap"
          >
            <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Xem / In mẫu gốc CV 1239</span>
          </a>
        </div>
      </section>

      {/* 3. Local Backup & Offline Storage */}
      <section className="p-6 space-y-3.5">
        <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink-secondary">
            <HardDrive className="w-4 h-4 text-ink-muted" aria-hidden="true" />
            <span>Kho ảnh ngoại tuyến</span>
          </span>
          <div className="flex items-center gap-2">
            <span className="font-mono tabular-nums text-ink-secondary">
              {vaultInfo.imageCount} ảnh · {vaultInfo.approxMb.toFixed(2)} MB
            </span>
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
                        ? `Đã dọn ${res.deletedCount} ảnh mồ côi (${res.freedApproxMb.toFixed(2)} MB).`
                        : 'Kho ảnh sạch sẽ, không có ảnh mồ côi.'
                    );
                  } catch {
                    setBackupError('Không thể dọn kho ảnh lúc này.');
                  } finally {
                    setCleanupBusy(false);
                  }
                }}
                className="focus-ring min-h-[32px] px-2.5 py-1 text-[11px] font-semibold text-brand-text bg-brand-soft hover:opacity-90 disabled:opacity-50 rounded-lg transition whitespace-nowrap"
              >
                {cleanupBusy ? 'Đang dọn...' : 'Dọn ảnh mồ côi'}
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
          <div className="inline-flex p-0.5 bg-subtle rounded-lg border border-border-subtle">
            <button
              type="button"
              data-testid="restore-mode-merge"
              onClick={() => setRestoreMode('merge')}
              className={`focus-ring min-h-[32px] px-2.5 py-1 rounded-md font-medium transition ${
                restoreMode === 'merge' ? 'bg-surface text-ink shadow-xs' : 'text-ink-secondary'
              }`}
            >
              Gộp thêm
            </button>
            <button
              type="button"
              data-testid="restore-mode-replace"
              onClick={() => setRestoreMode('replace')}
              className={`focus-ring min-h-[32px] px-2.5 py-1 rounded-md font-medium transition ${
                restoreMode === 'replace'
                  ? 'bg-surface text-rose-700 dark:text-rose-300 shadow-xs'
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
          <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">
            {backupNotice}
          </p>
        )}
        {backupError && (
          <p role="alert" className="text-xs text-rose-700 dark:text-rose-300 font-medium">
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
