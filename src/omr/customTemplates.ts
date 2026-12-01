import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type CornerQuad,
  type DetectedSheetData,
  type ExamConfig,
  type Part1Choice,
  type Part2Choice,
  type Part2SubKey,
  type SheetTemplate,
  type TemplateGeometry,
} from '../types/exam';
import {
  EXAM_CODE_COLS_U,
  EXAM_CODE_RADIUS_U,
  EXAM_CODE_RADIUS_V,
  EXAM_CODE_ROWS_V,
  PART1_BLOCK_COLS_U,
  PART1_RADIUS_U,
  PART1_RADIUS_V,
  PART1_ROWS_V,
  PART2_QUESTION_COLS_U,
  PART2_RADIUS_U,
  PART2_RADIUS_V,
  PART2_ROWS_V,
  PART3_QUESTION_COLS_U,
  PART3_RADIUS_U,
  PART3_RADIUS_V,
  PART3_ROW_SYMBOLS,
  PART3_ROWS_V,
  SBD_COLS_U,
  SBD_RADIUS_U,
  SBD_RADIUS_V,
  SBD_ROWS_V,
  SHEET_ASPECT_RATIO,
  WARP_WIDTH,
  getPart3AllowedRowIndices,
} from './template';
import { warpRgbaPerspective } from './homography';
import {
  type DetectFiducialOptions,
  rgbaToGrayscale,
  warpAndScanSheetRgba,
} from './detector';
import { joinPart3Columns } from './scoring';

export function buildDetectFiducialOptions(
  preferredTemplateId: string | undefined,
  templates: SheetTemplate[]
): DetectFiducialOptions {
  if (!preferredTemplateId || preferredTemplateId === 'auto') {
    return { mode: 'auto', allow180Flip: true };
  }
  if (preferredTemplateId === BUILT_IN_CV1239_TEMPLATE_ID) {
    return { mode: 'cv1239', allow180Flip: true };
  }
  const tpl = templates.find((t) => t.id === preferredTemplateId);
  if (!tpl) {
    return { mode: 'auto', allow180Flip: true };
  }
  if (tpl.fiducialStyle === 'four_corners_black' || tpl.fiducialStyle === 'page_frame') {
    return {
      mode: 'four_corners_black',
      allow180Flip: false,
      expectedAspectRatio: tpl.aspectRatio,
    };
  }
  return {
    mode: 'cv1239',
    allow180Flip: true,
    expectedAspectRatio: tpl.aspectRatio,
  };
}

export interface SynthesizedBubble {
  u: number;
  v: number;
  ru: number;
  rv: number;
  kind: 'sbd' | 'examCode' | 'p1' | 'p2' | 'p3';
  label: string;
}

export const CV1239_BUILT_IN_TEMPLATE: SheetTemplate = {
  id: BUILT_IN_CV1239_TEMPLATE_ID,
  name: 'Phiếu Bộ GD 2025 (CV 1239)',
  description: 'Mẫu chuẩn A4 10 mốc đen · Phần I (40 câu), Phần II (8 câu Đ/S), Phần III (6 câu TLN)',
  isBuiltIn: true,
  aspectRatio: SHEET_ASPECT_RATIO,
  fiducialStyle: 'cv1239_ten_squares',
  geometry: {
    sbdRegion: {
      u0: SBD_COLS_U[0],
      u1: SBD_COLS_U[SBD_COLS_U.length - 1],
      v0: SBD_ROWS_V[0],
      v1: SBD_ROWS_V[SBD_ROWS_V.length - 1],
      columns: 8,
      rows: 10,
      radiusU: SBD_RADIUS_U,
      radiusV: SBD_RADIUS_V,
    },
    examCodeRegion: {
      u0: EXAM_CODE_COLS_U[0],
      u1: EXAM_CODE_COLS_U[EXAM_CODE_COLS_U.length - 1],
      v0: EXAM_CODE_ROWS_V[0],
      v1: EXAM_CODE_ROWS_V[EXAM_CODE_ROWS_V.length - 1],
      columns: 4,
      rows: 10,
      radiusU: EXAM_CODE_RADIUS_U,
      radiusV: EXAM_CODE_RADIUS_V,
    },
    part1Blocks: PART1_BLOCK_COLS_U.map((cols, idx) => ({
      u0: cols[0],
      u1: cols[cols.length - 1],
      v0: PART1_ROWS_V[0],
      v1: PART1_ROWS_V[PART1_ROWS_V.length - 1],
      startQuestion: idx * 10 + 1,
      questionCount: 10,
      optionsCount: 4,
      radiusU: PART1_RADIUS_U,
      radiusV: PART1_RADIUS_V,
    })),
    part2Blocks: [
      {
        u0: PART2_QUESTION_COLS_U[0][0],
        u1: PART2_QUESTION_COLS_U[7][1],
        v0: PART2_ROWS_V[0],
        v1: PART2_ROWS_V[PART2_ROWS_V.length - 1],
        startQuestion: 1,
        questionCount: 8,
        subItems: 4,
        radiusU: PART2_RADIUS_U,
        radiusV: PART2_RADIUS_V,
      },
    ],
    part3Blocks: [
      {
        u0: PART3_QUESTION_COLS_U[0][0],
        u1: PART3_QUESTION_COLS_U[5][3],
        v0: PART3_ROWS_V[0],
        v1: PART3_ROWS_V[PART3_ROWS_V.length - 1],
        startQuestion: 1,
        questionCount: 6,
        columnsPerQuestion: 4,
        radiusU: PART3_RADIUS_U,
        radiusV: PART3_RADIUS_V,
      },
    ],
    nameStripRegion: { u0: 0.05, u1: 0.62, v0: 0.14, v1: 0.23 },
  },
};

/**
 * Built-in ready-to-import classic 50-question multiple-choice template preset
 * (4 black corner squares, 6-digit SBD, 3-digit Exam Code, 4 columns x 13/13/12/12 = 50 questions).
 */
export function createClassic50Template(id = 'tpl_classic_50_abcd'): SheetTemplate {
  return {
    id,
    name: 'Phiếu Trắc nghiệm 50 câu A–D',
    description: 'Mẫu 50 câu 4 lựa chọn (A/B/C/D) · 4 mốc vuông góc đen · SBD 6 số · Mã đề 3 số',
    isBuiltIn: false,
    aspectRatio: 1.414,
    fiducialStyle: 'four_corners_black',
    geometry: {
      sbdRegion: {
        u0: 0.64,
        u1: 0.78,
        v0: 0.10,
        v1: 0.28,
        columns: 6,
        rows: 10,
        radiusU: 0.009,
        radiusV: 0.0065,
      },
      examCodeRegion: {
        u0: 0.84,
        u1: 0.92,
        v0: 0.10,
        v1: 0.28,
        columns: 3,
        rows: 10,
        radiusU: 0.009,
        radiusV: 0.0065,
      },
      part1Blocks: [
        { u0: 0.08, u1: 0.21, v0: 0.36, v1: 0.90, startQuestion: 1, questionCount: 13, optionsCount: 4, radiusU: 0.0095, radiusV: 0.0068 },
        { u0: 0.31, u1: 0.44, v0: 0.36, v1: 0.90, startQuestion: 14, questionCount: 13, optionsCount: 4, radiusU: 0.0095, radiusV: 0.0068 },
        { u0: 0.54, u1: 0.67, v0: 0.36, v1: 0.855, startQuestion: 27, questionCount: 12, optionsCount: 4, radiusU: 0.0095, radiusV: 0.0068 },
        { u0: 0.77, u1: 0.90, v0: 0.36, v1: 0.855, startQuestion: 39, questionCount: 12, optionsCount: 4, radiusU: 0.0095, radiusV: 0.0068 },
      ],
      part2Blocks: [],
      part3Blocks: [],
      nameStripRegion: { u0: 0.06, u1: 0.58, v0: 0.12, v1: 0.22 },
    },
    createdAt: new Date().toISOString(),
  };
}

