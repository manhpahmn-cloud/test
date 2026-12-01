import React, { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { CornerQuad } from '../types/exam';
import { refineCornerSquareSubpixel } from '../omr/detector';

interface CornerAlignCanvasProps {
  imageCanvas: HTMLCanvasElement;
  quad: CornerQuad;
  onChange: (quad: CornerQuad) => void;
  onAutoReset?: () => void;
  expectedCornerSideRatio?: number;
}

type CornerKey = keyof CornerQuad;
const CORNER_KEYS: CornerKey[] = ['tl', 'tr', 'br', 'bl'];
const CORNER_LABELS: Record<CornerKey, string> = {
  tl: 'Góc Trên-Trái',
  tr: 'Góc Trên-Phải',
  br: 'Góc Dưới-Phải',
  bl: 'Góc Dưới-Trái',
};

export const CornerAlignCanvas: React.FC<CornerAlignCanvasProps> = ({
  imageCanvas,
  quad,
  onChange,
  onAutoReset,
  expectedCornerSideRatio = 107.4 / 5550.3,
}) => {
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cachedImageDataRef = useRef<ImageData | null>(null);
  const [dragging, setDragging] = useState<CornerKey | null>(null);
  const [snapNotice, setSnapNotice] = useState<string>('');

  // Cache full-resolution RGBA buffer once per imageCanvas for instant magnetic square snapping
  useEffect(() => {
    const ctx = imageCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      cachedImageDataRef.current = ctx.getImageData(0, 0, imageCanvas.width, imageCanvas.height);
    }
    setSnapNotice('');
  }, [imageCanvas]);

  useEffect(() => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return;
    canvas.width = imageCanvas.width;
    canvas.height = imageCanvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(imageCanvas, 0, 0);

    // Dim outside region subtly so the locked quadrilateral stands out clearly
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, canvas.width, canvas.height);
    ctx.moveTo(quad.tl.x, quad.tl.y);
    ctx.lineTo(quad.bl.x, quad.bl.y);
    ctx.lineTo(quad.br.x, quad.br.y);
    ctx.lineTo(quad.tr.x, quad.tr.y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
    ctx.fill('evenodd');

    // Crisp quadrilateral border
    ctx.beginPath();
    ctx.moveTo(quad.tl.x, quad.tl.y);
    ctx.lineTo(quad.tr.x, quad.tr.y);
    ctx.lineTo(quad.br.x, quad.br.y);
    ctx.lineTo(quad.bl.x, quad.bl.y);
    ctx.closePath();
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = Math.max(3, imageCanvas.width * 0.0042);
    ctx.stroke();

    // Draw corner target reticles (square bracket + crosshair to align cleanly over black corner squares)
    const radius = Math.max(20, imageCanvas.width * 0.028);
    for (const key of CORNER_KEYS) {
      const pt = quad[key];
      const active = dragging === key;

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = active ? 'rgba(16, 185, 129, 0.26)' : 'rgba(255, 255, 255, 0.78)';
      ctx.fill();
      ctx.strokeStyle = active ? '#059669' : '#0D5C63';
      ctx.lineWidth = Math.max(3, imageCanvas.width * 0.004);
      ctx.stroke();

      const cross = radius * 0.55;
      ctx.beginPath();
      ctx.moveTo(pt.x - cross, pt.y);
      ctx.lineTo(pt.x + cross, pt.y);
      ctx.moveTo(pt.x, pt.y - cross);
      ctx.lineTo(pt.x, pt.y + cross);
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = Math.max(2, imageCanvas.width * 0.0025);
      ctx.stroke();
    }

    // 2.6x Magnifier Loupe in opposite top corner while finger is dragging on iPhone!
    if (dragging) {
      const pt = quad[dragging];
      const loupeR = Math.max(76, Math.round(imageCanvas.width * 0.135));
      const margin = Math.max(22, Math.round(imageCanvas.width * 0.035));
      // Place loupe on left if dragging right half, else on right
      const loupeX = pt.x > canvas.width * 0.5 ? margin + loupeR : canvas.width - margin - loupeR;
      const loupeY = margin + loupeR;
      const zoom = 2.6;
      const srcHalf = loupeR / zoom;

      ctx.save();
      ctx.beginPath();
      ctx.arc(loupeX, loupeY, loupeR, 0, Math.PI * 2);
      ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
      ctx.shadowBlur = 18;
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.clip();

      ctx.drawImage(
        imageCanvas,
        pt.x - srcHalf,
        pt.y - srcHalf,
        srcHalf * 2,
        srcHalf * 2,
        loupeX - loupeR,
        loupeY - loupeR,
        loupeR * 2,
        loupeR * 2
      );

      // Loupe precision crosshair
      ctx.strokeStyle = '#059669';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(loupeX - loupeR * 0.5, loupeY);
      ctx.lineTo(loupeX + loupeR * 0.5, loupeY);
      ctx.moveTo(loupeX, loupeY - loupeR * 0.5);
      ctx.lineTo(loupeX, loupeY + loupeR * 0.5);
      ctx.stroke();
      ctx.restore();

      // Loupe outer ring
      ctx.beginPath();
      ctx.arc(loupeX, loupeY, loupeR, 0, Math.PI * 2);
      ctx.strokeStyle = '#0D5C63';
      ctx.lineWidth = Math.max(4, imageCanvas.width * 0.0055);
      ctx.stroke();
    }

    ctx.restore();
  }, [imageCanvas, quad, dragging]);

  const clientToImagePoint = (clientX: number, clientY: number) => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: Math.max(0, Math.min(canvas.width, (clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(canvas.height, (clientY - rect.top) * scaleY)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = clientToImagePoint(e.clientX, e.clientY);
    if (!pt) return;

    let closest: CornerKey | null = null;
    let bestDist = Infinity;
    const hitRadius = Math.max(62, imageCanvas.width * 0.11);

    for (const key of CORNER_KEYS) {
      const d = Math.hypot(quad[key].x - pt.x, quad[key].y - pt.y);
      if (d < bestDist && d <= hitRadius) {
        bestDist = d;
        closest = key;
      }
    }

    if (closest) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(closest);
      setSnapNotice('');
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging) return;
    const pt = clientToImagePoint(e.clientX, e.clientY);
    if (!pt) return;
    onChange({
      ...quad,
      [dragging]: pt,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging) return;
    const releasedKey = dragging;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(null);

    // Magnetic sub-pixel snap onto the nearest black corner square when releasing finger/mouse
    const imgData = cachedImageDataRef.current;
    if (imgData) {
      const avgW =
        (Math.hypot(quad.tr.x - quad.tl.x, quad.tr.y - quad.tl.y) +
          Math.hypot(quad.br.x - quad.bl.x, quad.br.y - quad.bl.y)) *
        0.5;
      const expectedSide = Math.max(10, avgW * expectedCornerSideRatio);
      let snap = refineCornerSquareSubpixel(
        imgData.data,
        imageCanvas.width,
        imageCanvas.height,
        quad[releasedKey],
        expectedSide,
        2.2
      );
      if (!snap.locked) {
        snap = refineCornerSquareSubpixel(
          imgData.data,
          imageCanvas.width,
          imageCanvas.height,
          quad[releasedKey],
          Math.max(14, expectedSide * 1.45),
          2.4
        );
      }
      if (snap.locked) {
        onChange({
          ...quad,
          [releasedKey]: snap.point,
        });
        setSnapNotice(`Đã tự hít ${CORNER_LABELS[releasedKey]} vào đúng tâm ô vuông đen.`);
      }
    }
  };

  return (
    <div className="space-y-3">
      <div className="relative rounded-2xl overflow-hidden border border-slate-200 bg-slate-900 select-none touch-none">
        <canvas
          ref={displayCanvasRef}
          data-testid="corner-align-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="w-full h-auto block cursor-crosshair"
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span>
          {dragging
            ? `Đang căn chỉnh ${CORNER_LABELS[dragging]} (kính lúp 2.6× · thả tay để tự hít tâm ô vuông đen)`
            : snapNotice ||
              'Kéo 4 vòng tâm gần 4 ô vuông đen ở 4 góc — thả tay sẽ tự hít đúng tâm hình vuông.'}
        </span>
        {onAutoReset && (
          <button
            type="button"
            onClick={onAutoReset}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1 font-medium text-[#0D5C63] bg-[#0D5C63]/8 hover:bg-[#0D5C63]/14 rounded-lg transition whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Tự bắt 4 góc vuông đen</span>
          </button>
        )}
      </div>
    </div>
  );
};
