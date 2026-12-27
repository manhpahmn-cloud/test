import React from 'react';

interface FireflySpec {
  left: string;
  top: string;
  size: number;
  tone: 'lime' | 'ochre';
  dur: string;
  delay: string;
  dx1: string;
  dy1: string;
  dx2: string;
  dy2: string;
  peak: number;
}

const FIREFLIES: readonly FireflySpec[] = [
  { left: '8%', top: '18%', size: 4, tone: 'lime', dur: '19s', delay: '-2s', dx1: '22px', dy1: '-26px', dx2: '-12px', dy2: '-48px', peak: 0.14 },
  { left: '19%', top: '62%', size: 3, tone: 'ochre', dur: '24s', delay: '-7s', dx1: '-18px', dy1: '-30px', dx2: '16px', dy2: '-52px', peak: 0.13 },
  { left: '28%', top: '34%', size: 3.5, tone: 'lime', dur: '21s', delay: '-11s', dx1: '16px', dy1: '-20px', dx2: '-14px', dy2: '-38px', peak: 0.12 },
  { left: '41%', top: '76%', size: 4.5, tone: 'lime', dur: '26s', delay: '-4s', dx1: '26px', dy1: '-34px', dx2: '-8px', dy2: '-56px', peak: 0.14 },
  { left: '53%', top: '22%', size: 3, tone: 'ochre', dur: '18s', delay: '-9s', dx1: '-20px', dy1: '-18px', dx2: '12px', dy2: '-40px', peak: 0.15 },
  { left: '64%', top: '48%', size: 4, tone: 'lime', dur: '23s', delay: '-14s', dx1: '14px', dy1: '-28px', dx2: '-22px', dy2: '-46px', peak: 0.12 },
  { left: '74%', top: '16%', size: 3.5, tone: 'ochre', dur: '20s', delay: '-3s', dx1: '-16px', dy1: '-22px', dx2: '18px', dy2: '-44px', peak: 0.14 },
  { left: '83%', top: '68%', size: 4, tone: 'lime', dur: '25s', delay: '-12s', dx1: '-24px', dy1: '-32px', dx2: '10px', dy2: '-54px', peak: 0.13 },
  { left: '91%', top: '38%', size: 3, tone: 'lime', dur: '17s', delay: '-6s', dx1: '-14px', dy1: '-24px', dx2: '8px', dy2: '-42px', peak: 0.12 },
  { left: '14%', top: '86%', size: 3.5, tone: 'lime', dur: '22s', delay: '-15s', dx1: '20px', dy1: '-26px', dx2: '-10px', dy2: '-48px', peak: 0.11 },
  { left: '47%', top: '54%', size: 3, tone: 'lime', dur: '27s', delay: '-8s', dx1: '18px', dy1: '-22px', dx2: '-16px', dy2: '-36px', peak: 0.11 },
  { left: '79%', top: '84%', size: 4, tone: 'ochre', dur: '21s', delay: '-17s', dx1: '-18px', dy1: '-28px', dx2: '14px', dy2: '-48px', peak: 0.13 },
  { left: '34%', top: '12%', size: 3, tone: 'lime', dur: '24s', delay: '-5s', dx1: '12px', dy1: '-16px', dx2: '-18px', dy2: '-34px', peak: 0.12 },
];

/**
 * Subtle twilight-forest luminous dust / fireflies drifting behind the oil-canvas UI.
 * Pure GPU-composited CSS animations; automatically disabled under prefers-reduced-motion.
 */
export const AmbientFireflies: React.FC = () => {
  return (
    <div
      aria-hidden="true"
      className="ambient-fireflies no-print fixed inset-0 z-0 pointer-events-none overflow-hidden"
    >
      {FIREFLIES.map((mote, idx) => {
        const bg = mote.tone === 'ochre' ? '#D4A359' : '#88D466';
        const glow =
          mote.tone === 'ochre'
            ? '0 0 10px 2px rgba(212, 163, 89, 0.55)'
            : '0 0 10px 2px rgba(136, 212, 102, 0.55)';
        return (
          <span
            key={idx}
            className="firefly-mote"
            style={
              {
                left: mote.left,
                top: mote.top,
                width: `${mote.size}px`,
                height: `${mote.size}px`,
                backgroundColor: bg,
                boxShadow: glow,
                '--dur': mote.dur,
                '--delay': mote.delay,
                '--dx-1': mote.dx1,
                '--dy-1': mote.dy1,
                '--dx-2': mote.dx2,
                '--dy-2': mote.dy2,
                '--peak-opacity': mote.peak,
              } as React.CSSProperties
            }
          />
        );
      })}
    </div>
  );
};