function linspace(start: number, end: number, count: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [(start + end) / 2];
  const step = (end - start) / (count - 1);
  return Array.from({ length: count }, (_, i) => start + i * step);
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function getGridColsU(
  u0: number,
  u1: number,
  count: number,
  colCoordsU?: number[]
): number[] {
  if (Array.isArray(colCoordsU) && colCoordsU.length === count && count > 0) {
    return colCoordsU;
  }
  return linspace(u0, u1, count);
}

export function getGridRowsV(
  v0: number,
  v1: number,
  count: number,
  rowCoordsV?: number[]
): number[] {
  if (Array.isArray(rowCoordsV) && rowCoordsV.length === count && count > 0) {
    return rowCoordsV;
  }
  return linspace(v0, v1, count);
}

/**
 * Generates every normalized bubble circle for a SheetTemplate for visual overlay verification
 * and general-purpose OMR bubble sampling.
 */
export function synthesizeTemplateBubbles(geometry: TemplateGeometry): SynthesizedBubble[] {
  const bubbles: SynthesizedBubble[] = [];

  if (geometry.sbdRegion) {
    const r = geometry.sbdRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    for (let c = 0; c < cols.length; c++) {
      for (let row = 0; row < rows.length; row++) {
        bubbles.push({
          u: cols[c],
          v: rows[row],
          ru: r.radiusU,
          rv: r.radiusV,
          kind: 'sbd',
          label: `SBD-${c + 1}:${row}`,
        });
      }
    }
  }

  if (geometry.examCodeRegion) {
    const r = geometry.examCodeRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    for (let c = 0; c < cols.length; c++) {
      for (let row = 0; row < rows.length; row++) {
        bubbles.push({
          u: cols[c],
          v: rows[row],
          ru: r.radiusU,
          rv: r.radiusV,
          kind: 'examCode',
          label: `MD-${c + 1}:${row}`,
        });
      }
    }
  }

  const letters = ['A', 'B', 'C', 'D'];
  for (const blk of geometry.part1Blocks) {
    const colsCount = Math.max(2, Math.min(4, blk.optionsCount));
    const cols = getGridColsU(blk.u0, blk.u1, colsCount, blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, blk.questionCount, blk.rowCoordsV);
    for (let qi = 0; qi < rows.length; qi++) {
      const qNum = blk.startQuestion + qi;
      for (let ci = 0; ci < cols.length; ci++) {
        bubbles.push({
          u: cols[ci],
          v: rows[qi],
          ru: blk.radiusU,
          rv: blk.radiusV,
          kind: 'p1',
          label: `${qNum}${letters[ci] ?? ''}`,
        });
      }
    }
  }

  for (const blk of geometry.part2Blocks ?? []) {
    const totalCols = blk.questionCount * 2;
    const cols = getGridColsU(blk.u0, blk.u1, totalCols, blk.colCoordsU);
    const subCount = Math.max(1, blk.subItems);
    const rows = getGridRowsV(blk.v0, blk.v1, subCount, blk.rowCoordsV);
    const subs: Part2SubKey[] = ['a', 'b', 'c', 'd'];
    for (let qi = 0; qi < blk.questionCount; qi++) {
      const qNum = blk.startQuestion + qi;
      for (let si = 0; si < rows.length; si++) {
        bubbles.push({
          u: cols[qi * 2],
          v: rows[si],
          ru: blk.radiusU,
          rv: blk.radiusV,
          kind: 'p2',
          label: `P2-${qNum}${subs[si] ?? ''}Đ`,
        });
        bubbles.push({
          u: cols[qi * 2 + 1],
          v: rows[si],
          ru: blk.radiusU,
          rv: blk.radiusV,
          kind: 'p2',
          label: `P2-${qNum}${subs[si] ?? ''}S`,
        });
      }
    }
  }

  for (const blk of geometry.part3Blocks ?? []) {
    const totalCols = blk.questionCount * blk.columnsPerQuestion;
    const cols = getGridColsU(blk.u0, blk.u1, totalCols, blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, 12, blk.rowCoordsV);
    for (let qi = 0; qi < blk.questionCount; qi++) {
      const qNum = blk.startQuestion + qi;
      for (let ci = 0; ci < blk.columnsPerQuestion; ci++) {
        for (const ri of getPart3AllowedRowIndices(ci)) {
          bubbles.push({
            u: cols[qi * blk.columnsPerQuestion + ci],
            v: rows[ri],
            ru: blk.radiusU,
            rv: blk.radiusV,
            kind: 'p3',
            label: `P3-${qNum}:${ci}:${PART3_ROW_SYMBOLS[ri]}`,
          });
        }
      }
    }
  }

  return bubbles;
}

interface CustomBubbleMetrics {
  fillScore: number;
  ringContrast: number;
}

function sampleCustomBubble(
  gray: Uint8Array,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number,
  u: number,
  v: number,
  ru: number,
  rv: number
): CustomBubbleMetrics {
  const cx = offsetX + u * innerW;
  const cy = offsetY + v * innerH;
  const rx = Math.max(3, ru * innerW);
  const ry = Math.max(3, rv * innerH);

  let innerSum = 0;
  let innerCount = 0;
  let borderSum = 0;
  let borderCount = 0;
  let outerSum = 0;
  let outerCount = 0;

  const padX = Math.ceil(rx * 1.9);
  const padY = Math.ceil(ry * 1.9);
  const x0 = Math.max(0, Math.floor(cx - padX));
  const x1 = Math.min(width - 1, Math.ceil(cx + padX));
  const y0 = Math.max(0, Math.floor(cy - padY));
  const y1 = Math.min(height - 1, Math.ceil(cy + padY));

  for (let y = y0; y <= y1; y++) {
    const dy = (y - cy) / ry;
    const rowOff = y * width;
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      const d2 = dx * dx + dy * dy;
      const val = gray[rowOff + x];
      if (d2 <= 0.48) {
        innerSum += val;
        innerCount++;
      } else if (d2 >= 0.72 && d2 <= 1.22) {
        borderSum += val;
        borderCount++;
      } else if (d2 >= 1.55 && d2 <= 3.1) {
        outerSum += val;
        outerCount++;
      }
    }
  }

  const innerMean = innerCount > 0 ? innerSum / innerCount : 255;
  const borderMean = borderCount > 0 ? borderSum / borderCount : 255;
  const outerMean = outerCount > 0 ? outerSum / outerCount : 255;
  const fillScore = Math.max(0, Math.min(1, (outerMean - innerMean) / Math.max(45, outerMean)));
  const ringContrast = Math.max(0, Math.min(1, (outerMean - borderMean) / Math.max(45, outerMean)));
  return { fillScore, ringContrast };
}

/**
 * Measures how tightly (u, v) is centered on a printed hollow circular bubble ring
 * (bright paper center + dark circular ink perimeter + bright outer paper ring).
 * Strongly rejects solid dark dots (like printed A/B/C/D header icons) or horizontal divider lines.
 */
function measureHollowBubbleRingResponse(
  gray: Uint8Array,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number,
  u: number,
  v: number,
  ru: number,
  rv: number
): number {
  const cx = offsetX + u * innerW;
  const cy = offsetY + v * innerH;
  const rx = Math.max(3, ru * innerW);
  const ry = Math.max(3, rv * innerH);

  let innerSum = 0;
  let innerCount = 0;
  let borderSum = 0;
  let borderCount = 0;
  let outerSum = 0;
  let outerCount = 0;

  const padX = Math.ceil(rx * 1.75);
  const padY = Math.ceil(ry * 1.75);
  const x0 = Math.max(0, Math.floor(cx - padX));
  const x1 = Math.min(width - 1, Math.ceil(cx + padX));
  const y0 = Math.max(0, Math.floor(cy - padY));
  const y1 = Math.min(height - 1, Math.ceil(cy + padY));

  for (let y = y0; y <= y1; y++) {
    const dy = (y - cy) / ry;
    const rowOff = y * width;
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      const d2 = dx * dx + dy * dy;
      const val = gray[rowOff + x];
      if (d2 <= 0.42) {
        innerSum += val;
        innerCount++;
      } else if (d2 >= 0.68 && d2 <= 1.28) {
        borderSum += val;
        borderCount++;
      } else if (d2 >= 1.55 && d2 <= 2.95) {
        outerSum += val;
        outerCount++;
      }
    }
  }

  if (innerCount === 0 || borderCount === 0 || outerCount === 0) return 0;
  const innerMean = innerSum / innerCount;
  const borderMean = borderSum / borderCount;
  const outerMean = outerSum / outerCount;

  const outerContrast = Math.max(0, outerMean - borderMean);
  const innerHoleContrast = Math.max(0, innerMean - borderMean);
  if (outerContrast < 8) return 0;

  // Reject solid filled dots / dark text blocks where inner core is just as dark as border
  if (innerHoleContrast < 6 || innerMean < 115) {
    return 0;
  }

  return outerContrast * 0.75 + innerHoleContrast * 1.35;
}

