import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning';
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel = 'Xác nhận xóa',
  cancelLabel = 'Hủy',
  tone = 'danger',
  onConfirm,
  onCancel,
}) => {
  const titleId = useId();
  const descId = useId();
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    cancelBtnRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancelRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      prevFocus?.focus?.();
    };
  }, [open]);

  const isDanger = tone === 'danger';

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="no-print fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-sm p-0 sm:p-4"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          onClick={(e) => {
            if (e.target === e.currentTarget) onCancel();
          }}
        >
          <motion.div
            initial={{ y: 20, scale: 0.98, opacity: 0.92 }}
            animate={{ y: 0, scale: 1, opacity: 1 }}
            exit={{ y: 16, scale: 0.98, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="w-full sm:max-w-md bg-surface rounded-t-3xl sm:rounded-2xl border border-border-subtle shadow-[var(--shadow-modal)] p-5 sm:p-6 pb-safe space-y-4"
          >
            <div className="w-10 h-1.5 bg-border-strong rounded-full mx-auto sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    isDanger
                      ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300'
                      : 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300'
                  }`}
                >
                  <AlertTriangle className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 id={titleId} className="text-base font-bold text-ink">
                    {title}
                  </h3>
                  <p id={descId} className="mt-1 text-sm text-ink-secondary leading-relaxed">
                    {description}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onCancel}
                aria-label="Đóng hộp thoại xác nhận"
                className="focus-ring min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center text-ink-muted hover:text-ink hover:bg-subtle rounded-xl transition shrink-0"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                ref={cancelBtnRef}
                type="button"
                onClick={onCancel}
                className="focus-ring min-h-[44px] px-4 py-2 text-sm font-medium text-ink-secondary bg-subtle hover:bg-border-subtle rounded-xl transition"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                data-testid="confirm-dialog-confirm-btn"
                onClick={onConfirm}
                className={`focus-ring min-h-[44px] px-5 py-2 text-sm font-semibold text-white rounded-xl transition ${
                  isDanger
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-amber-700 hover:bg-amber-800'
                }`}
              >
                {confirmLabel}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
