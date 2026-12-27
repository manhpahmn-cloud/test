import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant =
  | 'primary'
  | 'lime'
  | 'forest'
  | 'ochre'
  | 'mint'
  | 'surface'
  | 'secondary'
  | 'outline'
  | 'ghost'
  | 'danger';

export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: React.ReactNode;
  fullWidth?: boolean;
  laserScan?: boolean;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-brand hover:bg-brand-hover text-[#F2EFE9] border border-border-mint/40 shadow-card',
  lime:
    'bg-lime hover:bg-lime-hover text-lime-ink font-bold border border-transparent shadow-soft',
  forest:
    'bg-forest hover:bg-forest-deep text-[#F2EFE9] border border-border-mint/40 shadow-card',
  ochre:
    'bg-ochre-soft hover:bg-ochre/20 text-ochre border border-border-ochre',
  mint:
    'bg-mint hover:bg-mint-strong text-brand-text border border-border-mint/80',
  surface:
    'bg-surface hover:bg-mint text-ink border border-border-subtle shadow-card',
  secondary:
    'bg-subtle hover:bg-mint text-ink border border-border-subtle/80',
  outline:
    'bg-surface hover:bg-subtle text-ink border border-border-subtle hover:border-border-strong',
  ghost:
    'bg-transparent hover:bg-subtle text-ink-secondary hover:text-ink border border-transparent',
  danger:
    'bg-danger hover:brightness-95 dark:hover:brightness-105 text-[#F2EFE9] dark:text-[#1C0609] border border-transparent shadow-card',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-[38px] px-3.5 py-1.5 text-xs gap-1.5 rounded-lg',
  md: 'min-h-[42px] px-4.5 py-2 text-sm gap-2 rounded-xl',
  lg: 'min-h-[48px] px-5.5 py-2.5 text-sm gap-2 rounded-xl',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      icon,
      fullWidth = false,
      laserScan = false,
      children,
      disabled,
      className = '',
      type = 'button',
      ...rest
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        className={`focus-ring btn-spring inline-flex items-center justify-center font-semibold disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer ${
          fullWidth ? 'w-full' : ''
        } ${laserScan ? 'btn-laser-scan' : ''} ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
        {...rest}
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
        ) : laserScan && icon ? (
          <span className="laser-icon-box" aria-hidden="true">
            {icon}
          </span>
        ) : (
          icon
        )}
        {children}
      </button>
    );
  }
);

Button.displayName = 'Button';
