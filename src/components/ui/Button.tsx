import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant =
  | 'primary'
  | 'lime'
  | 'forest'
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
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-brand hover:bg-brand-hover text-white border border-transparent shadow-card',
  lime:
    'bg-lime hover:bg-lime-hover text-lime-ink font-bold border border-transparent shadow-soft',
  forest:
    'bg-forest hover:bg-forest-deep text-white border border-transparent shadow-card',
  mint:
    'bg-mint hover:bg-mint-strong text-brand-text border border-border-mint/80',
  surface:
    'bg-surface hover:bg-mint text-ink border border-transparent shadow-card',
  secondary:
    'bg-subtle hover:bg-mint text-ink border border-transparent',
  outline:
    'bg-surface hover:bg-subtle text-ink border border-border-subtle hover:border-border-strong',
  ghost:
    'bg-transparent hover:bg-subtle text-ink-secondary hover:text-ink border border-transparent',
  danger:
    'bg-danger hover:brightness-95 dark:hover:brightness-105 text-white dark:text-[#1C0609] border border-transparent shadow-card',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-[40px] px-3.5 py-1.5 text-xs gap-1.5 rounded-full',
  md: 'min-h-[44px] px-5 py-2 text-sm gap-2 rounded-full',
  lg: 'min-h-[50px] px-6 py-2.5 text-sm gap-2 rounded-full',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      icon,
      fullWidth = false,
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
        className={`focus-ring inline-flex items-center justify-center font-semibold transition-all duration-150 ease-out active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer ${
          fullWidth ? 'w-full' : ''
        } ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
        {...rest}
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
        ) : (
          icon
        )}
        {children}
      </button>
    );
  }
);

Button.displayName = 'Button';
