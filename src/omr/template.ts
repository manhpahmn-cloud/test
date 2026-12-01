/**
 * Exact OMR geometry extracted directly from the attached official PDF:
 * Bo_GD_2025_-_CV1239_den_trang_TL.pdf (Page 1, MediaBox 589.61 x 841.89 pt).
 *
 * All normalized coordinates (u, v) live in the canonical fiducial frame:
 *   TL corner black square center -> (0, 0)
 *   TR corner black square center -> (1, 0)
 *   BL corner black square center -> (0, 1)
 *   BR corner black square center -> (1, 1)
 *
 * Fiducial box width = 555.03 pt, height = 801.15 pt -> aspect ratio H/W = 1.443435.
 */

export const WARP_WIDTH = 1000;
export const WARP_HEIGHT = 1443;
export const SHEET_ASPECT_RATIO = 8011.5 / 5550.3; // 1.443435

export interface NormalizedBubble {
  u: number;
  v: number;
  ru: number;
  rv: number;
}

// 10 black fiducial square centers in normalized coordinates
export const FIDUCIAL_MARKERS: ReadonlyArray<{ id: string; u: number; v: number }> = [
  { id: 'TL', u: 0.00011, v: 0.0002 },
  { id: 'TR', u: 0.99985, v: -0.0002 },
  { id: 'M1L', u: 0.00162, v: 0.32195 },
  { id: 'M1R', u: 0.99986, v: 0.32195 },
  { id: 'M2L', u: 0.00162, v: 0.55136 },
  { id: 'M2R', u: 1.00015, v: 0.55136 },
  { id: 'M3L', u: -0.00011, v: 0.6982 },
  { id: 'M3R', u: 1.00015, v: 0.6982 },
  { id: 'BL', u: -0.00011, v: 1.00001 },
  { id: 'BR', u: 1.00015, v: 0.99999 },
];

// 7. Số báo danh (8 columns x 10 rows: digits 0..9)
export const SBD_COLS_U = [
  0.71024, 0.73067, 0.75131, 0.77194, 0.79257, 0.81321, 0.83384, 0.85427,
] as const;

export const SBD_ROWS_V = [
  0.10096, 0.12163, 0.1423, 0.16296, 0.18363, 0.2043, 0.22496, 0.24563, 0.2663, 0.28696,
] as const;

export const SBD_RADIUS_U = 0.00713;
export const SBD_RADIUS_V = 0.00494;

// 8. Mã đề thi (4 columns x 10 rows: digits 0..9)
export const EXAM_CODE_COLS_U = [0.89547, 0.9159, 0.93646, 0.95733] as const;

export const EXAM_CODE_ROWS_V = [
  0.10101, 0.12167, 0.14233, 0.16299, 0.18365, 0.20432, 0.22498, 0.24564, 0.2663, 0.28696,
] as const;

export const EXAM_CODE_RADIUS_U = 0.00711;
export const EXAM_CODE_RADIUS_V = 0.00493;

// PHẦN I: 40 questions in 4 blocks of 10 rows x 4 options (A, B, C, D)
export const PART1_BLOCK_COLS_U = [
  [0.08119, 0.12382, 0.16645, 0.20859], // Q 1..10
  [0.32123, 0.36386, 0.40649, 0.44863], // Q 11..20
  [0.56127, 0.6039, 0.64653, 0.68866],  // Q 21..30
  [0.8013, 0.84393, 0.88656, 0.9287],   // Q 31..40
] as const;

export const PART1_ROWS_V = [
  0.36663, 0.38432, 0.40201, 0.4197, 0.43739, 0.45508, 0.47277, 0.49047, 0.50816, 0.52585,
] as const;

export const PART1_RADIUS_U = 0.00756;
export const PART1_RADIUS_V = 0.00523;

// PHẦN II: 8 questions (4 boxes of 2 questions), each with 4 rows (a, b, c, d) x 2 options (Đúng, Sai)
export const PART2_QUESTION_COLS_U = [
  [0.08156, 0.12348], // Câu 1: Đúng, Sai
  [0.16634, 0.20902], // Câu 2: Đúng, Sai
  [0.32047, 0.36367], // Câu 3: Đúng, Sai
  [0.40602, 0.4487],  // Câu 4: Đúng, Sai
  [0.56102, 0.60345], // Câu 5: Đúng, Sai
  [0.64656, 0.68874], // Câu 6: Đúng, Sai
  [0.80055, 0.84323], // Câu 7: Đúng, Sai
  [0.88558, 0.9287],  // Câu 8: Đúng, Sai
] as const;

export const PART2_ROWS_V = [0.61549, 0.63318, 0.65087, 0.66857] as const;

export const PART2_RADIUS_U = 0.00756;
export const PART2_RADIUS_V = 0.00523;