interface RefinedGridResult {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  radiusU: number;
  radiusV: number;
  colCoordsU?: number[];
  rowCoordsV?: number[];
  improved: boolean;
}

function snapMonotonicCoords(coords: number[], minGap: number): number[] {
  if (coords.length <= 1) return coords;
  const out = [...coords];
  for (let i = 1; i < out.length; i++) {
    if (out[i] < out[i - 1] + minGap) {
      out[i] = out[i - 1] + minGap;
    }
  }
  return out.map(round4);
}

function refineGridBoundsFromGray(
  gray: Uint8Array,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  colsCount: number,
  rowsCount: number,
  ru: number,
  rv: number
): RefinedGridResult {
  const safeCols = Math.max(1, colsCount);
  const safeRows = Math.max(1, rowsCount);

  const pickIndices = (total: number, maxSamples: number): number[] => {
    if (total <= maxSamples) return Array.from({ length: total }, (_, i) => i);
    const out: number[] = [];
    for (let i = 0; i < maxSamples; i++) {
      out.push(Math.round((i * (total - 1)) / (maxSamples - 1)));
    }
    return out;
  };

  const sampleCols = pickIndices(safeCols, 6);
  const sampleRows = pickIndices(safeRows, 8);
  const minSpanU = Math.max(0.014, (safeCols - 1) * ru * 1.35);
  const minSpanV = Math.max(0.018, (safeRows - 1) * rv * 1.35);
  const origSpanU = Math.max(minSpanU, u1 - u0);
  const origSpanV = Math.max(minSpanV, v1 - v0);

  const scoreGrid = (
    candU0: number,
    candV0: number,
    candU1: number,
    candV1: number,
    testRu = ru,
    testRv = rv
  ): number => {
    const spanU = candU1 - candU0;
    const spanV = candV1 - candV0;
    if (spanU < minSpanU || spanV < minSpanV) return -1;
    if (spanU < origSpanU * 0.58 || spanU > origSpanU * 1.6) return -1;
    if (spanV < origSpanV * 0.62 || spanV > origSpanV * 1.55) return -1;
    if (candU0 < 0.01 || candU1 > 0.99 || candV0 < 0.01 || candV1 > 0.99) return -1;

    const cols = linspace(candU0, candU1, safeCols);
    const rows = linspace(candV0, candV1, safeRows);
    let sum = 0;
    let count = 0;
    let activeCols = 0;
    const rowHitCounts = new Int32Array(sampleRows.length);

    for (let sColIdx = 0; sColIdx < sampleCols.length; sColIdx++) {
      const ci = sampleCols[sColIdx];
      let colHits = 0;
      for (let sRowIdx = 0; sRowIdx < sampleRows.length; sRowIdx++) {
        const ri = sampleRows[sRowIdx];
        const resp = measureHollowBubbleRingResponse(
          gray,
          width,
          height,
          offsetX,
          offsetY,
          innerW,
          innerH,
          cols[ci],
          rows[ri],
          testRu,
          testRv
        );
        sum += resp;
        count++;
        if (resp >= 8) {
          colHits++;
          rowHitCounts[sRowIdx]++;
        }
      }
      if (colHits > 0) activeCols++;
    }

    let activeRows = 0;
    for (let i = 0; i < rowHitCounts.length; i++) {
      if (rowHitCounts[i] > 0) activeRows++;
    }

    const avg = count > 0 ? sum / count : 0;
    const colCoverage = activeCols / Math.max(1, sampleCols.length);
    const rowCoverage = activeRows / Math.max(1, sampleRows.length);
    const edgeBonus =
      (rowHitCounts[0] > 0 && rowHitCounts[rowHitCounts.length - 1] > 0 ? 1 : 0.45) *
      (colCoverage >= 0.99 ? 1 : 0.5);
    const coverageWeight = (0.35 + 0.65 * colCoverage) * (0.45 + 0.55 * rowCoverage) * edgeBonus;
    const priorDist =
      Math.abs(candU0 - u0) +
      Math.abs(candU1 - u1) +
      Math.abs(candV0 - v0) +
      Math.abs(candV1 - v1);

    return avg * coverageWeight - priorDist * 14;
  };

  const baseScore = scoreGrid(u0, v0, u1, v1);
  let bestU0 = u0;
  let bestV0 = v0;
  let bestU1 = u1;
  let bestV1 = v1;
  let bestScore = baseScore;

  // Step 1A: Coarse translation + span scale search so AI boxes with slight stretch or header offset lock cleanly
  const estColStep = safeCols > 1 ? origSpanU / (safeCols - 1) : 0.04;
  const estRowStep = safeRows > 1 ? origSpanV / (safeRows - 1) : 0.025;
  const maxStepDu = safeCols >= 3 ? Math.min(0.042, Math.max(0.022, estColStep * 0.72)) : 0.048;
  const maxStepDv = safeRows >= 4 ? Math.min(0.044, Math.max(0.022, estRowStep * 0.8)) : 0.045;
  const midU = (u0 + u1) * 0.5;
  const midV = (v0 + v1) * 0.5;

  for (const sU of [0.88, 1.0, 1.12]) {
    const halfSpanU = origSpanU * 0.5 * sU;
    const baseU0s = midU - halfSpanU;
    const baseU1s = midU + halfSpanU;
    for (const sV of [0.92, 1.0, 1.08]) {
      const halfSpanV = origSpanV * 0.5 * sV;
      const baseV0s = midV - halfSpanV;
      const baseV1s = midV + halfSpanV;
      for (let dv = -maxStepDv; dv <= maxStepDv + 1e-6; dv += 0.006) {
        for (let du = -maxStepDu; du <= maxStepDu + 1e-6; du += 0.006) {
          const s = scoreGrid(baseU0s + du, baseV0s + dv, baseU1s + du, baseV1s + dv);
          if (s > bestScore) {
            bestScore = s;
            bestU0 = baseU0s + du;
            bestV0 = baseV0s + dv;
            bestU1 = baseU1s + du;
            bestV1 = baseV1s + dv;
          }
        }
      }
    }
  }

  // Step 1B: Medium translation polish (±0.012 around Step 1A peak)
  const medU0 = bestU0;
  const medV0 = bestV0;
  const medU1 = bestU1;
  const medV1 = bestV1;
  for (let dv = -0.012; dv <= 0.0121; dv += 0.002) {
    for (let du = -0.012; du <= 0.0121; du += 0.002) {
      const s = scoreGrid(medU0 + du, medV0 + dv, medU1 + du, medV1 + dv);
      if (s > bestScore) {
        bestScore = s;
        bestU0 = medU0 + du;
        bestV0 = medV0 + dv;
        bestU1 = medU1 + du;
        bestV1 = medV1 + dv;
      }
    }
  }

  // Step 2: Independent left/right & top/bottom edge refinement (±0.024)
  const step2BaseU0 = bestU0;
  const step2BaseV0 = bestV0;
  const step2BaseU1 = bestU1;
  const step2BaseV1 = bestV1;

  for (let du0 = -0.024; du0 <= 0.0241; du0 += 0.003) {
    for (let du1 = -0.024; du1 <= 0.0241; du1 += 0.003) {
      const s = scoreGrid(step2BaseU0 + du0, bestV0, step2BaseU1 + du1, bestV1);
      if (s > bestScore) {
        bestScore = s;
        bestU0 = step2BaseU0 + du0;
        bestU1 = step2BaseU1 + du1;
      }
    }
  }

  const refinedU0 = bestU0;
  const refinedU1 = bestU1;
  for (let dv0 = -0.024; dv0 <= 0.0241; dv0 += 0.003) {
    for (let dv1 = -0.024; dv1 <= 0.0241; dv1 += 0.003) {
      const s = scoreGrid(refinedU0, step2BaseV0 + dv0, refinedU1, step2BaseV1 + dv1);
      if (s > bestScore) {
        bestScore = s;
        bestV0 = step2BaseV0 + dv0;
        bestV1 = step2BaseV1 + dv1;
      }
    }
  }

  // Step 3: Fine sub-pixel edge polish (±0.003 in 0.0008 increments)
  const fineBaseU0 = bestU0;
  const fineBaseU1 = bestU1;
  const fineBaseV0 = bestV0;
  const fineBaseV1 = bestV1;

  for (let du0 = -0.0032; du0 <= 0.0033; du0 += 0.0008) {
    for (let du1 = -0.0032; du1 <= 0.0033; du1 += 0.0008) {
      const s = scoreGrid(fineBaseU0 + du0, bestV0, fineBaseU1 + du1, bestV1);
      if (s > bestScore) {
        bestScore = s;
        bestU0 = fineBaseU0 + du0;
        bestU1 = fineBaseU1 + du1;
      }
    }
  }
  const finalU0 = bestU0;
  const finalU1 = bestU1;
  for (let dv0 = -0.0032; dv0 <= 0.0033; dv0 += 0.0008) {
    for (let dv1 = -0.0032; dv1 <= 0.0033; dv1 += 0.0008) {
      const s = scoreGrid(finalU0, fineBaseV0 + dv0, finalU1, fineBaseV1 + dv1);
      if (s > bestScore) {
        bestScore = s;
        bestV0 = fineBaseV0 + dv0;
        bestV1 = fineBaseV1 + dv1;
      }
    }
  }

  // Step 4: Local bubble radius estimation (0.85x..1.25x)
  let bestRu = ru;
  let bestRv = rv;
  let radiusScore = bestScore;
  for (const rScale of [0.85, 1.0, 1.15, 1.25]) {
    const s = scoreGrid(bestU0, bestV0, bestU1, bestV1, ru * rScale, rv * rScale);
    if (s > radiusScore * 1.08) {
      radiusScore = s;
      bestRu = round4(ru * rScale);
      bestRv = round4(rv * rScale);
    }
  }

  const boundsGain = bestScore > baseScore * 1.04 + 0.8 || (baseScore < 14 && bestScore > 20);
  const lockedU0 = boundsGain ? bestU0 : u0;
  const lockedV0 = boundsGain ? bestV0 : v0;
  const lockedU1 = boundsGain ? bestU1 : u1;
  const lockedV1 = boundsGain ? bestV1 : v1;

  // Step 5: Per-column (colCoordsU) and Per-row (rowCoordsV) individual snapping!
  // Handles 5-question grouped spacing gaps & uneven Mã đề columns cleanly.
  const baseCols = linspace(lockedU0, lockedU1, safeCols);
  const baseRows = linspace(lockedV0, lockedV1, safeRows);
  const colStep = safeCols > 1 ? (lockedU1 - lockedU0) / (safeCols - 1) : 0.03;
  const rowStep = safeRows > 1 ? (lockedV1 - lockedV0) / (safeRows - 1) : 0.025;

  const colSearch = Math.min(0.014, colStep * 0.34);
  const rowSearch = Math.min(0.016, rowStep * 0.42);

  let colShiftSum = 0;
  const snappedColsRaw = baseCols.map((cu) => {
    let bestC = cu;
    let bestRowAvg = -Infinity;
    for (let du = -colSearch; du <= colSearch + 1e-6; du += 0.0008) {
      const testU = cu + du;
      if (testU < 0.01 || testU > 0.99) continue;
      let sum = 0;
      for (const ri of sampleRows) {
        sum += measureHollowBubbleRingResponse(
          gray,
          width,
          height,
          offsetX,
          offsetY,
          innerW,
          innerH,
          testU,
          baseRows[ri],
          bestRu,
          bestRv
        );
      }
      const avg = sum / Math.max(1, sampleRows.length) - Math.abs(du) * 140;
      if (avg > bestRowAvg) {
        bestRowAvg = avg;
        bestC = testU;
      }
    }
    colShiftSum += Math.abs(bestC - cu);
    return bestC;
  });

  const snappedCols = snapMonotonicCoords(snappedColsRaw, bestRu * 1.25);

  let rowShiftSum = 0;
  const snappedRowsRaw = baseRows.map((rvPos) => {
    let bestR = rvPos;
    let bestColAvg = -Infinity;
    for (let dv = -rowSearch; dv <= rowSearch + 1e-6; dv += 0.0007) {
      const testV = rvPos + dv;
      if (testV < 0.01 || testV > 0.99) continue;
      let sum = 0;
      for (let ci = 0; ci < snappedCols.length; ci++) {
        sum += measureHollowBubbleRingResponse(
          gray,
          width,
          height,
          offsetX,
          offsetY,
          innerW,
          innerH,
          snappedCols[ci],
          testV,
          bestRu,
          bestRv
        );
      }
      const avg = sum / Math.max(1, snappedCols.length) - Math.abs(dv) * 120;
      if (avg > bestColAvg) {
        bestColAvg = avg;
        bestR = testV;
      }
    }
    rowShiftSum += Math.abs(bestR - rvPos);
    return bestR;
  });

  const snappedRows = snapMonotonicCoords(snappedRowsRaw, bestRv * 1.25);
  const colMaxDev = Math.max(
    0,
    ...snappedCols.map((c, idx) => Math.abs(c - baseCols[idx]))
  );
  const rowMaxDev = Math.max(
    0,
    ...snappedRows.map((r, idx) => Math.abs(r - baseRows[idx]))
  );
  const hasPerCol = safeCols >= 2 && colMaxDev >= 0.0008 && colShiftSum > 0.001;
  const hasPerRow = safeRows >= 3 && rowMaxDev >= 0.0008 && rowShiftSum > 0.0015;

  const finalU0Val = round4(snappedCols[0] ?? lockedU0);
  const finalU1Val = round4(snappedCols[snappedCols.length - 1] ?? lockedU1);
  const finalV0Val = round4(snappedRows[0] ?? lockedV0);
  const finalV1Val = round4(snappedRows[snappedRows.length - 1] ?? lockedV1);

  const improved = boundsGain || hasPerCol || hasPerRow || bestRu !== ru;
  if (!improved) {
    return { u0, v0, u1, v1, radiusU: ru, radiusV: rv, improved: false };
  }
  return {
    u0: finalU0Val,
    v0: finalV0Val,
    u1: finalU1Val,
    v1: finalV1Val,
    radiusU: bestRu,
    radiusV: bestRv,
    colCoordsU: hasPerCol ? snappedCols : undefined,
    rowCoordsV: hasPerRow ? snappedRows : undefined,
    improved: true,
  };
}

