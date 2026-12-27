import React, { useEffect, useRef, useState } from 'react';

export interface NumberTickerProps {
  value: number;
  decimals?: number;
  durationMs?: number;
  prefix?: string;
  suffix?: string;
  triggerKey?: string | number;
  className?: string;
}

/**
 * Smooth ease-out number counter (0 -> target in ~0.6s) for exam counts & average scores.
 * Respects prefers-reduced-motion automatically.
 */
export const NumberTicker: React.FC<NumberTickerProps> = ({
  value,
  decimals = 0,
  durationMs = 600,
  prefix = '',
  suffix = '',
  triggerKey,
  className = '',
}) => {
  const [display, setDisplay] = useState<number>(value);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const safeTarget = Number.isFinite(value) ? value : 0;
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced || durationMs <= 0) {
      setDisplay(safeTarget);
      return;
    }

    const startTime = performance.now();
    const tick = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      // Ease-out cubic for snappy start & velvety settle
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(safeTarget * eased);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        setDisplay(safeTarget);
      }
    };

    setDisplay(0);
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, [value, durationMs, triggerKey]);

  const formatted =
    decimals > 0 ? display.toFixed(decimals) : String(Math.round(display));

  return (
    <span className={`tabular-nums ${className}`}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
};
