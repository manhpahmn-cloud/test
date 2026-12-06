import React, { useState } from 'react';
import { Download, Share, PlusSquare, Smartphone } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { ModalSheet } from './ui/ModalSheet';
import { Button } from './ui/Button';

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
      <Button
        type="button"
        variant="primary"
        size="md"
        onClick={install}
        icon={<Download className="w-4 h-4" aria-hidden="true" />}
      >
        {compact ? 'Cài app' : 'Cài ứng dụng'}
      </Button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowIOSGuide(true)}
        aria-label="Hướng dẫn cài lên iPhone"
        className="focus-ring inline-flex items-center justify-center gap-2 min-h-[44px] px-3.5 py-2 text-sm font-medium text-ink-secondary bg-surface border border-border-subtle rounded-xl hover:bg-subtle active:scale-[0.98] transition whitespace-nowrap shrink-0"
      >
        <Smartphone className="w-4 h-4 text-brand-text shrink-0" aria-hidden="true" />
        <span>{compact ? 'iPhone' : isIOS ? 'Cài lên iPhone' : 'Cài lên Màn hình chính iPhone'}</span>
      </button>

      <ModalSheet
        open={showIOSGuide}
        onClose={() => setShowIOSGuide(false)}
        size="sm"
        title="Cài Chấm Thi 2025 lên iPhone"
        subtitle="Chạy toàn màn hình như ứng dụng gốc và hoạt động cả khi không có mạng trong phòng thi."
        closeLabel="Đóng hướng dẫn"
      >
        <ol className="space-y-4 text-sm text-ink-secondary">
          <li className="flex items-start gap-3">
            <span className="w-7 h-7 rounded-lg bg-subtle text-ink font-semibold flex items-center justify-center shrink-0">
              1
            </span>
            <div className="pt-0.5">
              Mở đường dẫn ứng dụng này bằng trình duyệt <strong>Safari</strong> trên iPhone.
            </div>
          </li>
          <li className="flex items-start gap-3">
            <span className="w-7 h-7 rounded-lg bg-subtle text-ink font-semibold flex items-center justify-center shrink-0">
              2
            </span>
            <div className="pt-0.5 flex items-center gap-1.5 flex-wrap">
              Chạm nút <strong>Chia sẻ</strong>
              <Share className="w-4 h-4 text-brand-text inline" aria-hidden="true" />
              ở thanh công cụ phía dưới Safari.
            </div>
          </li>
          <li className="flex items-start gap-3">
            <span className="w-7 h-7 rounded-lg bg-subtle text-ink font-semibold flex items-center justify-center shrink-0">
              3
            </span>
            <div className="pt-0.5 flex items-center gap-1.5 flex-wrap">
              Cuộn xuống và chọn <strong>Thêm vào Màn hình chính</strong>
              <PlusSquare className="w-4 h-4 text-brand-text inline" aria-hidden="true" />
              rồi bấm <strong>Thêm</strong>.
            </div>
          </li>
        </ol>

        <Button
          type="button"
          variant="primary"
          size="lg"
          onClick={() => setShowIOSGuide(false)}
          className="mt-6 w-full"
        >
          Đã hiểu
        </Button>
      </ModalSheet>
    </>
  );
};
