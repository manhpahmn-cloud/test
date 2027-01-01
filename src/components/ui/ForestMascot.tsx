import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';

export type MascotMood =
  | 'idle'
  | 'scanning'
  | 'sleeping'
  | 'celebrating'
  | 'thinking'
  | 'waving';

export interface ForestMascotProps {
  mood?: MascotMood;
  size?: 'sm' | 'md';
  interactive?: boolean;
  className?: string;
  title?: string;
}

const CUTE_QUIPS = [
  'Sẵn sàng chấm!',
  'Mắt tinh 100%!',
  'Chúc thầy/cô chấm nhanh!',
  'Làm tách trà nhé ☕',
];

const ORGANIC_EASE = [0.42, 0, 0.58, 1] as const;

/**
 * Multi-part physics-animated Botanical Line-Art Companion: "Mầm Cây Đeo Kính"
 * Driven by `motion/react` spring & layered easing curves (honors `<MotionConfig reducedMotion="user">`):
 * - Independent organic breathing squash-and-stretch body
 * - Phase-shifted swaying sprout leaves & swinging dangling feet
 * - Natural double-blink & curious glancing pupils
 * - Sweeping magnifying glass (`scanning` / `thinking`), curling tea steam (`idle`),
 *   drifting Zzz (`sleeping`), spring-bounce confetti (`celebrating`), and interactive wave (`waving`).
 */
