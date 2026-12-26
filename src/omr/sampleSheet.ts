import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type AnswerKey,
  type DetectedSheetData,
  type Exam,
  type ExamConfig,
  type GradeBreakdown,
  type Part1Choice,
  type Part2Choice,
  type Part2SubKey,
  type SheetTemplate,
} from '../types/exam';
import {
  EXAM_CODE_COLS_U,
  EXAM_CODE_RADIUS_U,
  EXAM_CODE_ROWS_V,
  FIDUCIAL_MARKERS,
  PART1_BLOCK_COLS_U,
  PART1_RADIUS_U,
  PART1_ROWS_V,
  PART2_QUESTION_COLS_U,
  PART2_RADIUS_U,
  PART2_ROWS_V,
  PART3_QUESTION_COLS_U,
  PART3_RADIUS_U,
  PART3_ROW_SYMBOLS,
  PART3_ROWS_V,
  SBD_COLS_U,
  SBD_RADIUS_U,
  SBD_ROWS_V,
  WARP_HEIGHT,
  WARP_WIDTH,
  getPart3AllowedRowIndices,
} from './template';
import { getGridColsU, getGridRowsV } from './customTemplates';
import { splitPart3ToColumns } from './scoring';

export interface SampleSheetSpec {
  sbd: string;
  examCode: string;
  /** Optional Vietnamese student full name drawn on line "4. Họ và tên thí sinh" */
  studentName?: string;
  part1: Record<number, Part1Choice | null>;
  part2: Record<number, Record<Part2SubKey, Part2Choice | null>>;
  part3: Record<number, string>;
  /** Rotation in degrees (e.g. -14 to +14, or 180 for upside-down) */
  tiltDeg?: number;
  /** Off-center shift in fraction of frame (-0.18..0.18) to simulate off-frame capture */
  offsetXFrac?: number;
  offsetYFrac?: number;
  /** Scale down sheet inside desk background (0.65..1.0) */
  scale?: number;
  /** Simulate uneven directional classroom shadow across the sheet */
  unevenShadow?: boolean;
}

/**
 * Renders a realistic, high-resolution synthetic Bộ GD 2025 (CV 1239) answer sheet onto an HTMLCanvasElement
 * with exact PDF fiducial squares, timing bars, header boxes, and shaded pencil bubbles.
 * Used both for testing the real computer-vision scanner without physical paper and for clean printing/preview.
 */
