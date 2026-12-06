import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Crosshair,
  FileUp,
  LayoutGrid,
  Loader2,
  Move,
  Plus,
  RotateCw,
  ScanSearch,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type CornerQuad,
  type FiducialStyle,
  type SheetTemplate,
  type TemplateDigitGrid,
  type TemplateGeometry,
  type TemplatePart1Block,
  type TemplatePart2Block,
  type TemplatePart3Block,
} from '../types/exam';
import {
  createClassic50Template,
  getGridColsU,
  getGridRowsV,
  inferTemplateGeometryFromWarpedGray,
  reconcileAiAndCvTemplateGeometry,
  refineCustomTemplateGeometryFromWarpedGray,
  refineSingleGridRegionFromGray,
  renderCustomTemplateSampleRgba,
  synthesizeTemplateBubbles,
} from '../omr/customTemplates';
import {
  type CornerDetectionResult,
  detectFiducialCorners,
  rgbaToGrayscale,
} from '../omr/detector';
import { warpRgbaPerspective } from '../omr/homography';
import { expandUploadedBatchFiles } from '../utils/pdfRasterizer';
import { CornerAlignCanvas } from './CornerAlignCanvas';

interface TemplateStudioModalProps {
  templates: SheetTemplate[];
  onSaveTemplate: (tpl: SheetTemplate) => void;
  onDeleteTemplate: (templateId: string) => void;
  onClose: () => void;
}

type SelectedRegionTarget =
  | { kind: 'sbd' }
  | { kind: 'examCode' }
  | { kind: 'part1'; index: number };

type DragHandleMode = 'move' | 'tl' | 'tr' | 'br' | 'bl' | 'n' | 's' | 'w' | 'e';

interface BoxSnapshot {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  colCoordsU?: number[];
  rowCoordsV?: number[];
}

interface CanvasDragState {
  pointerId: number;
  target: SelectedRegionTarget;
  mode: DragHandleMode;
  startU: number;
  startV: number;
  startBox: BoxSnapshot;
}

function clamp01(n: number, min = 0.01, max = 0.99): number {
  return Math.max(min, Math.min(max, Number.isFinite(n) ? n : min));
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function rescaleCoords(
  coords: number[] | undefined,
  oldStart: number,
  oldEnd: number,
  newStart: number,
  newEnd: number
): number[] | undefined {
  if (!coords || coords.length < 2) return undefined;
  const oldSpan = oldEnd - oldStart;
  const newSpan = newEnd - newStart;
  if (Math.abs(oldSpan) < 1e-6) return undefined;
  return coords.map((val) => {
    const frac = (val - oldStart) / oldSpan;
    return round4(clamp01(newStart + frac * newSpan));
  });
}

function buildEvenPart1Blocks(
  totalQuestions: number,
  columnsCount: number,
  topV: number,
  bottomV: number,
  leftU: number,
  rightU: number,
  radiusScale = 1
): TemplatePart1Block[] {
  const cols = Math.max(1, Math.min(6, columnsCount));
  const perCol = Math.ceil(totalQuestions / cols);
  const blockSpanU = (rightU - leftU) / cols;
  const gapU = cols > 1 ? Math.min(0.06, blockSpanU * 0.25) : 0;
  const innerBlockW = Math.max(0.08, blockSpanU - gapU);

  const blocks: TemplatePart1Block[] = [];
  let start = 1;
  for (let c = 0; c < cols && start <= totalQuestions; c++) {
    const count = Math.min(perCol, totalQuestions - start + 1);
    const u0 = clamp01(leftU + c * blockSpanU);
    const u1 = clamp01(u0 + innerBlockW);
    const frac = perCol > 1 ? (count - 1) / (perCol - 1) : 1;
    const v1 = clamp01(topV + (bottomV - topV) * frac);
    blocks.push({
      u0,
      u1,
      v0: clamp01(topV),
      v1: Math.max(clamp01(topV) + 0.02, v1),
      startQuestion: start,
      questionCount: count,
      optionsCount: 4,
      radiusU: 0.009 * radiusScale,
      radiusV: 0.0065 * radiusScale,
    });
    start += count;
  }
  return blocks;
}

function deriveQuickCalibrationFromBlocks(blocks: TemplatePart1Block[]) {
  if (blocks.length === 0) {
    return {
      qCount: 50,
      cols: 4,
      topV: 0.36,
      bottomV: 0.9,
      leftU: 0.08,
      rightU: 0.92,
      radiusScale: 1,
    };
  }
  const qCount = blocks.reduce((s, b) => s + b.questionCount, 0);
  const cols = blocks.length;
  const topV = clamp01(Math.min(...blocks.map((b) => b.v0)));
  const bottomV = clamp01(Math.max(...blocks.map((b) => b.v1)));
  const leftU = clamp01(Math.min(...blocks.map((b) => b.u0)));
  const lastBlockRight = Math.max(...blocks.map((b) => b.u1));
  const avgSpan = cols > 1 ? (lastBlockRight - leftU) / cols : lastBlockRight - leftU;
  const rightU = clamp01(Math.max(leftU + 0.12, lastBlockRight + (cols > 1 ? avgSpan * 0.2 : 0)));
  const radiusScale = Math.max(0.65, Math.min(1.6, (blocks[0].radiusU || 0.009) / 0.009));
  return {
    qCount,
    cols,
    topV: Math.round(topV * 1000) / 1000,
    bottomV: Math.round(bottomV * 1000) / 1000,
    leftU: Math.round(leftU * 1000) / 1000,
    rightU: Math.round(rightU * 1000) / 1000,
    radiusScale: Math.round(radiusScale * 100) / 100,
  };
}

function getBoxForTarget(
  geom: TemplateGeometry,
  target: SelectedRegionTarget
): {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  radiusU: number;
  radiusV: number;
  colCoordsU?: number[];
  rowCoordsV?: number[];
  colsCount: number;
  rowsCount: number;
} | null {
  if (target.kind === 'sbd') {
    const r = geom.sbdRegion;
    if (!r) return null;
    return {
      ...r,
      colsCount: r.columns,
      rowsCount: r.rows,
    };
  }
  if (target.kind === 'examCode') {
    const r = geom.examCodeRegion;
    if (!r) return null;
    return {
      ...r,
      colsCount: r.columns,
      rowsCount: r.rows,
    };
  }
  const b = geom.part1Blocks[target.index];
  if (!b) return null;
  return {
    ...b,
    colsCount: Math.max(2, Math.min(4, b.optionsCount)),
    rowsCount: b.questionCount,
  };
}

function getDefaultSelectedTarget(geom: TemplateGeometry): SelectedRegionTarget {
  if (geom.part1Blocks.length > 0) return { kind: 'part1', index: 0 };
  if (geom.sbdRegion) return { kind: 'sbd' };
  return { kind: 'examCode' };
}

function sameTarget(a: SelectedRegionTarget, b: SelectedRegionTarget): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'part1' && b.kind === 'part1') return a.index === b.index;
  return true;
}

