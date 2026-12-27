import React from 'react';

export type CardTone = 'surface' | 'mint' | 'subtle' | 'forest' | 'ochre';
export type CardPadding = 'none' | 'sm' | 'md' | 'lg';
export type CardRadius = 'card' | 'sm';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  tone?: CardTone;
  padding?: CardPadding;
  radius?: CardRadius;
  interactive?: boolean;
  spotlight?: 'lime' | 'ochre' | false;
}

const TONE_CLASSES: Record<CardTone, string> = {
  surface: 'bg-surface glass-surface text-ink border border-border-subtle shadow-card',
  mint: 'bg-mint glass-surface text-ink border border-border-mint/80',
  subtle: 'bg-subtle glass-surface text-ink border border-border-subtle/80',
  forest: 'bg-forest-banner text-[#F2EFE9] border border-border-mint/40 shadow-soft',
  ochre: 'bg-ochre-soft glass-surface text-ink border border-border-ochre shadow-card',
};

const PADDING_CLASSES: Record<CardPadding, string> = {
  none: '',
  sm: 'p-3.5 sm:p-4',
  md: 'p-4 sm:p-5',
  lg: 'p-5 sm:p-6',
};

const RADIUS_CLASSES: Record<CardRadius, string> = {
  card: 'rounded-card',
  sm: 'rounded-card-sm',
};

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  (
    {
      tone = 'surface',
      padding = 'md',
      radius = 'card',
      interactive = false,
      spotlight = false,
      className = '',
      children,
      onPointerMove,
      ...rest
    },
    ref
  ) => {
    const interactiveClass = interactive
      ? tone === 'mint'
        ? 'transition-all duration-150 hover:bg-mint-strong/80 hover:border-border-mint'
        : tone === 'forest'
          ? 'transition-all duration-150 hover:brightness-105'
          : tone === 'ochre'
            ? 'transition-all duration-150 hover:border-ochre/60 hover:shadow-soft'
            : 'transition-all duration-150 hover:border-border-strong hover:shadow-soft'
      : '';

    const spotlightClass = spotlight
      ? `spotlight-card ${spotlight === 'ochre' ? 'spotlight-ochre' : 'spotlight-lime'}`
      : '';

    const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
      if (spotlight) {
        const rect = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty('--spot-x', `${e.clientX - rect.left}px`);
        e.currentTarget.style.setProperty('--spot-y', `${e.clientY - rect.top}px`);
      }
      onPointerMove?.(e);
    };

    return (
      <div
        ref={ref}
        onPointerMove={spotlight || onPointerMove ? handlePointerMove : undefined}
        className={`${RADIUS_CLASSES[radius]} ${TONE_CLASSES[tone]} ${PADDING_CLASSES[padding]} ${interactiveClass} ${spotlightClass} ${className}`}
        {...rest}
      >
        {children}
      </div>
    );
  }
);

Card.displayName = 'Card';