export function renderSampleSheetCanvas(spec: SampleSheetSpec): HTMLCanvasElement {
  const padX = 95;
  const padY = 85;
  const fidW = 920;
  const fidH = Math.round(fidW * (WARP_HEIGHT / WARP_WIDTH)); // 1328
  const canvasW = fidW + padX * 2;
  const canvasH = fidH + padY * 2;

  const sheetCanvas = document.createElement('canvas');
  sheetCanvas.width = canvasW;
  sheetCanvas.height = canvasH;
  const ctx = sheetCanvas.getContext('2d', { willReadFrequently: true })!;

  // Warm paper background
  ctx.fillStyle = '#FCFBF8';
  ctx.fillRect(0, 0, canvasW, canvasH);

  const px = (u: number) => padX + u * fidW;
  const py = (v: number) => padY + v * fidH;
  const fidSize = Math.round(fidW * (107.4 / 5550.3)); // exact PDF ratio

  // Subtle gray background behind Phần I, II, III just like official CV 1239
  ctx.fillStyle = '#EBECEE';
  ctx.fillRect(px(0.015), py(0.312), fidW * 0.96, fidH * 0.675);

  // Header text
  ctx.fillStyle = '#18181B';
  ctx.font = 'bold 26px "Times New Roman", Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('PHIẾU TRẢ LỜI TRẮC NGHIỆM', px(0.45), py(0.015));
  ctx.font = '14px "Times New Roman", Georgia, serif';
  ctx.fillText('Kỳ thi: ....................................................', px(0.45), py(0.042));

  // Candidate info boxes (left)
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.2;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(px(0.018), py(0.075), fidW * 0.64, fidH * 0.21);
  ctx.strokeRect(px(0.018), py(0.075), fidW * 0.64, fidH * 0.21);
  ctx.beginPath();
  ctx.moveTo(px(0.24), py(0.075));
  ctx.lineTo(px(0.24), py(0.285));
  ctx.stroke();

  ctx.fillStyle = '#1E293B';
  ctx.font = '13px "Times New Roman", serif';
  ctx.textAlign = 'left';
  ctx.fillText('1. Hội đồng thi: .........................................', px(0.255), py(0.105));
  ctx.fillText('4. Họ và tên thí sinh: ................................', px(0.255), py(0.19));
  if (spec.studentName && spec.studentName.trim()) {
    ctx.save();
    ctx.fillStyle = '#1D3557'; // realistic ballpoint blue ink on official answer sheet
    ctx.font = 'italic 600 18px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'left';
    ctx.fillText(spec.studentName.trim(), px(0.415), py(0.186));
    ctx.restore();
  }
  ctx.fillStyle = '#1E293B';
  ctx.font = '13px "Times New Roman", serif';
  ctx.fillText('7. Số báo danh', px(0.73), py(0.04));
  ctx.fillText('8. Mã đề thi', px(0.895), py(0.04));

  // SBD & Exam Code top write-in boxes + bubble panel frames
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(px(0.695), py(0.052), fidW * 0.174, fidH * 0.026);
  ctx.strokeRect(px(0.695), py(0.052), fidW * 0.174, fidH * 0.026);
  ctx.fillRect(px(0.695), py(0.088), fidW * 0.174, fidH * 0.212);
  ctx.strokeRect(px(0.695), py(0.088), fidW * 0.174, fidH * 0.212);

  ctx.fillRect(px(0.881), py(0.052), fidW * 0.091, fidH * 0.026);
  ctx.strokeRect(px(0.881), py(0.052), fidW * 0.091, fidH * 0.026);
  ctx.fillRect(px(0.881), py(0.088), fidW * 0.091, fidH * 0.212);
  ctx.strokeRect(px(0.881), py(0.088), fidW * 0.091, fidH * 0.212);

  // Draw all 10 official black fiducial squares
  ctx.fillStyle = '#0F172A';
  for (const m of FIDUCIAL_MARKERS) {
    ctx.fillRect(px(m.u) - fidSize / 2, py(m.v) - fidSize / 2, fidSize, fidSize);
  }

  // Right-edge timing bars next to SBD/Mã đề
  for (let i = 0; i < 12; i++) {
    ctx.fillRect(px(0.992), py(0.052 + i * 0.021), fidSize * 0.85, 5);
  }

  const drawBubble = (u: number, v: number, ru: number, filled: boolean, innerLabel?: string) => {
    const cx = px(u);
    const cy = py(v);
    const r = ru * fidW;

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    if (filled) {
      // Realistic 2B pencil shading
      ctx.fillStyle = '#24272D';
      ctx.fill();
      ctx.strokeStyle = '#18181B';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 1.0;
      ctx.stroke();
      if (innerLabel) {
        ctx.fillStyle = '#94A3B8';
        ctx.font = '8px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(innerLabel, cx, cy + 0.5);
      }
    }
  };

  // Draw SBD bubbles
  const sbdClean = spec.sbd.padEnd(8, ' ').slice(0, 8);
  for (let col = 0; col < 8; col++) {
    const targetDigit = sbdClean[col];
    if (targetDigit >= '0' && targetDigit <= '9') {
      ctx.fillStyle = '#1E293B';
      ctx.font = 'bold 14px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(targetDigit, px(SBD_COLS_U[col]), py(0.065));
    }
    for (let d = 0; d < 10; d++) {
      drawBubble(SBD_COLS_U[col], SBD_ROWS_V[d], SBD_RADIUS_U, targetDigit === String(d), String(d));
    }
  }

  // Draw Mã đề bubbles
  const codeClean = spec.examCode.padEnd(4, ' ').slice(0, 4);
  for (let col = 0; col < 4; col++) {
    const targetDigit = codeClean[col];
    if (targetDigit >= '0' && targetDigit <= '9') {
      ctx.fillStyle = '#1E293B';
      ctx.font = 'bold 14px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(targetDigit, px(EXAM_CODE_COLS_U[col]), py(0.065));
    }
    for (let d = 0; d < 10; d++) {
      drawBubble(
        EXAM_CODE_COLS_U[col],
        EXAM_CODE_ROWS_V[d],
        EXAM_CODE_RADIUS_U,
        targetDigit === String(d),
        String(d)
      );
    }
  }

  // Section labels
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 15px "Times New Roman", serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('PHẦN I', px(0.03), py(0.33));
  ctx.fillText('PHẦN II', px(0.03), py(0.558));
  ctx.fillText('PHẦN III', px(0.03), py(0.703));

  // Phần I white boxes + bubbles
  const opts: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (let b = 0; b < 4; b++) {
    const bx = px(PART1_BLOCK_COLS_U[b][0] - 0.052);
    const by = py(0.34);
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 1;
    ctx.fillRect(bx, by, fidW * 0.21, fidH * 0.198);
    ctx.strokeRect(bx, by, fidW * 0.21, fidH * 0.198);

    ctx.fillStyle = '#475569';
    ctx.font = '11px serif';
    ctx.textAlign = 'center';
    for (let oi = 0; oi < 4; oi++) {
      ctx.fillText(opts[oi], px(PART1_BLOCK_COLS_U[b][oi]), py(0.353));
    }

    for (let row = 0; row < 10; row++) {
      const q = b * 10 + row + 1;
      ctx.fillStyle = '#1E293B';
      ctx.font = 'bold 11px serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(q), px(PART1_BLOCK_COLS_U[b][0] - 0.02), py(PART1_ROWS_V[row]));

      const chosen = spec.part1[q] ?? null;
      for (let oi = 0; oi < 4; oi++) {
        drawBubble(PART1_BLOCK_COLS_U[b][oi], PART1_ROWS_V[row], PART1_RADIUS_U, chosen === opts[oi]);
      }
    }
  }

  // Phần II white boxes + bubbles
  const subs: Part2SubKey[] = ['a', 'b', 'c', 'd'];
  for (let pair = 0; pair < 4; pair++) {
    const qLeft = pair * 2 + 1;
    const bx = px(PART2_QUESTION_COLS_U[qLeft - 1][0] - 0.052);
    const by = py(0.566);
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#64748B';
    ctx.fillRect(bx, by, fidW * 0.21, fidH * 0.116);
    ctx.strokeRect(bx, by, fidW * 0.21, fidH * 0.116);

    for (let sub = 0; sub < 4; sub++) {
      ctx.fillStyle = '#1E293B';
      ctx.font = '11px serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${subs[sub]})`, px(PART2_QUESTION_COLS_U[qLeft - 1][0] - 0.022), py(PART2_ROWS_V[sub]));
    }
  }

  for (let q = 1; q <= 8; q++) {
    const cols = PART2_QUESTION_COLS_U[q - 1];
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 11px serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`Câu ${q}`, px((cols[0] + cols[1]) / 2), py(0.583));
    ctx.font = '10px serif';
    ctx.fillText('Đúng', px(cols[0]), py(0.599));
    ctx.fillText('Sai', px(cols[1]), py(0.599));

    const qAns = spec.part2[q];
    for (let si = 0; si < 4; si++) {
      const val = qAns ? qAns[subs[si]] : null;
      drawBubble(cols[0], PART2_ROWS_V[si], PART2_RADIUS_U, val === 'D');
      drawBubble(cols[1], PART2_ROWS_V[si], PART2_RADIUS_U, val === 'S');
    }
  }

  // Phần III white box + bubbles
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#64748B';
  ctx.fillRect(px(0.03), py(0.713), fidW * 0.925, fidH * 0.265);
  ctx.strokeRect(px(0.03), py(0.713), fidW * 0.925, fidH * 0.265);

  for (let q = 1; q <= 6; q++) {
    const cols = PART3_QUESTION_COLS_U[q - 1];
    if (q > 1) {
      ctx.beginPath();
      ctx.moveTo(px(cols[0] - 0.032), py(0.713));
      ctx.lineTo(px(cols[0] - 0.032), py(0.978));
      ctx.strokeStyle = '#94A3B8';
      ctx.stroke();
    }

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 12px serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`Câu ${q}`, px(cols[0] - 0.015), py(0.731));

    const colChars = splitPart3ToColumns(spec.part3[q] ?? '');

    for (let r = 0; r < PART3_ROW_SYMBOLS.length; r++) {
      ctx.fillStyle = '#334155';
      ctx.font = 'bold 11px serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(PART3_ROW_SYMBOLS[r], px(cols[0] - 0.014), py(PART3_ROWS_V[r]));
    }

    for (let c = 0; c < 4; c++) {
      const allowed = getPart3AllowedRowIndices(c);
      for (const r of allowed) {
        const sym = PART3_ROW_SYMBOLS[r];
        drawBubble(cols[c], PART3_ROWS_V[r], PART3_RADIUS_U, colChars[c] === sym);
      }
    }
  }

  // Apply realistic desk background, off-frame shift, zoom-out, tilt/180-rotation, and uneven shadow
  const tilt = spec.tiltDeg ?? 0;
  const scale = spec.scale ?? 1;
  const offX = spec.offsetXFrac ?? 0;
  const offY = spec.offsetYFrac ?? 0;
  const hasTransform =
    Math.abs(tilt) >= 0.01 ||
    Math.abs(scale - 1) >= 0.01 ||
    Math.abs(offX) >= 0.005 ||
    Math.abs(offY) >= 0.005 ||
    Boolean(spec.unevenShadow);

  if (!hasTransform) {
    return sheetCanvas;
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = Math.round(canvasW * 1.24);
  outCanvas.height = Math.round(canvasH * 1.24);
  const octx = outCanvas.getContext('2d', { willReadFrequently: true })!;

  // Realistic wooden/slate classroom desk surface
  const deskGrad = octx.createLinearGradient(0, 0, outCanvas.width, outCanvas.height);
  deskGrad.addColorStop(0, '#CBD2DB');
  deskGrad.addColorStop(1, '#AEB7C4');
  octx.fillStyle = deskGrad;
  octx.fillRect(0, 0, outCanvas.width, outCanvas.height);

  octx.save();
  octx.translate(
    outCanvas.width * (0.5 + offX),
    outCanvas.height * (0.5 + offY)
  );
  octx.rotate((tilt * Math.PI) / 180);
  octx.scale(scale, scale);
  octx.shadowColor = 'rgba(15, 23, 42, 0.28)';
  octx.shadowBlur = 28;
  octx.shadowOffsetY = 10;
  octx.drawImage(sheetCanvas, -canvasW / 2, -canvasH / 2);
  octx.restore();

  if (spec.unevenShadow) {
    // Diagonal warm-to-cool classroom shadow across half of the sheet
    const shadowGrad = octx.createLinearGradient(0, 0, outCanvas.width, outCanvas.height * 0.85);
    shadowGrad.addColorStop(0, 'rgba(15, 23, 42, 0.28)');
    shadowGrad.addColorStop(0.5, 'rgba(15, 23, 42, 0.08)');
    shadowGrad.addColorStop(1, 'rgba(255, 255, 255, 0.03)');
    octx.fillStyle = shadowGrad;
    octx.fillRect(0, 0, outCanvas.width, outCanvas.height);
  }

  return outCanvas;
}

