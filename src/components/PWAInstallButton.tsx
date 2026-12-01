import React, { useState } from 'react';
import { Download, Share, PlusSquare, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-sm font-medium text-white bg-[#0D5C63] rounded-xl hover:bg-[#09474D] active:scale-[0.98] transition whitespace-nowrap shrink-0"
      >
        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{compact ? 'Cài app' : 'Cài ứng dụng'}</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowIOSGuide(true)}
        aria-label="Hướng dẫn cài lên iPhone"
        className="inline-flex items-center justify-center gap-2 min-h-[44px] px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 active:scale-[0.98] transition whitespace-nowrap shrink-0"
      >
        <Smartphone className="w-4 h-4 text-[#0D5C63] shrink-0" aria-hidden="true" />
        <span>{compact ? 'iPhone' : isIOS ? 'Cài lên iPhone' : 'Cài lên Màn hình chính iPhone'}</span>
      </button>

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-sm p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ios-install-title"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl p-6 shadow-xl">
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mb-4 sm:hidden" />
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 id="ios-install-title" className="text-lg font-semibold text-slate-900">
                  Cài Chấm Thi 2025 lên iPhone
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  Chạy toàn màn hình như ứng dụng gốc và hoạt động cả khi không có mạng trong phòng thi.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Đóng hướng dẫn"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <ol className="mt-5 space-y-4 text-sm text-slate-700">
              <li className="flex items-start gap-3">
                <span className="w-7 h-7 rounded-lg bg-slate-100 text-slate-900 font-semibold flex items-center justify-center shrink-0">
                  1
                </span>
                <div className="pt-0.5">
                  Mở đường dẫn ứng dụng này bằng trình duyệt <strong>Safari</strong> trên iPhone.
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-7 h-7 rounded-lg bg-slate-100 text-slate-900 font-semibold flex items-center justify-center shrink-0">
                  2
                </span>
                <div className="pt-0.5 flex items-center gap-1.5 flex-wrap">
                  Chạm nút <strong>Chia sẻ</strong>
                  <Share className="w-4 h-4 text-[#0D5C63] inline" aria-hidden="true" />
                  ở thanh công cụ phía dưới Safari.
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-7 h-7 rounded-lg bg-slate-100 text-slate-900 font-semibold flex items-center justify-center shrink-0">
                  3
                </span>
                <div className="pt-0.5 flex items-center gap-1.5 flex-wrap">
                  Cuộn xuống và chọn <strong>Thêm vào Màn hình chính</strong>
                  <PlusSquare className="w-4 h-4 text-[#0D5C63] inline" aria-hidden="true" />
                  rồi bấm <strong>Thêm</strong>.
                </div>
              </li>
            </ol>

            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="mt-6 w-full min-h-[48px] rounded-xl bg-[#0D5C63] text-white text-sm font-semibold hover:bg-[#09474D] active:scale-[0.98] transition"
            >
              Đã hiểu
            </button>
          </div>
        </div>
      )}
    </>
  );
};
