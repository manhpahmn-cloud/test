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
        variant="lime"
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
      <Button
        type="button"
        variant="mint"
        size="md"
        onClick={() => setShowIOSGuide(true)}
        aria-label="Hướng dẫn cài lên iPhone"
        icon={<Smartphone className="w-4 h-4 text-brand-text shrink-0" aria-hidden="true" />}
      >
        {compact ? 'Cài iPhone' : isIOS ? 'Cài lên iPhone' : 'Cài lên Màn hình chính'}
      </Button>

      <ModalSheet
        open={showIOSGuide}
        onClose={() => setShowIOSGuide(false)}
        size="sm"
        headerTone="mint"
        title="Cài lên iPhone"
        subtitle="Mở toàn màn hình và chấm thi ngay cả khi ngoại tuyến."
        closeLabel="Đóng hướng dẫn"
      >
        <ol className="space-y-3.5 text-sm text-ink-secondary">
          <li className="flex items-start gap-3">
            <span className="w-7 h-7 rounded-full bg-mint text-brand-text font-bold flex items-center justify-center shrink-0">
              1
            </span>
            <div className="pt-0.5">
              Mở trang này bằng <strong>Safari</strong> trên iPhone.
            </div>
          </li>
          <li className="flex items-start gap-3">
            <span className="w-7 h-7 rounded-full bg-mint text-brand-text font-bold flex items-center justify-center shrink-0">
              2
            </span>
            <div className="pt-0.5 flex items-center gap-1.5 flex-wrap">
              Chạm <strong>Chia sẻ</strong>
              <Share className="w-4 h-4 text-brand-text inline" aria-hidden="true" />
              ở thanh dưới Safari.
            </div>
          </li>
          <li className="flex items-start gap-3">
            <span className="w-7 h-7 rounded-full bg-mint text-brand-text font-bold flex items-center justify-center shrink-0">
              3
            </span>
            <div className="pt-0.5 flex items-center gap-1.5 flex-wrap">
              Chọn <strong>Thêm vào Màn hình chính</strong>
              <PlusSquare className="w-4 h-4 text-brand-text inline" aria-hidden="true" />
              rồi bấm <strong>Thêm</strong>.
            </div>
          </li>
        </ol>

        <Button
          type="button"
          variant="lime"
          size="lg"
          fullWidth
          onClick={() => setShowIOSGuide(false)}
          className="mt-6"
        >
          Đã hiểu
        </Button>
      </ModalSheet>
    </>
  );
};
