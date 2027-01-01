import React from 'react';

export interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_MAP = {
  sm: 'w-8 h-8 rounded-[10px]',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-12 h-12 rounded-2xl',
} as const;

/**
 * Architectural Optical OMR Brand Mark for "Chấm Thi 2025":
 * Deep botanical lacquer badge with brushed antique-gold L-bracket viewfinder corners,
 * a 3-row precision OMR bubble sheet grid, and a luminous lime-green grading seal.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 'md', className = '' }) => {
  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 overflow-hidden bg-[#132317] border border-[#D4A359]/55 shadow-card ${SIZE_MAP[size]} ${className}`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 44 44"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full"
      >
        <defs>
          <linearGradient id="ct25-lacquer" x1="4" y1="2" x2="40" y2="42" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1D3623" />
            <stop offset="55%" stopColor="#132317" />
            <stop offset="100%" stopColor="#0B150E" />
          </linearGradient>
          <linearGradient id="ct25-sheen" x1="0" y1="0" x2="32" y2="26" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F2EFE9" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#F2EFE9" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="ct25-brass" x1="6" y1="6" x2="38" y2="38" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F0CB85" />
            <stop offset="100%" stopColor="#B6802C" />
          </linearGradient>
        </defs>

        {/* Botanical lacquer base + gentle top-left specular sheen */}
        <rect width="44" height="44" fill="url(#ct25-lacquer)" />
        <path d="M0 0 H44 V16 C28 19, 14 23, 0 29 Z" fill="url(#ct25-sheen)" />

        {/* Subtle inner ruled sheet outline */}
        <rect
          x="7.5"
          y="7.5"
          width="29"
          height="29"
          rx="4"
          stroke="#F2EFE9"
          strokeOpacity="0.12"
          strokeWidth="0.9"
        />

        {/* 4 Precision Optical Viewfinder L-Brackets (Brushed Brass) */}
        <g stroke="url(#ct25-brass)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6.5 12 V7.5 C6.5 6.95 6.95 6.5 7.5 6.5 H12" />
          <path d="M32 6.5 H36.5 C37.05 6.5 37.5 6.95 37.5 7.5 V12" />
          <path d="M6.5 32 V36.5 C6.5 37.05 6.95 37.5 7.5 37.5 H12" />
          <path d="M32 37.5 H36.5 C37.05 37.5 37.5 37.05 37.5 36.5 V32" />
        </g>

        {/* Row 1: OMR bubbles */}
        <circle cx="14.5" cy="14.5" r="2.35" stroke="#F2EFE9" strokeOpacity="0.48" strokeWidth="1.25" />
        <circle cx="22" cy="14.5" r="2.45" fill="#E2B15B" />
        <circle cx="29.5" cy="14.5" r="2.35" stroke="#F2EFE9" strokeOpacity="0.48" strokeWidth="1.25" />

        {/* Row 2: OMR bubbles */}
        <circle cx="14.5" cy="22" r="2.45" fill="#F2EFE9" fillOpacity="0.88" />
        <circle cx="22" cy="22" r="2.35" stroke="#F2EFE9" strokeOpacity="0.45" strokeWidth="1.25" />
        <circle cx="29.5" cy="22" r="2.35" stroke="#F2EFE9" strokeOpacity="0.45" strokeWidth="1.25" />

        {/* Row 3: Left bubble + Overlapping Luminous Lime Grading Seal */}
        <circle cx="14.5" cy="29.5" r="2.35" stroke="#F2EFE9" strokeOpacity="0.42" strokeWidth="1.25" />
        <circle cx="22" cy="29.5" r="2.35" stroke="#F2EFE9" strokeOpacity="0.3" strokeWidth="1.25" />

        {/* Hero Grading Checkmark Seal */}
        <circle cx="29.5" cy="29.5" r="6.4" fill="#132317" />
        <circle cx="29.5" cy="29.5" r="5.3" fill="#88E55E" />
        <path
          d="M27.1 29.6 L28.8 31.3 L32.2 27.6"
          stroke="#0D1C11"
          strokeWidth="1.95"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
};

export interface BrandLockupProps {
  variant?: 'desktop' | 'mobile';
  subtitle?: string;
  className?: string;
}

/**
 * Editorial Title Lockup for "Chấm Thi 2025":
 * Pairs `Newsreader` serif display typography with an antique-gold bordered `2025` numeral
 * and clean sentence-case sub-copy (no cliché middle-dot separators or ALL-CAPS chrome).
 */
export const BrandLockup: React.FC<BrandLockupProps> = ({
  variant = 'desktop',
  subtitle,
  className = '',
}) => {
  const isMobile = variant === 'mobile';

  return (
    <span className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      <BrandLogo size={isMobile ? 'sm' : 'md'} />
      <span className="min-w-0 flex flex-col">
        <span className="inline-flex items-center gap-1.5 leading-none">
          <span
            className={`font-display font-semibold tracking-[-0.02em] text-ink whitespace-nowrap ${
              isMobile ? 'text-[16px]' : 'text-[19px]'
            }`}
          >
            Chấm Thi
          </span>
          <span
            className={`font-mono font-semibold tabular-nums tracking-[0.04em] rounded-md border border-border-ochre/70 bg-ochre-soft/75 text-ochre leading-none ${
              isMobile ? 'text-[10px] px-1.5 py-[3px]' : 'text-[11px] px-1.5 py-[3px]'
            }`}
          >
            2025
          </span>
        </span>
        {isMobile ? (
          subtitle ? (
            <span className="mt-0.5 block text-[11px] font-medium text-ink-muted truncate max-w-[165px]">
              {subtitle}
            </span>
          ) : null
        ) : (
          <span className="mt-1 block text-[11px] font-medium text-ink-muted leading-none whitespace-nowrap">
            {subtitle ?? 'Trắc nghiệm chuẩn Bộ GD'}
          </span>
        )}
      </span>
    </span>
  );
};
