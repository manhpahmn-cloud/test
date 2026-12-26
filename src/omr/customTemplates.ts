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
  type TemplatePart1Block,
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
import { calibrateSheetSensitivity } from './calibration';
import { STANDARD_BUILT_IN_TEMPLATES } from './standardTemplates';

export { STANDARD_BUILT_IN_TEMPLATES };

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
      colCoordsU: [...SBD_COLS_U],
      rowCoordsV: [...SBD_ROWS_V],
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
      colCoordsU: [...EXAM_CODE_COLS_U],
      rowCoordsV: [...EXAM_CODE_ROWS_V],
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
      colCoordsU: [...cols],
      rowCoordsV: [...PART1_ROWS_V],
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
        colCoordsU: PART2_QUESTION_COLS_U.flat(),
        rowCoordsV: [...PART2_ROWS_V],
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
        colCoordsU: PART3_QUESTION_COLS_U.flat(),
        rowCoordsV: [...PART3_ROWS_V],
      },
    ],
    nameStripRegion: { u0: 0.05, u1: 0.62, v0: 0.14, v1: 0.23 },
  },
};

export const ALL_BUILT_IN_TEMPLATES: SheetTemplate[] = [
  CV1239_BUILT_IN_TEMPLATE,
  ...STANDARD_BUILT_IN_TEMPLATES,
];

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
  innerMean: number;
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
  return { fillScore, ringContrast, innerMean };
}

const RING_RAY_COUNT = 16;
const RING_RAY_COS = Array.from({ length: RING_RAY_COUNT }, (_, i) =>
  Math.cos((i * 2 * Math.PI) / RING_RAY_COUNT)
);
const RING_RAY_SIN = Array.from({ length: RING_RAY_COUNT }, (_, i) =>
  Math.sin((i * 2 * Math.PI) / RING_RAY_COUNT)
);
const INNER_CORE_COS = [0, ...Array.from({ length: 8 }, (_, i) => Math.cos((i * Math.PI) / 4))];
const INNER_CORE_SIN = [0, ...Array.from({ length: 8 }, (_, i) => Math.sin((i * Math.PI) / 4))];

interface HollowRingDetail {
  score: number;
  innerMin: number;
  innerMean: number;
  passRays: number;
  diagHits: number;
}

/**
 * Evaluates a 16-ray radial hollow-circle operator around (u, v).
 * Tolerates light-gray printed digits inside SBD/Mã đề bubbles (e.g. 0..9 watermarks) while
 * strongly rejecting solid dots, bold printed header glyphs (A/B/C/D), text words, and table lines.
 */
function measureHollowBubbleRingDetail(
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
): HollowRingDetail {
  const cx = offsetX + u * innerW;
  const cy = offsetY + v * innerH;
  const rx = Math.max(3, ru * innerW);
  const ry = Math.max(3, rv * innerH);

  const icx = Math.round(cx);
  const icy = Math.round(cy);
  if (icx < 2 || icy < 2 || icx >= width - 2 || icy >= height - 2) {
    return { score: 0, innerMin: 255, innerMean: 255, passRays: 0, diagHits: 0 };
  }

  // Sample inner disk (center + 8 points at 0.42r)
  let innerSum = 0;
  let innerMin = 255;
  let max1 = 0;
  let max2 = 0;
  for (let k = 0; k < 9; k++) {
    const f = k === 0 ? 0 : 0.42;
    const px = Math.max(0, Math.min(width - 1, Math.round(cx + INNER_CORE_COS[k] * rx * f)));
    const py = Math.max(0, Math.min(height - 1, Math.round(cy + INNER_CORE_SIN[k] * ry * f)));
    const val = gray[py * width + px];
    innerSum += val;
    if (val < innerMin) innerMin = val;
    if (val > max1) {
      max2 = max1;
      max1 = val;
    } else if (val > max2) {
      max2 = val;
    }
  }

  const innerMean = innerSum / 9;
  const innerPaper = max2; // ~80th percentile inside bubble: ignores thin printed 0..9 digit strokes
  if (innerPaper < 165 || innerMean < 158) {
    return { score: 0, innerMin, innerMean, passRays: 0, diagHits: 0 };
  }

  // 16-ray radial contrast check against perimeter ([0.86..1.16]r) and outer clear gap (1.28r, 1.42r)
  let passRays = 0;
  let diagHits = 0;
  let rayContrastSum = 0;
  let quadMask = 0;

  for (let ray = 0; ray < RING_RAY_COUNT; ray++) {
    const cosA = RING_RAY_COS[ray];
    const sinA = RING_RAY_SIN[ray];
    let ringMin = 255;
    for (let s = 0; s < 4; s++) {
      const f = 0.86 + s * 0.1;
      const px = Math.max(0, Math.min(width - 1, Math.round(cx + cosA * rx * f)));
      const py = Math.max(0, Math.min(height - 1, Math.round(cy + sinA * ry * f)));
      const val = gray[py * width + px];
      if (val < ringMin) ringMin = val;
    }

    const ox1 = Math.max(0, Math.min(width - 1, Math.round(cx + cosA * rx * 1.28)));
    const oy1 = Math.max(0, Math.min(height - 1, Math.round(cy + sinA * ry * 1.28)));
    const ox2 = Math.max(0, Math.min(width - 1, Math.round(cx + cosA * rx * 1.42)));
    const oy2 = Math.max(0, Math.min(height - 1, Math.round(cy + sinA * ry * 1.42)));
    const outerBest = Math.max(gray[oy1 * width + ox1], gray[oy2 * width + ox2]);

    const dIn = innerPaper - ringMin;
    const dOut = outerBest - ringMin;
    if (dIn >= 13 && dOut >= 9) {
      passRays++;
      if ((ray & 3) === 2) diagHits++;
      rayContrastSum += dIn * 0.62 + dOut * 0.38;
      quadMask |= 1 << (ray >> 2);
    }
  }

  const quadCount =
    (quadMask & 1) + ((quadMask >> 1) & 1) + ((quadMask >> 2) & 1) + ((quadMask >> 3) & 1);
  // Require strong perimeter + diagonal hits (rejects square write-in boxes whose 45-deg corners sit at 1.41r)
  if (passRays < 11 || diagHits < 2 || (quadCount < 4 && passRays < 13)) {
    return { score: 0, innerMin, innerMean, passRays, diagHits };
  }

  // Mildly favor clean empty/light-watermark cores over dark printed glyphs if any slip near threshold
  const coreBonus = innerMean >= 205 ? 1.0 : 0.72 + 0.28 * ((innerMean - 158) / 47);
  const score = (rayContrastSum / RING_RAY_COUNT) * (passRays / RING_RAY_COUNT) * coreBonus;
  return { score, innerMin, innerMean, passRays, diagHits };
}