function linspaceCoords(start: number, end: number, count: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [(start + end) / 2];
  const step = (end - start) / (count - 1);
  return Array.from({ length: count }, (_, i) => start + i * step);
}

/**
 * Draws the visual OMR grading overlay onto a canvas containing the warped sheet image:
 *  - Blue rings on detected SBD & Mã đề bubbles
 *  - Emerald rings on correct bubbles
 *  - Crimson rings on incorrect / multi-marked student bubbles
 *  - Amber dashed rings showing the correct answer when student missed or left blank
 * Supports both built-in CV 1239 and user-imported custom SheetTemplates.
 */
export function drawGradingOverlay(
  canvas: HTMLCanvasElement,
  warped: {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
    innerW: number;
    innerH: number;
  },
  detected: DetectedSheetData,
  answerKey: AnswerKey | null,
  config: ExamConfig,
  breakdown: GradeBreakdown,
  templateUsed?: SheetTemplate | null
) {
  canvas.width = warped.width;
  canvas.height = warped.height;
  const ctx = canvas.getContext('2d')!;
  const imgData = new ImageData(new Uint8ClampedArray(warped.data), warped.width, warped.height);
  ctx.putImageData(imgData, 0, 0);

  const px = (u: number) => warped.offsetX + u * warped.innerW;
  const py = (v: number) => warped.offsetY + v * warped.innerH;

  const drawRing = (
    u: number,
    v: number,
    ru: number,
    color: string,
    fillAlpha = 0.22,
    dashed = false
  ) => {
    const cx = px(u);
    const cy = py(v);
    const r = Math.max(8, ru * warped.innerW * 1.42);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    if (fillAlpha > 0) {
      ctx.fillStyle = color;
      ctx.globalAlpha = fillAlpha;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.6;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.restore();
  };

  const drawCornerBrackets = (points: Array<{ u: number; v: number }>) => {
    const lockHalf = Math.max(13, warped.innerW * (107.4 / 5550.3) * 0.9);
    const bracketLen = lockHalf * 0.65;
    ctx.save();
    for (const m of points) {
      const cx = px(m.u);
      const cy = py(m.v);
      ctx.strokeStyle = '#059669';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx - lockHalf, cy - lockHalf + bracketLen);
      ctx.lineTo(cx - lockHalf, cy - lockHalf);
      ctx.lineTo(cx - lockHalf + bracketLen, cy - lockHalf);
      ctx.moveTo(cx + lockHalf - bracketLen, cy - lockHalf);
      ctx.lineTo(cx + lockHalf, cy - lockHalf);
      ctx.lineTo(cx + lockHalf, cy - lockHalf + bracketLen);
      ctx.moveTo(cx + lockHalf, cy + lockHalf - bracketLen);
      ctx.lineTo(cx + lockHalf, cy + lockHalf);
      ctx.lineTo(cx + lockHalf - bracketLen, cy + lockHalf);
      ctx.moveTo(cx - lockHalf + bracketLen, cy + lockHalf);
      ctx.lineTo(cx - lockHalf, cy + lockHalf);
      ctx.lineTo(cx - lockHalf, cy + lockHalf - bracketLen);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#34D399';
      ctx.fill();
    }
    ctx.restore();
  };

  // Custom & built-in 4-corner SheetTemplate grading overlay path
  if (templateUsed && templateUsed.id !== BUILT_IN_CV1239_TEMPLATE_ID) {
    drawCornerBrackets([
      { u: 0, v: 0 },
      { u: 1, v: 0 },
      { u: 1, v: 1 },
      { u: 0, v: 1 },
    ]);

    const geom = templateUsed.geometry;

    if (geom.sbdRegion) {
      const r = geom.sbdRegion;
      const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
      const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
      detected.sbdDigits.forEach((d, col) => {
        if (d && d >= '0' && d <= '9' && col < cols.length) {
          drawRing(cols[col], rows[Number(d)], r.radiusU, '#0284C7', 0.2);
        }
      });
    }

    if (geom.examCodeRegion) {
      const r = geom.examCodeRegion;
      const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
      const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
      detected.examCodeDigits.forEach((d, col) => {
        if (d && d >= '0' && d <= '9' && col < cols.length) {
          drawRing(cols[col], rows[Number(d)], r.radiusU, '#155326', 0.24);
        }
      });
    }

    if (geom.phachRegion) {
      const pr = geom.phachRegion;
      const rx = px(pr.u0);
      const ry = py(pr.v0);
      const rw = px(pr.u1) - rx;
      const rh = py(pr.v1) - ry;
      ctx.save();
      ctx.strokeStyle = '#155326';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);
      const badgeText =
        detected.soPhach || detected.soThuTu
          ? `AI: ${detected.soPhach ? `Phách ${detected.soPhach}` : ''}${detected.soPhach && detected.soThuTu ? ' · ' : ''}${detected.soThuTu ? `STT ${detected.soThuTu}` : ''}`
          : 'AI đọc Số phách & STT';
      ctx.font = 'bold 13px sans-serif';
      const tw = ctx.measureText(badgeText).width + 14;
      ctx.fillStyle = 'rgba(21, 83, 38, 0.9)';
      ctx.fillRect(rx, Math.max(4, ry - 22), tw, 20);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(badgeText, rx + 7, Math.max(18, ry - 8));
      ctx.restore();
    }

    const p1Opts: Part1Choice[] = ['A', 'B', 'C', 'D'];
    for (const item of breakdown.part1Items) {
      const blk = geom.part1Blocks.find(
        (b) => item.question >= b.startQuestion && item.question < b.startQuestion + b.questionCount
      );
      if (!blk) continue;
      const cols = getGridColsU(blk.u0, blk.u1, Math.max(2, Math.min(4, blk.optionsCount)), blk.colCoordsU);
      const rows = getGridRowsV(blk.v0, blk.v1, blk.questionCount, blk.rowCoordsV);
      const rowIdx = item.question - blk.startQuestion;
      const v = rows[rowIdx];
      if (v === undefined) continue;

      if (item.selected && item.selected !== 'MULTI') {
        const idx = p1Opts.indexOf(item.selected);
        if (idx >= 0 && idx < cols.length) {
          drawRing(cols[idx], v, blk.radiusU, item.isCorrect ? '#059669' : '#DC2626', 0.26);
        }
      }
      if (!item.isCorrect && item.correct) {
        const cIdx = p1Opts.indexOf(item.correct);
        if (cIdx >= 0 && cIdx < cols.length) {
          drawRing(cols[cIdx], v, blk.radiusU, '#D97706', 0.14, true);
        }
      }
    }

    const subs: Part2SubKey[] = ['a', 'b', 'c', 'd'];
    for (const item of breakdown.part2Items) {
      const blk = (geom.part2Blocks ?? []).find(
        (b) => item.question >= b.startQuestion && item.question < b.startQuestion + b.questionCount
      );
      if (!blk) continue;
      const cols = getGridColsU(blk.u0, blk.u1, blk.questionCount * 2, blk.colCoordsU);
      const rows = getGridRowsV(blk.v0, blk.v1, Math.min(4, Math.max(1, blk.subItems)), blk.rowCoordsV);
      const qOffset = item.question - blk.startQuestion;
      subs.forEach((sk, si) => {
        const sub = item.subResults[sk];
        const v = rows[si];
        if (v === undefined) return;
        if (sub.selected && sub.selected !== 'MULTI') {
          const colIdx = qOffset * 2 + (sub.selected === 'D' ? 0 : 1);
          if (colIdx < cols.length) {
            drawRing(cols[colIdx], v, blk.radiusU, sub.isCorrect ? '#059669' : '#DC2626', 0.26);
          }
        }
        if (!sub.isCorrect && sub.correct) {
          const corIdx = qOffset * 2 + (sub.correct === 'D' ? 0 : 1);
          if (corIdx < cols.length) {
            drawRing(cols[corIdx], v, blk.radiusU, '#D97706', 0.14, true);
          }
        }
      });
    }

    for (const item of breakdown.part3Items) {
      const blk = (geom.part3Blocks ?? []).find(
        (b) => item.question >= b.startQuestion && item.question < b.startQuestion + b.questionCount
      );
      if (!blk) continue;
      const cols = getGridColsU(blk.u0, blk.u1, blk.questionCount * blk.columnsPerQuestion, blk.colCoordsU);
      const rows = getGridRowsV(blk.v0, blk.v1, 12, blk.rowCoordsV);
      const qOffset = item.question - blk.startQuestion;
      const detCols = detected.part3Columns[item.question] ?? [];
      const expectedCols = answerKey ? splitPart3ToColumns(answerKey.part3[item.question] ?? '') : [];
      for (let c = 0; c < blk.columnsPerQuestion; c++) {
        const colU = cols[qOffset * blk.columnsPerQuestion + c];
        if (colU === undefined) continue;
        const sym = detCols[c];
        if (sym && sym !== '?') {
          const rIdx = PART3_ROW_SYMBOLS.indexOf(sym as (typeof PART3_ROW_SYMBOLS)[number]);
          if (rIdx >= 0 && rIdx < rows.length) {
            drawRing(colU, rows[rIdx], blk.radiusU, item.isCorrect ? '#059669' : '#DC2626', 0.25);
          }
        }
        if (!item.isCorrect) {
          const expSym = expectedCols[c];
          if (expSym) {
            const rIdx = PART3_ROW_SYMBOLS.indexOf(expSym as (typeof PART3_ROW_SYMBOLS)[number]);
            if (rIdx >= 0 && rIdx < rows.length) {
              drawRing(colU, rows[rIdx], blk.radiusU, '#D97706', 0.12, true);
            }
          }
        }
      }
    }

    return;
  }

  // Highlight the 4 locked outer black corner squares (TL, TR, BL, BR) with crisp emerald brackets
  drawCornerBrackets([0, 1, 8, 9].map((idx) => FIDUCIAL_MARKERS[idx]));

  // Highlight SBD bubbles (Teal/Blue)
  detected.sbdDigits.forEach((d, col) => {
    if (d && d >= '0' && d <= '9') {
      drawRing(SBD_COLS_U[col], SBD_ROWS_V[Number(d)], SBD_RADIUS_U, '#0284C7', 0.2);
    }
  });

  // Highlight Mã đề bubbles (Forest green)
  detected.examCodeDigits.forEach((d, col) => {
    if (d && d >= '0' && d <= '9') {
      drawRing(EXAM_CODE_COLS_U[col], EXAM_CODE_ROWS_V[Number(d)], EXAM_CODE_RADIUS_U, '#155326', 0.24);
    }
  });

  // Phần I overlay
  const p1Opts: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (const item of breakdown.part1Items) {
    const block = Math.floor((item.question - 1) / 10);
    const row = (item.question - 1) % 10;
    const v = PART1_ROWS_V[row];

    if (item.selected && item.selected !== 'MULTI') {
      const idx = p1Opts.indexOf(item.selected);
      drawRing(
        PART1_BLOCK_COLS_U[block][idx],
        v,
        PART1_RADIUS_U,
        item.isCorrect ? '#059669' : '#DC2626',
        0.26
      );
    }
    if (!item.isCorrect && item.correct) {
      const cIdx = p1Opts.indexOf(item.correct);
      drawRing(PART1_BLOCK_COLS_U[block][cIdx], v, PART1_RADIUS_U, '#D97706', 0.14, true);
    }
  }

  // Phần II overlay
  const subs: Part2SubKey[] = ['a', 'b', 'c', 'd'];
  for (const item of breakdown.part2Items) {
    const cols = PART2_QUESTION_COLS_U[item.question - 1];
    subs.forEach((sk, si) => {
      const sub = item.subResults[sk];
      const v = PART2_ROWS_V[si];
      if (sub.selected && sub.selected !== 'MULTI') {
        const colIdx = sub.selected === 'D' ? 0 : 1;
        drawRing(cols[colIdx], v, PART2_RADIUS_U, sub.isCorrect ? '#059669' : '#DC2626', 0.26);
      }
      if (!sub.isCorrect && sub.correct) {
        const corIdx = sub.correct === 'D' ? 0 : 1;
        drawRing(cols[corIdx], v, PART2_RADIUS_U, '#D97706', 0.14, true);
      }
    });
  }

  // Phần III overlay
  for (let q = 1; q <= config.part3Count; q++) {
    const item = breakdown.part3Items[q - 1];
    const cols = PART3_QUESTION_COLS_U[q - 1];
    const detCols = detected.part3Columns[q] ?? [];
    const expectedCols = answerKey ? splitPart3ToColumns(answerKey.part3[q] ?? '') : [];

    for (let c = 0; c < 4; c++) {
      const sym = detCols[c];
      if (sym && sym !== '?') {
        const rIdx = PART3_ROW_SYMBOLS.indexOf(sym as (typeof PART3_ROW_SYMBOLS)[number]);
        if (rIdx >= 0) {
          drawRing(
            cols[c],
            PART3_ROWS_V[rIdx],
            PART3_RADIUS_U,
            item?.isCorrect ? '#059669' : '#DC2626',
            0.25
          );
        }
      }
      if (item && !item.isCorrect) {
        const expSym = expectedCols[c];
        if (expSym) {
          const rIdx = PART3_ROW_SYMBOLS.indexOf(expSym as (typeof PART3_ROW_SYMBOLS)[number]);
          if (rIdx >= 0) {
            drawRing(cols[c], PART3_ROWS_V[rIdx], PART3_RADIUS_U, '#D97706', 0.12, true);
          }
        }
      }
    }
  }
}

