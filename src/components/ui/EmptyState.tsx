import React from 'react';
import { Button, type ButtonVariant } from './Button';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionIcon?: React.ReactNode;
  actionVariant?: ButtonVariant;
  surface?: 'surface' | 'mint' | 'ochre';
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionIcon,
  actionVariant = 'lime',
  surface = 'surface',
  className = '',
}) => {
  const containerClass =
    surface === 'mint'
      ? 'bg-mint border-border-mint/80'
      : surface === 'ochre'
        ? 'bg-ochre-soft border-border-ochre shadow-card'
        : 'bg-surface border-border-subtle shadow-card';

  const iconContainerClass =
    surface === 'mint'
      ? 'bg-surface text-brand-text border border-border-mint/80 shadow-card'
      : surface === 'ochre'
        ? 'bg-surface text-ochre border border-border-ochre shadow-card'
        : 'bg-mint text-brand-text border border-border-mint/70';

  return (
    <div
      className={`border rounded-card p-8 sm:p-10 text-center space-y-4 max-w-lg mx-auto my-6 ${containerClass} ${className}`}
    >
      {icon && (
        <div
          className={`w-14 h-14 rounded-xl mx-auto flex items-center justify-center ${iconContainerClass}`}
        >
          {icon}
        </div>
      )}
      <div className="space-y-1.5">
        <h2 className="font-display text-lg sm:text-xl font-semibold text-ink tracking-tight">
          {title}
        </h2>
        <p className="text-sm text-ink-secondary leading-relaxed max-w-sm mx-auto">
          {description}
        </p>
      </div>
      {actionLabel && onAction && (
        <div className="pt-1">
          <Button
            variant={actionVariant}
            size="md"
            icon={actionIcon}
            onClick={onAction}
          >
            {actionLabel}
          </Button>
        </div>
      )}
    </div>
  );
};
