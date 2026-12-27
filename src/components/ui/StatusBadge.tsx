import React from 'react';

export type StatusBadgeTone =
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'brand'
  | 'mint'
  | 'lime'
  | 'forest'
  | 'ochre'
  | 'neutral';

export interface StatusBadgeProps {
  tone?: StatusBadgeTone;
  size?: 'sm' | 'md';
  dot?: boolean;
  icon?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<StatusBadgeTone, string> = {
  success: 'bg-success-soft text-success border-success/20',
  warning: 'bg-warning-soft text-warning border-warning/25',
  danger: 'bg-danger-soft text-danger border-danger/20',
  info: 'bg-info-soft text-info border-info/20',
  brand: 'bg-brand-soft text-brand-text border-border-mint/80',
  mint: 'bg-mint text-brand-text border-border-mint',
  lime: 'bg-lime text-lime-ink border-transparent font-semibold',
  forest: 'bg-forest text-[#F2EFE9] border-border-mint/40',
  ochre: 'bg-ochre-soft text-ochre border-border-ochre',
  neutral: 'bg-subtle text-ink-secondary border-border-subtle',
};

const DOT_CLASSES: Record<StatusBadgeTone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
  brand: 'bg-brand-text',
  mint: 'bg-brand-text',
  lime: 'bg-lime-ink',
  forest: 'bg-lime',
  ochre: 'bg-ochre',
  neutral: 'bg-ink-muted',
};

const SIZE_CLASSES = {
  sm: 'px-2.5 py-0.5 text-[11px] gap-1',
  md: 'px-3 py-1 text-xs gap-1.5',
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  tone = 'neutral',
  size = 'md',
  dot = false,
  icon,
  children,
  className = '',
}) => {
  return (
    <span
      className={`inline-flex items-center rounded-lg border font-medium whitespace-nowrap leading-tight ${SIZE_CLASSES[size]} ${TONE_CLASSES[tone]} ${className}`}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT_CLASSES[tone]}`}
        />
      )}
      {icon}
      <span>{children}</span>
    </span>
  );
};
