import React from 'react';

interface SkeletonBlockProps {
  className?: string;
  lines?: number;
}

export const SkeletonBlock: React.FC<SkeletonBlockProps> = ({
  className = 'h-4 w-full',
  lines = 1,
}) => {
  if (lines <= 1) {
    return (
      <div
        aria-hidden="true"
        className={`skeleton-shimmer rounded-xl ${className}`}
      />
    );
  }

  return (
    <div aria-hidden="true" className="space-y-2.5">
      {Array.from({ length: lines }, (_, idx) => (
        <div
          key={idx}
          className={`skeleton-shimmer rounded-xl ${
            idx === lines - 1 ? 'w-3/4' : 'w-full'
          } ${className}`}
        />
      ))}
    </div>
  );
};