/**
 * Pure-TS Computer Vision refinement that snaps an approximate TemplateGeometry
 * (from Gemini Vision or manual preset) directly onto printed hollow circular bubble centers,
 * including per-column (`colCoordsU`) and per-row (`rowCoordsV`) snapping for 5-question grouped forms.
 */
export function refineCustomTemplateGeometryFromWarpedGray(
  gray: Uint8Array,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number,
  geometry: TemplateGeometry
): { geometry: TemplateGeometry; snappedBlocksCount: number } {
  let snappedBlocksCount = 0;

  let nextSbd = geometry.sbdRegion;
  if (geometry.sbdRegion) {
    const r = geometry.sbdRegion;
    const ref = refineGridBoundsFromGray(
      gray,
      width,
      height,
      offsetX,
      offsetY,
      innerW,
      innerH,
      r.u0,
      r.v0,
      r.u1,
      r.v1,
      r.columns,
      r.rows,
      r.radiusU,
      r.radiusV
    );
    if (ref.improved) {
      snappedBlocksCount++;
      nextSbd = {
        ...r,
        u0: ref.u0,
        v0: ref.v0,
        u1: ref.u1,
        v1: ref.v1,
        radiusU: ref.radiusU,
        radiusV: ref.radiusV,
        colCoordsU: ref.colCoordsU,
        rowCoordsV: ref.rowCoordsV,
      };
    }
  }

  let nextExamCode = geometry.examCodeRegion;
  if (geometry.examCodeRegion) {
    const r = geometry.examCodeRegion;
    const ref = refineGridBoundsFromGray(
      gray,
      width,
      height,
      offsetX,
      offsetY,
      innerW,
      innerH,
      r.u0,
      r.v0,
      r.u1,
      r.v1,
      r.columns,
      r.rows,
      r.radiusU,
      r.radiusV
    );
    if (ref.improved) {
      snappedBlocksCount++;
      nextExamCode = {
        ...r,
        u0: ref.u0,
        v0: ref.v0,
        u1: ref.u1,
        v1: ref.v1,
        radiusU: ref.radiusU,
        radiusV: ref.radiusV,
        colCoordsU: ref.colCoordsU,
        rowCoordsV: ref.rowCoordsV,
      };
    }
  }

  const nextPart1Blocks = geometry.part1Blocks.map((b) => {
    const ref = refineGridBoundsFromGray(
      gray,
      width,
      height,
      offsetX,
      offsetY,
      innerW,
      innerH,
      b.u0,
      b.v0,
      b.u1,
      b.v1,
      Math.max(2, Math.min(4, b.optionsCount)),
      b.questionCount,
      b.radiusU,
      b.radiusV
    );
    if (ref.improved) {
      snappedBlocksCount++;
      return {
        ...b,
        u0: ref.u0,
        v0: ref.v0,
        u1: ref.u1,
        v1: ref.v1,
        radiusU: ref.radiusU,
        radiusV: ref.radiusV,
        colCoordsU: ref.colCoordsU,
        rowCoordsV: ref.rowCoordsV,
      };
    }
    return b;
  });

  const nextPart2Blocks = (geometry.part2Blocks ?? []).map((b) => {
    const ref = refineGridBoundsFromGray(
      gray,
      width,
      height,
      offsetX,
      offsetY,
      innerW,
      innerH,
      b.u0,
      b.v0,
      b.u1,
      b.v1,
      Math.max(2, b.questionCount * 2),
      Math.max(1, Math.min(4, b.subItems)),
      b.radiusU,
      b.radiusV
    );
    if (ref.improved) {
      snappedBlocksCount++;
      return {
        ...b,
        u0: ref.u0,
        v0: ref.v0,
        u1: ref.u1,
        v1: ref.v1,
        radiusU: ref.radiusU,
        radiusV: ref.radiusV,
        colCoordsU: ref.colCoordsU,
        rowCoordsV: ref.rowCoordsV,
      };
    }
    return b;
  });

  const nextPart3Blocks = (geometry.part3Blocks ?? []).map((b) => {
    const ref = refineGridBoundsFromGray(
      gray,
      width,
      height,
      offsetX,
      offsetY,
      innerW,
      innerH,
      b.u0,
      b.v0,
      b.u1,
      b.v1,
      Math.max(1, b.questionCount * b.columnsPerQuestion),
      12,
      b.radiusU,
      b.radiusV
    );
    if (ref.improved) {
      snappedBlocksCount++;
      return {
        ...b,
        u0: ref.u0,
        v0: ref.v0,
        u1: ref.u1,
        v1: ref.v1,
        radiusU: ref.radiusU,
        radiusV: ref.radiusV,
        colCoordsU: ref.colCoordsU,
        rowCoordsV: ref.rowCoordsV,
      };
    }
    return b;
  });

  return {
    geometry: {
      ...geometry,
      sbdRegion: nextSbd,
      examCodeRegion: nextExamCode,
      part1Blocks: nextPart1Blocks,
      part2Blocks: nextPart2Blocks,
      part3Blocks: nextPart3Blocks,
    },
    snappedBlocksCount,
  };
}

