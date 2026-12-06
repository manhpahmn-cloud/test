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
        className="no-print pointer-events-none fixed z-[65] bottom-20 inset-x-4 lg:bottom-auto lg:top-20 lg:left-auto lg:right-6 lg:w-96 flex flex-col gap-2"
      >
        <AnimatePresence>
          {toasts.map((toast) => {
            const toneStyles =
              toast.tone === 'success'
                ? 'border-emerald-300/80 dark:border-emerald-700/70'
                : toast.tone === 'warning'
                  ? 'border-amber-300/80 dark:border-amber-700/70'
                  : toast.tone === 'danger'
                    ? 'border-rose-300/80 dark:border-rose-700/70'
                    : 'border-border-subtle';
            const Icon =
              toast.tone === 'success'
                ? CheckCircle2
                : toast.tone === 'warning'
                  ? AlertTriangle
                  : toast.tone === 'danger'
                    ? XCircle
                    : Info;
            const iconColor =
              toast.tone === 'success'
                ? 'text-emerald-600 dark:text-emerald-400'
                : toast.tone === 'warning'
                  ? 'text-amber-700 dark:text-amber-400'
                  : toast.tone === 'danger'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-brand-text';

            return (
              <motion.div
                key={toast.id}
                role="status"
                initial={{ opacity: 0, y: 12, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.97 }}
                transition={{ duration: 0.18 }}
                className={`pointer-events-auto bg-surface text-ink border ${toneStyles} rounded-2xl px-3.5 py-2.5 shadow-lg flex items-center justify-between gap-2.5 text-xs sm:text-sm`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconColor}`} aria-hidden="true" />
                  <span className="leading-snug">{toast.message}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {toast.actionLabel && toast.onAction && (
                    <button
                      type="button"
                      onClick={() => {
                        toast.onAction?.();
                        dismissToast(toast.id);
                      }}
                      className="focus-ring min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold text-brand-text bg-brand-soft hover:opacity-90 transition whitespace-nowrap"
                    >
                      {toast.actionLabel}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => dismissToast(toast.id)}
                    aria-label="Đóng thông báo"
                    className="focus-ring min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-subtle transition"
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