/**
 * Measures how tightly (u, v) is centered on a printed hollow circular bubble ring.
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
  return measureHollowBubbleRingDetail(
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
  ).score;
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

  const sampleCols = pickIndices(safeCols, 8);
  const sampleRows = pickIndices(safeRows, 10);
  const minSpanU = Math.max(0.014, (safeCols - 1) * ru * 1.35);
  const minSpanV = Math.max(0.018, (safeRows - 1) * rv * 1.35);
  const origSpanU = Math.max(minSpanU, u1 - u0);
  const origSpanV = Math.max(minSpanV, v1 - v0);
  const origMidU = (u0 + u1) * 0.5;
  const origMidV = (v0 + v1) * 0.5;
  const estColStep = safeCols > 1 ? origSpanU / (safeCols - 1) : 0.04;
  const estRowStep = safeRows > 1 ? origSpanV / (safeRows - 1) : 0.025;

  let allowWideShift = false;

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
    if (spanU < origSpanU * 0.72 || spanU > origSpanU * 1.35) return -1;
    if (spanV < origSpanV * 0.74 || spanV > origSpanV * 1.32) return -1;
    if (candU0 < 0.01 || candU1 > 0.99 || candV0 < 0.01 || candV1 > 0.99) return -1;

    // Guard against hopping horizontally by a full column pitch (e.g. onto adjacent 0..9 label strip)
    if (!allowWideShift) {
      const candMidU = (candU0 + candU1) * 0.5;
      const candMidV = (candV0 + candV1) * 0.5;
      if (safeCols >= 2 && Math.abs(candMidU - origMidU) > Math.max(0.018, estColStep * 0.52)) {
        return -1;
      }
      if (safeRows >= 4 && Math.abs(candMidV - origMidV) > Math.max(0.022, estRowStep * 0.65)) {
        return -1;
      }
    }

    const cols = linspace(candU0, candU1, safeCols);
    const rows = linspace(candV0, candV1, safeRows);
    let sum = 0;
    let count = 0;
    let activeCols = 0;
    const rowHitCounts = new Int32Array(sampleRows.length);
    const colHitThreshold = sampleRows.length >= 4 ? Math.max(2, Math.ceil(sampleRows.length * 0.4)) : 1;
    const rowHitThreshold = sampleCols.length >= 2 ? Math.max(2, Math.ceil(sampleCols.length * 0.6)) : 1;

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
      if (colHits >= colHitThreshold) activeCols++;
    }

    let activeRows = 0;
    for (let i = 0; i < rowHitCounts.length; i++) {
      if (rowHitCounts[i] >= rowHitThreshold) activeRows++;
    }

    const avg = count > 0 ? sum / count : 0;
    const colCoverage = activeCols / Math.max(1, sampleCols.length);
    const rowCoverage = activeRows / Math.max(1, sampleRows.length);
    const topOk = rowHitCounts[0] >= rowHitThreshold;
    const botOk = rowHitCounts[rowHitCounts.length - 1] >= rowHitThreshold;
    const edgeBonus = (topOk && botOk ? 1 : topOk || botOk ? 0.28 : 0.12) * (colCoverage >= 0.99 ? 1 : 0.35);
    const coverageWeight = (0.2 + 0.8 * colCoverage) * (0.3 + 0.7 * rowCoverage) * edgeBonus;
    const priorDist =
      Math.abs(candU0 - u0) +
      Math.abs(candU1 - u1) +
      Math.abs(candV0 - v0) +
      Math.abs(candV1 - v1);

    return avg * coverageWeight - priorDist * 18;
  };

  const baseScore = scoreGrid(u0, v0, u1, v1);

  let bestU0 = u0;
  let bestV0 = v0;
  let bestU1 = u1;
  let bestV1 = v1;
  let bestScore = baseScore;

  // Step 0: Always perform a fine local scale+translation search BEFORE allowing any wide shift
  const localLimU = safeCols >= 2 ? Math.min(0.016, estColStep * 0.45) : 0.018;
  const localLimV = safeRows >= 4 ? Math.min(0.016, estRowStep * 0.48) : 0.018;
  const localStepU = Math.max(0.003, localLimU / 4);
  const localStepV = Math.max(0.003, localLimV / 4);
  for (const sU of [0.92, 1.0, 1.08]) {
    const hU = origSpanU * 0.5 * sU;
    for (const sV of [0.94, 1.0, 1.06]) {
      const hV = origSpanV * 0.5 * sV;
      for (let dv = -localLimV; dv <= localLimV + 1e-6; dv += localStepV) {
        for (let du = -localLimU; du <= localLimU + 1e-6; du += localStepU) {
          const s = scoreGrid(origMidU - hU + du, origMidV - hV + dv, origMidU + hU + du, origMidV + hV + dv);
          if (s > bestScore) {
            bestScore = s;
            bestU0 = origMidU - hU + du;
            bestV0 = origMidV - hV + dv;
            bestU1 = origMidU + hU + du;
            bestV1 = origMidV + hV + dv;
          }
        }
      }
    }
  }

  // Only allow wider column/row shift if even fine local search barely hit anything (< 4)
  allowWideShift = bestScore < 4;

  // Step 1A: Coarse translation + gentle span scale search
  const maxStepDu = allowWideShift
    ? safeCols >= 2
      ? Math.min(0.045, estColStep * 0.85)
      : 0.045
    : safeCols >= 2
      ? Math.min(0.022, estColStep * 0.46)
      : 0.032;
  const maxStepDv = allowWideShift
    ? safeRows >= 4
      ? Math.min(0.045, estRowStep * 0.9)
      : 0.045
    : safeRows >= 4
      ? Math.min(0.022, estRowStep * 0.52)
      : 0.032;
  const midU = origMidU;
  const midV = origMidV;

  for (const sU of [0.9, 1.0, 1.1]) {
    const halfSpanU = origSpanU * 0.5 * sU;
    const baseU0s = midU - halfSpanU;
    const baseU1s = midU + halfSpanU;
    for (const sV of [0.93, 1.0, 1.07]) {
      const halfSpanV = origSpanV * 0.5 * sV;
      const baseV0s = midV - halfSpanV;
      const baseV1s = midV + halfSpanV;
      const stepDu = Math.max(0.0035, maxStepDu / 5);
      const stepDv = Math.max(0.0035, maxStepDv / 5);
      for (let dv = -maxStepDv; dv <= maxStepDv + 1e-6; dv += stepDv) {
        for (let du = -maxStepDu; du <= maxStepDu + 1e-6; du += stepDu) {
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

  // Step 1B: Medium translation polish (±0.010 around Step 1A peak)
  const medU0 = bestU0;
  const medV0 = bestV0;
  const medU1 = bestU1;
  const medV1 = bestV1;
  for (let dv = -0.01; dv <= 0.0101; dv += 0.002) {
    for (let du = -0.01; du <= 0.0101; du += 0.002) {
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

  // Step 2: Independent left/right & top/bottom edge refinement (±0.018)
  const step2BaseU0 = bestU0;
  const step2BaseV0 = bestV0;
  const step2BaseU1 = bestU1;
  const step2BaseV1 = bestV1;
  const edgeLimitU = Math.min(0.018, estColStep * 0.45);
  const edgeLimitV = Math.min(0.02, estRowStep * 0.55);

  for (let du0 = -edgeLimitU; du0 <= edgeLimitU + 1e-6; du0 += 0.0025) {
    for (let du1 = -edgeLimitU; du1 <= edgeLimitU + 1e-6; du1 += 0.0025) {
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
  for (let dv0 = -edgeLimitV; dv0 <= edgeLimitV + 1e-6; dv0 += 0.0025) {
    for (let dv1 = -edgeLimitV; dv1 <= edgeLimitV + 1e-6; dv1 += 0.0025) {
      const s = scoreGrid(refinedU0, step2BaseV0 + dv0, refinedU1, step2BaseV1 + dv1);
      if (s > bestScore) {
        bestScore = s;
        bestV0 = step2BaseV0 + dv0;
        bestV1 = step2BaseV1 + dv1;
      }
    }
  }

  // Step 3: Fine sub-pixel edge polish (±0.0032 in 0.0008 increments)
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

  // Step 4: Local bubble radius estimation (0.85x..1.35x)
  let bestRu = ru;
  let bestRv = rv;
  let radiusScore = bestScore;
  for (const rScale of [0.85, 1.0, 1.15, 1.3]) {
    const candRu = Math.max(0.006, Math.min(0.019, ru * rScale));
    const candRv = Math.max(0.0045, Math.min(0.015, rv * rScale));
    const s = scoreGrid(bestU0, bestV0, bestU1, bestV1, candRu, candRv);
    if (s > radiusScore * 1.07) {
      radiusScore = s;
      bestRu = round4(candRu);
      bestRv = round4(candRv);
    }
  }

  const boundsGain = bestScore > baseScore * 1.03 + 0.6 || (baseScore < 10 && bestScore > 14);
  const lockedU0 = boundsGain ? bestU0 : u0;
  const lockedV0 = boundsGain ? bestV0 : v0;
  const lockedU1 = boundsGain ? bestU1 : u1;
  const lockedV1 = boundsGain ? bestV1 : v1;

  // Step 5: Per-column (colCoordsU) and Per-row (rowCoordsV) individual snapping with noise rejection
  const baseCols = linspace(lockedU0, lockedU1, safeCols);
  const baseRows = linspace(lockedV0, lockedV1, safeRows);
  const colStep = safeCols > 1 ? (lockedU1 - lockedU0) / (safeCols - 1) : 0.03;
  const rowStep = safeRows > 1 ? (lockedV1 - lockedV0) / (safeRows - 1) : 0.025;

  const colSearch = Math.min(0.01, colStep * 0.28);
  const rowSearch = Math.min(0.012, rowStep * 0.34);

  let colShiftSum = 0;
  const snappedColsRaw = baseCols.map((cu) => {
    let baseAvg = 0;
    for (const ri of sampleRows) {
      baseAvg += measureHollowBubbleRingResponse(
        gray,
        width,
        height,
        offsetX,
        offsetY,
        innerW,
        innerH,
        cu,
        baseRows[ri],
        bestRu,
        bestRv
      );
    }
    baseAvg /= Math.max(1, sampleRows.length);

    let bestC = cu;
    let bestRowAvg = baseAvg;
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
      const rawAvg = sum / Math.max(1, sampleRows.length);
      const regAvg = rawAvg - Math.abs(du) * 180;
      if (rawAvg >= 8 && regAvg > bestRowAvg + 0.8) {
        bestRowAvg = regAvg;
        bestC = testU;
      }
    }
    colShiftSum += Math.abs(bestC - cu);
    return bestC;
  });

  const snappedCols = snapMonotonicCoords(snappedColsRaw, bestRu * 1.25);

  let rowShiftSum = 0;
  const snappedRowsRaw = baseRows.map((rvPos) => {
    let baseAvg = 0;
    for (let ci = 0; ci < snappedCols.length; ci++) {
      baseAvg += measureHollowBubbleRingResponse(
        gray,
        width,
        height,
        offsetX,
        offsetY,
        innerW,
        innerH,
        snappedCols[ci],
        rvPos,
        bestRu,
        bestRv
      );
    }
    baseAvg /= Math.max(1, snappedCols.length);

    let bestR = rvPos;
    let bestColAvg = baseAvg;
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
      const rawAvg = sum / Math.max(1, snappedCols.length);
      const regAvg = rawAvg - Math.abs(dv) * 160;
      if (rawAvg >= 8 && regAvg > bestColAvg + 0.8) {
        bestColAvg = regAvg;
        bestR = testV;
      }
    }
    rowShiftSum += Math.abs(bestR - rvPos);
    return bestR;
  });

  const snappedRows = snapMonotonicCoords(snappedRowsRaw, bestRv * 1.25);
  const colMaxDev = Math.max(0, ...snappedCols.map((c, idx) => Math.abs(c - baseCols[idx])));
  const rowMaxDev = Math.max(0, ...snappedRows.map((r, idx) => Math.abs(r - baseRows[idx])));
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

interface DetectedHollowCircle {
  u: number;
  v: number;
  ru: number;
  rv: number;
  score: number;
  innerMin: number;
  innerMean: number;
  passRays: number;
  diagHits: number;
}

/**
 * Extracts hollow circular bubbles across the warped sheet using BOTH:
 *  1) A fast multi-scale 16-ray radial hollow-circle detector (works even inside table cells touching borders), and
 *  2) An 8-connected stroke component pass (handles ovals & thin light-gray strokes).
 */