export const TemplateStudioModal: React.FC<TemplateStudioModalProps> = ({
  templates,
  onSaveTemplate,
  onDeleteTemplate,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const draftWarpedGrayRef = useRef<{ gray: Uint8Array; width: number; height: number } | null>(null);
  const dragStateRef = useRef<CanvasDragState | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // Draft custom template being imported/calibrated
  const [draftRawCanvas, setDraftRawCanvas] = useState<HTMLCanvasElement | null>(null);
  const [draftQuad, setDraftQuad] = useState<CornerQuad | null>(null);
  const [draftCornerInfo, setDraftCornerInfo] = useState<CornerDetectionResult | null>(null);
  const [draftAlignMode, setDraftAlignMode] = useState(false);
  const [draftSourceLabel, setDraftSourceLabel] = useState('');

  const [draftImage, setDraftImage] = useState<HTMLImageElement | null>(null);
  const [draftPreviewUrl, setDraftPreviewUrl] = useState<string>('');
  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftAspect, setDraftAspect] = useState(1.414);
  const [draftFiducial, setDraftFiducial] = useState<FiducialStyle>('four_corners_black');
  const [draftGeom, setDraftGeom] = useState<TemplateGeometry | null>(null);

  // Interactive per-region selection & drag calibration
  const [selectedTarget, setSelectedTarget] = useState<SelectedRegionTarget>({ kind: 'part1', index: 0 });
  const [snapOnDragEnd, setSnapOnDragEnd] = useState(true);

  // Quick grid builder controls (optional bulk regenerate)
  const [quickQCount, setQuickQCount] = useState(50);
  const [quickCols, setQuickCols] = useState(4);
  const [quickTopV, setQuickTopV] = useState(0.36);
  const [quickBottomV, setQuickBottomV] = useState(0.90);
  const [quickLeftU, setQuickLeftU] = useState(0.08);
  const [quickRightU, setQuickRightU] = useState(0.92);
  const [quickRadiusScale, setQuickRadiusScale] = useState(1);

  const bubbles = useMemo(
    () => (draftGeom ? synthesizeTemplateBubbles(draftGeom) : []),
    [draftGeom]
  );

  // Keep selectedTarget valid when regions change
  useEffect(() => {
    if (!draftGeom) return;
    if (!getBoxForTarget(draftGeom, selectedTarget)) {
      setSelectedTarget(getDefaultSelectedTarget(draftGeom));
    }
  }, [draftGeom, selectedTarget]);

  // Draw live bubble alignment overlay + 4 corner lock brackets + interactive region boxes on preview canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !draftImage || !draftGeom || draftAlignMode) return;
    const targetW = 540;
    const targetH = Math.round(
      targetW * (draftImage.naturalHeight / Math.max(1, draftImage.naturalWidth))
    );
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(draftImage, 0, 0, targetW, targetH);

    // 4 emerald corner lock brackets along the 4 locked outer black squares
    const inset = 6;
    const bLen = 18;
    ctx.save();
    ctx.strokeStyle = '#059669';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(inset, inset + bLen);
    ctx.lineTo(inset, inset);
    ctx.lineTo(inset + bLen, inset);
    ctx.moveTo(targetW - inset - bLen, inset);
    ctx.lineTo(targetW - inset, inset);
    ctx.lineTo(targetW - inset, inset + bLen);
    ctx.moveTo(targetW - inset, targetH - inset - bLen);
    ctx.lineTo(targetW - inset, targetH - inset);
    ctx.lineTo(targetW - inset - bLen, targetH - inset);
    ctx.moveTo(inset + bLen, targetH - inset);
    ctx.lineTo(inset, targetH - inset);
    ctx.lineTo(inset, targetH - inset - bLen);
    ctx.stroke();
    ctx.restore();

    // Subtle outlines for selectable regions
    const regionsToDraw: Array<{
      target: SelectedRegionTarget;
      label: string;
      u0: number;
      v0: number;
      u1: number;
      v1: number;
      color: string;
    }> = [];
    if (draftGeom.sbdRegion) {
      regionsToDraw.push({
        target: { kind: 'sbd' },
        label: 'SBD',
        u0: draftGeom.sbdRegion.u0,
        v0: draftGeom.sbdRegion.v0,
        u1: draftGeom.sbdRegion.u1,
        v1: draftGeom.sbdRegion.v1,
        color: '#0284C7',
      });
    }
    if (draftGeom.examCodeRegion) {
      regionsToDraw.push({
        target: { kind: 'examCode' },
        label: 'Mã đề',
        u0: draftGeom.examCodeRegion.u0,
        v0: draftGeom.examCodeRegion.v0,
        u1: draftGeom.examCodeRegion.u1,
        v1: draftGeom.examCodeRegion.v1,
        color: '#B45309',
      });
    }
    draftGeom.part1Blocks.forEach((b, index) => {
      regionsToDraw.push({
        target: { kind: 'part1', index },
        label: `Câu ${b.startQuestion}–${b.startQuestion + b.questionCount - 1}`,
        u0: b.u0,
        v0: b.v0,
        u1: b.u1,
        v1: b.v1,
        color: '#0D5C63',
      });
    });

    for (const reg of regionsToDraw) {
      const isSelected = sameTarget(reg.target, selectedTarget);
      const padX = 7;
      const padY = 6;
      const x0 = reg.u0 * targetW - padX;
      const y0 = reg.v0 * targetH - padY;
      const x1 = reg.u1 * targetW + padX;
      const y1 = reg.v1 * targetH + padY;
      const w = Math.max(8, x1 - x0);
      const h = Math.max(8, y1 - y0);

      ctx.save();
      if (isSelected) {
        ctx.fillStyle = 'rgba(13, 92, 99, 0.06)';
        ctx.fillRect(x0, y0, w, h);
        ctx.strokeStyle = '#0D5C63';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0, y0, w, h);

        // Label tag at top-left of selected bounding box
        ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
        const tagW = ctx.measureText(reg.label).width + 10;
        const tagY = Math.max(2, y0 - 16);
        ctx.fillStyle = '#0D5C63';
        ctx.fillRect(x0, tagY, tagW, 15);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(reg.label, x0 + 5, tagY + 11);

        // 8 resize handles (4 corners + 4 edge midpoints)
        const mx = (x0 + x1) * 0.5;
        const my = (y0 + y1) * 0.5;
        const handlePts: Array<[number, number]> = [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
          [mx, y0],
          [mx, y1],
          [x0, my],
          [x1, my],
        ];
        for (const [hx, hy] of handlePts) {
          ctx.fillStyle = '#FFFFFF';
          ctx.strokeStyle = '#0D5C63';
          ctx.lineWidth = 1.75;
          ctx.fillRect(hx - 4, hy - 4, 8, 8);
          ctx.strokeRect(hx - 4, hy - 4, 8, 8);
        }
      } else {
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.28)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, y0, w, h);
      }
      ctx.restore();
    }

    // Draw synthesized bubble alignment rings (using per-row/per-col coordinates when snapped)
    for (const b of bubbles) {
      const cx = b.u * targetW;
      const cy = b.v * targetH;
      const rx = Math.max(2.5, b.ru * targetW);
      const ry = Math.max(2.5, b.rv * targetH);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.lineWidth = 1.5;
      if (b.kind === 'sbd') ctx.strokeStyle = 'rgba(2, 132, 199, 0.94)';
      else if (b.kind === 'examCode') ctx.strokeStyle = 'rgba(180, 83, 9, 0.94)';
      else ctx.strokeStyle = 'rgba(16, 185, 129, 0.94)';
      ctx.stroke();
    }
  }, [draftImage, draftGeom, bubbles, draftAlignMode, selectedTarget]);

  const loadDraftCanvasToPreview = (canvas: HTMLCanvasElement): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
      const url = canvas.toDataURL('image/jpeg', 0.85);
      setDraftPreviewUrl(url);
      const img = new Image();
      img.onload = () => {
        setDraftImage(img);
        resolve(img);
      };
      img.onerror = () => reject(new Error('Không thể hiển thị ảnh mẫu phiếu.'));
      img.src = url;
    });

  const syncQuickCalibration = (geom: TemplateGeometry) => {
    const q = deriveQuickCalibrationFromBlocks(geom.part1Blocks);
    setQuickQCount(q.qCount);
    setQuickCols(q.cols);
    setQuickTopV(q.topV);
    setQuickBottomV(q.bottomV);
    setQuickLeftU(q.leftU);
    setQuickRightU(q.rightU);
    setQuickRadiusScale(q.radiusScale);
  };

  const getPointerNorm = (e: React.PointerEvent<HTMLCanvasElement>): { u: number; v: number } => {
    const canvas = previewCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      u: clamp01((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
      v: clamp01((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1),
    };
  };

  const applyBoxUpdate = (
    geom: TemplateGeometry,
    target: SelectedRegionTarget,
    updater: (box: BoxSnapshot) => BoxSnapshot
  ): TemplateGeometry => {
    if (target.kind === 'sbd' && geom.sbdRegion) {
      const next = updater({
        u0: geom.sbdRegion.u0,
        v0: geom.sbdRegion.v0,
        u1: geom.sbdRegion.u1,
        v1: geom.sbdRegion.v1,
        colCoordsU: geom.sbdRegion.colCoordsU,
        rowCoordsV: geom.sbdRegion.rowCoordsV,
      });
      return { ...geom, sbdRegion: { ...geom.sbdRegion, ...next } };
    }
    if (target.kind === 'examCode' && geom.examCodeRegion) {
      const next = updater({
        u0: geom.examCodeRegion.u0,
        v0: geom.examCodeRegion.v0,
        u1: geom.examCodeRegion.u1,
        v1: geom.examCodeRegion.v1,
        colCoordsU: geom.examCodeRegion.colCoordsU,
        rowCoordsV: geom.examCodeRegion.rowCoordsV,
      });
      return { ...geom, examCodeRegion: { ...geom.examCodeRegion, ...next } };
    }
    if (target.kind === 'part1') {
      const idx = target.index;
      const cur = geom.part1Blocks[idx];
      if (!cur) return geom;
      const next = updater({
        u0: cur.u0,
        v0: cur.v0,
        u1: cur.u1,
        v1: cur.v1,
        colCoordsU: cur.colCoordsU,
        rowCoordsV: cur.rowCoordsV,
      });
      return {
        ...geom,
        part1Blocks: geom.part1Blocks.map((b, i) => (i === idx ? { ...b, ...next } : b)),
      };
    }
    return geom;
  };

  const snapSingleTargetOnWarpedGray = (
    geom: TemplateGeometry,
    target: SelectedRegionTarget
  ): { geometry: TemplateGeometry; improved: boolean } => {
    const warpedGray = draftWarpedGrayRef.current;
    const box = getBoxForTarget(geom, target);
    if (!warpedGray || !box) return { geometry: geom, improved: false };

    const ref = refineSingleGridRegionFromGray(
      warpedGray.gray,
      warpedGray.width,
      warpedGray.height,
      {
        u0: box.u0,
        v0: box.v0,
        u1: box.u1,
        v1: box.v1,
        radiusU: box.radiusU,
        radiusV: box.radiusV,
      },
      box.colsCount,
      box.rowsCount
    );
    if (!ref.improved) return { geometry: geom, improved: false };

    const updated = applyBoxUpdate(geom, target, () => ({
      u0: ref.u0,
      v0: ref.v0,
      u1: ref.u1,
      v1: ref.v1,
      colCoordsU: ref.colCoordsU,
      rowCoordsV: ref.rowCoordsV,
    }));

    // Also update radiusU/radiusV
    if (target.kind === 'sbd' && updated.sbdRegion) {
      updated.sbdRegion = { ...updated.sbdRegion, radiusU: ref.radiusU, radiusV: ref.radiusV };
    } else if (target.kind === 'examCode' && updated.examCodeRegion) {
      updated.examCodeRegion = {
        ...updated.examCodeRegion,
        radiusU: ref.radiusU,
        radiusV: ref.radiusV,
      };
    } else if (target.kind === 'part1') {
      const idx = target.index;
      updated.part1Blocks = updated.part1Blocks.map((b, i) =>
        i === idx ? { ...b, radiusU: ref.radiusU, radiusV: ref.radiusV } : b
      );
    }

    return { geometry: updated, improved: true };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draftGeom || draftAlignMode) return;
    const pt = getPointerNorm(e);
    const canvas = previewCanvasRef.current;
    if (!canvas) return;

    const handleTolU = 0.028;
    const handleTolV = 0.022;

    // 1. Check 8 resize handles on the currently selected target
    const curBox = getBoxForTarget(draftGeom, selectedTarget);
    if (curBox) {
      const midU = (curBox.u0 + curBox.u1) * 0.5;
      const midV = (curBox.v0 + curBox.v1) * 0.5;
      const padU = 7 / 540;
      const padV = 6 / Math.max(300, canvas.height);
      const handles: Array<{ mode: DragHandleMode; u: number; v: number }> = [
        { mode: 'tl', u: curBox.u0 - padU, v: curBox.v0 - padV },
        { mode: 'tr', u: curBox.u1 + padU, v: curBox.v0 - padV },
        { mode: 'br', u: curBox.u1 + padU, v: curBox.v1 + padV },
        { mode: 'bl', u: curBox.u0 - padU, v: curBox.v1 + padV },
        { mode: 'n', u: midU, v: curBox.v0 - padV },
        { mode: 's', u: midU, v: curBox.v1 + padV },
        { mode: 'w', u: curBox.u0 - padU, v: midV },
        { mode: 'e', u: curBox.u1 + padU, v: midV },
      ];
      for (const h of handles) {
        if (Math.abs(pt.u - h.u) <= handleTolU && Math.abs(pt.v - h.v) <= handleTolV) {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragStateRef.current = {
            pointerId: e.pointerId,
            target: selectedTarget,
            mode: h.mode,
            startU: pt.u,
            startV: pt.v,
            startBox: {
              u0: curBox.u0,
              v0: curBox.v0,
              u1: curBox.u1,
              v1: curBox.v1,
              colCoordsU: curBox.colCoordsU,
              rowCoordsV: curBox.rowCoordsV,
            },
          };
          return;
        }
      }
    }

    // 2. Hit-test region boxes (selected target checked first so overlapping move feels sticky)
    const allCandidates: SelectedRegionTarget[] = [
      selectedTarget,
      ...draftGeom.part1Blocks.map((_, index) => ({ kind: 'part1' as const, index })),
      ...(draftGeom.sbdRegion ? [{ kind: 'sbd' as const }] : []),
      ...(draftGeom.examCodeRegion ? [{ kind: 'examCode' as const }] : []),
    ];

    for (const cand of allCandidates) {
      const box = getBoxForTarget(draftGeom, cand);
      if (!box) continue;
      if (
        pt.u >= box.u0 - 0.02 &&
        pt.u <= box.u1 + 0.02 &&
        pt.v >= box.v0 - 0.018 &&
        pt.v <= box.v1 + 0.018
      ) {
        setSelectedTarget(cand);
        e.currentTarget.setPointerCapture(e.pointerId);
        dragStateRef.current = {
          pointerId: e.pointerId,
          target: cand,
          mode: 'move',
          startU: pt.u,
          startV: pt.v,
          startBox: {
            u0: box.u0,
            v0: box.v0,
            u1: box.u1,
            v1: box.v1,
            colCoordsU: box.colCoordsU,
            rowCoordsV: box.rowCoordsV,
          },
        };
        return;
      }
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !draftGeom) return;
    const pt = getPointerNorm(e);
    const du = pt.u - drag.startU;
    const dv = pt.v - drag.startV;
    const sb = drag.startBox;
    const minSpan = 0.02;

    let nextU0 = sb.u0;
    let nextV0 = sb.v0;
    let nextU1 = sb.u1;
    let nextV1 = sb.v1;

    if (drag.mode === 'move') {
      const w = sb.u1 - sb.u0;
      const h = sb.v1 - sb.v0;
      nextU0 = Math.max(0.01, Math.min(0.99 - w, sb.u0 + du));
      nextU1 = nextU0 + w;
      nextV0 = Math.max(0.01, Math.min(0.99 - h, sb.v0 + dv));
      nextV1 = nextV0 + h;
    } else {
      if (drag.mode === 'tl' || drag.mode === 'bl' || drag.mode === 'w') {
        nextU0 = clamp01(Math.min(sb.u1 - minSpan, sb.u0 + du));
      }
      if (drag.mode === 'tr' || drag.mode === 'br' || drag.mode === 'e') {
        nextU1 = clamp01(Math.max(sb.u0 + minSpan, sb.u1 + du));
      }
      if (drag.mode === 'tl' || drag.mode === 'tr' || drag.mode === 'n') {
        nextV0 = clamp01(Math.min(sb.v1 - minSpan, sb.v0 + dv));
      }
      if (drag.mode === 'bl' || drag.mode === 'br' || drag.mode === 's') {
        nextV1 = clamp01(Math.max(sb.v0 + minSpan, sb.v1 + dv));
      }
    }

    const rU0 = round4(nextU0);
    const rV0 = round4(nextV0);
    const rU1 = round4(nextU1);
    const rV1 = round4(nextV1);

    const nextCols = rescaleCoords(sb.colCoordsU, sb.u0, sb.u1, rU0, rU1);
    const nextRows = rescaleCoords(sb.rowCoordsV, sb.v0, sb.v1, rV0, rV1);

    setDraftGeom((prev) =>
      prev
        ? applyBoxUpdate(prev, drag.target, () => ({
            u0: rU0,
            v0: rV0,
            u1: rU1,
            v1: rV1,
            colCoordsU: nextCols,
            rowCoordsV: nextRows,
          }))
        : prev
    );
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (snapOnDragEnd && draftGeom && draftWarpedGrayRef.current) {
      const snapped = snapSingleTargetOnWarpedGray(draftGeom, drag.target);
      setDraftGeom(snapped.geometry);
      syncQuickCalibration(snapped.geometry);
      if (snapped.improved) {
        setStatusMessage('Đã tự hít từng hàng & cột của khối vừa kéo vào đúng tâm ô tròn.');
      }
    } else if (draftGeom) {
      syncQuickCalibration(draftGeom);
    }
  };

  const warpAndAnalyzeDraft = async (
    srcCanvas: HTMLCanvasElement,
    useQuad: CornerQuad,
    sourceLabel: string,
    callAiAnalyzer: boolean,
    cornerAutoDetected: boolean
  ) => {
    const ctx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
    const imgData = ctx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);

    const topW = Math.hypot(useQuad.tr.x - useQuad.tl.x, useQuad.tr.y - useQuad.tl.y);
    const botW = Math.hypot(useQuad.br.x - useQuad.bl.x, useQuad.br.y - useQuad.bl.y);
    const leftH = Math.hypot(useQuad.bl.x - useQuad.tl.x, useQuad.bl.y - useQuad.tl.y);
    const rightH = Math.hypot(useQuad.br.x - useQuad.tr.x, useQuad.br.y - useQuad.tr.y);
    const aspect = Math.max(0.6, Math.min(2.2, (leftH + rightH) / Math.max(1, topW + botW)));

    const normW = 900;
    const normH = Math.round(normW * aspect);
    const warped = warpRgbaPerspective(
      imgData.data,
      srcCanvas.width,
      srcCanvas.height,
      useQuad,
      normW,
      normH,
      0,
      0
    );

    const warpedCanvas = document.createElement('canvas');
    warpedCanvas.width = warped.width;
    warpedCanvas.height = warped.height;
    warpedCanvas
      .getContext('2d')!
      .putImageData(
        new ImageData(new Uint8ClampedArray(warped.data), warped.width, warped.height),
        0,
        0
      );

    const gray = rgbaToGrayscale(warped.data, warped.width, warped.height);
    draftWarpedGrayRef.current = { gray, width: warped.width, height: warped.height };

    await loadDraftCanvasToPreview(warpedCanvas);
    setDraftAspect(aspect);
    setDraftFiducial(cornerAutoDetected ? 'four_corners_black' : 'page_frame');

    if (!callAiAnalyzer && draftGeom) {
      const refined = refineCustomTemplateGeometryFromWarpedGray(
        gray,
        warped.width,
        warped.height,
        0,
        0,
        warped.width,
        warped.height,
        draftGeom
      );
      setDraftGeom(refined.geometry);
      syncQuickCalibration(refined.geometry);
      setStatusMessage(
        refined.snappedBlocksCount > 0
          ? `Đã căn phẳng lại theo 4 góc mới và hít ${refined.snappedBlocksCount} khối lưới vào đúng tâm ô tròn.`
          : 'Đã căn phẳng lại theo 4 góc mới. Kéo khung trên ảnh hoặc bấm Lưu nếu đã khớp.'
      );
      return;
    }

    setStatusMessage('Đang dùng AI & thị giác máy tính dò vùng SBD, Mã đề và từng hàng ô tròn...');
    const dataUrl = warpedCanvas.toDataURL('image/jpeg', 0.82);
    const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');

    let respOk = false;
    let body: {
      template?: {
        name?: string;
        description?: string;
        fiducialStyle?: string;
        hasSbd?: boolean;
        sbdRegion?: { u0: number; v0: number; u1: number; v1: number; columns: number; rows: number };
        hasExamCode?: boolean;
        examCodeRegion?: { u0: number; v0: number; u1: number; v1: number; columns: number; rows: number };
        part1Blocks?: Array<{
          u0: number;
          v0: number;
          u1: number;
          v1: number;
          startQuestion: number;
          questionCount: number;
          optionsCount: number;
        }>;
        part2Blocks?: Array<{
          u0: number;
          v0: number;
          u1: number;
          v1: number;
          startQuestion: number;
          questionCount: number;
          subItems: number;
        }>;
        part3Blocks?: Array<{
          u0: number;
          v0: number;
          u1: number;
          v1: number;
          startQuestion: number;
          questionCount: number;
          columnsPerQuestion: number;
        }>;
        nameStripRegion?: { u0: number; v0: number; u1: number; v1: number };
      };
      error?: string;
    } = {};

    try {
      const resp = await fetch('/api/templates/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mimeType: 'image/jpeg',
          data: base64,
          aspectRatio: aspect,
        }),
      });
      respOk = resp.ok;
      body = (await resp.json().catch(() => ({}))) as typeof body;
    } catch {
      respOk = false;
    }

    const rawBlocks = body.template?.part1Blocks;
    if (respOk && body.template && Array.isArray(rawBlocks) && rawBlocks.length > 0) {
      const aiTpl = body.template;
      const p1Blocks: TemplatePart1Block[] = rawBlocks.map((b) => ({
        u0: clamp01(b.u0),
        v0: clamp01(b.v0),
        u1: clamp01(b.u1),
        v1: clamp01(b.v1),
        startQuestion: Math.max(1, Math.round(b.startQuestion)),
        questionCount: Math.max(1, Math.min(60, Math.round(b.questionCount))),
        optionsCount: Math.max(2, Math.min(4, Math.round(b.optionsCount || 4))),
        radiusU: 0.009,
        radiusV: 0.0065,
      }));
      const p2Blocks: TemplatePart2Block[] = Array.isArray(aiTpl.part2Blocks)
        ? aiTpl.part2Blocks.map((b) => ({
            u0: clamp01(b.u0),
            v0: clamp01(b.v0),
            u1: clamp01(b.u1),
            v1: clamp01(b.v1),
            startQuestion: Math.max(1, Math.round(b.startQuestion)),
            questionCount: Math.max(1, Math.min(16, Math.round(b.questionCount))),
            subItems: Math.max(1, Math.min(4, Math.round(b.subItems || 4))),
            radiusU: 0.009,
            radiusV: 0.0065,
          }))
        : [];
      const p3Blocks: TemplatePart3Block[] = Array.isArray(aiTpl.part3Blocks)
        ? aiTpl.part3Blocks.map((b) => ({
            u0: clamp01(b.u0),
            v0: clamp01(b.v0),
            u1: clamp01(b.u1),
            v1: clamp01(b.v1),
            startQuestion: Math.max(1, Math.round(b.startQuestion)),
            questionCount: Math.max(1, Math.min(12, Math.round(b.questionCount))),
            columnsPerQuestion: Math.max(2, Math.min(6, Math.round(b.columnsPerQuestion || 4))),
            radiusU: 0.0085,
            radiusV: 0.006,
          }))
        : [];

      const aiInitialGeom: TemplateGeometry = {
        sbdRegion:
          aiTpl.hasSbd !== false && aiTpl.sbdRegion
            ? {
                u0: clamp01(aiTpl.sbdRegion.u0),
                v0: clamp01(aiTpl.sbdRegion.v0),
                u1: clamp01(aiTpl.sbdRegion.u1),
                v1: clamp01(aiTpl.sbdRegion.v1),
                columns: Math.max(3, Math.min(10, Math.round(aiTpl.sbdRegion.columns || 6))),
                rows: 10,
                radiusU: 0.0085,
                radiusV: 0.006,
              }
            : undefined,
        examCodeRegion:
          aiTpl.hasExamCode !== false && aiTpl.examCodeRegion
            ? {
                u0: clamp01(aiTpl.examCodeRegion.u0),
                v0: clamp01(aiTpl.examCodeRegion.v0),
                u1: clamp01(aiTpl.examCodeRegion.u1),
                v1: clamp01(aiTpl.examCodeRegion.v1),
                columns: Math.max(2, Math.min(6, Math.round(aiTpl.examCodeRegion.columns || 3))),
                rows: 10,
                radiusU: 0.0085,
                radiusV: 0.006,
              }
            : undefined,
        part1Blocks: p1Blocks,
        part2Blocks: p2Blocks,
        part3Blocks: p3Blocks,
        nameStripRegion: aiTpl.nameStripRegion,
      };

      const cvDiscovered = inferTemplateGeometryFromWarpedGray(gray, warped.width, warped.height);
      const reconciledGeom = reconcileAiAndCvTemplateGeometry(aiInitialGeom, cvDiscovered);

      const refined = refineCustomTemplateGeometryFromWarpedGray(
        gray,
        warped.width,
        warped.height,
        0,
        0,
        warped.width,
        warped.height,
        reconciledGeom
      );

      const totalQ = refined.geometry.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
      setDraftName((aiTpl.name || sourceLabel.replace(/\.[^.]+$/, '')).slice(0, 120));
      setDraftDesc(
        (
          aiTpl.description ||
          `Tự nhận diện ${totalQ} câu trắc nghiệm (${refined.geometry.part1Blocks.length} khối)`
        ).slice(0, 300)
      );
      if (cornerAutoDetected) {
        setDraftFiducial('four_corners_black');
      } else if (
        aiTpl.fiducialStyle === 'cv1239_ten_squares' ||
        aiTpl.fiducialStyle === 'four_corners_black' ||
        aiTpl.fiducialStyle === 'page_frame'
      ) {
        setDraftFiducial(aiTpl.fiducialStyle);
      }
      setDraftGeom(refined.geometry);
      setSelectedTarget(getDefaultSelectedTarget(refined.geometry));
      syncQuickCalibration(refined.geometry);
      setStatusMessage(
        `Đã nhận diện ${totalQ} câu (${refined.geometry.part1Blocks.length} khối)${
          refined.snappedBlocksCount > 0
            ? ` và tự hít từng hàng/cột ${refined.snappedBlocksCount} vùng vào tâm ô tròn`
            : ''
        }. Kéo trực tiếp khung trên ảnh nếu cần chỉnh thêm.`
      );
      return;
    }

    // Pure-TS CV layout auto-discovery fallback (works completely offline without AI key!)
    const discovered = inferTemplateGeometryFromWarpedGray(gray, warped.width, warped.height);
    if (discovered && discovered.part1Blocks.length > 0) {
      const refined = refineCustomTemplateGeometryFromWarpedGray(
        gray,
        warped.width,
        warped.height,
        0,
        0,
        warped.width,
        warped.height,
        discovered
      );
      const totalQ = refined.geometry.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
      const sbdCols = refined.geometry.sbdRegion?.columns ?? 0;
      const codeCols = refined.geometry.examCodeRegion?.columns ?? 0;
      setDraftName(sourceLabel.replace(/\.[^.]+$/, '').slice(0, 120) || `Phiếu ${totalQ} câu`);
      setDraftDesc(
        `Tự dò CV: ${totalQ} câu P.I (${refined.geometry.part1Blocks.length} khối)${
          sbdCols ? ` · SBD ${sbdCols} số` : ''
        }${codeCols ? ` · Mã đề ${codeCols} số` : ''}`
      );
      setDraftGeom(refined.geometry);
      setSelectedTarget(getDefaultSelectedTarget(refined.geometry));
      syncQuickCalibration(refined.geometry);
      setErrorMessage('');
      setStatusMessage(
        `Đã tự dò bố cục bằng thị giác máy tính: ${totalQ} câu (${refined.geometry.part1Blocks.length} khối)${
          sbdCols ? `, SBD ${sbdCols} cột` : ''
        }${codeCols ? `, Mã đề ${codeCols} cột` : ''}. Bạn có thể kéo chỉnh trực tiếp từng khối trên ảnh.`
      );
      return;
    }

    // Last-resort proportional preset + snap
    const fallbackBlocks = buildEvenPart1Blocks(50, 4, 0.36, 0.9, 0.08, 0.92, 1);
    const fallbackGeom: TemplateGeometry = {
      sbdRegion: {
        u0: 0.64,
        u1: 0.78,
        v0: 0.1,
        v1: 0.28,
        columns: 6,
        rows: 10,
        radiusU: 0.009,
        radiusV: 0.0065,
      },
      examCodeRegion: {
        u0: 0.84,
        u1: 0.92,
        v0: 0.1,
        v1: 0.28,
        columns: 3,
        rows: 10,
        radiusU: 0.009,
        radiusV: 0.0065,
      },
      part1Blocks: fallbackBlocks,
      part2Blocks: [],
      part3Blocks: [],
    };
    const refined = refineCustomTemplateGeometryFromWarpedGray(
      gray,
      warped.width,
      warped.height,
      0,
      0,
      warped.width,
      warped.height,
      fallbackGeom
    );
    setDraftName(sourceLabel.replace(/\.[^.]+$/, '').slice(0, 120) || 'Mẫu phiếu tùy biến');
    setDraftDesc('Lưới 50 câu A–D (kéo thả trực tiếp hoặc chỉnh 4 góc)');
    setDraftGeom(refined.geometry);
    setSelectedTarget(getDefaultSelectedTarget(refined.geometry));
    syncQuickCalibration(refined.geometry);
    setErrorMessage(
      body.error || 'Chưa nhận diện tự động hoàn chỉnh — đã khởi tạo lưới cơ bản để bạn kéo chỉnh trực tiếp trên ảnh.'
    );
    setStatusMessage('');
  };

  const handleLoadBuiltInClassic50Demo = async () => {
    setErrorMessage('');
    setStatusMessage('Đang tạo mẫu phiếu 50 câu A–D đặt nghiêng trên mặt bàn để thử căn 4 góc đen...');
    const preset = createClassic50Template(`tpl_50q_${Date.now()}`);
    const sample = renderCustomTemplateSampleRgba(preset, { width: 900 });

    const sheetCanvas = document.createElement('canvas');
    sheetCanvas.width = sample.width;
    sheetCanvas.height = sample.height;
    sheetCanvas
      .getContext('2d')!
      .putImageData(
        new ImageData(new Uint8ClampedArray(sample.data), sample.width, sample.height),
        0,
        0
      );

    const deskW = Math.round(sample.width * 1.18);
    const deskH = Math.round(sample.height * 1.18);
    const rawCanvas = document.createElement('canvas');
    rawCanvas.width = deskW;
    rawCanvas.height = deskH;
    const rctx = rawCanvas.getContext('2d', { willReadFrequently: true })!;
    rctx.fillStyle = '#CBD5E1';
    rctx.fillRect(0, 0, deskW, deskH);
    rctx.save();
    rctx.translate(deskW / 2, deskH / 2);
    rctx.rotate((4.5 * Math.PI) / 180);
    rctx.scale(0.92, 0.92);
    rctx.drawImage(sheetCanvas, -sample.width / 2, -sample.height / 2);
    rctx.restore();

    const rawImgData = rctx.getImageData(0, 0, deskW, deskH);
    const cornerInfo = detectFiducialCorners(rawImgData.data, deskW, deskH, {
      mode: 'four_corners_black',
      allow180Flip: false,
      expectedAspectRatio: preset.aspectRatio,
    });

    setDraftRawCanvas(rawCanvas);
    setDraftQuad(cornerInfo.quad);
    setDraftCornerInfo(cornerInfo);
    setDraftAlignMode(false);
    setDraftSourceLabel('Mau_50_cau_AD.png');

    const innerW = 900;
    const innerH = Math.round(innerW * preset.aspectRatio);
    const warped = warpRgbaPerspective(
      rawImgData.data,
      deskW,
      deskH,
      cornerInfo.quad,
      innerW,
      innerH,
      0,
      0
    );
    const wc = document.createElement('canvas');
    wc.width = warped.width;
    wc.height = warped.height;
    wc.getContext('2d')!.putImageData(
      new ImageData(new Uint8ClampedArray(warped.data), warped.width, warped.height),
      0,
      0
    );

    const gray = rgbaToGrayscale(warped.data, warped.width, warped.height);
    draftWarpedGrayRef.current = { gray, width: warped.width, height: warped.height };

    await loadDraftCanvasToPreview(wc);
    setDraftName(preset.name);
    setDraftDesc(preset.description);
    setDraftAspect(preset.aspectRatio);
    setDraftFiducial('four_corners_black');
    setDraftGeom(preset.geometry);
    setSelectedTarget({ kind: 'part1', index: 0 });
    syncQuickCalibration(preset.geometry);
    setStatusMessage(
      `Đã khóa ${cornerInfo.refinedCornersCount ?? 4}/4 ô vuông góc đen (không lật ngược phiếu) và khớp 50 câu A–D. Kéo chỉnh trực tiếp nếu cần rồi bấm Lưu.`
    );
  };

  const handleUploadTemplateFile = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    setAnalyzing(true);
    setErrorMessage('');
    setStatusMessage('Đang chuẩn hóa ảnh mẫu phiếu và dò 4 ô vuông đen ở 4 góc...');

    try {
      const jobs = await expandUploadedBatchFiles([arr[0]]);
      const firstJob = jobs[0];
      if (!firstJob) {
        setErrorMessage('Không thể đọc tệp mẫu phiếu này. Hãy chọn ảnh JPG/PNG hoặc PDF hợp lệ.');
        setAnalyzing(false);
        return;
      }

      let srcCanvas = await firstJob.render();
      const maxDim = 1500;
      if (Math.max(srcCanvas.width, srcCanvas.height) > maxDim) {
        const ratio = maxDim / Math.max(srcCanvas.width, srcCanvas.height);
        const scaled = document.createElement('canvas');
        scaled.width = Math.round(srcCanvas.width * ratio);
        scaled.height = Math.round(srcCanvas.height * ratio);
        scaled
          .getContext('2d', { willReadFrequently: true })!
          .drawImage(srcCanvas, 0, 0, scaled.width, scaled.height);
        srcCanvas = scaled;
      }

      const ctx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
      const imgData = ctx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);

      const rawAspect = srcCanvas.height / Math.max(1, srcCanvas.width);
      const expectedAspect = rawAspect >= 1.15 && rawAspect <= 1.85 ? rawAspect : undefined;
      const cornerInfo = detectFiducialCorners(imgData.data, srcCanvas.width, srcCanvas.height, {
        mode: 'auto',
        allow180Flip: false,
        expectedAspectRatio: expectedAspect,
      });

      const useQuad: CornerQuad = cornerInfo.autoDetected
        ? cornerInfo.quad
        : {
            tl: { x: 0, y: 0 },
            tr: { x: srcCanvas.width - 1, y: 0 },
            br: { x: srcCanvas.width - 1, y: srcCanvas.height - 1 },
            bl: { x: 0, y: srcCanvas.height - 1 },
          };

      setDraftRawCanvas(srcCanvas);
      setDraftQuad(useQuad);
      setDraftCornerInfo(cornerInfo);
      setDraftAlignMode(false);
      setDraftSourceLabel(firstJob.sourceLabel);

      await warpAndAnalyzeDraft(
        srcCanvas,
        useQuad,
        firstJob.sourceLabel,
        true,
        cornerInfo.autoDetected
      );
    } catch {
      setErrorMessage('Không thể xử lý tệp mẫu phiếu này. Vui lòng thử ảnh PNG/JPG hoặc PDF rõ nét.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleManualRotate180 = async () => {
    if (!draftRawCanvas || !draftQuad) return;
    setAnalyzing(true);
    setErrorMessage('');
    try {
      const flipped: CornerQuad = {
        tl: draftQuad.br,
        tr: draftQuad.bl,
        br: draftQuad.tl,
        bl: draftQuad.tr,
      };
      setDraftQuad(flipped);
      await warpAndAnalyzeDraft(
        draftRawCanvas,
        flipped,
        draftSourceLabel || 'Mau_phieu',
        false,
        draftCornerInfo?.autoDetected ?? true
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleApplyAlignedCorners = async () => {
    if (!draftRawCanvas || !draftQuad) return;
    setAnalyzing(true);
    setErrorMessage('');
    try {
      setDraftAlignMode(false);
      await warpAndAnalyzeDraft(
        draftRawCanvas,
        draftQuad,
        draftSourceLabel || 'Mau_phieu',
        false,
        true
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleCvSnapCurrentGrid = () => {
    const warpedGray = draftWarpedGrayRef.current;
    if (!warpedGray || !draftGeom) return;
    const refined = refineCustomTemplateGeometryFromWarpedGray(
      warpedGray.gray,
      warpedGray.width,
      warpedGray.height,
      0,
      0,
      warpedGray.width,
      warpedGray.height,
      draftGeom
    );
    setDraftGeom(refined.geometry);
    syncQuickCalibration(refined.geometry);
    setErrorMessage('');
    setStatusMessage(
      refined.snappedBlocksCount > 0
        ? `Đã tự hít từng hàng & cột của ${refined.snappedBlocksCount} khối lưới vào đúng tâm ô tròn.`
        : 'Các vòng tròn đã nằm đúng vị trí tối ưu nhất trên ảnh hiện tại.'
    );
  };

  const handleCvRediscoverLayout = () => {
    const warpedGray = draftWarpedGrayRef.current;
    if (!warpedGray) return;
    const discovered = inferTemplateGeometryFromWarpedGray(
      warpedGray.gray,
      warpedGray.width,
      warpedGray.height
    );
    if (!discovered || discovered.part1Blocks.length === 0) {
      setErrorMessage('Không dò được cụm ô tròn rõ ràng trên ảnh này. Hãy kiểm tra lại 4 góc phiếu.');
      return;
    }
    const refined = refineCustomTemplateGeometryFromWarpedGray(
      warpedGray.gray,
      warpedGray.width,
      warpedGray.height,
      0,
      0,
      warpedGray.width,
      warpedGray.height,
      discovered
    );
    setDraftGeom(refined.geometry);
    setSelectedTarget(getDefaultSelectedTarget(refined.geometry));
    syncQuickCalibration(refined.geometry);
    setErrorMessage('');
    const totalQ = refined.geometry.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
    setStatusMessage(
      `Đã tự dò lại toàn bộ bố cục bằng CV: ${totalQ} câu (${refined.geometry.part1Blocks.length} khối).`
    );
  };

  const handleSnapSelectedRegion = () => {
    if (!draftGeom || !draftWarpedGrayRef.current) return;
    const res = snapSingleTargetOnWarpedGray(draftGeom, selectedTarget);
    setDraftGeom(res.geometry);
    syncQuickCalibration(res.geometry);
    setErrorMessage('');
    setStatusMessage(
      res.improved
        ? 'Đã hít chính xác từng hàng và cột của vùng đang chọn vào tâm ô tròn.'
        : 'Vùng đang chọn đã khớp tâm ô tròn trên ảnh.'
    );
  };

  const handleResetSelectedEvenRows = () => {
    if (!draftGeom) return;
    setDraftGeom((prev) =>
      prev
        ? applyBoxUpdate(prev, selectedTarget, (b) => ({
            ...b,
            colCoordsU: undefined,
            rowCoordsV: undefined,
          }))
        : prev
    );
    setStatusMessage('Đã đặt lại chia đều các hàng/cột cho vùng đang chọn.');
  };

  const handleAddPart1Block = () => {
    if (!draftGeom) return;
    const last = draftGeom.part1Blocks[draftGeom.part1Blocks.length - 1];
    const nextStart = last ? last.startQuestion + last.questionCount : 1;
    const nextCount = last ? last.questionCount : 25;
    const u0 = last ? clamp01(last.u1 + 0.08, 0.05, 0.78) : 0.12;
    const u1 = clamp01(u0 + 0.16, u0 + 0.06, 0.96);
    const newBlock: TemplatePart1Block = {
      u0,
      u1,
      v0: last ? last.v0 : 0.38,
      v1: last ? last.v1 : 0.92,
      startQuestion: nextStart,
      questionCount: nextCount,
      optionsCount: 4,
      radiusU: last?.radiusU ?? 0.009,
      radiusV: last?.radiusV ?? 0.0065,
    };
    const nextIdx = draftGeom.part1Blocks.length;
    setDraftGeom({
      ...draftGeom,
      part1Blocks: [...draftGeom.part1Blocks, newBlock],
    });
    setSelectedTarget({ kind: 'part1', index: nextIdx });
    setStatusMessage(`Đã thêm Khối ${nextIdx + 1} (từ câu ${nextStart}). Kéo khung hoặc bấm Tự hít.`);
  };

  const handleDeleteSelectedPart1Block = () => {
    if (!draftGeom || selectedTarget.kind !== 'part1' || draftGeom.part1Blocks.length <= 1) return;
    const removeIdx = selectedTarget.index;
    const nextBlocks = draftGeom.part1Blocks.filter((_, i) => i !== removeIdx);
    setDraftGeom({ ...draftGeom, part1Blocks: nextBlocks });
    setSelectedTarget({ kind: 'part1', index: Math.max(0, removeIdx - 1) });
  };

  const handleToggleDigitGrid = (kind: 'sbd' | 'examCode') => {
    if (!draftGeom) return;
    if (kind === 'sbd') {
      if (draftGeom.sbdRegion) {
        setDraftGeom({ ...draftGeom, sbdRegion: undefined });
        setSelectedTarget(
          draftGeom.part1Blocks.length > 0 ? { kind: 'part1', index: 0 } : { kind: 'examCode' }
        );
      } else {
        const nextSbd: TemplateDigitGrid = {
          u0: 0.65,
          u1: 0.85,
          v0: 0.08,
          v1: 0.27,
          columns: 6,
          rows: 10,
          radiusU: 0.0088,
          radiusV: 0.0062,
        };
        setDraftGeom({ ...draftGeom, sbdRegion: nextSbd });
        setSelectedTarget({ kind: 'sbd' });
      }
    } else {
      if (draftGeom.examCodeRegion) {
        setDraftGeom({ ...draftGeom, examCodeRegion: undefined });
        setSelectedTarget(
          draftGeom.part1Blocks.length > 0 ? { kind: 'part1', index: 0 } : { kind: 'sbd' }
        );
      } else {
        const nextCode: TemplateDigitGrid = {
          u0: 0.88,
          u1: 0.96,
          v0: 0.08,
          v1: 0.27,
          columns: 3,
          rows: 10,
          radiusU: 0.0088,
          radiusV: 0.0062,
        };
        setDraftGeom({ ...draftGeom, examCodeRegion: nextCode });
        setSelectedTarget({ kind: 'examCode' });
      }
    }
  };

  const applyQuickGridAdjustment = (
    nextQ: number,
    nextCols: number,
    nextTopV: number,
    nextBottomV: number,
    nextLeftU: number,
    nextRightU: number,
    nextRadiusScale: number
  ) => {
    setQuickQCount(nextQ);
    setQuickCols(nextCols);
    setQuickTopV(nextTopV);
    setQuickBottomV(nextBottomV);
    setQuickLeftU(nextLeftU);
    setQuickRightU(nextRightU);
    setQuickRadiusScale(nextRadiusScale);
    setDraftGeom((prev) =>
      prev
        ? {
            ...prev,
            part1Blocks: buildEvenPart1Blocks(
              nextQ,
              nextCols,
              nextTopV,
              nextBottomV,
              nextLeftU,
              nextRightU,
              nextRadiusScale
            ),
          }
        : prev
    );
  };

  const handleSaveDraft = () => {
    if (!draftGeom || !draftName.trim()) return;
    const totalP1 = draftGeom.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
    const tpl: SheetTemplate = {
      id: `tpl_${Date.now()}`,
      name: draftName.trim().slice(0, 160),
      description:
        draftDesc.trim() ||
        `Mẫu tùy biến · ${totalP1} câu Phần I · ${draftGeom.sbdRegion?.columns ?? 0} cột SBD`,
      isBuiltIn: false,
      aspectRatio: draftAspect,
      fiducialStyle: draftFiducial,
      geometry: draftGeom,
      previewDataUrl: draftPreviewUrl || undefined,
      createdAt: new Date().toISOString(),
    };
    onSaveTemplate(tpl);
    setDraftImage(null);
    setDraftPreviewUrl('');
    draftWarpedGrayRef.current = null;
    setDraftRawCanvas(null);
    setDraftQuad(null);
    setDraftCornerInfo(null);
    setDraftAlignMode(false);
    setDraftGeom(null);
    setStatusMessage(`Đã lưu mẫu phiếu "${tpl.name}". Bộ quét sẽ tự động nhận diện mẫu này khi chấm bài.`);
  };

  const selectedBox = draftGeom ? getBoxForTarget(draftGeom, selectedTarget) : null;
  const selectedPart1 =
    draftGeom && selectedTarget.kind === 'part1'
      ? draftGeom.part1Blocks[selectedTarget.index]
      : undefined;
  const selectedDigitGrid =
    draftGeom && selectedTarget.kind === 'sbd'
      ? draftGeom.sbdRegion
      : draftGeom && selectedTarget.kind === 'examCode'
        ? draftGeom.examCodeRegion
        : undefined;

  const currentRadiusScale = selectedBox
    ? Math.round(Math.max(0.6, Math.min(1.8, (selectedBox.radiusU || 0.009) / 0.009)) * 100) / 100
    : 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="template-studio-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 p-0 sm:p-4"
    >
      <div className="bg-white w-full sm:max-w-5xl max-h-[92vh] sm:max-h-[90vh] rounded-t-2xl sm:rounded-2xl shadow-xl border border-slate-200 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 id="template-studio-title" className="text-lg font-bold text-slate-900">
              Quản lý & Tự động nhận diện Mẫu phiếu thi
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              Tự bắt 4 ô vuông đen ở 4 góc, tự hít từng hàng ô tròn và cho phép kéo thả chỉnh trực tiếp từng khối trên phiếu.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng quản lý mẫu phiếu"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Installed Templates List */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Mẫu phiếu đang kích hoạt trong bộ tự nhận diện ({templates.length})
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {templates.map((tpl) => {
                const qCount = tpl.geometry.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
                return (
                  <div
                    key={tpl.id}
                    data-testid={`template-card-${tpl.id}`}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span>{tpl.isBuiltIn ? 'Mặc định' : 'Tùy biến'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{qCount} câu P.I</span>
                        {tpl.id === BUILT_IN_CV1239_TEMPLATE_ID && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>P.II & P.III</span>
                          </>
                        )}
                      </div>
                      <p className="mt-1 text-sm font-semibold text-slate-900 truncate">{tpl.name}</p>
                      <p className="mt-0.5 text-xs text-slate-600 line-clamp-2">{tpl.description}</p>
                    </div>
                    {!tpl.isBuiltIn && (
                      <button
                        type="button"
                        onClick={() => onDeleteTemplate(tpl.id)}
                        aria-label={`Xóa mẫu phiếu ${tpl.name}`}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Upload new template area */}
          <section className="rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/60 p-5 text-center space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf,image/*"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleUploadTemplateFile(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="w-10 h-10 rounded-xl bg-[#0D5C63]/10 text-[#0D5C63] flex items-center justify-center mx-auto">
              <LayoutGrid className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">
                Nhập mẫu phiếu thi mới (PDF hoặc ảnh chụp JPG/PNG)
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-lg mx-auto">
                Tải lên ảnh chụp hoặc PDF phiếu trắng. Ứng dụng tự khóa 4 ô vuông đen ở 4 góc để nắn phẳng rồi dò chuẩn từng ô tròn.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={analyzing}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] disabled:opacity-50 rounded-xl transition whitespace-nowrap shrink-0"
              >
                {analyzing ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <FileUp className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{analyzing ? 'Đang căn góc & phân tích...' : 'Tải lên phiếu trắng (PDF / Ảnh)'}</span>
              </button>
              <button
                type="button"
                data-testid="load-demo-classic50-template"
                disabled={analyzing}
                onClick={() => void handleLoadBuiltInClassic50Demo()}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-xl transition whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-4 h-4 text-[#0D5C63]" aria-hidden="true" />
                <span>Thử mẫu phiếu 50 câu A–D</span>
              </button>
            </div>
          </section>

          {statusMessage && (
            <p role="status" className="text-xs sm:text-sm font-medium text-emerald-700 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{statusMessage}</span>
            </p>
          )}
          {errorMessage && (
            <p role="alert" className="text-xs sm:text-sm font-medium text-amber-700">
              {errorMessage}
            </p>
          )}

          {/* Live visual calibration + 4-corner alignment preview */}
          {draftGeom && draftImage && (
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-3 border-t border-slate-200">
              <div className="lg:col-span-6 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-800">
                      {draftAlignMode
                        ? 'Căn chỉnh 4 ô vuông đen ở 4 góc ảnh gốc'
                        : 'Kéo thả khung hoặc góc cạnh trực tiếp trên phiếu để căn chỉnh'}
                    </p>
                    {draftCornerInfo && (
                      <p data-testid="template-corner-status" className="text-[11px] text-slate-500 mt-0.5">
                        {draftCornerInfo.autoDetected
                          ? `Đã tự khóa ${draftCornerInfo.refinedCornersCount ?? 4}/4 mốc góc · Giữ nguyên chiều phiếu`
                          : 'Chưa thấy rõ cả 4 mốc góc — bấm "Chỉnh 4 góc" để kéo vào đúng 4 góc'}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {draftRawCanvas && draftQuad && (
                      <>
                        <button
                          type="button"
                          data-testid="template-rotate-180-btn"
                          onClick={() => void handleManualRotate180()}
                          title="Xoay thủ công 180° nếu ảnh gốc bị ngược"
                          className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition whitespace-nowrap shrink-0"
                        >
                          <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Xoay 180°</span>
                        </button>
                        <button
                          type="button"
                          data-testid="template-toggle-corner-align-btn"
                          onClick={() => setDraftAlignMode((v) => !v)}
                          className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1 text-xs font-medium text-[#0D5C63] bg-[#0D5C63]/10 hover:bg-[#0D5C63]/15 rounded-lg transition whitespace-nowrap shrink-0"
                        >
                          <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{draftAlignMode ? 'Xem lưới ô tô' : 'Chỉnh 4 góc'}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {draftAlignMode && draftRawCanvas && draftQuad ? (
                  <div className="space-y-2.5">
                    <CornerAlignCanvas
                      imageCanvas={draftRawCanvas}
                      quad={draftQuad}
                      expectedCornerSideRatio={0.022}
                      onChange={setDraftQuad}
                      onAutoReset={() => {
                        const ctx = draftRawCanvas.getContext('2d', { willReadFrequently: true })!;
                        const imgData = ctx.getImageData(
                          0,
                          0,
                          draftRawCanvas.width,
                          draftRawCanvas.height
                        );
                        const res = detectFiducialCorners(
                          imgData.data,
                          draftRawCanvas.width,
                          draftRawCanvas.height,
                          {
                            mode: 'four_corners_black',
                            allow180Flip: false,
                            expectedAspectRatio: draftAspect,
                          }
                        );
                        setDraftQuad(res.quad);
                        setDraftCornerInfo(res);
                      }}
                    />
                    <button
                      type="button"
                      data-testid="template-apply-corners-btn"
                      onClick={() => void handleApplyAlignedCorners()}
                      className="w-full min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition"
                    >
                      Áp dụng 4 góc mới & Căn phẳng lại phiếu
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="rounded-xl border border-slate-200 bg-slate-100 overflow-hidden">
                      <canvas
                        ref={previewCanvasRef}
                        data-testid="template-preview-canvas"
                        onPointerDown={handleCanvasPointerDown}
                        onPointerMove={handleCanvasPointerMove}
                        onPointerUp={handleCanvasPointerUp}
                        onPointerCancel={handleCanvasPointerUp}
                        className="w-full h-auto block touch-none cursor-crosshair select-none"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <Move className="w-3 h-3 text-[#0D5C63]" aria-hidden="true" />
                        <span>Bấm vào khối lưới để chọn, kéo khung hoặc 8 chốt để nới vừa ô tròn</span>
                      </span>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-slate-700 font-medium">
                        <input
                          type="checkbox"
                          checked={snapOnDragEnd}
                          onChange={(e) => setSnapOnDragEnd(e.target.checked)}
                          className="accent-[#0D5C63] rounded"
                        />
                        <span>Tự hít hàng sau khi thả</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              <div className="lg:col-span-6 space-y-4">
                <div className="space-y-2.5">
                  <label className="block">
                    <span className="text-xs font-semibold text-slate-700">Tên mẫu phiếu</span>
                    <input
                      type="text"
                      data-testid="custom-template-name-input"
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      className="mt-1 w-full min-h-[42px] px-3 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0D5C63]"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs font-semibold text-slate-700">Mô tả ngắn</span>
                    <input
                      type="text"
                      value={draftDesc}
                      onChange={(e) => setDraftDesc(e.target.value)}
                      className="mt-1 w-full min-h-[42px] px-3 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0D5C63]"
                    />
                  </label>
                </div>

                {/* Global CV tools */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="template-cv-snap-btn"
                    onClick={handleCvSnapCurrentGrid}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#0D5C63] bg-white border border-[#0D5C63]/35 hover:bg-[#0D5C63]/8 rounded-lg transition whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Tự hít lưới vào ô tròn (CV)</span>
                  </button>
                  <button
                    type="button"
                    data-testid="template-cv-discover-btn"
                    onClick={handleCvRediscoverLayout}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition whitespace-nowrap shrink-0"
                  >
                    <ScanSearch className="w-3.5 h-3.5 text-[#0D5C63]" aria-hidden="true" />
                    <span>Tự dò lại toàn phiếu (CV)</span>
                  </button>
                </div>

                {/* Interactive Region Selector & Inspector */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-800">
                      Chọn vùng lưới để chỉnh trực tiếp
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleAddPart1Block}
                        className="inline-flex items-center gap-1 min-h-[28px] px-2 text-[11px] font-medium text-[#0D5C63] bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition whitespace-nowrap shrink-0"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                        <span>Thêm khối câu</span>
                      </button>
                    </div>
                  </div>

                  {/* Region selector buttons */}
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        draftGeom.sbdRegion
                          ? setSelectedTarget({ kind: 'sbd' })
                          : handleToggleDigitGrid('sbd')
                      }
                      className={`min-h-[32px] px-2.5 text-xs font-medium rounded-lg border transition whitespace-nowrap shrink-0 ${
                        selectedTarget.kind === 'sbd'
                          ? 'bg-[#0D5C63] text-white border-[#0D5C63]'
                          : draftGeom.sbdRegion
                            ? 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                            : 'bg-slate-100 text-slate-500 border-dashed border-slate-300'
                      }`}
                    >
                      {draftGeom.sbdRegion ? `SBD (${draftGeom.sbdRegion.columns} cột)` : '+ Bật SBD'}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        draftGeom.examCodeRegion
                          ? setSelectedTarget({ kind: 'examCode' })
                          : handleToggleDigitGrid('examCode')
                      }
                      className={`min-h-[32px] px-2.5 text-xs font-medium rounded-lg border transition whitespace-nowrap shrink-0 ${
                        selectedTarget.kind === 'examCode'
                          ? 'bg-[#0D5C63] text-white border-[#0D5C63]'
                          : draftGeom.examCodeRegion
                            ? 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                            : 'bg-slate-100 text-slate-500 border-dashed border-slate-300'
                      }`}
                    >
                      {draftGeom.examCodeRegion
                        ? `Mã đề (${draftGeom.examCodeRegion.columns} cột)`
                        : '+ Bật Mã đề'}
                    </button>

                    {draftGeom.part1Blocks.map((b, idx) => {
                      const active = selectedTarget.kind === 'part1' && selectedTarget.index === idx;
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setSelectedTarget({ kind: 'part1', index: idx })}
                          className={`min-h-[32px] px-2.5 text-xs font-medium rounded-lg border transition whitespace-nowrap shrink-0 tabular-nums ${
                            active
                              ? 'bg-[#0D5C63] text-white border-[#0D5C63]'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          Khối {idx + 1} (C{b.startQuestion}–{b.startQuestion + b.questionCount - 1})
                        </button>
                      );
                    })}
                  </div>

                  {/* Selected region parameters */}
                  {selectedBox && (
                    <div className="pt-2 border-t border-slate-200 space-y-2.5">
                      {selectedPart1 && (
                        <div className="grid grid-cols-3 gap-2">
                          <label className="block">
                            <span className="text-[11px] text-slate-600">Từ câu</span>
                            <input
                              type="number"
                              min={1}
                              max={200}
                              value={selectedPart1.startQuestion}
                              onChange={(e) => {
                                const v = Math.max(1, Math.round(Number(e.target.value) || 1));
                                setDraftGeom((prev) =>
                                  prev && selectedTarget.kind === 'part1'
                                    ? {
                                        ...prev,
                                        part1Blocks: prev.part1Blocks.map((b, i) =>
                                          i === selectedTarget.index ? { ...b, startQuestion: v } : b
                                        ),
                                      }
                                    : prev
                                );
                              }}
                              className="mt-0.5 w-full min-h-[34px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[11px] text-slate-600">Số câu</span>
                            <input
                              type="number"
                              min={1}
                              max={60}
                              value={selectedPart1.questionCount}
                              onChange={(e) => {
                                const v = Math.max(1, Math.min(60, Math.round(Number(e.target.value) || 1)));
                                setDraftGeom((prev) =>
                                  prev && selectedTarget.kind === 'part1'
                                    ? {
                                        ...prev,
                                        part1Blocks: prev.part1Blocks.map((b, i) =>
                                          i === selectedTarget.index
                                            ? { ...b, questionCount: v, rowCoordsV: undefined }
                                            : b
                                        ),
                                      }
                                    : prev
                                );
                              }}
                              className="mt-0.5 w-full min-h-[34px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[11px] text-slate-600">Số đáp án</span>
                            <input
                              type="number"
                              min={2}
                              max={4}
                              value={selectedPart1.optionsCount}
                              onChange={(e) => {
                                const v = Math.max(2, Math.min(4, Math.round(Number(e.target.value) || 4)));
                                setDraftGeom((prev) =>
                                  prev && selectedTarget.kind === 'part1'
                                    ? {
                                        ...prev,
                                        part1Blocks: prev.part1Blocks.map((b, i) =>
                                          i === selectedTarget.index
                                            ? { ...b, optionsCount: v, colCoordsU: undefined }
                                            : b
                                        ),
                                      }
                                    : prev
                                );
                              }}
                              className="mt-0.5 w-full min-h-[34px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                            />
                          </label>
                        </div>
                      )}

                      {selectedDigitGrid && (
                        <div className="flex items-end gap-2">
                          <label className="block flex-1">
                            <span className="text-[11px] text-slate-600">Số cột chữ số</span>
                            <input
                              type="number"
                              min={2}
                              max={10}
                              value={selectedDigitGrid.columns}
                              onChange={(e) => {
                                const v = Math.max(2, Math.min(10, Math.round(Number(e.target.value) || 4)));
                                setDraftGeom((prev) => {
                                  if (!prev) return prev;
                                  if (selectedTarget.kind === 'sbd' && prev.sbdRegion) {
                                    return {
                                      ...prev,
                                      sbdRegion: { ...prev.sbdRegion, columns: v, colCoordsU: undefined },
                                    };
                                  }
                                  if (selectedTarget.kind === 'examCode' && prev.examCodeRegion) {
                                    return {
                                      ...prev,
                                      examCodeRegion: {
                                        ...prev.examCodeRegion,
                                        columns: v,
                                        colCoordsU: undefined,
                                      },
                                    };
                                  }
                                  return prev;
                                });
                              }}
                              className="mt-0.5 w-full min-h-[34px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              handleToggleDigitGrid(selectedTarget.kind === 'sbd' ? 'sbd' : 'examCode')
                            }
                            className="min-h-[34px] px-2.5 text-xs font-medium text-rose-600 bg-white border border-rose-200 hover:bg-rose-50 rounded-lg transition whitespace-nowrap shrink-0"
                          >
                            Ẩn vùng này
                          </button>
                        </div>
                      )}

                      {/* Numeric 4-edge coordinates (%) + radius */}
                      <div className="grid grid-cols-4 gap-2">
                        {(
                          [
                            ['Trái u0%', 'u0', selectedBox.u0],
                            ['Trên v0%', 'v0', selectedBox.v0],
                            ['Phải u1%', 'u1', selectedBox.u1],
                            ['Dưới v1%', 'v1', selectedBox.v1],
                          ] as const
                        ).map(([lbl, key, val]) => (
                          <label key={key} className="block">
                            <span className="text-[11px] text-slate-600">{lbl}</span>
                            <input
                              type="number"
                              step={0.1}
                              min={1}
                              max={99}
                              value={Math.round(val * 1000) / 10}
                              onChange={(e) => {
                                const nVal = clamp01((Number(e.target.value) || 0) / 100);
                                setDraftGeom((prev) => {
                                  if (!prev) return prev;
                                  return applyBoxUpdate(prev, selectedTarget, (b) => {
                                    const next = { ...b, [key]: round4(nVal) };
                                    if (next.u1 <= next.u0 + 0.015 || next.v1 <= next.v0 + 0.015) return b;
                                    return {
                                      ...next,
                                      colCoordsU: rescaleCoords(b.colCoordsU, b.u0, b.u1, next.u0, next.u1),
                                      rowCoordsV: rescaleCoords(b.rowCoordsV, b.v0, b.v1, next.v0, next.v1),
                                    };
                                  });
                                });
                              }}
                              className="mt-0.5 w-full min-h-[32px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                            />
                          </label>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <label className="flex items-center gap-2 text-xs text-slate-600 flex-1 min-w-[170px]">
                          <span className="whitespace-nowrap">Cỡ ô ({Math.round(currentRadiusScale * 100)}%)</span>
                          <input
                            type="range"
                            min={0.65}
                            max={1.55}
                            step={0.05}
                            value={currentRadiusScale}
                            onChange={(e) => {
                              const sc = Number(e.target.value);
                              setDraftGeom((prev) => {
                                if (!prev) return prev;
                                const ru = round4(0.009 * sc);
                                const rv = round4(0.0065 * sc);
                                if (selectedTarget.kind === 'sbd' && prev.sbdRegion) {
                                  return { ...prev, sbdRegion: { ...prev.sbdRegion, radiusU: ru, radiusV: rv } };
                                }
                                if (selectedTarget.kind === 'examCode' && prev.examCodeRegion) {
                                  return {
                                    ...prev,
                                    examCodeRegion: { ...prev.examCodeRegion, radiusU: ru, radiusV: rv },
                                  };
                                }
                                if (selectedTarget.kind === 'part1') {
                                  return {
                                    ...prev,
                                    part1Blocks: prev.part1Blocks.map((b, i) =>
                                      i === selectedTarget.index ? { ...b, radiusU: ru, radiusV: rv } : b
                                    ),
                                  };
                                }
                                return prev;
                              });
                            }}
                            className="w-full accent-[#0D5C63]"
                          />
                        </label>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleSnapSelectedRegion}
                            className="min-h-[30px] px-2.5 text-[11px] font-semibold text-[#0D5C63] bg-white border border-[#0D5C63]/35 hover:bg-[#0D5C63]/8 rounded-lg transition whitespace-nowrap shrink-0"
                          >
                            Hít từng hàng khối này
                          </button>
                          {(selectedBox.rowCoordsV || selectedBox.colCoordsU) && (
                            <button
                              type="button"
                              onClick={handleResetSelectedEvenRows}
                              className="min-h-[30px] px-2 text-[11px] font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition whitespace-nowrap shrink-0"
                            >
                              Chia đều hàng
                            </button>
                          )}
                          {selectedTarget.kind === 'part1' && draftGeom.part1Blocks.length > 1 && (
                            <button
                              type="button"
                              onClick={handleDeleteSelectedPart1Block}
                              className="min-h-[30px] px-2 text-[11px] font-medium text-rose-600 bg-white border border-rose-200 hover:bg-rose-50 rounded-lg transition whitespace-nowrap shrink-0"
                            >
                              Xóa khối
                            </button>
                          )}
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {selectedBox.rowCoordsV
                          ? `Đang dùng tọa độ từng hàng riêng (${selectedBox.rowCoordsV.length} hàng đã hít khít nhóm 5 câu).`
                          : `Đang chia đều ${selectedBox.rowsCount} hàng × ${selectedBox.colsCount} cột (${
                              getGridColsU(
                                selectedBox.u0,
                                selectedBox.u1,
                                selectedBox.colsCount,
                                selectedBox.colCoordsU
                              ).length
                            }×${
                              getGridRowsV(
                                selectedBox.v0,
                                selectedBox.v1,
                                selectedBox.rowsCount,
                                selectedBox.rowCoordsV
                              ).length
                            }).`}
                      </p>
                    </div>
                  )}
                </div>

                {/* Collapsible quick even-grid generator for scratch/unusual templates */}
                <details className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
                  <summary className="text-xs font-semibold text-slate-700 cursor-pointer select-none">
                    Tạo nhanh lưới chia đều nhiều cột (nếu cần)
                  </summary>
                  <div className="pt-3 space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="text-xs text-slate-600">Tổng số câu P.I</span>
                        <input
                          type="number"
                          min={5}
                          max={120}
                          value={quickQCount}
                          onChange={(e) =>
                            applyQuickGridAdjustment(
                              Math.max(5, Math.min(120, Number(e.target.value) || 10)),
                              quickCols,
                              quickTopV,
                              quickBottomV,
                              quickLeftU,
                              quickRightU,
                              quickRadiusScale
                            )
                          }
                          className="mt-1 w-full min-h-[36px] px-3 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs text-slate-600">Số cột khối câu</span>
                        <input
                          type="number"
                          min={1}
                          max={6}
                          value={quickCols}
                          onChange={(e) =>
                            applyQuickGridAdjustment(
                              quickQCount,
                              Math.max(1, Math.min(6, Number(e.target.value) || 1)),
                              quickTopV,
                              quickBottomV,
                              quickLeftU,
                              quickRightU,
                              quickRadiusScale
                            )
                          }
                          className="mt-1 w-full min-h-[36px] px-3 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <label className="block">
                        <span className="text-slate-600">Lề trên ({Math.round(quickTopV * 1000) / 10}%)</span>
                        <input
                          type="range"
                          min={0.08}
                          max={0.7}
                          step={0.005}
                          value={quickTopV}
                          onChange={(e) =>
                            applyQuickGridAdjustment(
                              quickQCount,
                              quickCols,
                              Number(e.target.value),
                              quickBottomV,
                              quickLeftU,
                              quickRightU,
                              quickRadiusScale
                            )
                          }
                          className="w-full accent-[#0D5C63]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-slate-600">Lề dưới ({Math.round(quickBottomV * 1000) / 10}%)</span>
                        <input
                          type="range"
                          min={0.35}
                          max={0.96}
                          step={0.005}
                          value={quickBottomV}
                          onChange={(e) =>
                            applyQuickGridAdjustment(
                              quickQCount,
                              quickCols,
                              quickTopV,
                              Number(e.target.value),
                              quickLeftU,
                              quickRightU,
                              quickRadiusScale
                            )
                          }
                          className="w-full accent-[#0D5C63]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-slate-600">Lề trái ({Math.round(quickLeftU * 1000) / 10}%)</span>
                        <input
                          type="range"
                          min={0.03}
                          max={0.45}
                          step={0.005}
                          value={quickLeftU}
                          onChange={(e) =>
                            applyQuickGridAdjustment(
                              quickQCount,
                              quickCols,
                              quickTopV,
                              quickBottomV,
                              Number(e.target.value),
                              quickRightU,
                              quickRadiusScale
                            )
                          }
                          className="w-full accent-[#0D5C63]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-slate-600">Lề phải ({Math.round(quickRightU * 1000) / 10}%)</span>
                        <input
                          type="range"
                          min={0.55}
                          max={0.97}
                          step={0.005}
                          value={quickRightU}
                          onChange={(e) =>
                            applyQuickGridAdjustment(
                              quickQCount,
                              quickCols,
                              quickTopV,
                              quickBottomV,
                              quickLeftU,
                              Number(e.target.value),
                              quickRadiusScale
                            )
                          }
                          className="w-full accent-[#0D5C63]"
                        />
                      </label>
                    </div>
                  </div>
                </details>

                <button
                  type="button"
                  data-testid="save-custom-template-btn"
                  onClick={handleSaveDraft}
                  className="w-full min-h-[46px] px-4 py-2.5 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition"
                >
                  Lưu mẫu phiếu vào bộ tự nhận diện
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
