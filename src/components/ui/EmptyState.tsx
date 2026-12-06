import React from 'react';

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionIcon?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionIcon,
}) => {
  return (
    <div className="bg-surface border border-border-subtle rounded-2xl p-8 sm:p-10 text-center space-y-3.5 max-w-lg mx-auto my-6 shadow-[var(--shadow-card)]">
      {icon && (
        <div className="w-12 h-12 rounded-2xl bg-brand-soft text-brand-text mx-auto flex items-center justify-center">
          {icon}
        </div>
      )}
      <div className="space-y-1.5">
        <h2 className="text-base sm:text-lg font-bold text-ink">{title}</h2>
        <p className="text-sm text-ink-secondary leading-relaxed max-w-sm mx-auto">
          {description}
        </p>
      </div>
      {actionLabel && onAction && (
        <div className="pt-1">
          <button
            type="button"
            onClick={onAction}
            className="focus-ring inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 text-sm font-semibold text-white bg-brand hover:bg-brand-hover rounded-xl transition"
          >
            {actionIcon}
            <span>{actionLabel}</span>
          </button>
        </div>
      )}
    </div>
  );
};