function extractHollowCirclesFromWarpedGray(
  gray: Uint8Array,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number
): DetectedHollowCircle[] {
  const circles: DetectedHollowCircle[] = [];

  // --- Pass 1: Fast multi-scale radial ring detector on ~450px normalized buffer ---
  const targetDsW = Math.min(width, 460);
  const dsScale = targetDsW / width;
  const dw = Math.max(80, Math.round(width * dsScale));
  const dh = Math.max(80, Math.round(height * dsScale));
  const dgray = new Uint8Array(dw * dh);

  if (dw === width && dh === height) {
    dgray.set(gray);
  } else {
    const inv = 1 / dsScale;
    for (let y = 0; y < dh; y++) {
      const sy0 = Math.min(height - 1, Math.floor(y * inv));
      const sy1 = Math.min(height - 1, Math.floor((y + 0.5) * inv));
      const dstRow = y * dw;
      for (let x = 0; x < dw; x++) {
        const sx0 = Math.min(width - 1, Math.floor(x * inv));
        const sx1 = Math.min(width - 1, Math.floor((x + 0.5) * inv));
        dgray[dstRow + x] =
          (gray[sy0 * width + sx0] +
            gray[sy0 * width + sx1] +
            gray[sy1 * width + sx0] +
            gray[sy1 * width + sx1]) >>
          2;
      }
    }
  }

  const dInnerW = innerW * dsScale;
  const baseRadiiNorm = [0.0086, 0.0102, 0.012, 0.014, 0.0165];

  const rTables = baseRadiiNorm
    .map((ruNorm) => {
      const rx = Math.max(3.2, ruNorm * dInnerW);
      const ry = rx; // bubbles are geometrically circular in physical sheet pixels
      const inOff: number[] = [];
      for (let k = 0; k < 9; k++) {
        const f = k === 0 ? 0 : 0.42;
        inOff.push(Math.round(INNER_CORE_SIN[k] * ry * f) * dw + Math.round(INNER_CORE_COS[k] * rx * f));
      }
      const ringOffs: number[][] = [];
      const outOffs: number[] = [];
      for (let ray = 0; ray < RING_RAY_COUNT; ray++) {
        const rayOffs: number[] = [];
        for (const f of [0.86, 1.0, 1.14]) {
          rayOffs.push(
            Math.round(RING_RAY_SIN[ray] * ry * f) * dw + Math.round(RING_RAY_COS[ray] * rx * f)
          );
        }
        ringOffs.push(rayOffs);
        outOffs.push(
          Math.round(RING_RAY_SIN[ray] * ry * 1.32) * dw + Math.round(RING_RAY_COS[ray] * rx * 1.32)
        );
      }
      const card: number[] = [
        Math.round(rx),
        -Math.round(rx),
        Math.round(ry) * dw,
        -Math.round(ry) * dw,
      ];
      return { ruNorm, rx, inOff, ringOffs, outOffs, card };
    })
    .filter((t) => t.rx >= 3.2 && t.rx <= 14);

  const pad = 11;
  if (dw > pad * 2 + 4 && dh > pad * 2 + 4 && rTables.length > 0) {
    const bestResp = new Float32Array(dw * dh);
    const bestRadNorm = new Float32Array(dw * dh);

    for (let y = pad; y < dh - pad; y++) {
      for (let x = pad; x < dw - pad; x++) {
        const idx = y * dw + x;
        if (dgray[idx] < 95) continue;

        let maxScore = 0;
        let winRu = 0;

        for (let ti = 0; ti < rTables.length; ti++) {
          const t = rTables[ti];
          let cardHits = 0;
          if (dgray[idx + t.card[0]] < 230) cardHits++;
          if (dgray[idx + t.card[1]] < 230) cardHits++;
          if (dgray[idx + t.card[2]] < 230) cardHits++;
          if (dgray[idx + t.card[3]] < 230) cardHits++;
          if (cardHits < 1) continue;

          let innerSum = 0;
          let max1 = 0;
          let max2 = 0;
          for (let k = 0; k < 9; k++) {
            const v = dgray[idx + t.inOff[k]];
            innerSum += v;
            if (v > max1) {
              max2 = max1;
              max1 = v;
            } else if (v > max2) {
              max2 = v;
            }
          }
          const innerPaper = max2;
          if (innerPaper < 155 || innerSum / 9 < 135) continue;

          let passRays = 0;
          let diagHits = 0;
          let contrastSum = 0;
          for (let ray = 0; ray < RING_RAY_COUNT; ray++) {
            const ro = t.ringOffs[ray];
            const rMin = Math.min(dgray[idx + ro[0]], dgray[idx + ro[1]], dgray[idx + ro[2]]);
            const outVal = dgray[idx + t.outOffs[ray]];
            const dIn = innerPaper - rMin;
            const dOut = outVal - rMin;
            if (dIn >= 13 && dOut >= 9) {
              passRays++;
              if ((ray & 3) === 2) diagHits++;
              contrastSum += dIn * 0.6 + dOut * 0.4;
            }
          }

          if (passRays >= 11 && diagHits >= 2) {
            const sc = (contrastSum / RING_RAY_COUNT) * (passRays / RING_RAY_COUNT);
            if (sc > maxScore) {
              maxScore = sc;
              winRu = t.ruNorm;
            }
          }
        }

        if (maxScore > 0) {
          bestResp[idx] = maxScore;
          bestRadNorm[idx] = winRu;
        }
      }
    }

    // NMS + full-res sub-pixel verification
    const ratioAspect = innerW / Math.max(1, innerH);
    for (let y = pad; y < dh - pad; y++) {
      for (let x = pad; x < dw - pad; x++) {
        const idx = y * dw + x;
        const sc = bestResp[idx];
        if (sc < 12) continue;

        const ruApprox = bestRadNorm[idx];
        const nmsRad = Math.max(4, Math.round(Math.max(ruApprox, 0.012) * dInnerW * 0.9));
        let isMax = true;
        for (let dy = -nmsRad; dy <= nmsRad && isMax; dy++) {
          for (let dx = -nmsRad; dx <= nmsRad; dx++) {
            if (dx === 0 && dy === 0) continue;
            const ny = y + dy;
            const nx = x + dx;
            if (ny < 0 || nx < 0 || ny >= dh || nx >= dw) continue;
            const nsc = bestResp[ny * dw + nx];
            if (nsc > sc || (nsc === sc && (dy < 0 || (dy === 0 && dx < 0)))) {
              isMax = false;
              break;
            }
          }
        }
        if (!isMax) continue;

        const baseFx = (x + 0.5) / dsScale;
        const baseFy = (y + 0.5) / dsScale;
        const baseU = (baseFx - offsetX) / innerW;
        const baseV = (baseFy - offsetY) / innerH;
        if (baseU < 0.02 || baseU > 0.985 || baseV < 0.02 || baseV > 0.985) continue;

        // Refine center (±1.5px) and radius (0.92x..1.1x) at full warped resolution
        let bestDet: HollowRingDetail = { score: 0, innerMin: 255, innerMean: 255, passRays: 0, diagHits: 0 };
        let bestU = baseU;
        let bestV = baseV;
        let bestRu = ruApprox;
        let bestRv = ruApprox * ratioAspect;

        const shiftU = 1.5 / innerW;
        const shiftV = 1.5 / innerH;
        for (const rMul of [0.92, 1.0, 1.1]) {
          const testRu = ruApprox * rMul;
          const testRv = testRu * ratioAspect;
          for (let oy = -1; oy <= 1; oy++) {
            for (let ox = -1; ox <= 1; ox++) {
              const tu = baseU + ox * shiftU;
              const tv = baseV + oy * shiftV;
              const det = measureHollowBubbleRingDetail(
                gray,
                width,
                height,
                offsetX,
                offsetY,
                innerW,
                innerH,
                tu,
                tv,
                testRu,
                testRv
              );
              if (det.score > bestDet.score) {
                bestDet = det;
                bestU = tu;
                bestV = tv;
                bestRu = testRu;
                bestRv = testRv;
              }
            }
          }
        }

        if (bestDet.score >= 14 && bestDet.innerMean >= 168 && bestDet.diagHits >= 3) {
          circles.push({
            u: bestU,
            v: bestV,
            ru: bestRu,
            rv: bestRv,
            score: bestDet.score,
            innerMin: bestDet.innerMin,
            innerMean: bestDet.innerMean,
            passRays: bestDet.passRays,
            diagHits: bestDet.diagHits,
          });
        }
      }
    }
  }

  // --- Pass 2: 8-connected stroke components (captures synthetic/elliptical bubbles cleanly) ---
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
      if (val >= 220) continue;
      const lm = boxMean(x - halfWin, y - halfWin, x + halfWin, y + halfWin);
      if (val < lm - 11) binary[rowOff + x] = 1;
    }
  }

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const minDia = Math.max(6, Math.round(innerW * 0.012));
  const maxDia = Math.max(16, Math.round(innerW * 0.04));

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

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          const nRow = ny * width;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const ni = nRow + nx;
            if (binary[ni] && !visited[ni]) {
              visited[ni] = 1;
              queue[qt++] = ni;
            }
          }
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
      const det = measureHollowBubbleRingDetail(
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
      if (det.score >= 13 && det.innerMean >= 168 && det.diagHits >= 3) {
        circles.push({
          u,
          v,
          ru,
          rv,
          score: det.score,
          innerMin: det.innerMin,
          innerMean: det.innerMean,
          passRays: det.passRays,
          diagHits: det.diagHits,
        });
      }
    }
  }

  // --- Non-overlapping 2D NMS deduplication across Pass 1 & Pass 2 ---
  circles.sort((a, b) => b.score - a.score);
  const kept: DetectedHollowCircle[] = [];
  for (let i = 0; i < circles.length; i++) {
    const c = circles[i];
    let overlap = false;
    for (let j = 0; j < kept.length; j++) {
      const k = kept[j];
      const tolU = Math.max(0.013, Math.max(c.ru, k.ru) * 1.45);
      const tolV = Math.max(0.01, Math.max(c.rv, k.rv) * 1.45);
      if (Math.abs(c.u - k.u) < tolU && Math.abs(c.v - k.v) < tolV) {
        overlap = true;
        break;
      }
    }
    if (!overlap) kept.push(c);
  }

  return kept;
}

