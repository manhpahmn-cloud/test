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
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import type { CloudSyncStatus } from '../types/exam';
import { PWAInstallButton } from './PWAInstallButton';

const TEMPLATE_PDF_URL = '/assets/aistudio/Bo___GD_2025_-_CV1239____en_tra__ng_TL_30aa5f3d.pdf';

interface SettingsDrawerProps {
  templateCount: number;
  vaultInfo: { imageCount: number; approxMb: number };
  cloudUserEmail: string | null;
  signingIn?: boolean;
  syncStatus: CloudSyncStatus;
  syncError: string;
  lastSyncedAt: string | null;
  onSignInGoogle: () => void;
  onSignOutCloud: () => void;
  onSyncNow: () => void;
  onExportBackup: () => string;
  onImportBackup: (
    rawText: string
  ) => Promise<{ ok: true; examCount: number; templateCount: number } | { ok: false; error: string }>;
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
  onSignInGoogle,
  onSignOutCloud,
  onSyncNow,
  onExportBackup,
  onImportBackup,
  onOpenTemplateStudio,
  onClose,
}) => {
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const [backupNotice, setBackupNotice] = useState('');
  const [backupError, setBackupError] = useState('');

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end bg-slate-950/45 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-md max-h-[90vh] sm:max-h-none sm:h-full bg-white rounded-t-3xl sm:rounded-none sm:rounded-l-2xl shadow-2xl flex flex-col overflow-hidden">
        <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 sm:hidden shrink-0" />

        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 id="settings-drawer-title" className="text-base font-bold text-slate-900">
              Cài đặt & Dữ liệu
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Đồng bộ, sao lưu và mẫu phiếu trả lời
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng Cài đặt"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {/* 1. Cloud Sync */}
          <section data-testid="cloud-sync-card" className="p-6 space-y-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900">
                  Đồng bộ iPhone ↔ Máy tính
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                  {cloudUserEmail
                    ? `Đang kết nối: ${cloudUserEmail}`
                    : 'Đăng nhập Google để chấm trên iPhone và xuất Excel ngay trên máy tính.'}
                </p>
              </div>
              <span className="w-9 h-9 rounded-xl bg-slate-100 flex items-center justify-center shrink-0 text-[#0D5C63]">
                {syncStatus === 'syncing' ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : cloudUserEmail ? (
                  <Cloud className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <CloudOff className="w-4 h-4 text-slate-400" aria-hidden="true" />
                )}
              </span>
            </div>

            {cloudUserEmail ? (
              <div className="space-y-3">
                <div className="text-xs text-slate-600 flex items-center gap-2">
                  <span
                    className={
                      syncStatus === 'error'
                        ? 'text-rose-700 font-medium'
                        : 'text-emerald-700 font-medium'
                    }
                  >
                    {syncStatus === 'syncing'
                      ? 'Đang đồng bộ...'
                      : syncStatus === 'error'
                        ? 'Tạm lỗi đồng bộ'
                        : 'Đã đồng bộ đám mây'}
                  </span>
                  {lastSyncedAt && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {new Date(lastSyncedAt).toLocaleTimeString('vi-VN', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onSyncNow}
                    disabled={syncStatus === 'syncing'}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200/80 disabled:opacity-50 rounded-xl transition whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Đồng bộ ngay</span>
                  </button>
                  <button
                    type="button"
                    onClick={onSignOutCloud}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition whitespace-nowrap"
                  >
                    <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Đăng xuất</span>
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                data-testid="google-signin-sync-btn"
                onClick={onSignInGoogle}
                disabled={signingIn}
                className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] disabled:opacity-60 rounded-xl transition whitespace-nowrap"
              >
                {signingIn ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <LogIn className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <span>{signingIn ? 'Đang kết nối Google...' : 'Đăng nhập Google'}</span>
              </button>
            )}

            {syncError && (
              <p role="alert" className="text-xs text-rose-700 leading-relaxed">
                {syncError}
              </p>
            )}
          </section>

          {/* 2. Sheet Templates */}
          <section className="p-6 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Mẫu phiếu trả lời ({templateCount})
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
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
                className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-[#0D5C63] bg-[#0D5C63]/8 hover:bg-[#0D5C63]/14 rounded-xl transition whitespace-nowrap"
              >
                <LayoutGrid className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Nhập / Quản lý mẫu phiếu</span>
              </button>
              <a
                href={TEMPLATE_PDF_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition whitespace-nowrap"
              >
                <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Xem / In mẫu gốc CV 1239</span>
              </a>
            </div>
          </section>

          {/* 3. Local Backup & Offline Storage */}
          <section className="p-6 space-y-3.5">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                <HardDrive className="w-4 h-4 text-slate-400" aria-hidden="true" />
                <span>Kho ảnh ngoại tuyến</span>
              </span>
              <span className="font-mono tabular-nums text-slate-700">
                {vaultInfo.imageCount} ảnh · {vaultInfo.approxMb.toFixed(2)} MB
              </span>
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
                const res = await onImportBackup(text);
                if (res.ok) {
                  setBackupNotice(
                    `Đã khôi phục ${res.examCount} kỳ thi và ${res.templateCount} mẫu phiếu.`
                  );
                } else {
                  setBackupError(res.error);
                }
              }}
            />

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="export-backup-json-btn"
                onClick={() => {
                  setBackupError('');
                  const filename = onExportBackup();
                  setBackupNotice(`Đã tải tệp sao lưu "${filename}".`);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Sao lưu (.json)</span>
              </button>
              <button
                type="button"
                data-testid="import-backup-json-btn"
                onClick={() => backupFileInputRef.current?.click()}
                className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Khôi phục</span>
              </button>
            </div>

            {backupNotice && (
              <p role="status" className="text-xs text-emerald-700 font-medium">
                {backupNotice}
              </p>
            )}
            {backupError && (
              <p role="alert" className="text-xs text-rose-700 font-medium">
                {backupError}
              </p>
            )}

            <div className="pt-2">
              <PWAInstallButton />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