/**
 * Crops the exact normalized region containing box "4. Họ và tên thí sinh"
 * from a perspective-warped CV 1239 sheet into a compact base64 JPEG strip (~18–30 KB)
 * optimized for fast server-side Gemini Vision OCR.
 */
export function cropStudentNameStrip(
  warped: {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
    innerW: number;
    innerH: number;
  },
  customRegion?: { u0: number; v0: number; u1: number; v1: number }
): { mimeType: 'image/jpeg'; data: string } {
  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = warped.width;
  fullCanvas.height = warped.height;
  const fctx = fullCanvas.getContext('2d', { willReadFrequently: true })!;
  fctx.putImageData(
    new ImageData(new Uint8ClampedArray(warped.data), warped.width, warped.height),
    0,
    0
  );

  // Normalized coordinates covering student name box (supports both CV 1239 & custom template region)
  const u0 = customRegion ? Math.max(0, Math.min(0.9, customRegion.u0)) : 0.22;
  const v0 = customRegion ? Math.max(0, Math.min(0.9, customRegion.v0)) : 0.13;
  const uSpan = customRegion ? Math.max(0.12, customRegion.u1 - u0) : 0.46;
  const vSpan = customRegion ? Math.max(0.06, customRegion.v1 - v0) : 0.12;
  const sx = Math.max(0, Math.floor(warped.offsetX + warped.innerW * u0));
  const sy = Math.max(0, Math.floor(warped.offsetY + warped.innerH * v0));
  const sw = Math.min(warped.width - sx, Math.ceil(warped.innerW * uSpan));
  const sh = Math.min(warped.height - sy, Math.ceil(warped.innerH * vSpan));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = Math.max(120, sw);
  outCanvas.height = Math.max(48, sh);
  const octx = outCanvas.getContext('2d', { willReadFrequently: true })!;
  octx.fillStyle = '#FFFFFF';
  octx.fillRect(0, 0, outCanvas.width, outCanvas.height);
  octx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, outCanvas.width, outCanvas.height);

  const dataUrl = outCanvas.toDataURL('image/jpeg', 0.85);
  const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  return { mimeType: 'image/jpeg', data: base64 };
}

