import React from 'react';
import { motion } from 'motion/react';

export interface SegmentedTabItem<T extends string> {
  id: T;
  label: string;
  testId?: string;
  tone?: 'default' | 'warning' | 'brand' | 'ochre';
}

export type SegmentedTabsVariant = 'segmented' | 'chips';

export interface SegmentedTabsProps<T extends string> {
  tabs: readonly SegmentedTabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  layoutId: string;
  ariaLabel: string;
  size?: 'sm' | 'md';
  variant?: SegmentedTabsVariant;
  className?: string;
}

export function SegmentedTabs<T extends string>({
  tabs,
  value,
  onChange,
  layoutId,
  ariaLabel,
  size = 'md',
  variant = 'segmented',
  className = '',
}: SegmentedTabsProps<T>) {
  const isChips = variant === 'chips';
  const btnHeight =
    size === 'sm'
      ? 'min-h-[34px] px-3 py-1 text-xs'
      : 'min-h-[38px] px-3.5 py-1.5 text-xs sm:text-sm';

  const containerClass = isChips
    ? 'inline-flex items-center gap-1.5 overflow-x-auto max-w-full py-0.5'
    : 'inline-flex items-center gap-0.5 p-1 bg-surface border border-border-subtle rounded-xl shadow-card overflow-x-auto max-w-full';

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`${containerClass} ${className}`}
    >
      {tabs.map((tab) => {
        const isActive = value === tab.id;
        const activeIndicatorClass =
          tab.tone === 'warning'
            ? 'bg-warning-soft border border-warning/30'
            : tab.tone === 'ochre'
              ? 'bg-ochre-soft border border-border-ochre'
              : tab.tone === 'brand' || isChips
                ? 'bg-lime border border-transparent'
                : 'bg-mint dark:bg-mint-strong border border-border-mint/80';

        const textClass = isActive
          ? tab.tone === 'warning'
            ? 'text-warning font-semibold'
            : tab.tone === 'ochre'
              ? 'text-ochre font-semibold'
              : tab.tone === 'brand' || isChips
                ? 'text-lime-ink font-semibold'
                : 'text-brand-text font-semibold'
          : tab.tone === 'warning'
            ? isChips
              ? 'bg-warning-soft/50 text-warning hover:bg-warning-soft'
              : 'text-warning hover:bg-warning-soft/60'
            : tab.tone === 'ochre'
              ? isChips
                ? 'bg-ochre-soft/50 text-ochre hover:bg-ochre-soft border border-border-ochre/60'
                : 'text-ochre hover:bg-ochre-soft/60'
              : isChips
                ? 'bg-subtle text-ink-secondary border border-border-subtle/70 hover:bg-mint/70 hover:text-ink'
                : 'text-ink-secondary hover:text-ink hover:bg-subtle/80';

        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            data-testid={tab.testId}
            onClick={() => onChange(tab.id)}
            className={`focus-ring relative ${btnHeight} rounded-lg font-medium transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 cursor-pointer ${textClass}`}
          >
            {isActive && (
              <motion.span
                layoutId={layoutId}
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                aria-hidden="true"
                className={`absolute inset-0 rounded-lg ${activeIndicatorClass}`}
              />
            )}
            <span className="relative z-10">{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}
