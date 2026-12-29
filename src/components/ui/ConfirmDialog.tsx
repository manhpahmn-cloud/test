import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export interface ConfirmDialogProps {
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

  const content = (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="no-print fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-forest-deep/65 dark:bg-black/75 backdrop-blur-sm p-0 sm:p-4"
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
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="w-full sm:max-w-md bg-[#FAF7EE] dark:bg-[#141F17] rounded-t-2xl sm:rounded-card border border-border-strong shadow-modal p-5 sm:p-6 pb-safe space-y-4"
          >
            <div className="w-10 h-1 bg-border-strong/80 rounded-sm mx-auto sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3.5 min-w-0">
                <div
                  className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 ${
                    isDanger
                      ? 'bg-danger-soft text-danger border-danger/20'
                      : 'bg-warning-soft text-warning border-warning/25'
                  }`}
                >
                  <AlertTriangle className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="min-w-0 pt-0.5">
                  <h3 id={titleId} className="font-display text-lg font-semibold text-ink tracking-tight">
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
                className="focus-ring min-h-[38px] min-w-[38px] -mr-1 -mt-1 flex items-center justify-center bg-subtle hover:bg-mint text-ink-muted hover:text-ink border border-border-subtle/80 rounded-lg transition-all duration-150 active:scale-[0.95] shrink-0 cursor-pointer"
              >
                <X className="w-4.5 h-4.5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                ref={cancelBtnRef}
                type="button"
                onClick={onCancel}
                className="focus-ring min-h-[42px] px-4.5 py-2 text-sm font-semibold text-ink bg-subtle hover:bg-mint border border-border-subtle rounded-xl transition-all duration-150 active:scale-[0.98] cursor-pointer"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                data-testid="confirm-dialog-confirm-btn"
                onClick={onConfirm}
                className={`focus-ring min-h-[42px] px-4.5 py-2 text-sm font-semibold rounded-xl shadow-card transition-all duration-150 active:scale-[0.98] cursor-pointer ${
                  isDanger
                    ? 'bg-danger hover:brightness-95 dark:hover:brightness-105 text-[#F2EFE9] dark:text-[#1C0609]'
                    : 'bg-warning hover:brightness-95 dark:hover:brightness-105 text-[#F2EFE9] dark:text-[#1F1502]'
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

  if (typeof document !== 'undefined') {
    return createPortal(content, document.body);
  }
  return content;
};