/**
 * Pure-TS Computer Vision layout auto-discovery from a warped blank answer sheet.
 * Uses Row-Tuple -> 2D Rectangular Lattice Grid clustering so isolated text/headers never
 * merge separate vertical bands or tear aligned multi-column blocks apart.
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

  const circles = extractHollowCirclesFromWarpedGray(
    gray,
    width,
    height,
    offsetX,
    offsetY,
    innerW,
    innerH
  );
  if (circles.length < 24) return null;

  const sheetAspect = innerH / Math.max(1, innerW);
  const maxRvClamp = Math.min(0.032, Math.max(0.014, 0.018 / Math.max(0.5, sheetAspect)));
  const maxDenseGapV = Math.min(0.075, Math.max(0.048, 0.046 * (1.45 / Math.max(0.55, sheetAspect))));

  const ruList = circles.map((c) => c.ru).sort((a, b) => a - b);
  const rvList = circles.map((c) => c.rv).sort((a, b) => a - b);
  const medRu = round4(Math.max(0.006, Math.min(0.018, ruList[Math.floor(ruList.length * 0.5)])));
  const medRv = round4(Math.max(0.0045, Math.min(maxRvClamp, rvList[Math.floor(rvList.length * 0.5)])));

  // --- 1. Group circles into horizontal row-bands (fixed-seed tolerance avoids cluster drift) ---
  const rowTolV = Math.max(0.007, medRv * 1.12);
  const sortedByV = [...circles].sort((a, b) => a.v - b.v || a.u - b.u);
  const rowBands: Array<{ v: number; circles: DetectedHollowCircle[] }> = [];
  for (const c of sortedByV) {
    const last = rowBands[rowBands.length - 1];
    if (last && Math.abs(c.v - last.v) <= rowTolV) {
      last.circles.push(c);
      last.v = last.circles.reduce((s, x) => s + x.v, 0) / last.circles.length;
    } else {
      rowBands.push({ v: c.v, circles: [c] });
    }
  }

  // --- 2. Split each row band into regular-pitch horizontal tuples (separates SBD/Mã đề/Blocks!) ---
  interface HorizontalTuple {
    v: number;
    cols: number;
    colCoordsU: number[];
    circles: DetectedHollowCircle[];
  }

  const tuples: HorizontalTuple[] = [];
  const pushCleanTuple = (seq: DetectedHollowCircle[]) => {
    if (seq.length < 2) return;
    // Check if the leftmost circle is an isolated (0)..(9) or question-number label with wider gap or dark inner
    let startIdx = 0;
    if (seq.length >= 3) {
      const gaps: number[] = [];
      for (let i = 1; i < seq.length; i++) gaps.push(seq[i].u - seq[i - 1].u);
      const medGap = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length * 0.5)];
      if (
        gaps[0] > medGap * 1.24 ||
        (seq[0].innerMean < seq[1].innerMean - 28 && gaps[0] > medGap * 1.12)
      ) {
        startIdx = 1;
      }
    }
    const clean = seq.slice(startIdx);
    if (clean.length < 2) return;
    const avgV = clean.reduce((s, x) => s + x.v, 0) / clean.length;
    tuples.push({
      v: avgV,
      cols: clean.length,
      colCoordsU: clean.map((c) => c.u),
      circles: clean,
    });
  };

  for (const band of rowBands) {
    if (band.circles.length < 2) continue;
    const rowSorted = [...band.circles].sort((a, b) => a.u - b.u);
    // Deduplicate vertically overlapping circles inside same row band
    const rowCircles: DetectedHollowCircle[] = [];
    for (const c of rowSorted) {
      const prev = rowCircles[rowCircles.length - 1];
      if (prev && c.u - prev.u < Math.max(0.012, medRu * 1.25)) {
        if (c.score > prev.score) rowCircles[rowCircles.length - 1] = c;
      } else {
        rowCircles.push(c);
      }
    }
    if (rowCircles.length < 2) continue;

    let curSeq: DetectedHollowCircle[] = [rowCircles[0]];
    for (let i = 1; i < rowCircles.length; i++) {
      const c = rowCircles[i];
      const prev = curSeq[curSeq.length - 1];
      const gap = c.u - prev.u;
      let split = gap > 0.082 || gap < 0.013;

      if (!split && curSeq.length >= 2) {
        const gaps: number[] = [];
        for (let g = 1; g < curSeq.length; g++) gaps.push(curSeq[g].u - curSeq[g - 1].u);
        const refGap = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length * 0.5)];
        if (gap > refGap * 1.35 || gap < refGap * 0.65) {
          split = true;
        }
      } else if (!split && curSeq.length === 1 && i + 1 < rowCircles.length) {
        const nextGap = rowCircles[i + 1].u - c.u;
        if (gap > nextGap * 1.28 && nextGap >= 0.013 && nextGap <= 0.082) {
          // curSeq[0] sits too far left to belong to the upcoming uniform block
          curSeq = [c];
          continue;
        }
      }

      if (split) {
        pushCleanTuple(curSeq);
        curSeq = [c];
      } else {
        curSeq.push(c);
      }
    }
    pushCleanTuple(curSeq);
  }

  if (tuples.length < 4) return null;

  // --- 3. Cluster tuples into canonical column signatures (cols + aligned colCoordsU) ---
  interface ColumnSignature {
    cols: number;
    colCoordsU: number[];
    rowMatches: Array<{ v: number; circles: DetectedHollowCircle[] }>;
  }

  const signatures: Array<{
    cols: number;
    sumU: number[];
    count: number;
    rowV: number[];
  }> = [];

  for (const t of tuples) {
    const colSpanTol = Math.max(0.012, medRu * 1.25);
    let matchedSig = signatures.find((sig) => {
      if (sig.cols !== t.cols) return false;
      for (let k = 0; k < sig.cols; k++) {
        if (Math.abs(t.colCoordsU[k] - sig.sumU[k] / sig.count) > colSpanTol) return false;
      }
      return true;
    });

    if (matchedSig) {
      matchedSig.count++;
      for (let k = 0; k < t.cols; k++) matchedSig.sumU[k] += t.colCoordsU[k];
      matchedSig.rowV.push(t.v);
    } else {
      signatures.push({
        cols: t.cols,
        sumU: [...t.colCoordsU],
        count: 1,
        rowV: [t.v],
      });
    }
  }

  // Keep strong column signatures (>= 4 matching full rows) and expand 8/12-col Part I pairs if applicable
  const strongSigs: ColumnSignature[] = [];
  for (const s of signatures) {
    if (s.count < 4) continue;
    const coordsU = s.sumU.map((x) => x / s.count);
    const minRowV = Math.min(...s.rowV);
    // Only split 8+ multi-block signatures into 4-col blocks when NOT an upper 10-row SBD digit grid
    if (s.cols >= 8 && s.cols % 4 === 0 && !(s.rowV.length === 10 && minRowV < 0.35)) {
      for (let k = 0; k < s.cols; k += 4) {
        strongSigs.push({
          cols: 4,
          colCoordsU: coordsU.slice(k, k + 4),
          rowMatches: [],
        });
      }
    } else {
      strongSigs.push({
        cols: s.cols,
        colCoordsU: coordsU,
        rowMatches: [],
      });
    }
  }

  if (strongSigs.length === 0) return null;

  // Assign each row band's matching circles to each column signature (tolerates 1 filled/missed bubble per row!)
  const colAssignTol = Math.max(0.012, medRu * 1.25);
  for (const sig of strongSigs) {
    const minColsPresent =
      sig.cols >= 4 ? Math.max(3, Math.ceil(sig.cols * 0.65)) : sig.cols === 3 ? 2 : sig.cols;
    for (const band of rowBands) {
      const matched: DetectedHollowCircle[] = [];
      for (const targetU of sig.colCoordsU) {
        let bestC: DetectedHollowCircle | null = null;
        let bestDist = colAssignTol;
        for (const c of band.circles) {
          const d = Math.abs(c.u - targetU);
          if (d <= bestDist) {
            bestDist = d;
            bestC = c;
          }
        }
        if (bestC) matched.push(bestC);
      }
      if (matched.length >= minColsPresent) {
        const rowV = matched.reduce((s, x) => s + x.v, 0) / matched.length;
        sig.rowMatches.push({ v: rowV, circles: matched });
      }
    }
  }

  // --- 4. Split each signature vertically into separate band blocks (e.g. Form_40 upper vs lower!) ---
  interface GridBlock2D {
    u0: number;
    u1: number;
    v0: number;
    v1: number;
    cols: number;
    rows: number;
    rowStep: number;
    colStep: number;
    radiusU: number;
    radiusV: number;
    colCoordsU: number[];
    rowCoordsV: number[];
    avgInnerMin: number;
    avgScore: number;
    avgPassRays: number;
    occupancy: number;
  }

  const blocks2D: GridBlock2D[] = [];

  for (const sig of strongSigs) {
    if (sig.rowMatches.length < 4) continue;
    const rowsSorted = [...sig.rowMatches].sort((a, b) => a.v - b.v);
    // Deduplicate accidental near-coincident row bands
    const cleanBandRows: typeof rowsSorted = [];
    for (const r of rowsSorted) {
      const prev = cleanBandRows[cleanBandRows.length - 1];
      if (prev && r.v - prev.v < Math.max(0.011, medRv * 1.2)) {
        if (r.circles.length > prev.circles.length) cleanBandRows[cleanBandRows.length - 1] = r;
      } else {
        cleanBandRows.push(r);
      }
    }
    if (cleanBandRows.length < 4) continue;

    // Strip dark-letter printed header rows like (A)(B)(C)(D) on 4-col answer signatures BEFORE vertical segment
    // splitting so they never act as a bridge gluing an upper SBD/Mã đề grid onto a lower Part I block (e.g. FormHorizontal).
    let rowsForSplit = cleanBandRows;
    if (sig.cols === 4) {
      const bandInnerMins = cleanBandRows.map(
        (r) => r.circles.reduce((s, x) => s + x.innerMin, 0) / Math.max(1, r.circles.length)
      );
      const sortedBandInner = [...bandInnerMins].sort((a, b) => a - b);
      const sigMedInnerMin = sortedBandInner[Math.floor(sortedBandInner.length * 0.5)] ?? 220;
      const filteredBandRows = cleanBandRows.filter((_r, idx) => {
        if (sigMedInnerMin > 195 && bandInnerMins[idx] < 155) {
          return false;
        }
        return true;
      });
      if (filteredBandRows.length >= 4) {
        rowsForSplit = filteredBandRows;
      }
    }

    const denseGaps: number[] = [];
    for (let i = 1; i < rowsForSplit.length; i++) {
      const g = rowsForSplit[i].v - rowsForSplit[i - 1].v;
      if (g >= 0.012 && g <= maxDenseGapV) denseGaps.push(g);
    }
    denseGaps.sort((a, b) => a - b);
    const localStep = denseGaps.length > 0 ? denseGaps[Math.floor(denseGaps.length * 0.35)] : 0.026;
    const splitThresh = Math.max(0.044, localStep * 1.72);

    const verticalSegments: Array<typeof rowsForSplit> = [[rowsForSplit[0]]];
    for (let i = 1; i < rowsForSplit.length; i++) {
      const gap = rowsForSplit[i].v - rowsForSplit[i - 1].v;
      if (gap > splitThresh) {
        verticalSegments.push([rowsForSplit[i]]);
      } else {
        verticalSegments[verticalSegments.length - 1].push(rowsForSplit[i]);
      }
    }

    for (const seg of verticalSegments) {
      if (seg.length < 4) continue;

      // Trim header row / write-in square box rows cleanly
      let trimmed = seg;
      if (trimmed.length >= 5) {
        const rowInnerMin = (row: (typeof seg)[number]) =>
          row.circles.reduce((a, x) => a + x.innerMin, 0) / row.circles.length;
        const rowPass = (row: (typeof seg)[number]) =>
          row.circles.reduce((a, x) => a + x.passRays, 0) / row.circles.length;
        const rowScore = (row: (typeof seg)[number]) =>
          row.circles.reduce((a, x) => a + x.score, 0) / row.circles.length;

        // Case A: Upper non-4-col digit grid with extra top header/write-in box rows (e.g. Form_50 SBD 11..13 -> best 10 rows)
        if (sig.cols !== 4 && trimmed.length >= 11 && trimmed.length <= 13 && trimmed[0].v < 0.25) {
          let bestStart = 0;
          let bestWinScore = -Infinity;
          for (let s = 0; s <= trimmed.length - 10; s++) {
            let ws = 0;
            for (let r = 0; r < 10; r++) {
              const row = trimmed[s + r];
              const pr = rowPass(row);
              const im = rowInnerMin(row);
              const sc = rowScore(row);
              ws += sc + (pr >= 14.2 ? 35 : pr >= 13.5 ? 10 : -45) - (im < 130 ? 60 : 0);
            }
            // Mildly favor bottom-aligned 10 rows since header & write-in box sit ABOVE 0..9 bubbles
            ws += s * 4;
            if (ws > bestWinScore) {
              bestWinScore = ws;
              bestStart = s;
            }
          }
          trimmed = trimmed.slice(bestStart, bestStart + 10);
        } else {
          // Case B: Printed (A)(B)(C)(D) header row (dark glyph innerMin or wider gap)
          const r0Min = rowInnerMin(trimmed[0]);
          const restMin =
            trimmed.slice(1).reduce((s, r) => s + rowInnerMin(r), 0) / (trimmed.length - 1);
          if (r0Min < 160 && restMin > 210) {
            trimmed = trimmed.slice(1);
          } else if (
            trimmed.length === 11 ||
            trimmed.length === 16 ||
            trimmed.length === 21 ||
            trimmed.length === 26
          ) {
            const rGaps: number[] = [];
            for (let i = 1; i < trimmed.length; i++) rGaps.push(trimmed[i].v - trimmed[i - 1].v);
            const medGap = [...rGaps].sort((a, b) => a - b)[Math.floor(rGaps.length * 0.5)];
            const r0Pass = rowPass(trimmed[0]);
            const restPass =
              trimmed.slice(1).reduce((s, r) => s + rowPass(r), 0) / (trimmed.length - 1);
            if (rGaps[0] > medGap * 1.14 || r0Pass < restPass - 1.2) {
              trimmed = trimmed.slice(1);
            }
          }
        }
      }

      if (trimmed.length < 4) continue;

      const allPts = trimmed.flatMap((r) => r.circles);

      // Verify per-column occupancy inside THIS segment (drops phantom columns or sparse question-label cols)
      const colBuckets = sig.colCoordsU.map((targetU) =>
        allPts.filter((p) => Math.abs(p.u - targetU) <= colAssignTol)
      );
      const minOcc = Math.max(2, Math.ceil(trimmed.length * 0.55));
      let activeColIndices = colBuckets
        .map((pts, idx) => ({ idx, count: pts.length }))
        .filter((x) => x.count >= minOcc)
        .map((x) => x.idx);

      // Trim leading OR trailing column if it is a sparser/darker label strip or vertical text column
      // (e.g., (0)..(9) labels on left, or vertical "TÔ KÍN SỐ BÁO DANH VÀ MÃ ĐỀ" text next to Mã đề on Form_40)
      if (activeColIndices.length >= 3) {
        const c0Pts = colBuckets[activeColIndices[0]];
        const c1Pts = colBuckets[activeColIndices[1]];
        const c0Min = c0Pts.reduce((s, p) => s + p.innerMin, 0) / Math.max(1, c0Pts.length);
        const c1Min = c1Pts.reduce((s, p) => s + p.innerMin, 0) / Math.max(1, c1Pts.length);
        if (c0Pts.length < c1Pts.length * 0.72 || (c0Min < 145 && c1Min > 210)) {
          activeColIndices = activeColIndices.slice(1);
        }
      }
      if (activeColIndices.length >= 4) {
        const lastIdx = activeColIndices.length - 1;
        const cLastPts = colBuckets[activeColIndices[lastIdx]];
        const peerPts = activeColIndices.slice(0, lastIdx).map((ci) => colBuckets[ci]);
        const peerAvgCount =
          peerPts.reduce((s, arr) => s + arr.length, 0) / Math.max(1, peerPts.length);
        const peerAvgInnerMin =
          peerPts.reduce(
            (s, arr) => s + arr.reduce((a, p) => a + p.innerMin, 0) / Math.max(1, arr.length),
            0
          ) / Math.max(1, peerPts.length);
        const peerAvgInnerMean =
          peerPts.reduce(
            (s, arr) => s + arr.reduce((a, p) => a + p.innerMean, 0) / Math.max(1, arr.length),
            0
          ) / Math.max(1, peerPts.length);
        const peerAvgPass =
          peerPts.reduce(
            (s, arr) => s + arr.reduce((a, p) => a + p.passRays, 0) / Math.max(1, arr.length),
            0
          ) / Math.max(1, peerPts.length);
        const cLastMin =
          cLastPts.reduce((s, p) => s + p.innerMin, 0) / Math.max(1, cLastPts.length);
        const cLastMean =
          cLastPts.reduce((s, p) => s + p.innerMean, 0) / Math.max(1, cLastPts.length);
        const cLastPass =
          cLastPts.reduce((s, p) => s + p.passRays, 0) / Math.max(1, cLastPts.length);
        const meanColsU = activeColIndices.map(
          (ci) => colBuckets[ci].reduce((s, p) => s + p.u, 0) / Math.max(1, colBuckets[ci].length)
        );
        const peerGaps: number[] = [];
        for (let gi = 1; gi < lastIdx; gi++) {
          peerGaps.push(meanColsU[gi] - meanColsU[gi - 1]);
        }
        const medPeerGap =
          peerGaps.length > 0
            ? [...peerGaps].sort((a, b) => a - b)[Math.floor(peerGaps.length * 0.5)]
            : 0.04;
        const lastGap = meanColsU[lastIdx] - meanColsU[lastIdx - 1];
        const isTrailingTextPhantom =
          cLastPts.length < peerAvgCount * 0.72 ||
          cLastMin < peerAvgInnerMin - 45 ||
          cLastMean < peerAvgInnerMean - 20 ||
          cLastPass < peerAvgPass - 1.8 ||
          (lastGap > medPeerGap * 1.1 && cLastPass < peerAvgPass - 0.6);
        if (isTrailingTextPhantom) {
          activeColIndices = activeColIndices.slice(0, lastIdx);
        }
      }

      if (activeColIndices.length < 2) continue;

      const activePts = activeColIndices.flatMap((ci) => colBuckets[ci]);
      const localRuSorted = activePts.map((p) => p.ru).sort((a, b) => a - b);
      const localRvSorted = activePts.map((p) => p.rv).sort((a, b) => a - b);
      const bRu = round4(
        Math.max(0.006, Math.min(0.018, localRuSorted[Math.floor(localRuSorted.length * 0.5)]))
      );
      const bRv = round4(
        Math.max(0.0045, Math.min(maxRvClamp, localRvSorted[Math.floor(localRvSorted.length * 0.5)]))
      );

      const colCoordsU = activeColIndices.map((ci) => {
        const pts = colBuckets[ci];
        return round4(pts.reduce((s, p) => s + p.u, 0) / pts.length);
      });
      const rowCoordsV = trimmed.map((r) => round4(r.v));
      const u0 = colCoordsU[0];
      const u1 = colCoordsU[colCoordsU.length - 1];
      const v0 = rowCoordsV[0];
      const v1 = rowCoordsV[rowCoordsV.length - 1];
      const avgInnerMin =
        activePts.reduce((s, x) => s + x.innerMin, 0) / Math.max(1, activePts.length);
      const avgScore = activePts.reduce((s, x) => s + x.score, 0) / Math.max(1, activePts.length);
      const avgPassRays =
        activePts.reduce((s, x) => s + x.passRays, 0) / Math.max(1, activePts.length);
      const occupancy = activePts.length / (colCoordsU.length * rowCoordsV.length);

      if (occupancy < 0.72) continue;

      blocks2D.push({
        u0,
        u1,
        v0,
        v1,
        cols: colCoordsU.length,
        rows: rowCoordsV.length,
        rowStep: (v1 - v0) / Math.max(1, rowCoordsV.length - 1),
        colStep: (u1 - u0) / Math.max(1, colCoordsU.length - 1),
        radiusU: bRu,
        radiusV: bRv,
        colCoordsU,
        rowCoordsV,
        avgInnerMin,
        avgScore,
        avgPassRays,
        occupancy,
      });
    }
  }

  if (blocks2D.length === 0) return null;

  // --- 5. Non-overlapping 2D Block NMS (eliminates column-subset ghosts like 3x25 inside 4x25 or 4x10 inside 6x10 SBD!) ---
  const rankBlock = (b: GridBlock2D): number => {
    const isUniformCols = (() => {
      if (b.colCoordsU.length < 3) return true;
      const gaps: number[] = [];
      for (let i = 1; i < b.colCoordsU.length; i++) {
        gaps.push(b.colCoordsU[i] - b.colCoordsU[i - 1]);
      }
      const minG = Math.min(...gaps);
      const maxG = Math.max(...gaps);
      return minG > 0.01 && maxG / minG <= 1.26;
    })();
    const typeBonus =
      b.rows === 10 && b.cols >= 5 && b.v0 < 0.48 && isUniformCols && b.occupancy >= 0.8
        ? 480
        : b.cols === 4 && b.rows >= 5
          ? 400
          : b.rows === 10 && b.cols >= 2 && b.cols <= 3 && b.v0 < 0.48
            ? 320
            : 100;
    return typeBonus + b.cols * b.rows * b.occupancy + b.avgPassRays * 4;
  };

  const rankedBlocks = [...blocks2D].sort((a, b) => rankBlock(b) - rankBlock(a));
  const cleanBlocks2D: GridBlock2D[] = [];
  for (const cand of rankedBlocks) {
    const overlapsExisting = cleanBlocks2D.some((kept) => {
      const ovU = Math.min(cand.u1, kept.u1) - Math.max(cand.u0, kept.u0);
      const ovV = Math.min(cand.v1, kept.v1) - Math.max(cand.v0, kept.v0);
      if (ovU < -0.005 || ovV < 0.025) return false;
      // Same horizontal columns & vertical span overlap
      let sharedCols = 0;
      for (const cu of cand.colCoordsU) {
        if (kept.colCoordsU.some((ku) => Math.abs(cu - ku) <= Math.max(0.014, cand.radiusU * 1.3))) {
          sharedCols++;
        }
      }
      return sharedCols >= 2;
    });
    if (!overlapsExisting) {
      cleanBlocks2D.push(cand);
    }
  }

  // --- 6. Classify clean 2D blocks into SBD, Mã đề, and Part I blocks ---
  const fourColBlocks = cleanBlocks2D.filter((b) => b.cols === 4 && b.rows >= 5);
  const nonFourUpperDigitBlocks = cleanBlocks2D.filter(
    (b) => b.cols !== 4 && (b.rows === 10 || b.rows === 9) && b.v0 < 0.48
  );

  let sbdBlock: GridBlock2D | undefined;
  let examCodeBlock: GridBlock2D | undefined;

  // Identify SBD (>=5 cols, ~10 rows, upper half)
  const sbdCandidates = nonFourUpperDigitBlocks.filter((b) => b.cols >= 5);
  if (sbdCandidates.length > 0) {
    sbdCandidates.sort((a, b) => (b.rows === 10 ? 1 : 0) - (a.rows === 10 ? 1 : 0) || b.cols - a.cols || a.u0 - b.u0);
    sbdBlock = sbdCandidates[0];
  }

  // Identify Mã đề (2..3 cols, ~10 rows, upper half)
  const codeCandidates23 = nonFourUpperDigitBlocks.filter(
    (b) => b !== sbdBlock && b.cols >= 2 && b.cols <= 3
  );
  if (codeCandidates23.length > 0) {
    codeCandidates23.sort((a, b) => (b.rows === 10 ? 1 : 0) - (a.rows === 10 ? 1 : 0) || b.u1 - a.u1);
    examCodeBlock = codeCandidates23[0];
  }

  // Symmetric 9-to-10 row recovery for SBD & ExamCode (e.g. Form_60 SBD row 0 touching top border!)
  const probeDigitRowRingEnergy = (blk: GridBlock2D, candV: number): number => {
    if (candV < 0.02 || candV > 0.98) return -1;
    let sum = 0;
    for (const cu of blk.colCoordsU) {
      sum += measureHollowBubbleRingDetail(
        gray,
        width,
        height,
        offsetX,
        offsetY,
        innerW,
        innerH,
        cu,
        candV,
        blk.radiusU,
        blk.radiusV
      ).score;
    }
    return sum / Math.max(1, blk.colCoordsU.length);
  };

  const recoverNineToTenRows = (
    target: GridBlock2D,
    peer?: GridBlock2D
  ): GridBlock2D => {
    if (target.rows !== 9) return target;
    if (peer && peer.rows === 10) {
      const sameBottom = Math.abs(target.v1 - peer.v1) <= 0.025;
      const sameTop = Math.abs(target.v0 - peer.v0) <= 0.025;
      if (
        (sameTop && sameBottom) ||
        (sameBottom && Math.abs(target.v0 - peer.rowCoordsV[1]) <= 0.02) ||
        (sameTop && Math.abs(target.v1 - peer.rowCoordsV[8]) <= 0.02)
      ) {
        return {
          ...target,
          rows: 10,
          v0: peer.v0,
          v1: peer.v1,
          rowStep: peer.rowStep,
          rowCoordsV: [...peer.rowCoordsV],
        };
      }
    }
    const step = target.rowStep;
    const topCand = round4(target.v0 - step);
    const botCand = round4(target.v1 + step);
    const topScore = probeDigitRowRingEnergy(target, topCand);
    const botScore = probeDigitRowRingEnergy(target, botCand);
    if (topScore > botScore) {
      const nextRows = [topCand, ...target.rowCoordsV];
      return {
        ...target,
        rows: 10,
        v0: topCand,
        rowCoordsV: nextRows,
      };
    }
    const nextRows = [...target.rowCoordsV, botCand];
    return {
      ...target,
      rows: 10,
      v1: botCand,
      rowCoordsV: nextRows,
    };
  };

  if (sbdBlock && sbdBlock.rows === 9) {
    const peer10 =
      examCodeBlock && examCodeBlock.rows === 10
        ? examCodeBlock
        : fourColBlocks.find((b) => b.rows === 10 && Math.abs(b.v1 - sbdBlock!.v1) <= 0.025);
    sbdBlock = recoverNineToTenRows(sbdBlock, peer10);
  }
  if (examCodeBlock && examCodeBlock.rows === 9) {
    const peer10 =
      sbdBlock && sbdBlock.rows === 10
        ? sbdBlock
        : fourColBlocks.find((b) => b.rows === 10 && Math.abs(b.v1 - examCodeBlock!.v1) <= 0.025);
    examCodeBlock = recoverNineToTenRows(examCodeBlock, peer10);
  }

  // Regularize uniform 10-row SBD / ExamCode grids via linear least-squares so tight cell borders
  // never pull individual rows 3-4px off-center onto horizontal grid lines (e.g. Form50 / Form120 / Horizontal)
  const regularizeUniformTenRows = (blk: GridBlock2D | undefined): GridBlock2D | undefined => {
    if (!blk || blk.rowCoordsV.length !== 10) return blk;
    const n = 10;
    const meanX = 4.5;
    let meanY = 0;
    for (let i = 0; i < n; i++) meanY += blk.rowCoordsV[i];
    meanY /= n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      const dx = i - meanX;
      num += dx * (blk.rowCoordsV[i] - meanY);
      den += dx * dx;
    }
    const slope = num / Math.max(1e-6, den);
    const intercept = meanY - slope * meanX;
    let maxRes = 0;
    for (let i = 0; i < n; i++) {
      maxRes = Math.max(maxRes, Math.abs(blk.rowCoordsV[i] - (intercept + slope * i)));
    }
    if (slope <= 0.01 || maxRes > slope * 0.4) return blk;
    const nextRows = blk.rowCoordsV.map((v, i) => {
      const fit = intercept + slope * i;
      return round4(fit * 0.8 + v * 0.2);
    });
    return {
      ...blk,
      v0: nextRows[0],
      v1: nextRows[9],
      rowStep: slope,
      rowCoordsV: nextRows,
    };
  };

  sbdBlock = regularizeUniformTenRows(sbdBlock);
  examCodeBlock = regularizeUniformTenRows(examCodeBlock);

  // Handle 4-col 10-row upper block ambiguity (e.g. CV 1239 4-col Exam Code vs Form_40 4-col Q1-10!)
  const p1BlocksChosen: GridBlock2D[] = [];
  for (const b of fourColBlocks) {
    const isUpperRightTenRows = b.rows === 10 && b.v0 < 0.35 && b.u0 > 0.72;
    const hasPeerP1BelowSameU = fourColBlocks.some(
      (other) =>
        other !== b &&
        other.v0 > b.v1 - 0.02 &&
        Math.abs(other.u0 - b.u0) < 0.03 &&
        Math.abs(other.u1 - b.u1) < 0.03
    );
    const hasLowerP1Only =
      fourColBlocks.filter((other) => other !== b && other.v0 >= b.v1 - 0.01).length >= 2 &&
      !hasPeerP1BelowSameU;

    if (!examCodeBlock && sbdBlock && isUpperRightTenRows && hasLowerP1Only && Math.abs(b.v0 - sbdBlock.v0) < 0.04) {
      examCodeBlock = b;
    } else {
      p1BlocksChosen.push(b);
    }
  }

  // Fallback if SBD has 4 columns and isn't Part I
  if (!sbdBlock && nonFourUpperDigitBlocks.length > 0) {
    const leftDigit = nonFourUpperDigitBlocks.find((b) => b !== examCodeBlock && b.cols >= 3);
    if (leftDigit) sbdBlock = leftDigit;
  }

  if (p1BlocksChosen.length === 0) return null;

  // Group Part I blocks by horizontal row-bands (top band left-to-right, then bottom band left-to-right)
  const p1Bands: Array<{ avgV0: number; blocks: GridBlock2D[] }> = [];
  const sortedP1 = [...p1BlocksChosen].sort((a, b) => a.v0 - b.v0 || a.u0 - b.u0);
  for (const blk of sortedP1) {
    const matchBand = p1Bands.find(
      (band) =>
        Math.max(band.blocks[0].v0, blk.v0) <=
        Math.min(band.blocks[0].v1, blk.v1) - 0.025
    );
    if (matchBand) {
      matchBand.blocks.push(blk);
      matchBand.avgV0 =
        matchBand.blocks.reduce((s, x) => s + x.v0, 0) / matchBand.blocks.length;
    } else {
      p1Bands.push({ avgV0: blk.v0, blocks: [blk] });
    }
  }
  p1Bands.sort((a, b) => a.avgV0 - b.avgV0);

  // If a Part I band has mixed 25-row and 26-row blocks where row 0 of the 26-row block is an (A)(B)(C)(D) header, trim it!
  for (const band of p1Bands) {
    if (band.blocks.length >= 2) {
      const minRows = Math.min(...band.blocks.map((x) => x.rows));
      const peerMatch = band.blocks.find((x) => x.rows === minRows);
      if (peerMatch) {
        band.blocks = band.blocks.map((blk) => {
          if (
            blk.rows === minRows + 1 &&
            blk.rowCoordsV.length >= 2 &&
            Math.abs(blk.rowCoordsV[1] - peerMatch.v0) <= 0.012 &&
            Math.abs(blk.v1 - peerMatch.v1) <= 0.012
          ) {
            const nextRows = blk.rowCoordsV.slice(1);
            return {
              ...blk,
              rows: minRows,
              v0: nextRows[0],
              rowCoordsV: nextRows,
            };
          }
          return blk;
        });
      }
    }
  }

  const orderedP1 = p1Bands.flatMap((band) =>
    [...band.blocks].sort((a, b) => a.u0 - b.u0)
  );

  let nextQ = 1;
  const part1Blocks = orderedP1.map((b) => {
    const blk = {
      u0: b.u0,
      u1: b.u1,
      v0: b.v0,
      v1: b.v1,
      startQuestion: nextQ,
      questionCount: b.rows,
      optionsCount: 4,
      radiusU: b.radiusU,
      radiusV: b.radiusV,
      colCoordsU: b.colCoordsU,
      rowCoordsV: b.rowCoordsV,
    };
    nextQ += b.rows;
    return blk;
  });

  const sbdRegion = sbdBlock
    ? {
        u0: sbdBlock.u0,
        u1: sbdBlock.u1,
        v0: sbdBlock.v0,
        v1: sbdBlock.v1,
        columns: sbdBlock.cols,
        rows: 10,
        radiusU: sbdBlock.radiusU,
        radiusV: sbdBlock.radiusV,
        colCoordsU: sbdBlock.colCoordsU,
        rowCoordsV: sbdBlock.rowCoordsV,
      }
    : undefined;

  const examCodeRegion = examCodeBlock
    ? {
        u0: examCodeBlock.u0,
        u1: examCodeBlock.u1,
        v0: examCodeBlock.v0,
        v1: examCodeBlock.v1,
        columns: examCodeBlock.cols,
        rows: 10,
        radiusU: examCodeBlock.radiusU,
        radiusV: examCodeBlock.radiusV,
        colCoordsU: examCodeBlock.colCoordsU,
        rowCoordsV: examCodeBlock.rowCoordsV,
      }
    : undefined;

  return {
    sbdRegion,
    examCodeRegion,
    part1Blocks,
    part2Blocks: [],
    part3Blocks: [],
    nameStripRegion: { u0: 0.22, u1: 0.68, v0: 0.12, v1: 0.24 },
  };
}

function boxesOverlapFrac(
  a: { u0: number; v0: number; u1: number; v1: number },
  b: { u0: number; v0: number; u1: number; v1: number }
): number {
  const iu = Math.max(0, Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0));
  const iv = Math.max(0, Math.min(a.v1, b.v1) - Math.max(a.v0, b.v0));
  const inter = iu * iv;
  const minArea = Math.max(1e-6, Math.min((a.u1 - a.u0) * (a.v1 - a.v0), (b.u1 - b.u0) * (b.v1 - b.v0)));
  return inter / minArea;
}

/**
 * Reconciles Gemini Vision semantic layout (`aiGeom`) with deterministic Computer Vision
 * hollow-circle grid discovery (`cvGeom`).
 *
 * AI provides Part II / Part III blocks and fallback regions when bubbles are obscured, while CV
 * prevents classic AI errors: merging multi-band Part I columns (e.g. Form_40 Q1-10 vs Q11-40),
 * including printed `(0)..(9)` label strips, `[ ]` write-in digit boxes, or `(A)(B)(C)(D)` headers.
 */
