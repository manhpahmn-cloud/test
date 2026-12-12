import React from 'react';

export type SkeletonVariant = 'rect' | 'pill' | 'circle' | 'card';

export interface SkeletonBlockProps {
  className?: string;
  lines?: number;
  variant?: SkeletonVariant;
}

const RADIUS_CLASSES: Record<SkeletonVariant, string> = {
  rect: 'rounded-input',
  pill: 'rounded-full',
  circle: 'rounded-full',
  card: 'rounded-card',
};

export const SkeletonBlock: React.FC<SkeletonBlockProps> = ({
  className = 'h-4 w-full',
  lines = 1,
  variant = 'rect',
}) => {
  const radiusClass = RADIUS_CLASSES[variant];

  if (lines <= 1) {
    return (
      <div
        aria-hidden="true"
        className={`skeleton-shimmer ${radiusClass} ${className}`}
      />
    );
  }

  return (
    <div aria-hidden="true" className="space-y-2.5">
      {Array.from({ length: lines }, (_, idx) => (
        <div
          key={idx}
          className={`skeleton-shimmer ${radiusClass} ${
            idx === lines - 1 ? 'w-3/4' : 'w-full'
          } ${className}`}
        />
      ))}
    </div>
  );
};
