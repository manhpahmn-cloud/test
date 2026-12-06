import React from 'react';
import { motion } from 'motion/react';

export interface SegmentedTabItem<T extends string> {
  id: T;
  label: string;
  testId?: string;
  tone?: 'default' | 'warning' | 'brand';
}

interface SegmentedTabsProps<T extends string> {
  tabs: readonly SegmentedTabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  layoutId: string;
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function SegmentedTabs<T extends string>({
  tabs,
  value,
  onChange,
  layoutId,
  ariaLabel,
  size = 'md',
  className = '',
}: SegmentedTabsProps<T>) {
  const btnHeight = size === 'sm' ? 'min-h-[34px] px-2.5 py-1 text-xs' : 'min-h-[38px] px-3 py-1.5 text-xs sm:text-sm';

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex items-center p-1 bg-subtle border border-border-subtle/70 rounded-xl overflow-x-auto max-w-full ${className}`}
    >
      {tabs.map((tab) => {
        const isActive = value === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            data-testid={tab.testId}
            onClick={() => onChange(tab.id)}
            className={`focus-ring relative ${btnHeight} rounded-lg font-medium transition-colors whitespace-nowrap shrink-0 ${
              isActive
                ? tab.tone === 'brand'
                  ? 'text-brand-text font-semibold'
                  : 'text-ink font-semibold'
                : tab.tone === 'warning'
                  ? 'text-amber-700 dark:text-amber-400 hover:text-ink'
                  : 'text-ink-secondary hover:text-ink'
            }`}
          >
            {isActive && (
              <motion.span
                layoutId={layoutId}
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                aria-hidden="true"
                className="absolute inset-0 bg-surface rounded-lg shadow-xs border border-border-subtle/60"
              />
            )}
            <span className="relative z-10">{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}