export function reconcileAiAndCvTemplateGeometry(
  aiGeom: TemplateGeometry,
  cvGeom: TemplateGeometry | null
): TemplateGeometry {
  if (!cvGeom || cvGeom.part1Blocks.length === 0) {
    return aiGeom;
  }

  // 1. SBD region: prefer CV when it resolved a full 10-row grid with >= 4 cols
  // (avoids AI including top [ ] write-in box row or left (0)..(9) label column)
  let nextSbd = aiGeom.sbdRegion;
  if (cvGeom.sbdRegion && cvGeom.sbdRegion.rows === 10 && cvGeom.sbdRegion.columns >= 4) {
    if (
      !aiGeom.sbdRegion ||
      boxesOverlapFrac(aiGeom.sbdRegion, cvGeom.sbdRegion) >= 0.35 ||
      (cvGeom.sbdRegion.columns >= 5 && aiGeom.sbdRegion.v0 < 0.45)
    ) {
      nextSbd = cvGeom.sbdRegion;
    }
  }

  // 2. Exam code region: prefer CV when it resolved a 10-row 2..4-col grid
  let nextExamCode = aiGeom.examCodeRegion;
  if (
    cvGeom.examCodeRegion &&
    cvGeom.examCodeRegion.rows === 10 &&
    cvGeom.examCodeRegion.columns >= 2 &&
    cvGeom.examCodeRegion.columns <= 4
  ) {
    if (
      !aiGeom.examCodeRegion ||
      boxesOverlapFrac(aiGeom.examCodeRegion, cvGeom.examCodeRegion) >= 0.35 ||
      aiGeom.examCodeRegion.v0 < 0.45
    ) {
      nextExamCode = cvGeom.examCodeRegion;
    }
  }

  // 3. Part I blocks: reconcile block splitting & header exclusion
  const aiTotalQ = aiGeom.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
  const cvTotalQ = cvGeom.part1Blocks.reduce((s, b) => s + b.questionCount, 0);

  let nextPart1: TemplatePart1Block[];
  if (
    aiGeom.part1Blocks.length === 0 ||
    (cvGeom.part1Blocks.length >= aiGeom.part1Blocks.length &&
      cvTotalQ >= Math.max(8, Math.round(aiTotalQ * 0.72))) ||
    (cvTotalQ >= 20 && Math.abs(cvTotalQ - aiTotalQ) <= cvGeom.part1Blocks.length)
  ) {
    // CV resolved equal/more blocks (e.g. split multi-band Form_40) and matched expected scale
    // while excluding (A)(B)(C)(D) header rows
    nextPart1 = cvGeom.part1Blocks;
  } else {
    // Hybrid per-block snap: keep AI block topology if CV missed an entire distant block,
    // but upgrade any AI block that matches a CV block with exact hollow-circle bounds
    nextPart1 = aiGeom.part1Blocks.map((aiBlk) => {
      const matchedCv = cvGeom.part1Blocks.find((cvBlk) => {
        const horizOverlap =
          Math.min(aiBlk.u1, cvBlk.u1) - Math.max(aiBlk.u0, cvBlk.u0) >=
          Math.min(aiBlk.u1 - aiBlk.u0, cvBlk.u1 - cvBlk.u0) * 0.55;
        const vertOverlap =
          Math.min(aiBlk.v1, cvBlk.v1) - Math.max(aiBlk.v0, cvBlk.v0) >=
          Math.min(aiBlk.v1 - aiBlk.v0, cvBlk.v1 - cvBlk.v0) * 0.65;
        return (
          horizOverlap &&
          vertOverlap &&
          Math.abs(cvBlk.questionCount - aiBlk.questionCount) <= 2
        );
      });
      if (!matchedCv) return aiBlk;
      return {
        ...aiBlk,
        u0: matchedCv.u0,
        u1: matchedCv.u1,
        v0: matchedCv.v0,
        v1: matchedCv.v1,
        questionCount: matchedCv.questionCount,
        optionsCount: matchedCv.optionsCount,
        radiusU: matchedCv.radiusU,
        radiusV: matchedCv.radiusV,
        colCoordsU: matchedCv.colCoordsU,
        rowCoordsV: matchedCv.rowCoordsV,
      };
    });
  }

  // Ensure Part I question numbering stays strictly contiguous from 1
  let runningQ = 1;
  nextPart1 = nextPart1.map((blk) => {
    const out = { ...blk, startQuestion: runningQ };
    runningQ += blk.questionCount;
    return out;
  });

  // Keep Part II / Part III from AI only if they don't collide heavily with confirmed Part I blocks
  const nextPart2 = (aiGeom.part2Blocks ?? []).filter(
    (p2) => !nextPart1.some((p1) => boxesOverlapFrac(p2, p1) >= 0.45)
  );
  const nextPart3 = (aiGeom.part3Blocks ?? []).filter(
    (p3) => !nextPart1.some((p1) => boxesOverlapFrac(p3, p1) >= 0.45)
  );

  return {
    sbdRegion: nextSbd,
    examCodeRegion: nextExamCode,
    part1Blocks: nextPart1,
    part2Blocks: nextPart2,
    part3Blocks: nextPart3,
    nameStripRegion: aiGeom.nameStripRegion ?? cvGeom.nameStripRegion,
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

function computeDigitColumnScores(
  rawMetrics: CustomBubbleMetrics[]
): number[] {
  const rawScores = rawMetrics.map((m) => m.fillScore);
  const sorted = [...rawScores].sort((a, b) => a - b);
  const baseline = sorted[Math.floor(sorted.length * 0.4)] ?? 0;

  // Compute illumination-aware interior paper white across the 10-row column so
  // densely boxed digit grids (where black grid lines darken outerMean) still read faint marks accurately.
  const n = rawMetrics.length;
  const half = Math.max(1, Math.floor(n / 2));
  const topMeans = rawMetrics
    .slice(0, half)
    .map((m) => m.innerMean)
    .sort((a, b) => a - b);
  const botMeans = rawMetrics
    .slice(n - half)
    .map((m) => m.innerMean)
    .sort((a, b) => a - b);
  // 60th percentile inside each half avoids the single filled bubble dragging down paper white
  const topWhite = topMeans[Math.min(topMeans.length - 1, Math.floor(topMeans.length * 0.6))] ?? 255;
  const botWhite = botMeans[Math.min(botMeans.length - 1, Math.floor(botMeans.length * 0.6))] ?? 255;

  return rawMetrics.map((m, idx) => {
    const outerAdj = Math.max(0, m.fillScore - baseline * 0.85);
    const t = n > 1 ? idx / (n - 1) : 0.5;
    const expectedWhite = topWhite + (botWhite - topWhite) * t;
    const colAdj = Math.max(0, Math.min(1, (expectedWhite - m.innerMean) / Math.max(45, expectedWhite)));
    return Math.max(outerAdj, colAdj);
  });
}

function pickDigitFromScores(
  scores: number[],
  effectiveSens: number,
  baseSensitivity: number
): { index: number | null; multi: boolean; confidence: number } {
  const digitSens = Math.min(effectiveSens, baseSensitivity);
  const direct = pickFromScores(scores, digitSens);
  if (direct.index !== null || scores.length < 10) {
    return direct;
  }
  // Faint-mark recovery for 10-row digit columns (SBD / Mã đề) when 1 penciled bubble clearly
  // stands out above 9 empty bubbles in the same column.
  const ranked = scores.map((s, idx) => ({ s, idx })).sort((a, b) => b.s - a.s);
  const best = ranked[0];
  const second = ranked[1] ?? { s: 0, idx: -1 };
  const faintFloor = Math.max(0.085, Math.min(0.095, baseSensitivity * 0.4));
  if (
    best.s >= faintFloor &&
    second.s <= 0.055 &&
    best.s - second.s >= 0.055 &&
    best.s >= second.s * 2.4
  ) {
    return {
      index: best.idx,
      multi: false,
      confidence: Math.min(0.85, Math.max(0.45, (best.s - second.s) / Math.max(0.14, best.s))),
    };
  }
  return direct;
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
  sensitivity = 0.24,
  autoCalibrate = false
): { detected: DetectedSheetData; alignmentSignal: number } {
  const geom = template.geometry;
  const warnings: string[] = [];
  const confidences: number[] = [];
  let ringSignalSum = 0;
  let ringSignalCount = 0;

  const sampleMetric = (u: number, v: number, ru: number, rv: number) => {
    const res = sampleCustomBubble(gray, width, height, offsetX, offsetY, innerW, innerH, u, v, ru, rv);
    ringSignalSum += Math.max(res.ringContrast, res.fillScore);
    ringSignalCount++;
    return res;
  };
  const sample = (u: number, v: number, ru: number, rv: number) => sampleMetric(u, v, ru, rv).fillScore;

  // Pass 1: Sample all regions so optional auto-threshold calibration inspects the full sheet distribution
  const sbdGroups: number[][] = [];
  if (geom.sbdRegion) {
    const r = geom.sbdRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    for (let c = 0; c < cols.length; c++) {
      const rawMetrics = rows.map((rv) => sampleMetric(cols[c], rv, r.radiusU, r.radiusV));
      sbdGroups.push(computeDigitColumnScores(rawMetrics));
    }
  }

  const examCodeGroups: number[][] = [];
  if (geom.examCodeRegion) {
    const r = geom.examCodeRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    for (let c = 0; c < cols.length; c++) {
      const rawMetrics = rows.map((rv) => sampleMetric(cols[c], rv, r.radiusU, r.radiusV));
      examCodeGroups.push(computeDigitColumnScores(rawMetrics));
    }
  }

  const p1Entries: Array<{ qNum: number; scores: number[] }> = [];
  for (const blk of geom.part1Blocks) {
    const cols = getGridColsU(blk.u0, blk.u1, Math.max(2, Math.min(4, blk.optionsCount)), blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, blk.questionCount, blk.rowCoordsV);
    for (let qi = 0; qi < rows.length; qi++) {
      const qNum = blk.startQuestion + qi;
      if (qNum > config.part1Count) continue;
      p1Entries.push({
        qNum,
        scores: cols.map((cu) => sample(cu, rows[qi], blk.radiusU, blk.radiusV)),
      });
    }
  }

  const p2Entries: Array<{ qNum: number; subs: number[][] }> = [];
  for (const blk of geom.part2Blocks ?? []) {
    const cols = getGridColsU(blk.u0, blk.u1, blk.questionCount * 2, blk.colCoordsU);
    const subCount = Math.min(4, Math.max(1, blk.subItems));
    const rows = getGridRowsV(blk.v0, blk.v1, subCount, blk.rowCoordsV);
    for (let qi = 0; qi < blk.questionCount; qi++) {
      const qNum = blk.startQuestion + qi;
      if (qNum > config.part2Count) continue;
      const subs: number[][] = [];
      for (let si = 0; si < rows.length; si++) {
        subs.push([
          sample(cols[qi * 2], rows[si], blk.radiusU, blk.radiusV),
          sample(cols[qi * 2 + 1], rows[si], blk.radiusU, blk.radiusV),
        ]);
      }
      p2Entries.push({ qNum, subs });
    }
  }

  const p3Entries: Array<{ qNum: number; cols: Array<{ allowed: number[]; scores: number[] }> }> = [];
  for (const blk of geom.part3Blocks ?? []) {
    const cols = getGridColsU(blk.u0, blk.u1, blk.questionCount * blk.columnsPerQuestion, blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, 12, blk.rowCoordsV);
    for (let qi = 0; qi < blk.questionCount; qi++) {
      const qNum = blk.startQuestion + qi;
      if (qNum > config.part3Count) continue;
      const qCols: Array<{ allowed: number[]; scores: number[] }> = [];
      for (let ci = 0; ci < blk.columnsPerQuestion; ci++) {
        const allowed = getPart3AllowedRowIndices(ci);
        const scores = allowed.map((ri) =>
          sample(cols[qi * blk.columnsPerQuestion + ci], rows[ri], blk.radiusU, blk.radiusV)
        );
        qCols.push({ allowed, scores });
      }
      p3Entries.push({ qNum, cols: qCols });
    }
  }

  const calibration = autoCalibrate
    ? calibrateSheetSensitivity(
        [
          ...sbdGroups,
          ...examCodeGroups,
          ...p1Entries.map((e) => e.scores),
          ...p2Entries.flatMap((e) => e.subs),
          ...p3Entries.flatMap((e) => e.cols.map((c) => c.scores)),
        ],
        sensitivity
      )
    : null;
  const effectiveSens = calibration ? calibration.effectiveSensitivity : sensitivity;

  // 1. SBD
  const sbdDigits: (string | null)[] = [];
  for (const adjusted of sbdGroups) {
    const picked = pickDigitFromScores(adjusted, effectiveSens, sensitivity);
    confidences.push(picked.confidence);
    if (picked.multi || picked.index === null) {
      sbdDigits.push(null);
    } else {
      sbdDigits.push(String(picked.index));
    }
  }
  const sbd = sbdDigits.length > 0 ? sbdDigits.map((d) => d ?? '?').join('') : '';
  if (sbd.includes('?')) {
    warnings.push(`Số báo danh đọc chưa đủ chữ số (${sbd}).`);
  }

  // 2. Exam Code
  const examCodeDigits: (string | null)[] = [];
  for (const adjusted of examCodeGroups) {
    const picked = pickDigitFromScores(adjusted, effectiveSens, sensitivity);
    confidences.push(picked.confidence);
    if (picked.multi || picked.index === null) {
      examCodeDigits.push(null);
    } else {
      examCodeDigits.push(String(picked.index));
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
  for (const entry of p1Entries) {
    const qNum = entry.qNum;
    const picked = pickFromScores(entry.scores, effectiveSens);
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

  // 4. Part II
  const part2: DetectedSheetData['part2'] = {};
  const subKeys: Part2SubKey[] = ['a', 'b', 'c', 'd'];
  for (const entry of p2Entries) {
    const rowObj: Record<Part2SubKey, Part2Choice | 'MULTI' | null> = {
      a: null,
      b: null,
      c: null,
      d: null,
    };
    for (let si = 0; si < entry.subs.length; si++) {
      const picked = pickFromScores(entry.subs[si], effectiveSens);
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
    part2[entry.qNum] = rowObj;
  }

  // 5. Part III
  const part3: DetectedSheetData['part3'] = {};
  const part3Columns: DetectedSheetData['part3Columns'] = {};
  for (const entry of p3Entries) {
    const colVals: (string | null)[] = [];
    for (const col of entry.cols) {
      const picked = pickFromScores(col.scores, effectiveSens);
      confidences.push(picked.confidence);
      if (picked.multi) {
        colVals.push('?');
      } else if (picked.index !== null) {
        colVals.push(PART3_ROW_SYMBOLS[col.allowed[picked.index]]);
      } else {
        colVals.push(null);
      }
    }
    part3Columns[entry.qNum] = colVals;
    part3[entry.qNum] = joinPart3Columns(colVals);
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
      ...(calibration
        ? {
            calibratedSensitivity: calibration.effectiveSensitivity,
            autoCalibrated: calibration.adjusted,
            calibrationReason: calibration.reason,
          }
        : {}),
    },
    alignmentSignal,
  };
}

function measureTemplateGridFitOnWarpedGray(
  gray: Uint8Array,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number,
  template: SheetTemplate,
  sensitivity: number
): number {
  const geom = template.geometry;
  const points: Array<{ u: number; v: number; ru: number; rv: number }> = [];

  const pickIdx = (len: number, maxCount: number): number[] => {
    if (len <= maxCount) return Array.from({ length: len }, (_, i) => i);
    const out: number[] = [];
    for (let i = 0; i < maxCount; i++) {
      out.push(Math.round((i * (len - 1)) / (maxCount - 1)));
    }
    return out;
  };

  if (geom.sbdRegion) {
    const r = geom.sbdRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    for (const ci of pickIdx(cols.length, 3)) {
      for (const ri of pickIdx(rows.length, 4)) {
        points.push({ u: cols[ci], v: rows[ri], ru: r.radiusU, rv: r.radiusV });
      }
    }
  }

  if (geom.examCodeRegion) {
    const r = geom.examCodeRegion;
    const cols = getGridColsU(r.u0, r.u1, r.columns, r.colCoordsU);
    const rows = getGridRowsV(r.v0, r.v1, r.rows, r.rowCoordsV);
    for (const ci of pickIdx(cols.length, 3)) {
      for (const ri of pickIdx(rows.length, 4)) {
        points.push({ u: cols[ci], v: rows[ri], ru: r.radiusU, rv: r.radiusV });
      }
    }
  }

  for (const blk of geom.part1Blocks) {
    const cols = getGridColsU(blk.u0, blk.u1, Math.max(2, Math.min(4, blk.optionsCount)), blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, blk.questionCount, blk.rowCoordsV);
    for (const ri of pickIdx(rows.length, 5)) {
      for (let ci = 0; ci < cols.length; ci++) {
        points.push({ u: cols[ci], v: rows[ri], ru: blk.radiusU, rv: blk.radiusV });
      }
    }
  }

  for (const blk of geom.part2Blocks ?? []) {
    const cols = getGridColsU(blk.u0, blk.u1, blk.questionCount * 2, blk.colCoordsU);
    const subCount = Math.min(4, Math.max(1, blk.subItems));
    const rows = getGridRowsV(blk.v0, blk.v1, subCount, blk.rowCoordsV);
    for (const ri of pickIdx(rows.length, 2)) {
      for (const ci of pickIdx(cols.length, 4)) {
        points.push({ u: cols[ci], v: rows[ri], ru: blk.radiusU, rv: blk.radiusV });
      }
    }
  }

  for (const blk of geom.part3Blocks ?? []) {
    const cols = getGridColsU(blk.u0, blk.u1, blk.questionCount * blk.columnsPerQuestion, blk.colCoordsU);
    const rows = getGridRowsV(blk.v0, blk.v1, 12, blk.rowCoordsV);
    const validRowIndices = [2, 6, 11].filter((ri) => ri < rows.length);
    for (const ri of validRowIndices) {
      for (const ci of pickIdx(cols.length, 2)) {
        points.push({ u: cols[ci], v: rows[ri], ru: blk.radiusU, rv: blk.radiusV });
      }
    }
  }

  if (points.length === 0) return 0;

  let hits = 0;
  for (const pt of points) {
    const ring = measureHollowBubbleRingDetail(
      gray,
      width,
      height,
      offsetX,
      offsetY,
      innerW,
      innerH,
      pt.u,
      pt.v,
      pt.ru,
      pt.rv
    );
    if (ring.score >= 7.5) {
      hits++;
      continue;
    }
    const fill = sampleCustomBubble(
      gray,
      width,
      height,
      offsetX,
      offsetY,
      innerW,
      innerH,
      pt.u,
      pt.v,
      pt.ru,
      pt.rv
    ).fillScore;
    if (fill >= Math.max(0.25, sensitivity)) {
      hits++;
    }
  }

  return hits / points.length;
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
  effectiveQuad: CornerQuad;
  wasFlipped180: boolean;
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
  verifiedCv1239InnerMarkers = 0,
  autoCalibrate = false
): WarpAndScanTemplateResult {
  const templates =
    allTemplates.length > 0 ? allTemplates : [CV1239_BUILT_IN_TEMPLATE];

  const computeMeasuredAspect = (useQuad: CornerQuad): number => {
    const topW = Math.hypot(useQuad.tr.x - useQuad.tl.x, useQuad.tr.y - useQuad.tl.y);
    const botW = Math.hypot(useQuad.br.x - useQuad.bl.x, useQuad.br.y - useQuad.bl.y);
    const leftH = Math.hypot(useQuad.bl.x - useQuad.tl.x, useQuad.bl.y - useQuad.tl.y);
    const rightH = Math.hypot(useQuad.br.x - useQuad.tr.x, useQuad.br.y - useQuad.tr.y);
    return (leftH + rightH) / Math.max(1, topW + botW);
  };

  const runSingleTemplate = (
    tpl: SheetTemplate,
    useQuad: CornerQuad,
    flipped180: boolean
  ): WarpAndScanTemplateResult & { gridHitRate: number } => {
    const measuredAspect = computeMeasuredAspect(useQuad);
    const aspectPenalty = Math.min(0.45, Math.abs(measuredAspect - tpl.aspectRatio) * 0.55);

    if (tpl.id === BUILT_IN_CV1239_TEMPLATE_ID) {
      const res = warpAndScanSheetRgba(rgba, srcW, srcH, useQuad, config, sensitivity, autoCalibrate);
      const cvGray = rgbaToGrayscale(res.warped.data, res.warped.width, res.warped.height);
      const gridHitRate = measureTemplateGridFitOnWarpedGray(
        cvGray,
        res.warped.width,
        res.warped.height,
        res.warped.offsetX,
        res.warped.offsetY,
        res.warped.innerW,
        res.warped.innerH,
        tpl,
        sensitivity
      );
      const answeredP1 = Object.values(res.detected.part1).filter((v) => v && v !== 'MULTI').length;
      const cleanSbd = !res.detected.sbd.includes('?') ? 0.1 : 0;
      const cleanCode = !res.detected.examCode.includes('?') ? 0.1 : 0;
      const markerBonus =
        verifiedCv1239InnerMarkers >= 2
          ? Math.min(0.24, verifiedCv1239InnerMarkers * 0.04) * gridHitRate
          : -0.18;
      const answerRatio = config.part1Count > 0 ? answeredP1 / Math.max(1, Math.min(config.part1Count, 40)) : 0.4;
      const matchScore = Math.max(
        0,
        Math.min(
          1,
          gridHitRate * 0.48 +
            res.detected.averageConfidence * 0.22 +
            answerRatio * 0.18 +
            cleanSbd +
            cleanCode +
            markerBonus -
            aspectPenalty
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
        effectiveQuad: useQuad,
        wasFlipped180: flipped180,
        gridHitRate,
      };
    }

    const innerW = WARP_WIDTH;
    const innerH = Math.max(450, Math.min(2000, Math.round(innerW * tpl.aspectRatio)));

    const warped = warpRgbaPerspective(rgba, srcW, srcH, useQuad, innerW, innerH, 0.05, 0.035);
    const gray = rgbaToGrayscale(warped.data, warped.width, warped.height);

    const gridHitRate = measureTemplateGridFitOnWarpedGray(
      gray,
      warped.width,
      warped.height,
      warped.offsetX,
      warped.offsetY,
      warped.innerW,
      warped.innerH,
      tpl,
      sensitivity
    );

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
      sensitivity,
      autoCalibrate
    );

    const answeredP1 = Object.values(detected.part1).filter((v) => v && v !== 'MULTI').length;
    const totalTplP1 = tpl.geometry.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
    const targetP1 = Math.max(1, Math.min(config.part1Count || totalTplP1, totalTplP1));
    const answerRatio = Math.min(1, answeredP1 / targetP1);
    const cleanSbd = detected.sbd && !detected.sbd.includes('?') ? 0.1 : 0;
    const cleanCode = detected.examCode && !detected.examCode.includes('?') ? 0.1 : 0;
    const configTieBreak = config.part1Count > 0 && totalTplP1 === config.part1Count ? 0.03 : 0;
    const fourCornerBonus =
      verifiedCv1239InnerMarkers === 0 && gridHitRate >= 0.5
        ? 0.12
        : verifiedCv1239InnerMarkers >= 2 && Boolean(tpl.geometry.phachRegion)
          ? Math.min(0.24, verifiedCv1239InnerMarkers * 0.04) * gridHitRate
          : 0;
    const matchScore = Math.max(
      0,
      Math.min(
        1,
        gridHitRate * 0.48 +
          alignmentSignal * 0.2 +
          detected.averageConfidence * 0.18 +
          answerRatio * 0.16 +
          cleanSbd +
          cleanCode +
          fourCornerBonus +
          configTieBreak -
          aspectPenalty
      )
    );

    return {
      warped,
      detected,
      templateUsed: tpl,
      matchScore,
      effectiveQuad: useQuad,
      wasFlipped180: flipped180,
      gridHitRate,
    };
  };

  const evaluateTemplates = (useQuad: CornerQuad, flipped180: boolean) => {
    if (preferredTemplateId && preferredTemplateId !== 'auto') {
      const chosen = templates.find((t) => t.id === preferredTemplateId);
      if (chosen) {
        return runSingleTemplate(chosen, useQuad, flipped180);
      }
    }
    if (templates.length === 1) {
      return runSingleTemplate(templates[0], useQuad, flipped180);
    }
    // Fast short-circuit when >=4 intermediate edge markers are verified:
    // compare CV 1239 against any multi-section GDPT 2025 sibling (e.g. Rọc phách)
    if (verifiedCv1239InnerMarkers >= 4) {
      const multiMarkerTemplates = templates.filter(
        (t) =>
          t.id === BUILT_IN_CV1239_TEMPLATE_ID ||
          t.fiducialStyle === 'cv1239_ten_squares' ||
          Boolean(t.geometry.phachRegion) ||
          ((t.geometry.part2Blocks?.length ?? 0) > 0 &&
            Math.abs(t.aspectRatio - SHEET_ASPECT_RATIO) <= 0.18)
      );
      if (multiMarkerTemplates.length === 1) {
        return runSingleTemplate(multiMarkerTemplates[0], useQuad, flipped180);
      }
      if (multiMarkerTemplates.length > 1) {
        let bestMulti: (WarpAndScanTemplateResult & { gridHitRate: number }) | null = null;
        for (const tpl of multiMarkerTemplates) {
          const candidate = runSingleTemplate(tpl, useQuad, flipped180);
          if (!bestMulti || candidate.matchScore > bestMulti.matchScore) {
            bestMulti = candidate;
          }
        }
        return bestMulti!;
      }
    }
    // Filter candidates by physical orientation / aspect ratio so landscape sheets skip portrait templates and vice-versa
    const measuredAspect = computeMeasuredAspect(useQuad);
    const aspectMatched = templates.filter(
      (t) => Math.abs(t.aspectRatio - measuredAspect) <= 0.42
    );
    const candidates = aspectMatched.length > 0 ? aspectMatched : templates;
    let bestCandidate: (WarpAndScanTemplateResult & { gridHitRate: number }) | null = null;
    for (const tpl of candidates) {
      const candidate = runSingleTemplate(tpl, useQuad, flipped180);
      if (!bestCandidate || candidate.matchScore > bestCandidate.matchScore) {
        bestCandidate = candidate;
      }
    }
    return bestCandidate!;
  };

  const best = evaluateTemplates(quad, false);

  // Automatic 180-deg flip recovery for 4-corner custom templates when held upside down
  const canTryFlip180 =
    verifiedCv1239InnerMarkers === 0 &&
    templates.some((t) => t.id !== BUILT_IN_CV1239_TEMPLATE_ID) &&
    best.gridHitRate < 0.55;

  if (canTryFlip180) {
    const flippedQuad: CornerQuad = {
      tl: quad.br,
      tr: quad.bl,
      br: quad.tl,
      bl: quad.tr,
    };
    const flippedBest = evaluateTemplates(flippedQuad, true);
    if (
      flippedBest.gridHitRate >= best.gridHitRate + 0.2 &&
      flippedBest.matchScore > best.matchScore + 0.1
    ) {
      const { gridHitRate: _g, ...cleanFlipped } = flippedBest;
      return cleanFlipped;
    }
  }

  const { gridHitRate: _g, ...cleanBest } = best;
  return cleanBest;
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