/**
 * Snaps a single grid region (SBD, Exam Code, or Part I/II/III block) onto printed hollow bubbles,
 * returning updated bounds + per-column/per-row coordinates. Used by Template Studio per-block calibration.
 */
export function refineSingleGridRegionFromGray(
  gray: Uint8Array,
  width: number,
  height: number,
  region: {
    u0: number;
    v0: number;
    u1: number;
    v1: number;
    radiusU: number;
    radiusV: number;
  },
  colsCount: number,
  rowsCount: number,
  offsetX = 0,
  offsetY = 0,
  innerW = width,
  innerH = height
): RefinedGridResult {
  return refineGridBoundsFromGray(
    gray,
    width,
    height,
    offsetX,
    offsetY,
    innerW,
    innerH,
    region.u0,
    region.v0,
    region.u1,
    region.v1,
    colsCount,
    rowsCount,
    region.radiusU,
    region.radiusV
  );
}

/**
 * Pure-TS Computer Vision layout auto-discovery from a warped blank answer sheet.
 * Extracts all hollow circular bubbles (ignoring solid dots, text, and boxes) and clusters them
 * into SBD, Exam Code, and Part I question-column blocks automatically even without AI.
 */
export function inferTemplateGeometryFromWarpedGray(
  gray: Uint8Array,
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0,
  innerW = width,
  innerH = height
): TemplateGeometry | null {
  if (width < 120 || height < 120) return null;

  // Build integral image to threshold local dark strokes reliably under any paper tint
  const stride = width + 1;
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const gRow = y * width;
    const iRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < width; x++) {
      rowSum += gray[gRow + x];
      integral[iRow + x + 1] = integral[prevRow + x + 1] + rowSum;
    }
  }
  const boxMean = (x0: number, y0: number, x1: number, y1: number) => {
    const cx0 = Math.max(0, Math.min(width - 1, x0));
    const cy0 = Math.max(0, Math.min(height - 1, y0));
    const cx1 = Math.max(cx0, Math.min(width - 1, x1));
    const cy1 = Math.max(cy0, Math.min(height - 1, y1));
    const sum =
      integral[(cy1 + 1) * stride + (cx1 + 1)] -
      integral[cy0 * stride + (cx1 + 1)] -
      integral[(cy1 + 1) * stride + cx0] +
      integral[cy0 * stride + cx0];
    return sum / Math.max(1, (cx1 - cx0 + 1) * (cy1 - cy0 + 1));
  };

  const halfWin = Math.max(10, Math.round(innerW * 0.022));
  const binary = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const val = gray[rowOff + x];
      if (val >= 205) continue;
      const lm = boxMean(x - halfWin, y - halfWin, x + halfWin, y + halfWin);
      if (val < lm - 16) binary[rowOff + x] = 1;
    }
  }

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const minDia = Math.max(6, Math.round(innerW * 0.011));
  const maxDia = Math.max(14, Math.round(innerW * 0.036));

  interface DetectedCircle {
    u: number;
    v: number;
    ru: number;
    rv: number;
    score: number;
  }
  const circles: DetectedCircle[] = [];

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const start = y * width + x;
      if (!binary[start] || visited[start]) continue;
      let qh = 0;
      let qt = 0;
      queue[qt++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      while (qh < qt) {
        const cur = queue[qh++];
        const cy = (cur / width) | 0;
        const cx = cur - cy * width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (cx > 0 && binary[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          queue[qt++] = cur - 1;
        }
        if (cx + 1 < width && binary[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          queue[qt++] = cur + 1;
        }
        if (cy > 0 && binary[cur - width] && !visited[cur - width]) {
          visited[cur - width] = 1;
          queue[qt++] = cur - width;
        }
        if (cy + 1 < height && binary[cur + width] && !visited[cur + width]) {
          visited[cur + width] = 1;
          queue[qt++] = cur + width;
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < minDia || bw > maxDia || bh < minDia || bh > maxDia) continue;
      const aspect = bw / bh;
      if (aspect < 0.72 || aspect > 1.38) continue;

      const u = ((minX + maxX) * 0.5 - offsetX) / innerW;
      const v = ((minY + maxY) * 0.5 - offsetY) / innerH;
      if (u < 0.02 || u > 0.985 || v < 0.02 || v > 0.985) continue;

      const ru = (bw * 0.5) / innerW;
      const rv = (bh * 0.5) / innerH;
      const score = measureHollowBubbleRingResponse(
        gray,
        width,
        height,
        offsetX,
        offsetY,
        innerW,
        innerH,
        u,
        v,
        ru,
        rv
      );
      if (score >= 18) {
        circles.push({ u, v, ru, rv, score });
      }
    }
  }

  if (circles.length < 24) return null;

  // Compute median circle radius
  const ruList = circles.map((c) => c.ru).sort((a, b) => a - b);
  const rvList = circles.map((c) => c.rv).sort((a, b) => a - b);
  const medRu = round4(Math.max(0.006, Math.min(0.016, ruList[Math.floor(ruList.length * 0.5)])));
  const medRv = round4(Math.max(0.0045, Math.min(0.012, rvList[Math.floor(rvList.length * 0.5)])));

  const cluster1D = <T,>(
    items: T[],
    getVal: (t: T) => number,
    tol: number
  ): Array<{ center: number; items: T[] }> => {
    const sorted = [...items].sort((a, b) => getVal(a) - getVal(b));
    const clusters: Array<{ center: number; items: T[] }> = [];
    for (const item of sorted) {
      const val = getVal(item);
      const last = clusters[clusters.length - 1];
      if (last && Math.abs(val - last.center) <= tol) {
        last.items.push(item);
        last.center = last.items.reduce((s, x) => s + getVal(x), 0) / last.items.length;
      } else {
        clusters.push({ center: val, items: [item] });
      }
    }
    return clusters;
  };

  // --- 1. Detect Part I Blocks (aligned columns of hollow circles below header) ---
  const lowerCircles = circles.filter((c) => c.v >= 0.28);
  const lowerColClusters = cluster1D(lowerCircles, (c) => c.u, Math.max(0.009, medRu * 1.1)).filter(
    (cl) => cl.items.length >= 4
  );

  // Split lower columns into contiguous blocks where consecutive columns belong together
  const colGroups: Array<typeof lowerColClusters> = [];
  for (const col of lowerColClusters) {
    const lastGroup = colGroups[colGroups.length - 1];
    if (!lastGroup) {
      colGroups.push([col]);
      continue;
    }
    const prevCol = lastGroup[lastGroup.length - 1];
    const gap = col.center - prevCol.center;
    if (gap <= 0.092) {
      lastGroup.push(col);
    } else {
      colGroups.push([col]);
    }
  }

  // Normalize column groups to 4-option blocks
  const p1BlocksRaw: Array<{
    u0: number;
    u1: number;
    v0: number;
    v1: number;
    questionCount: number;
    colCoordsU: number[];
    rowCoordsV: number[];
  }> = [];

  for (const grp of colGroups) {
    // Split multiples of 4 if two blocks sit unusually close together
    const chunkSize = grp.length >= 8 && grp.length % 4 === 0 ? 4 : grp.length;
    for (let i = 0; i < grp.length; i += chunkSize) {
      const sub = grp.slice(i, i + chunkSize);
      if (sub.length !== 4) continue;
      const allPts = sub.flatMap((c) => c.items);
      const rowClusters = cluster1D(allPts, (c) => c.v, Math.max(0.008, medRv * 1.15)).filter(
        (rc) => rc.items.length >= 3
      );
      if (rowClusters.length < 4) continue;
      const colCoordsU = sub.map((c) => round4(c.center));
      const rowCoordsV = rowClusters.map((r) => round4(r.center));
      p1BlocksRaw.push({
        u0: colCoordsU[0],
        u1: colCoordsU[colCoordsU.length - 1],
        v0: rowCoordsV[0],
        v1: rowCoordsV[rowCoordsV.length - 1],
        questionCount: rowCoordsV.length,
        colCoordsU,
        rowCoordsV,
      });
    }
  }

  if (p1BlocksRaw.length === 0) return null;

  let nextQ = 1;
  const part1Blocks = p1BlocksRaw.map((b) => {
    const blk = {
      u0: b.u0,
      u1: b.u1,
      v0: b.v0,
      v1: b.v1,
      startQuestion: nextQ,
      questionCount: b.questionCount,
      optionsCount: 4,
      radiusU: medRu,
      radiusV: medRv,
      colCoordsU: b.colCoordsU,
      rowCoordsV: b.rowCoordsV,
    };
    nextQ += b.questionCount;
    return blk;
  });

  // --- 2. Detect SBD & Mã đề digit grids (10-row clusters in upper zone) ---
  const minP1Top = Math.min(...part1Blocks.map((b) => b.v0));
  const upperCutoff = Math.min(0.36, minP1Top - 0.015);
  const upperCircles = circles.filter((c) => c.v < upperCutoff);
  const upperCols = cluster1D(upperCircles, (c) => c.u, Math.max(0.007, medRu * 0.95)).filter(
    (cl) => cl.items.length >= 8
  );

  // Separate printed 1-column label strips from true multi-column digit grids using spacing consistency
  const digitGroups: Array<typeof upperCols> = [];
  for (let idx = 0; idx < upperCols.length; idx++) {
    const col = upperCols[idx];
    const curGroup = digitGroups[digitGroups.length - 1];
    if (!curGroup) {
      digitGroups.push([col]);
      continue;
    }
    const prevCol = curGroup[curGroup.length - 1];
    const gap = col.center - prevCol.center;
    if (gap <= 0.045) {
      // Check if previous group already has >= 2 cols with tight internal spacing and new gap is noticeably wider (e.g. label column gap)
      if (curGroup.length >= 2) {
        const internalGaps: number[] = [];
        for (let g = 1; g < curGroup.length; g++) {
          internalGaps.push(curGroup[g].center - curGroup[g - 1].center);
        }
        const avgInt = internalGaps.reduce((s, x) => s + x, 0) / internalGaps.length;
        if (gap > avgInt * 1.24) {
          digitGroups.push([col]);
          continue;
        }
      } else {
        // Group currently has 1 col (potential 0..9 label column!): check lookahead gap to next col
        const nextCol = upperCols[idx + 1];
        if (nextCol) {
          const nextGap = nextCol.center - col.center;
          if (gap > nextGap * 1.22) {
            // Drop single isolated label col and start fresh at `col`
            digitGroups[digitGroups.length - 1] = [col];
            continue;
          }
        }
      }
      curGroup.push(col);
    } else {
      digitGroups.push([col]);
    }
  }

  const validDigitGrids = digitGroups
    .filter((g) => g.length >= 2 && g.length <= 10)
    .map((g) => {
      const pts = g.flatMap((c) => c.items);
      const rClusters = cluster1D(pts, (c) => c.v, Math.max(0.006, medRv * 1.1)).filter(
        (rc) => rc.items.length >= Math.max(2, Math.floor(g.length * 0.5))
      );
      // If 11 rows caught (e.g. a top header circle), drop outlier row by largest gap or keep bottom 10
      let chosenRows = rClusters;
      if (chosenRows.length > 10) {
        chosenRows = chosenRows.slice(chosenRows.length - 10);
      }
      const colCoordsU = g.map((c) => round4(c.center));
      const rowCoordsV = chosenRows.map((r) => round4(r.center));
      return {
        u0: colCoordsU[0],
        u1: colCoordsU[colCoordsU.length - 1],
        v0: rowCoordsV[0] ?? 0.07,
        v1: rowCoordsV[rowCoordsV.length - 1] ?? 0.27,
        columns: colCoordsU.length,
        rows: chosenRows.length === 10 ? 10 : Math.max(10, chosenRows.length),
        radiusU: medRu,
        radiusV: medRv,
        colCoordsU,
        rowCoordsV: chosenRows.length === 10 ? rowCoordsV : undefined,
      };
    })
    .filter((g) => g.rows === 10);

  // Pick widest/leftmost >= 4 cols as SBD and rightmost 2..4 cols as Mã đề
  validDigitGrids.sort((a, b) => a.u0 - b.u0);
  let sbdRegion = validDigitGrids.find((g) => g.columns >= 4);
  let examCodeRegion = [...validDigitGrids]
    .reverse()
    .find((g) => g !== sbdRegion && g.columns >= 2 && g.columns <= 5);

  if (!sbdRegion && validDigitGrids.length === 1) {
    sbdRegion = validDigitGrids[0];
  }
  if (!examCodeRegion && validDigitGrids.length >= 2) {
    examCodeRegion = validDigitGrids[validDigitGrids.length - 1];
    if (examCodeRegion === sbdRegion) examCodeRegion = undefined;
  }

  return {
    sbdRegion,
    examCodeRegion,
    part1Blocks,
    part2Blocks: [],
    part3Blocks: [],
    nameStripRegion: { u0: 0.22, u1: 0.68, v0: 0.12, v1: 0.24 },
  };
}

function pickFromScores(
  scores: number[],
  sensitivity: number
): { index: number | null; multi: boolean; confidence: number } {
  if (scores.length === 0) return { index: null, multi: false, confidence: 0 };
  const ranked = scores.map((s, idx) => ({ s, idx })).sort((a, b) => b.s - a.s);
  const best = ranked[0];
  const second = ranked[1] ?? { s: 0, idx: -1 };
  if (best.s < sensitivity) {
    return { index: null, multi: false, confidence: Math.max(0, 1 - best.s / Math.max(0.05, sensitivity)) };
  }
  const margin = best.s - second.s;
  if (second.s >= sensitivity && margin < Math.max(0.07, best.s * 0.22)) {
    return { index: best.idx, multi: true, confidence: 0.35 };
  }
  return {
    index: best.idx,
    multi: false,
    confidence: Math.min(1, Math.max(0.45, margin / Math.max(0.18, best.s))),
  };
}

/**
 * Scans an already-warped grayscale buffer against ANY custom SheetTemplate geometry.
 */
export function scanWarpedCustomTemplate(
  gray: Uint8Array,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number,
  template: SheetTemplate,
  config: ExamConfig,
  sensitivity = 0.24
): { detected: DetectedSheetData; alignmentSignal: number } {
  const geom = template.geometry;
  const warnings: string[] = [];
  const confidences: number[] = [];
  let ringSignalSum = 0;
  let ringSignalCount = 0;

  const sample = (u: number, v: number, ru: number, rv: number) => {
    const res = sampleCustomBubble(gray, width, height, offsetX, offsetY, innerW, innerH, u, v, ru, rv);
    ringSignalSum += Math.max(res.ringContrast, res.fillScore);
    ringSignalCount++;
    return res.fillScore;
  };

  // 1. SBD
  const sbdDigits: (string | null)[] = [];
  if (geom.sbdRegion) {
    const r = geom.sbdRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    for (let c = 0; c < cols.length; c++) {
      const scores = rows.map((rv) => sample(cols[c], rv, r.radiusU, r.radiusV));
      const picked = pickFromScores(scores, sensitivity);
      confidences.push(picked.confidence);
      if (picked.multi || picked.index === null) {
        sbdDigits.push(null);
      } else {
        sbdDigits.push(String(picked.index));
      }
    }
  }
  const sbd = sbdDigits.length > 0 ? sbdDigits.map((d) => d ?? '?').join('') : '';
  if (sbd.includes('?')) {
    warnings.push(`Số báo danh đọc chưa đủ chữ số (${sbd}).`);
  }

  // 2. Exam Code
  const examCodeDigits: (string | null)[] = [];
  if (geom.examCodeRegion) {
    const r = geom.examCodeRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    for (let c = 0; c < cols.length; c++) {
      const scores = rows.map((rv) => sample(cols[c], rv, r.radiusU, r.radiusV));
      const picked = pickFromScores(scores, sensitivity);
      confidences.push(picked.confidence);
      if (picked.multi || picked.index === null) {
        examCodeDigits.push(null);
      } else {
        examCodeDigits.push(String(picked.index));
      }
    }
  }
  const rawExamCode = examCodeDigits.map((d) => d ?? '?').join('');
  // Pad 3-digit codes on classic sheets to match 4-digit CV 1239 answer keys if clean
  const examCode = rawExamCode.length === 3 && !rawExamCode.includes('?') ? `0${rawExamCode}` : rawExamCode;
  if (rawExamCode.includes('?')) {
    warnings.push(`Mã đề đọc chưa rõ (${rawExamCode}).`);
  }

  // 3. Part I
  const part1: DetectedSheetData['part1'] = {};
  const p1Choices: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (const blk of geom.part1Blocks) {
    const cols = getGridColsU(blk.u0, blk.u1, Math.max(2, Math.min(4, blk.optionsCount)), blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, blk.questionCount, blk.rowCoordsV);
    for (let qi = 0; qi < rows.length; qi++) {
      const qNum = blk.startQuestion + qi;
      if (qNum > config.part1Count) continue;
      const scores = cols.map((cu) => sample(cu, rows[qi], blk.radiusU, blk.radiusV));
      const picked = pickFromScores(scores, sensitivity);
      confidences.push(picked.confidence);
      if (picked.multi) {
        part1[qNum] = 'MULTI';
        warnings.push(`Phần I - Câu ${qNum}: tô nhiều hơn 1 phương án.`);
      } else if (picked.index !== null) {
        part1[qNum] = p1Choices[picked.index] ?? null;
      } else {
        part1[qNum] = null;
      }
    }
  }

  // 4. Part II
  const part2: DetectedSheetData['part2'] = {};
  const subKeys: Part2SubKey[] = ['a', 'b', 'c', 'd'];
  for (const blk of geom.part2Blocks ?? []) {
    const cols = getGridColsU(blk.u0, blk.u1, blk.questionCount * 2, blk.colCoordsU);
    const subCount = Math.min(4, Math.max(1, blk.subItems));
    const rows = getGridRowsV(blk.v0, blk.v1, subCount, blk.rowCoordsV);
    for (let qi = 0; qi < blk.questionCount; qi++) {
      const qNum = blk.startQuestion + qi;
      if (qNum > config.part2Count) continue;
      const rowObj: Record<Part2SubKey, Part2Choice | 'MULTI' | null> = {
        a: null,
        b: null,
        c: null,
        d: null,
      };
      for (let si = 0; si < rows.length; si++) {
        const dScore = sample(cols[qi * 2], rows[si], blk.radiusU, blk.radiusV);
        const sScore = sample(cols[qi * 2 + 1], rows[si], blk.radiusU, blk.radiusV);
        const picked = pickFromScores([dScore, sScore], sensitivity);
        confidences.push(picked.confidence);
        const sk = subKeys[si];
        if (picked.multi) {
          rowObj[sk] = 'MULTI';
        } else if (picked.index === 0) {
          rowObj[sk] = 'D';
        } else if (picked.index === 1) {
          rowObj[sk] = 'S';
        }
      }
      part2[qNum] = rowObj;
    }
  }

  // 5. Part III
  const part3: DetectedSheetData['part3'] = {};
  const part3Columns: DetectedSheetData['part3Columns'] = {};
  for (const blk of geom.part3Blocks ?? []) {
    const cols = getGridColsU(blk.u0, blk.u1, blk.questionCount * blk.columnsPerQuestion, blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, 12, blk.rowCoordsV);
    for (let qi = 0; qi < blk.questionCount; qi++) {
      const qNum = blk.startQuestion + qi;
      if (qNum > config.part3Count) continue;
      const colVals: (string | null)[] = [];
      for (let ci = 0; ci < blk.columnsPerQuestion; ci++) {
        const allowed = getPart3AllowedRowIndices(ci);
        const scores = allowed.map((ri) =>
          sample(cols[qi * blk.columnsPerQuestion + ci], rows[ri], blk.radiusU, blk.radiusV)
        );
        const picked = pickFromScores(scores, sensitivity);
        confidences.push(picked.confidence);
        if (picked.multi) {
          colVals.push('?');
        } else if (picked.index !== null) {
          colVals.push(PART3_ROW_SYMBOLS[allowed[picked.index]]);
        } else {
          colVals.push(null);
        }
      }
      part3Columns[qNum] = colVals;
      part3[qNum] = joinPart3Columns(colVals);
    }
  }

  const averageConfidence =
    confidences.length > 0
      ? confidences.reduce((a, b) => a + b, 0) / confidences.length
      : 0;
  const alignmentSignal = ringSignalCount > 0 ? ringSignalSum / ringSignalCount : 0;

  return {
    detected: {
      sbd,
      sbdDigits,
      examCode,
      examCodeDigits,
      part1,
      part2,
      part3,
      part3Columns,
      warnings,
      averageConfidence,
      templateIdUsed: template.id,
      templateNameUsed: template.name,
    },
    alignmentSignal,
  };
}

export interface WarpAndScanTemplateResult {
  warped: {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
    innerW: number;
    innerH: number;
  };
  detected: DetectedSheetData;
  templateUsed: SheetTemplate;
  matchScore: number;
}

/**
 * Warps and scans a sheet using either a specific template OR automatically selects the
 * highest-scoring template from [CV 1239 + user-imported custom templates].
 */
export function warpAndScanWithTemplateAutoDetect(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  quad: CornerQuad,
  config: ExamConfig,
  sensitivity: number,
  allTemplates: SheetTemplate[],
  preferredTemplateId: string = 'auto',
  verifiedCv1239InnerMarkers = 0
): WarpAndScanTemplateResult {
  const templates =
    allTemplates.length > 0 ? allTemplates : [CV1239_BUILT_IN_TEMPLATE];

  const runSingleTemplate = (tpl: SheetTemplate): WarpAndScanTemplateResult => {
    if (tpl.id === BUILT_IN_CV1239_TEMPLATE_ID) {
      const res = warpAndScanSheetRgba(rgba, srcW, srcH, quad, config, sensitivity);
      const answeredP1 = Object.values(res.detected.part1).filter((v) => v && v !== 'MULTI').length;
      const cleanSbd = !res.detected.sbd.includes('?') ? 0.12 : 0;
      const cleanCode = !res.detected.examCode.includes('?') ? 0.12 : 0;
      const markerBonus =
        verifiedCv1239InnerMarkers >= 2 ? Math.min(0.35, verifiedCv1239InnerMarkers * 0.06) : -0.15;
      const answerRatio = config.part1Count > 0 ? answeredP1 / Math.max(1, Math.min(config.part1Count, 40)) : 0.4;
      const matchScore = Math.max(
        0,
        Math.min(
          1,
          res.detected.averageConfidence * 0.42 + answerRatio * 0.25 + cleanSbd + cleanCode + markerBonus
        )
      );
      return {
        warped: res.warped,
        detected: {
          ...res.detected,
          templateIdUsed: tpl.id,
          templateNameUsed: tpl.name,
        },
        templateUsed: tpl,
        matchScore,
      };
    }

    const innerW = WARP_WIDTH;
    const innerH = Math.max(600, Math.min(2000, Math.round(innerW * tpl.aspectRatio)));

    const warped = warpRgbaPerspective(rgba, srcW, srcH, quad, innerW, innerH, 0.05, 0.035);
    const gray = rgbaToGrayscale(warped.data, warped.width, warped.height);

    // Quad physical aspect ratio check
    const topW = Math.hypot(quad.tr.x - quad.tl.x, quad.tr.y - quad.tl.y);
    const botW = Math.hypot(quad.br.x - quad.bl.x, quad.br.y - quad.bl.y);
    const leftH = Math.hypot(quad.bl.x - quad.tl.x, quad.bl.y - quad.tl.y);
    const rightH = Math.hypot(quad.br.x - quad.tr.x, quad.br.y - quad.tr.y);
    const measuredAspect = (leftH + rightH) / Math.max(1, topW + botW);
    const aspectPenalty = Math.min(0.25, Math.abs(measuredAspect - tpl.aspectRatio) * 0.4);

    const { detected, alignmentSignal } = scanWarpedCustomTemplate(
      gray,
      warped.width,
      warped.height,
      warped.offsetX,
      warped.offsetY,
      warped.innerW,
      warped.innerH,
      tpl,
      config,
      sensitivity
    );

    const answeredP1 = Object.values(detected.part1).filter((v) => v && v !== 'MULTI').length;
    const totalTplP1 = tpl.geometry.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
    const targetP1 = Math.max(1, Math.min(config.part1Count || totalTplP1, totalTplP1));
    const answerRatio = Math.min(1, answeredP1 / targetP1);
    const cleanSbd = detected.sbd && !detected.sbd.includes('?') ? 0.14 : 0;
    const cleanCode = detected.examCode && !detected.examCode.includes('?') ? 0.14 : 0;
    const fourCornerBonus =
      verifiedCv1239InnerMarkers === 0 && alignmentSignal > 0.1 ? 0.16 : 0;
    const matchScore = Math.max(
      0,
      Math.min(
        1,
        alignmentSignal * 0.55 +
          detected.averageConfidence * 0.22 +
          answerRatio * 0.25 +
          cleanSbd +
          cleanCode +
          fourCornerBonus -
          aspectPenalty
      )
    );

    return {
      warped,
      detected,
      templateUsed: tpl,
      matchScore,
    };
  };

  // Explicit template selected
  if (preferredTemplateId && preferredTemplateId !== 'auto') {
    const chosen = templates.find((t) => t.id === preferredTemplateId);
    if (chosen) {
      return runSingleTemplate(chosen);
    }
  }

  // Auto-detect across all templates (built-in CV 1239 + custom templates)
  if (templates.length === 1) {
    return runSingleTemplate(templates[0]);
  }

  let best: WarpAndScanTemplateResult | null = null;
  for (const tpl of templates) {
    const candidate = runSingleTemplate(tpl);
    if (!best || candidate.matchScore > best.matchScore) {
      best = candidate;
    }
  }

  return best!;
}

/**
 * Renders a synthetic blank or filled custom sheet (e.g. Classic 50-question A-D)
 * to a Canvas in browser/Node-compatible RGBA buffer for 1-click testing & verification.
 */
export function renderCustomTemplateSampleRgba(
  template: SheetTemplate,
  opts: {
    width?: number;
    sbd?: string;
    examCode?: string;
    part1Answers?: Record<number, Part1Choice>;
  } = {}
): { data: Uint8ClampedArray; width: number; height: number; quad: CornerQuad } {
  const width = opts.width ?? 1000;
  const height = Math.round(width * template.aspectRatio);
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255); // Pure white paper background

  const setPixel = (x: number, y: number, gray: number) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
    const off = (iy * width + ix) * 4;
    data[off] = gray;
    data[off + 1] = gray;
    data[off + 2] = gray;
    data[off + 3] = 255;
  };

  const drawFilledRect = (cx: number, cy: number, halfW: number, halfH: number, gray: number) => {
    for (let y = Math.floor(cy - halfH); y <= Math.ceil(cy + halfH); y++) {
      for (let x = Math.floor(cx - halfW); x <= Math.ceil(cx + halfW); x++) {
        setPixel(x, y, gray);
      }
    }
  };

  const drawBubble = (cx: number, cy: number, rx: number, ry: number, filled: boolean) => {
    for (let y = Math.floor(cy - ry - 2); y <= Math.ceil(cy + ry + 2); y++) {
      for (let x = Math.floor(cx - rx - 2); x <= Math.ceil(cx + rx + 2); x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const d2 = dx * dx + dy * dy;
        if (filled && d2 <= 0.92) {
          setPixel(x, y, 22);
        } else if (d2 >= 0.78 && d2 <= 1.15) {
          setPixel(x, y, 60);
        }
      }
    }
  };

  const marginX = width * 0.05;
  const marginY = height * 0.04;
  const innerW = width - marginX * 2;
  const innerH = height - marginY * 2;

  const quad: CornerQuad = {
    tl: { x: marginX, y: marginY },
    tr: { x: width - marginX, y: marginY },
    br: { x: width - marginX, y: height - marginY },
    bl: { x: marginX, y: height - marginY },
  };

  // 4 black corner fiducial squares
  const sq = Math.max(9, Math.round(width * 0.012));
  drawFilledRect(quad.tl.x, quad.tl.y, sq, sq, 12);
  drawFilledRect(quad.tr.x, quad.tr.y, sq, sq, 12);
  drawFilledRect(quad.br.x, quad.br.y, sq, sq, 12);
  drawFilledRect(quad.bl.x, quad.bl.y, sq, sq, 12);

  const geom = template.geometry;
  const toX = (u: number) => marginX + u * innerW;
  const toY = (v: number) => marginY + v * innerH;

  if (geom.sbdRegion) {
    const r = geom.sbdRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    const sbdStr = (opts.sbd ?? '').padStart(r.columns, '0').slice(-r.columns);
    for (let c = 0; c < cols.length; c++) {
      for (let row = 0; row < rows.length; row++) {
        const filled = Boolean(opts.sbd) && sbdStr[c] === String(row);
        drawBubble(toX(cols[c]), toY(rows[row]), r.radiusU * innerW, r.radiusV * innerH, filled);
      }
    }
  }

  if (geom.examCodeRegion) {
    const r = geom.examCodeRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    const codeStr = (opts.examCode ?? '').slice(-r.columns);
    for (let c = 0; c < cols.length; c++) {
      for (let row = 0; row < rows.length; row++) {
        const filled = Boolean(opts.examCode) && codeStr[c] === String(row);
        drawBubble(toX(cols[c]), toY(rows[row]), r.radiusU * innerW, r.radiusV * innerH, filled);
      }
    }
  }

  const letters: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (const blk of geom.part1Blocks) {
    const cols = getGridColsU(blk.u0, blk.u1, blk.optionsCount, blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, blk.questionCount, blk.rowCoordsV);
    for (let qi = 0; qi < rows.length; qi++) {
      const qNum = blk.startQuestion + qi;
      const ans = opts.part1Answers?.[qNum];
      for (let ci = 0; ci < cols.length; ci++) {
        drawBubble(
          toX(cols[ci]),
          toY(rows[qi]),
          blk.radiusU * innerW,
          blk.radiusV * innerH,
          ans === letters[ci]
        );
      }
    }
  }

  return { data, width, height, quad };
}
