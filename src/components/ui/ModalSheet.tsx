import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export type ModalSheetSize = 'sm' | 'md' | 'lg' | 'xl' | 'drawer';

export interface ModalSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  size?: ModalSheetSize;
  closeLabel?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
  bodyClassName?: string;
  headerTone?: 'surface' | 'mint' | 'ochre';
}

const PANEL_CLASSES: Record<ModalSheetSize, string> = {
  sm: 'w-full sm:max-w-md max-h-[90vh] rounded-t-2xl sm:rounded-card',
  md: 'w-full sm:max-w-lg max-h-[90vh] rounded-t-2xl sm:rounded-card',
  lg: 'w-full sm:max-w-2xl max-h-[92vh] rounded-t-2xl sm:rounded-card',
  xl: 'w-full sm:max-w-5xl max-h-[92vh] rounded-t-2xl sm:rounded-card',
  drawer:
    'w-full sm:max-w-md max-h-[90vh] sm:max-h-none sm:h-full rounded-t-2xl sm:rounded-none sm:rounded-l-card',
};

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null || el.getClientRects().length > 0
  );
}

export const ModalSheet: React.FC<ModalSheetProps> = ({
  open,
  onClose,
  title,
  subtitle,
  size = 'lg',
  closeLabel = 'Đóng cửa sổ',
  footer,
  children,
  bodyClassName = 'p-5 sm:p-6 space-y-5',
  headerTone = 'surface',
}) => {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const isDrawer = size === 'drawer';

  useEffect(() => {
    if (!open) return;
    const prevFocus = document.activeElement as HTMLElement | null;

    const focusTimer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      if (!panel.contains(document.activeElement)) {
        const focusables = getFocusableElements(panel);
        (focusables[0] ?? panel).focus();
      }
    }, 20);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = getFocusableElements(panelRef.current);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      prevFocus?.focus?.();
    };
  }, [open]);

  const content = (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className={`no-print fixed inset-0 z-[60] flex ${
            isDrawer
              ? 'items-end sm:items-stretch sm:justify-end'
              : 'items-end sm:items-center justify-center p-0 sm:p-4'
          } bg-forest-deep/65 dark:bg-black/75 backdrop-blur-sm`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            ref={panelRef}
            tabIndex={-1}
            initial={isDrawer ? { x: 28, opacity: 0.9 } : { y: 24, scale: 0.98, opacity: 0.92 }}
            animate={isDrawer ? { x: 0, opacity: 1 } : { y: 0, scale: 1, opacity: 1 }}
            exit={isDrawer ? { x: 24, opacity: 0 } : { y: 20, scale: 0.98, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className={`${PANEL_CLASSES[size]} bg-[#FAF7EE] dark:bg-[#141F17] border border-border-strong shadow-modal flex flex-col overflow-hidden outline-none`}
          >
            <div className="w-10 h-1 bg-border-strong/80 rounded-sm mx-auto mt-3 sm:hidden shrink-0" />

            <div
              className={`px-5 sm:px-6 py-4 border-b flex items-start justify-between gap-3 shrink-0 ${
                headerTone === 'mint'
                  ? 'bg-mint/70 border-border-mint/70'
                  : headerTone === 'ochre'
                    ? 'bg-ochre-soft/70 border-border-ochre'
                    : 'bg-surface border-border-subtle'
              }`}
            >
              <div className="min-w-0 pt-0.5">
                <h2 id={titleId} className="font-display text-lg sm:text-xl font-semibold text-ink tracking-tight">
                  {title}
                </h2>
                {subtitle && (
                  <p className="text-xs text-ink-muted mt-0.5 truncate">{subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={closeLabel}
                className="focus-ring min-h-[38px] min-w-[38px] -mr-1 -mt-0.5 flex items-center justify-center bg-subtle hover:bg-mint text-ink-secondary hover:text-ink border border-border-subtle/80 rounded-lg transition-all duration-150 active:scale-[0.95] shrink-0 cursor-pointer"
              >
                <X className="w-4.5 h-4.5" aria-hidden="true" />
              </button>
            </div>

            <div className={`flex-1 overflow-y-auto ${bodyClassName}`}>{children}</div>

            {footer && (
              <div className="px-5 sm:px-6 py-3.5 pb-safe border-t border-border-subtle bg-canvas/80 shrink-0">
                {footer}
              </div>
            )}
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
