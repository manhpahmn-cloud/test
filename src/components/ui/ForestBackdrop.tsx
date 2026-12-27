import React, { useEffect, useRef } from 'react';

/**
 * Atmospheric "Frosted Forest" full-screen backdrop:
 * - Renders the painterly misty-forest oil landscape blurred (28px) with a deep moss veil
 * - Gently shifts vertically with scroll (parallax) using GPU-only transform, zero React re-renders
 * - Respects prefers-reduced-motion automatically
 */
export const ForestBackdrop: React.FC = () => {
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    let rafId: number | null = null;
    const onScroll = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const el = imgRef.current;
        if (!el) return;
        const offset = Math.max(-48, Math.min(48, window.scrollY * -0.045));
        el.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0) scale(1.14)`;
      });
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="no-print fixed inset-0 z-0 pointer-events-none overflow-hidden"
    >
      <img
        ref={imgRef}
        src="/forest-backdrop.jpg"
        alt=""
        decoding="async"
        className="frosted-forest-img w-full h-full object-cover select-none"
      />
      <div className="frosted-forest-veil absolute inset-0" />
    </div>
  );
};