export const ForestMascot: React.FC<ForestMascotProps> = ({
  mood = 'idle',
  size = 'md',
  interactive = false,
  className = '',
  title,
}) => {
  const [tapWaving, setTapWaving] = useState(false);
  const [quipIdx, setQuipIdx] = useState(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    };
  }, []);

  const activeMood: MascotMood = tapWaving ? 'waving' : mood;
  const dims = size === 'sm' ? 'w-11 h-9' : 'w-[76px] h-[60px]';
  const defaultTitle =
    activeMood === 'scanning'
      ? 'Sẵn sàng quét phiếu'
      : activeMood === 'thinking'
        ? 'Đang kiểm tra dữ liệu'
        : activeMood === 'sleeping'
          ? 'Chưa có bài chấm nào'
          : activeMood === 'celebrating'
            ? 'Vừa chấm xong bài mới!'
            : activeMood === 'waving'
              ? CUTE_QUIPS[quipIdx]
              : interactive
                ? 'Chạm vào bạn đồng hành'
                : 'Bạn đồng hành chấm bài';

  const handleTap = () => {
    if (!interactive) return;
    if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    setQuipIdx((idx) => (idx + 1) % CUTE_QUIPS.length);
    setTapWaving(true);
    tapTimerRef.current = setTimeout(() => {
      tapTimerRef.current = null;
      setTapWaving(false);
    }, 2300);
  };

  const isScanningOrThinking = activeMood === 'scanning' || activeMood === 'thinking';

  // Smooth multi-state body physics
  const bodyAnimate =
    activeMood === 'celebrating'
      ? {
          y: [0, 1.5, -8.5, 0.8, 0],
          scaleX: [1, 1.07, 0.94, 1.04, 1],
          scaleY: [1, 0.92, 1.08, 0.96, 1],
          rotate: [0, -2, 2.5, -1, 0],
        }
      : activeMood === 'waving'
        ? {
            y: [0, -3.2, -1.2, -3.2, 0],
            scaleX: [1, 0.97, 1.02, 0.98, 1],
            scaleY: [1, 1.04, 0.98, 1.03, 1],
            rotate: [0, -6.5, 6, -4.5, 0],
          }
        : activeMood === 'sleeping'
          ? {
              y: [1.4, 0.5, 1.8, 1.4],
              scaleX: [1, 0.978, 1.018, 1],
              scaleY: [0.98, 1.025, 0.97, 0.98],
              rotate: [-1.2, -0.4, -1.5, -1.2],
            }
          : isScanningOrThinking
            ? {
                y: [0, -1.8, 0],
                scaleX: [1, 0.99, 1],
                scaleY: [1, 1.018, 1],
                rotate: [1.6, -1.4, 1.6],
              }
            : {
                y: [0, -2.4, 0],
                scaleX: [1, 0.982, 1],
                scaleY: [1, 1.026, 1],
                rotate: [-0.8, 0.9, -0.8],
              };

  const bodyTransition =
    activeMood === 'celebrating'
      ? { duration: 0.85, repeat: Infinity, ease: ORGANIC_EASE }
      : activeMood === 'waving'
        ? { duration: 0.95, repeat: Infinity, ease: ORGANIC_EASE }
        : activeMood === 'sleeping'
          ? { duration: 4.4, repeat: Infinity, ease: ORGANIC_EASE }
          : isScanningOrThinking
            ? { duration: 2.5, repeat: Infinity, ease: ORGANIC_EASE }
            : { duration: 3.6, repeat: Infinity, ease: ORGANIC_EASE };

  const svgContent = (
    <svg
      viewBox="0 0 88 68"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="w-full h-full overflow-visible drop-shadow-[0_2px_6px_rgba(14,21,16,0.2)]"
    >
      {/* Joyful confetti sparkles when celebrating or waving */}
      {(activeMood === 'celebrating' || activeMood === 'waving') && (
        <g>
          <motion.rect
            x="24"
            y="18"
            width="4.5"
            height="4.5"
            rx="1.2"
            fill="var(--brand-lime)"
            initial={{ x: 0, y: 0, scale: 0.4, opacity: 0, rotate: 0 }}
            animate={{ x: -16, y: -19, scale: [0.4, 1.1, 0.8], opacity: [0, 1, 0], rotate: -135 }}
            transition={{ duration: 1.25, repeat: Infinity, ease: 'easeOut' }}
          />
          <motion.rect
            x="58"
            y="16"
            width="4.5"
            height="4.5"
            rx="1.2"
            fill="var(--brand-lime)"
            initial={{ x: 0, y: 0, scale: 0.4, opacity: 0, rotate: 0 }}
            animate={{ x: 18, y: -21, scale: [0.4, 1.1, 0.8], opacity: [0, 1, 0], rotate: 145 }}
            transition={{ duration: 1.25, delay: 0.18, repeat: Infinity, ease: 'easeOut' }}
          />
          <motion.circle
            cx="44"
            cy="12"
            r="2.6"
            fill="var(--brand-ochre)"
            initial={{ x: 0, y: 0, scale: 0.3, opacity: 0 }}
            animate={{ x: 5, y: -22, scale: [0.3, 1.15, 0.7], opacity: [0, 1, 0] }}
            transition={{ duration: 1.3, delay: 0.32, repeat: Infinity, ease: 'easeOut' }}
          />
          {activeMood === 'celebrating' && (
            <motion.rect
              x="34"
              y="14"
              width="3.5"
              height="6"
              rx="1"
              fill="var(--text-primary)"
              initial={{ x: 0, y: 0, scale: 0.4, opacity: 0, rotate: 0 }}
              animate={{ x: -10, y: -23, scale: [0.4, 1, 0.7], opacity: [0, 0.95, 0], rotate: 120 }}
              transition={{ duration: 1.3, delay: 0.46, repeat: Infinity, ease: 'easeOut' }}
            />
          )}
        </g>
      )}

      {/* Drifting Zzz letters when sleeping */}
      {activeMood === 'sleeping' && (
        <g fill="var(--brand-lime)" fontFamily="var(--font-mono)" fontWeight="700">
          <motion.text
            x="60"
            y="25"
            fontSize="9.5"
            initial={{ x: 0, y: 4, opacity: 0, scale: 0.75 }}
            animate={{ x: [0, 4, 8], y: [4, -4, -12], opacity: [0, 0.9, 0], scale: [0.75, 1, 1.1] }}
            transition={{ duration: 2.8, repeat: Infinity, ease: 'easeOut' }}
          >
            z
          </motion.text>
          <motion.text
            x="67"
            y="17"
            fontSize="11.5"
            initial={{ x: 0, y: 4, opacity: 0, scale: 0.75 }}
            animate={{ x: [0, 5, 10], y: [4, -5, -14], opacity: [0, 0.9, 0], scale: [0.75, 1.05, 1.15] }}
            transition={{ duration: 2.8, delay: 1.1, repeat: Infinity, ease: 'easeOut' }}
          >
            Z
          </motion.text>
        </g>
      )}

      {/* Main Articulated Body Group (pivot at bottom-center ledge) */}
      <motion.g
        style={{ originX: '44px', originY: '62px' }}
        animate={bodyAnimate}
        transition={bodyTransition}
      >
        {/* Stem */}
        <path d="M44 20.5 L44 27" stroke="var(--brand-lime)" strokeWidth="2" strokeLinecap="round" />

        {/* Left sprout leaf (independent breeze phase) */}
        <motion.path
          d="M44 21 C43 13, 35 9, 28 11 C31 17, 37 21, 44 21 Z"
          stroke="var(--brand-lime)"
          strokeWidth="2"
          strokeLinejoin="round"
          fill="var(--brand-lime-soft)"
          style={{ originX: '44px', originY: '21px' }}
          animate={
            activeMood === 'sleeping'
              ? { rotate: [-4, -2, -4] }
              : activeMood === 'celebrating' || activeMood === 'waving'
                ? { rotate: [0, -14, 8, -10, 0] }
                : { rotate: [0, -6.5, 2.5, 0] }
          }
          transition={{
            duration: activeMood === 'celebrating' || activeMood === 'waving' ? 0.9 : 3.8,
            repeat: Infinity,
            ease: ORGANIC_EASE,
          }}
        />

        {/* Right sprout leaf (phase-shifted for organic flutter) */}
        <motion.path
          d="M44 21 C46 12, 54 8, 61 11 C57 17, 51 21, 44 21 Z"
          stroke="var(--brand-lime)"
          strokeWidth="2"
          strokeLinejoin="round"
          fill="var(--brand-lime-soft)"
          style={{ originX: '44px', originY: '21px' }}
          animate={
            activeMood === 'sleeping'
              ? { rotate: [4, 2, 4] }
              : activeMood === 'celebrating' || activeMood === 'waving'
                ? { rotate: [0, 14, -8, 10, 0] }
                : { rotate: [0, 6, -3.5, 0] }
          }
          transition={{
            duration: activeMood === 'celebrating' || activeMood === 'waving' ? 0.9 : 4.2,
            delay: activeMood === 'sleeping' ? 0.2 : 0.35,
            repeat: Infinity,
            ease: ORGANIC_EASE,
          }}
        />

        {/* Little dangling feet perched over the ledge (gentle alternate kick) */}
        <motion.path
          d="M36 61.5 L34.8 66.2"
          stroke="var(--text-primary)"
          strokeWidth="2"
          strokeLinecap="round"
          style={{ originX: '36px', originY: '61.5px' }}
          animate={
            activeMood === 'sleeping'
              ? { rotate: 0 }
              : activeMood === 'celebrating'
                ? { rotate: [-12, 14, -12] }
                : { rotate: [-5, 6, -5] }
          }
          transition={{
            duration: activeMood === 'celebrating' ? 0.65 : 2.8,
            repeat: Infinity,
            ease: ORGANIC_EASE,
          }}
        />
        <motion.path
          d="M52 61.5 L53.2 66.2"
          stroke="var(--text-primary)"
          strokeWidth="2"
          strokeLinecap="round"
          style={{ originX: '52px', originY: '61.5px' }}
          animate={
            activeMood === 'sleeping'
              ? { rotate: 0 }
              : activeMood === 'celebrating'
                ? { rotate: [14, -12, 14] }
                : { rotate: [6, -5, 6] }
          }
          transition={{
            duration: activeMood === 'celebrating' ? 0.65 : 2.8,
            repeat: Infinity,
            ease: ORGANIC_EASE,
          }}
        />

        {/* Round cute seed/sprout body sitting on card ledge */}
        <path
          d="M24 46 C24 33, 32 26, 44 26 C56 26, 64 33, 64 46 C64 56, 56 62, 44 62 C32 62, 24 56, 24 46 Z"
          fill="var(--bg-surface)"
          stroke="var(--text-primary)"
          strokeWidth="2"
        />

        {/* Soft warm ochre blush cheeks */}
        <ellipse cx="30" cy="49.5" rx="2.7" ry="1.45" fill="var(--brand-ochre)" opacity="0.45" />
        <ellipse cx="58" cy="49.5" rx="2.7" ry="1.45" fill="var(--brand-ochre)" opacity="0.45" />

        {/* Round minimalist spectacles */}
        <circle
          cx="37"
          cy="43"
          r="6.2"
          stroke={isScanningOrThinking ? 'var(--brand-lime)' : 'var(--text-primary)'}
          strokeWidth="1.9"
          fill={isScanningOrThinking ? 'var(--brand-lime-soft)' : 'none'}
        />
        <circle
          cx="51"
          cy="43"
          r="6.2"
          stroke={isScanningOrThinking ? 'var(--brand-lime)' : 'var(--text-primary)'}
          strokeWidth="1.9"
          fill={isScanningOrThinking ? 'var(--brand-lime-soft)' : 'none'}
        />
        <path
          d="M43.2 43 L44.8 43"
          stroke={isScanningOrThinking ? 'var(--brand-lime)' : 'var(--text-primary)'}
          strokeWidth="1.8"
          strokeLinecap="round"
        />

        {/* Expressive Eyes by Mood */}
        {activeMood === 'sleeping' ? (
          <g stroke="var(--text-primary)" strokeWidth="1.8" strokeLinecap="round">
            <path d="M34.2 43.5 Q37 46 39.8 43.5" />
            <path d="M48.2 43.5 Q51 46 53.8 43.5" />
          </g>
        ) : activeMood === 'celebrating' ? (
          <g stroke="var(--brand-lime)" strokeWidth="2" strokeLinecap="round">
            <path d="M34.5 44 Q37 40.2 39.5 44" />
            <path d="M48.5 44 Q51 40.2 53.5 44" />
          </g>
        ) : activeMood === 'waving' ? (
          <g>
            {/* Playful wink + bright pupil */}
            <path
              d="M34.5 43.5 Q37 40.6 39.5 43.5"
              stroke="var(--brand-lime)"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <circle cx="51" cy="43" r="2.2" fill="var(--brand-lime)" />
          </g>
        ) : isScanningOrThinking ? (
          <g>
            <motion.g
              animate={{ x: [-1.1, 1.1, -1.1] }}
              transition={{ duration: 2.2, repeat: Infinity, ease: ORGANIC_EASE }}
            >
              <circle cx="37" cy="43" r="2.3" fill="var(--brand-lime)" />
              <circle cx="51" cy="43" r="2.3" fill="var(--brand-lime)" />
            </motion.g>
            <motion.path
              d="M31 43 L43 43 M45 43 L57 43"
              stroke="var(--brand-lime)"
              strokeWidth="1.2"
              animate={{ opacity: [0.35, 0.9, 0.35] }}
              transition={{ duration: 1.4, repeat: Infinity, ease: 'easeInOut' }}
            />
          </g>
        ) : (
          <motion.g
            style={{ originX: '44px', originY: '43px' }}
            animate={{
              scaleY: [1, 1, 0.08, 1, 1, 0.08, 1],
              x: [0, 0.7, 0.7, 0, -0.7, -0.7, 0],
            }}
            transition={{
              duration: 5.4,
              times: [0, 0.44, 0.465, 0.495, 0.88, 0.905, 0.935],
              repeat: Infinity,
              ease: 'easeInOut',
            }}
          >
            <circle cx="37" cy="43" r="2.05" fill="var(--brand-lime)" />
            <circle cx="51" cy="43" r="2.05" fill="var(--brand-lime)" />
          </motion.g>
        )}

        {/* Mouth */}
        {activeMood === 'sleeping' ? (
          <motion.circle
            cx="44"
            cy="51.5"
            r="1.4"
            stroke="var(--text-primary)"
            strokeWidth="1.5"
            animate={{ scale: [1, 1.25, 1] }}
            transition={{ duration: 4.4, repeat: Infinity, ease: ORGANIC_EASE }}
            style={{ originX: '44px', originY: '51.5px' }}
          />
        ) : activeMood === 'celebrating' || activeMood === 'waving' ? (
          <path
            d="M40.5 50.5 Q44 55.2 47.5 50.5"
            stroke="var(--brand-lime)"
            strokeWidth="1.95"
            strokeLinecap="round"
          />
        ) : (
          <path
            d="M41.5 51.5 Q44 53.7 46.5 51.5"
            stroke="var(--text-primary)"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        )}

        {/* Accessory: Warm teacup with silky rising steam (idle) */}
        {activeMood === 'idle' && (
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
            <motion.path
              d="M66.5 46.5 Q67.8 44 66.5 41.5"
              stroke="var(--brand-lime)"
              strokeWidth="1.4"
              strokeLinecap="round"
              initial={{ y: 2, opacity: 0 }}
              animate={{ y: [2, -3, -8], x: [0, 1.2, -0.5], opacity: [0, 0.75, 0] }}
              transition={{ duration: 2.5, repeat: Infinity, ease: 'easeOut' }}
            />
            <motion.path
              d="M70 46.5 Q71.2 44 70 41.5"
              stroke="var(--brand-lime)"
              strokeWidth="1.4"
              strokeLinecap="round"
              initial={{ y: 2, opacity: 0 }}
              animate={{ y: [2, -3, -8], x: [0, -1, 0.8], opacity: [0, 0.75, 0] }}
              transition={{ duration: 2.5, delay: 1.05, repeat: Infinity, ease: 'easeOut' }}
            />
          </g>
        )}

        {/* Accessory: Sweeping magnifying glass (scanning / thinking) */}
        {isScanningOrThinking && (
          <motion.g
            style={{ originX: '62px', originY: '49px' }}
            animate={{
              x: [0, -3.5, -1.5, 1.5, 0],
              y: [0, -2.8, 0.8, -1.8, 0],
              rotate: [0, -11, -4, 5, 0],
            }}
            transition={{ duration: 2.4, repeat: Infinity, ease: ORGANIC_EASE }}
          >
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
          </motion.g>
        )}

        {/* Accessory: Waving arm (waving) */}
        {activeMood === 'waving' && (
          <motion.path
            d="M63 48 Q71 40 74 33"
            stroke="var(--brand-lime)"
            strokeWidth="2.2"
            strokeLinecap="round"
            style={{ originX: '63px', originY: '48px' }}
            animate={{ rotate: [0, 14, -9, 14, 0] }}
            transition={{ duration: 0.75, repeat: Infinity, ease: ORGANIC_EASE }}
          />
        )}
      </motion.g>
    </svg>
  );

  if (interactive) {
    return (
      <div className={`relative inline-flex items-end justify-center select-none ${dims} ${className}`}>
        <AnimatePresence>
          {tapWaving && (
            <motion.span
              key={quipIdx}
              role="status"
              initial={{ opacity: 0, y: 6, scale: 0.86 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.92 }}
              transition={{ type: 'spring', stiffness: 360, damping: 24 }}
              className="pointer-events-none absolute -top-7 right-0 whitespace-nowrap rounded-lg bg-surface border border-border-mint/80 px-2.5 py-0.5 text-[10px] font-semibold text-ink shadow-card"
            >
              {CUTE_QUIPS[quipIdx]}
            </motion.span>
          )}
        </AnimatePresence>
        <motion.button
          type="button"
          onClick={handleTap}
          title={title ?? defaultTitle}
          aria-label="Chạm vào linh vật"
          whileHover={{ scale: 1.06, y: -1 }}
          whileTap={{ scale: 0.92 }}
          transition={{ type: 'spring', stiffness: 380, damping: 20 }}
          className="focus-ring w-full h-full inline-flex items-end justify-center rounded-xl cursor-pointer"
        >
          {svgContent}
        </motion.button>
      </div>
    );
  }

  return (
    <div
      className={`inline-flex items-end justify-center select-none pointer-events-none ${dims} ${className}`}
      aria-hidden="true"
      title={title ?? defaultTitle}
    >
      {svgContent}
    </div>
  );
};