/**
 * Generates a realistic 10-paper mixed batch (different SBDs, mixed exam codes, realistic Vietnamese names,
 * varied scores, tilted/shadowed/upside-down angles, plus 1 intentionally flagged sheet) for 1-click testing.
 */
export function generateDemoBatchSpecs(
  exam: Exam
): Array<{ sourceLabel: string; spec: SampleSheetSpec }> {
  const keyA = exam.answerKeys[0];
  const keyB = exam.answerKeys[1] ?? keyA;
  const p1Opts: Part1Choice[] = ['A', 'B', 'C', 'D'];

  const students: Array<{
    sbd: string;
    name: string;
    useSecondKey: boolean;
    wrongP1: number[];
    wrongP2: number[];
    wrongP3: number[];
    tiltDeg: number;
    offsetXFrac?: number;
    offsetYFrac?: number;
    scale?: number;
    unevenShadow?: boolean;
    overrideCode?: string;
  }> = [
    {
      sbd: '24010301',
      name: 'Nguyễn Gia Bảo',
      useSecondKey: false,
      wrongP1: [],
      wrongP2: [],
      wrongP3: [],
      tiltDeg: 1.5,
    },
    {
      sbd: '24010302',
      name: 'Trần Ngọc Diệp',
      useSecondKey: true,
      wrongP1: [2, 6],
      wrongP2: [],
      wrongP3: [1],
      tiltDeg: -6.5,
      offsetXFrac: 0.04,
      scale: 0.89,
      unevenShadow: true,
    },
    {
      sbd: '24010303',
      name: 'Lê Minh Quân',
      useSecondKey: false,
      wrongP1: [3, 7, 11],
      wrongP2: [2],
      wrongP3: [2],
      tiltDeg: 10.2,
      offsetXFrac: -0.05,
      offsetYFrac: 0.03,
      scale: 0.85,
      unevenShadow: true,
    },
    {
      sbd: '24010304',
      name: 'Phạm Khánh Linh',
      useSecondKey: true,
      wrongP1: [5],
      wrongP2: [],
      wrongP3: [],
      tiltDeg: 181.8, // Upside-down sheet!
      scale: 0.91,
    },
    {
      sbd: '24010305',
      name: 'Hoàng Đức Anh',
      useSecondKey: false,
      wrongP1: [1, 4, 8, 9],
      wrongP2: [1, 3],
      wrongP3: [3, 4],
      tiltDeg: -4.2,
      scale: 0.92,
    },
    {
      sbd: '24010306',
      name: 'Vũ Thị Thu Hà',
      useSecondKey: true,
      wrongP1: [10],
      wrongP2: [4],
      wrongP3: [],
      tiltDeg: 5.8,
      unevenShadow: true,
    },
    {
      sbd: '24010307',
      name: 'Đỗ Quang Huy',
      useSecondKey: false,
      wrongP1: [2, 9],
      wrongP2: [],
      wrongP3: [5],
      tiltDeg: -8.5,
      offsetYFrac: -0.04,
      scale: 0.86,
    },
    {
      sbd: '24010308',
      name: 'Bùi Phương Thảo',
      useSecondKey: true,
      wrongP1: [],
      wrongP2: [2],
      wrongP3: [],
      tiltDeg: 2.4,
    },
    {
      sbd: '24010309',
      name: 'Đặng Tuấn Kiệt',
      useSecondKey: false,
      wrongP1: [3, 5, 7],
      wrongP2: [1],
      wrongP3: [2, 6],
      tiltDeg: 179.0, // Upside-down sheet #2!
      scale: 0.9,
      unevenShadow: true,
    },
    {
      sbd: '24010310',
      name: 'Ngô Bảo Trâm',
      useSecondKey: false,
      wrongP1: [4],
      wrongP2: [],
      wrongP3: [],
      tiltDeg: 4.0,
      overrideCode: '0999', // Intentional unmatched exam code to demonstrate quick-fix alert!
    },
  ];

  return students.map((st, idx) => {
    const refKey = st.useSecondKey ? keyB : keyA;
    const code = st.overrideCode ?? refKey?.code ?? '0101';
    const part1: Record<number, Part1Choice | null> = {};
    const part2: Record<number, Record<Part2SubKey, Part2Choice | null>> = {};
    const part3: Record<number, string> = {};

    for (let q = 1; q <= exam.config.part1Count; q++) {
      const correct = refKey?.part1[q] ?? p1Opts[(q - 1) % 4];
      part1[q] = st.wrongP1.includes(q)
        ? p1Opts[(p1Opts.indexOf(correct) + 1) % 4]
        : correct;
    }

    for (let q = 1; q <= exam.config.part2Count; q++) {
      const refRow = refKey?.part2[q] ?? { a: 'D', b: 'S', c: 'D', d: 'S' };
      const flipB = st.wrongP2.includes(q);
      part2[q] = {
        a: refRow.a ?? 'D',
        b: flipB ? (refRow.b === 'D' ? 'S' : 'D') : (refRow.b ?? 'S'),
        c: refRow.c ?? 'D',
        d: refRow.d ?? 'S',
      };
    }

    for (let q = 1; q <= exam.config.part3Count; q++) {
      const refVal = refKey?.part3[q] || String(q * 11);
      part3[q] = st.wrongP3.includes(q) ? '88' : refVal;
    }

    return {
      sourceLabel: `Phieu_${String(idx + 1).padStart(2, '0')}_${st.sbd}.jpg`,
      spec: {
        sbd: st.sbd,
        examCode: code,
        studentName: st.name,
        part1,
        part2,
        part3,
        tiltDeg: st.tiltDeg,
        offsetXFrac: st.offsetXFrac ?? 0,
        offsetYFrac: st.offsetYFrac ?? 0,
        scale: st.scale ?? 0.94,
        unevenShadow: st.unevenShadow ?? false,
      },
    };
  });
}