// PHẦN III: 6 short-answer questions, each with 4 columns and 12 rows:
// Row 0: '-' (ONLY column 0 exists)
// Row 1: ',' (ONLY columns 1 and 2 exist)
// Rows 2..11: '0'..'9' (ALL 4 columns 0..3 exist)
export const PART3_QUESTION_COLS_U = [
  [0.07568, 0.10122, 0.12675, 0.15229], // Câu 1
  [0.2289, 0.25443, 0.27997, 0.3055],   // Câu 2
  [0.38211, 0.40765, 0.43318, 0.45872], // Câu 3
  [0.53533, 0.56086, 0.5864, 0.61193],  // Câu 4
  [0.68854, 0.71407, 0.73961, 0.76515], // Câu 5
  [0.84175, 0.86729, 0.89283, 0.91836], // Câu 6
] as const;

export const PART3_ROWS_V = [
  0.74918, // '-'
  0.7689,  // ','
  0.78861, // '0'
  0.80818, // '1'
  0.82805, // '2'
  0.84777, // '3'
  0.86748, // '4'
  0.8872,  // '5'
  0.90692, // '6'
  0.92664, // '7'
  0.94635, // '8'
  0.96607, // '9'
] as const;

export const PART3_ROW_SYMBOLS = [
  '-',
  ',',
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
] as const;

export const PART3_RADIUS_U = 0.00756;
export const PART3_RADIUS_V = 0.00523;

/**
 * Returns which row indices (into PART3_ROWS_V / PART3_ROW_SYMBOLS) exist for a given column (0..3) in Phần III.
 */
export function getPart3AllowedRowIndices(colIndex: number): number[] {
  const rows: number[] = [];
  if (colIndex === 0) {
    rows.push(0); // '-' only in col 0
  }
  if (colIndex === 1 || colIndex === 2) {
    rows.push(1); // ',' only in cols 1 and 2
  }
  for (let r = 2; r < PART3_ROWS_V.length; r++) {
    rows.push(r); // '0'..'9' in all 4 columns
  }
  return rows;
}

export interface TemplateBubbleSpec extends NormalizedBubble {
  section: 'SBD' | 'CODE' | 'P1' | 'P2' | 'P3';
  key: string;
}

/**
 * Generates the complete list of all 602 bubbles defined on Page 1 of CV 1239.
 */
export function getAllTemplateBubbles(): TemplateBubbleSpec[] {
  const bubbles: TemplateBubbleSpec[] = [];

  // SBD: 8 x 10 = 80
  for (let col = 0; col < SBD_COLS_U.length; col++) {
    for (let digit = 0; digit < SBD_ROWS_V.length; digit++) {
      bubbles.push({
        section: 'SBD',
        key: `SBD-${col}-${digit}`,
        u: SBD_COLS_U[col],
        v: SBD_ROWS_V[digit],
        ru: SBD_RADIUS_U,
        rv: SBD_RADIUS_V,
      });
    }
  }

  // Exam code: 4 x 10 = 40
  for (let col = 0; col < EXAM_CODE_COLS_U.length; col++) {
    for (let digit = 0; digit < EXAM_CODE_ROWS_V.length; digit++) {
      bubbles.push({
        section: 'CODE',
        key: `CODE-${col}-${digit}`,
        u: EXAM_CODE_COLS_U[col],
        v: EXAM_CODE_ROWS_V[digit],
        ru: EXAM_CODE_RADIUS_U,
        rv: EXAM_CODE_RADIUS_V,
      });
    }
  }

  // Part I: 40 x 4 = 160
  const opts = ['A', 'B', 'C', 'D'] as const;
  for (let block = 0; block < 4; block++) {
    for (let row = 0; row < 10; row++) {
      const qNum = block * 10 + row + 1;
      for (let oi = 0; oi < 4; oi++) {
        bubbles.push({
          section: 'P1',
          key: `P1-${qNum}-${opts[oi]}`,
          u: PART1_BLOCK_COLS_U[block][oi],
          v: PART1_ROWS_V[row],
          ru: PART1_RADIUS_U,
          rv: PART1_RADIUS_V,
        });
      }
    }
  }

  // Part II: 8 x 4 x 2 = 64
  const subs = ['a', 'b', 'c', 'd'] as const;
  const ds = ['D', 'S'] as const;
  for (let q = 0; q < 8; q++) {
    for (let si = 0; si < 4; si++) {
      for (let di = 0; di < 2; di++) {
        bubbles.push({
          section: 'P2',
          key: `P2-${q + 1}-${subs[si]}-${ds[di]}`,
          u: PART2_QUESTION_COLS_U[q][di],
          v: PART2_ROWS_V[si],
          ru: PART2_RADIUS_U,
          rv: PART2_RADIUS_V,
        });
      }
    }
  }

  // Part III: 6 x (11 + 11 + 11 + 10) = 6 x 43 = 258
  for (let q = 0; q < 6; q++) {
    for (let col = 0; col < 4; col++) {
      const allowedRows = getPart3AllowedRowIndices(col);
      for (const r of allowedRows) {
        bubbles.push({
          section: 'P3',
          key: `P3-${q + 1}-${col}-${PART3_ROW_SYMBOLS[r]}`,
          u: PART3_QUESTION_COLS_U[q][col],
          v: PART3_ROWS_V[r],
          ru: PART3_RADIUS_U,
          rv: PART3_RADIUS_V,
        });
      }
    }
  }

  return bubbles;
}
