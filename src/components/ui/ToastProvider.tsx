import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export type ToastTone = 'info' | 'success' | 'warning' | 'danger';

export interface ToastInput {
  message: string;
  tone?: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

interface ToastRecord extends ToastInput {
  id: string;
  tone: ToastTone;
}

interface ToastContextValue {
  showToast: (input: ToastInput) => string;
  dismissToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const TONE_META: Record<
  ToastTone,
  {
    borderClass: string;
    iconBadgeClass: string;
    Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  }
> = {
  success: {
    borderClass: 'border-border-mint',
    iconBadgeClass: 'bg-success-soft text-success',
    Icon: CheckCircle2,
  },
  warning: {
    borderClass: 'border-warning/35',
    iconBadgeClass: 'bg-warning-soft text-warning',
    Icon: AlertTriangle,
  },
  danger: {
    borderClass: 'border-danger/35',
    iconBadgeClass: 'bg-danger-soft text-danger',
    Icon: XCircle,
  },
  info: {
    borderClass: 'border-border-subtle',
    iconBadgeClass: 'bg-info-soft text-info',
    Icon: Info,
  },
};

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const timersRef = useRef<Record<string, number>>({});

  const dismissToast = useCallback((id: string) => {
    if (timersRef.current[id]) {
      window.clearTimeout(timersRef.current[id]);
      delete timersRef.current[id];
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (input: ToastInput) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const tone: ToastTone = input.tone ?? 'info';
      const durationMs = input.durationMs ?? (input.actionLabel ? 5500 : 3800);

      setToasts((prev) => [...prev.slice(-3), { ...input, id, tone }]);

      if (durationMs > 0) {
        timersRef.current[id] = window.setTimeout(() => {
          dismissToast(id);
        }, durationMs);
      }
      return id;
    },
    [dismissToast]
  );

  return (
    <ToastContext.Provider value={{ showToast, dismissToast }}>
      {children}
      <div
        aria-live="polite"
        className="no-print pointer-events-none fixed z-[65] bottom-24 inset-x-4 lg:bottom-auto lg:top-20 lg:left-auto lg:right-6 lg:w-96 flex flex-col gap-2"
      >
        <AnimatePresence>
          {toasts.map((toast) => {
            const { borderClass, iconBadgeClass, Icon } = TONE_META[toast.tone];

            return (
              <motion.div
                key={toast.id}
                role="status"
                initial={{ opacity: 0, y: 12, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.97 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className={`pointer-events-auto bg-surface text-ink border ${borderClass} rounded-card-sm px-3.5 py-2.5 shadow-soft flex items-center justify-between gap-2.5 text-xs sm:text-sm`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${iconBadgeClass}`}
                  >
                    <Icon className="w-4 h-4" aria-hidden={true} />
                  </div>
                  <span className="leading-snug font-medium">{toast.message}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {toast.actionLabel && toast.onAction && (
                    <button
                      type="button"
                      onClick={() => {
                        toast.onAction?.();
                        dismissToast(toast.id);
                      }}
                      className="focus-ring min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold text-brand-text bg-mint hover:bg-mint-strong border border-border-mint/70 transition-all duration-150 active:scale-[0.97] whitespace-nowrap cursor-pointer"
                    >
                      {toast.actionLabel}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => dismissToast(toast.id)}
                    aria-label="Đóng thông báo"
                    className="focus-ring min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-subtle transition-all duration-150 active:scale-[0.95] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      showToast: () => '',
      dismissToast: () => {},
    };
  }
  return ctx;
}
