import React from 'react';

export type MascotMood = 'idle' | 'scanning' | 'sleeping' | 'celebrating';

export interface ForestMascotProps {
  mood?: MascotMood;
  size?: 'sm' | 'md';
  className?: string;
  title?: string;
}

/**
 * Monochrome Line-Art Companion: "Mầm Cây Đeo Kính" (Spectacled Sprout)
 * Uses strictly 2 harmonious tones: Lime Glow (#88E55E / currentColor) & Paper Cream (#F2EFE9 / var(--text-primary)).
 * - idle: gently bobs, blinks, and sips warm tea
 * - scanning: raises magnifying glass & eyes glow bright lime-green
 * - sleeping: curled snoozing with floating Zzz letters (for 0-paper exams)
 * - celebrating: happy jump + green & amber confetti burst for 2s
 */
export const ForestMascot: React.FC<ForestMascotProps> = ({
  mood = 'idle',
  size = 'md',
  className = '',
  title,
}) => {
  const dims = size === 'sm' ? 'w-11 h-9' : 'w-[74px] h-[58px]';
  const defaultTitle =
    mood === 'scanning'
      ? 'Sẵn sàng quét phiếu'
      : mood === 'sleeping'
        ? 'Chưa có bài chấm nào'
        : mood === 'celebrating'
          ? 'Vừa chấm xong bài mới!'
          : 'Bạn đồng hành chấm bài';

  return (
    <div
      className={`inline-flex items-end justify-center select-none pointer-events-none ${dims} ${className}`}
      aria-hidden="true"
      title={title ?? defaultTitle}
    >
      <svg
        viewBox="0 0 88 68"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full overflow-visible drop-shadow-[0_2px_4px_rgba(14,21,16,0.18)]"
      >
        {/* Confetti burst when celebrating */}
        {mood === 'celebrating' && (
          <g>
            <rect
              x="24"
              y="18"
              width="4.5"
              height="4.5"
              rx="1"
              fill="var(--brand-lime)"
              className="mascot-confetti"
              style={{ '--cx': '-16px', '--cy': '-18px' } as React.CSSProperties}
            />
            <rect
              x="58"
              y="16"
              width="4.5"
              height="4.5"
              rx="1"
              fill="var(--brand-lime)"
              className="mascot-confetti"
              style={{ '--cx': '18px', '--cy': '-20px', animationDelay: '0.15s' } as React.CSSProperties}
            />
            <circle
              cx="44"
              cy="12"
              r="2.6"
              fill="var(--brand-ochre)"
              className="mascot-confetti"
              style={{ '--cx': '4px', '--cy': '-22px', animationDelay: '0.28s' } as React.CSSProperties}
            />
            <rect
              x="34"
              y="14"
              width="3.5"
              height="6"
              rx="1"
              fill="var(--text-primary)"
              className="mascot-confetti"
              style={{ '--cx': '-10px', '--cy': '-22px', animationDelay: '0.4s' } as React.CSSProperties}
            />
          </g>
        )}

        {/* Floating Zzz when sleeping */}
        {mood === 'sleeping' && (
          <g fill="var(--brand-lime)" fontFamily="var(--font-mono)" fontWeight="700">
            <text x="61" y="24" fontSize="9.5" className="mascot-zzz-1">
              z
            </text>
            <text x="68" y="16" fontSize="11.5" className="mascot-zzz-2">
              Z
            </text>
          </g>
        )}

        {/* Main character body group */}
        <g className={mood === 'celebrating' ? 'mascot-jump' : mood === 'sleeping' ? '' : 'mascot-bob'}>
          {/* Two little sprout leaves on top */}
          <path
            d="M44 21 C43 13, 35 9, 28 11 C31 17, 37 21, 44 21 Z"
            stroke="var(--brand-lime)"
            strokeWidth="2"
            strokeLinejoin="round"
            fill="var(--brand-lime-soft)"
          />
          <path
            d="M44 21 C46 12, 54 8, 61 11 C57 17, 51 21, 44 21 Z"
            stroke="var(--brand-lime)"
            strokeWidth="2"
            strokeLinejoin="round"
            fill="var(--brand-lime-soft)"
          />
          <path d="M44 21 L44 27" stroke="var(--brand-lime)" strokeWidth="2" strokeLinecap="round" />

          {/* Round cute seed/sprout body sitting on card ledge */}
          <path
            d="M24 46 C24 33, 32 26, 44 26 C56 26, 64 33, 64 46 C64 56, 56 62, 44 62 C32 62, 24 56, 24 46 Z"
            fill="var(--bg-surface)"
            stroke="var(--text-primary)"
            strokeWidth="2"
          />

          {/* Little dangling feet perched over the ledge */}
          <path
            d="M36 62 L35 66 M52 62 L53 66"
            stroke="var(--text-primary)"
            strokeWidth="2"
            strokeLinecap="round"
          />

          {/* Round minimalist spectacles */}
          <circle
            cx="37"
            cy="43"
            r="6.2"
            stroke={mood === 'scanning' ? 'var(--brand-lime)' : 'var(--text-primary)'}
            strokeWidth="1.9"
            fill={mood === 'scanning' ? 'var(--brand-lime-soft)' : 'none'}
          />
          <circle
            cx="51"
            cy="43"
            r="6.2"
            stroke={mood === 'scanning' ? 'var(--brand-lime)' : 'var(--text-primary)'}
            strokeWidth="1.9"
            fill={mood === 'scanning' ? 'var(--brand-lime-soft)' : 'none'}
          />
          <path
            d="M43.2 43 L44.8 43"
            stroke={mood === 'scanning' ? 'var(--brand-lime)' : 'var(--text-primary)'}
            strokeWidth="1.8"
            strokeLinecap="round"
          />

          {/* Eyes by mood */}
          {mood === 'sleeping' ? (
            <g stroke="var(--text-primary)" strokeWidth="1.8" strokeLinecap="round">
              <path d="M34.2 43.5 Q37 46 39.8 43.5" />
              <path d="M48.2 43.5 Q51 46 53.8 43.5" />
            </g>
          ) : mood === 'celebrating' ? (
            <g stroke="var(--brand-lime)" strokeWidth="2" strokeLinecap="round">
              <path d="M34.5 44 Q37 40.5 39.5 44" />
              <path d="M48.5 44 Q51 40.5 53.5 44" />
            </g>
          ) : mood === 'scanning' ? (
            <g>
              <circle cx="37" cy="43" r="2.4" fill="var(--brand-lime)" />
              <circle cx="51" cy="43" r="2.4" fill="var(--brand-lime)" />
              <path d="M31 43 L43 43 M45 43 L57 43" stroke="var(--brand-lime)" strokeWidth="1.2" opacity="0.7" />
            </g>
          ) : (
            <g className="mascot-blink">
              <circle cx="37" cy="43" r="2" fill="var(--brand-lime)" />
              <circle cx="51" cy="43" r="2" fill="var(--brand-lime)" />
            </g>
          )}

          {/* Tiny mouth */}
          {mood === 'sleeping' ? (
            <circle cx="44" cy="51.5" r="1.4" stroke="var(--text-primary)" strokeWidth="1.5" />
          ) : mood === 'celebrating' ? (
            <path d="M40.5 50.5 Q44 55 47.5 50.5" stroke="var(--brand-lime)" strokeWidth="1.9" strokeLinecap="round" />
          ) : (
            <path d="M41.5 51.5 Q44 53.6 46.5 51.5" stroke="var(--text-primary)" strokeWidth="1.7" strokeLinecap="round" />
          )}

          {/* Accessory: Hot teacup (idle) or Magnifying glass (scanning) */}
          {mood === 'idle' && (
            <g>
              <rect
                x="63"
                y="49"
                width="10"
                height="9"
                rx="2.5"
                fill="var(--bg-surface)"
                stroke="var(--text-primary)"
                strokeWidth="1.7"
              />
              <path
                d="M73 51.5 C76 51.5, 76 56, 73 56"
                stroke="var(--text-primary)"
                strokeWidth="1.6"
                fill="none"
              />
              <path
                d="M66.5 46.5 Q67.5 44 66.5 41.5"
                stroke="var(--brand-lime)"
                strokeWidth="1.4"
                strokeLinecap="round"
                className="mascot-steam"
              />
              <path
                d="M70 46.5 Q71 44 70 41.5"
                stroke="var(--brand-lime)"
                strokeWidth="1.4"
                strokeLinecap="round"
                className="mascot-steam"
                style={{ animationDelay: '0.9s' }}
              />
            </g>
          )}

          {mood === 'scanning' && (
            <g>
              <circle
                cx="71"
                cy="38"
                r="6.5"
                stroke="var(--brand-lime)"
                strokeWidth="2"
                fill="var(--brand-lime-soft)"
              />
              <path d="M66.5 43 L62 49" stroke="var(--text-primary)" strokeWidth="2.2" strokeLinecap="round" />
              <path d="M68.5 35.5 L71 33.5" stroke="var(--text-primary)" strokeWidth="1.5" strokeLinecap="round" />
            </g>
          )}
        </g>
      </svg>
    </div>
  );
};
