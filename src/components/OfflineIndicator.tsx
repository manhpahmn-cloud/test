import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-24 lg:bottom-5 left-4 z-50 flex items-center gap-2 rounded-full bg-warning-soft border border-warning/30 px-4 py-2 text-xs font-semibold text-warning shadow-soft"
    >
      <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>Đang ngoại tuyến · OMR và dữ liệu vẫn hoạt động</span>
    </div>
  );
};
