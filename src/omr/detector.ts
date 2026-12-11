import type {
  CornerQuad,
  DetectedSheetData,
  ExamConfig,
  Part1Choice,
  Part2Choice,
  Part2SubKey,
  Point2D,
} from '../types/exam';
import {
  EXAM_CODE_COLS_U,
  EXAM_CODE_RADIUS_U,
  EXAM_CODE_RADIUS_V,
  EXAM_CODE_ROWS_V,
  FIDUCIAL_MARKERS,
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
  WARP_HEIGHT,
  WARP_WIDTH,
  getPart3AllowedRowIndices,
} from './template';
import { applyHomography, computeRectToQuadHomography, warpRgbaPerspective } from './homography';
import { joinPart3Columns } from './scoring';
import { type FrameQualityMetrics, calibrateSheetSensitivity } from './calibration';

export interface BubbleSample {
  u: number;
  v: number;
  ru: number;
  rv: number;
  fillScore: number;
  innerMean: number;
  ringMean: number;
}

export type FiducialDetectionMode = 'auto' | 'cv1239' | 'four_corners_black';

export interface DetectFiducialOptions {
  mode?: FiducialDetectionMode;
  allow180Flip?: boolean;
  expectedAspectRatio?: number;
}

export interface CornerDetectionResult {
  quad: CornerQuad;
  autoDetected: boolean;
  foundCount: number;
  verifiedInnerMarkers: number; // 0..6 intermediate fiducial squares verified
  wasRotated180: boolean;
  alignmentQuality: 'excellent' | 'good' | 'manual';
  confidenceScore: number; // 0..1
  refinedCornersCount?: number; // 0..4 outer black corner squares sub-pixel locked at full resolution
  inferredCorner?: boolean; // true when 1 occluded/glared corner was reconstructed from 3 corners + inner markers
  frameQuality?: FrameQualityMetrics; // optional live frame blur/glare/low-light assessment
}

export interface SubpixelCornerResult {
  point: Point2D;
  locked: boolean;
  contrast: number;
  sidePx: number;
}

interface CandidateBlob {
  cx: number;
  cy: number;
  w: number;
  h: number;
  size: number;
  area: number;
  fillRatio: number;
  squareness: number;
  contrast: number;
  paperHaloMin: number;
  haloMinContrast: number;
  paperHalo3: number;
  halo3Contrast: number;
}

/**
 * Converts RGBA pixels to an 8-bit grayscale buffer (ITU-R BT.601 luma),
 * compositing transparent pixels onto white paper (255) so transparent PNG/PDF exports never turn black.
 */
export function rgbaToGrayscale(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const rawG = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    const a = data[p + 3];
    gray[i] = a === 255 ? rawG : ((rawG * a + 255 * (255 - a)) / 255) | 0;
  }
  return gray;
}

/**
 * Builds a 2D integral image (summed-area table) of an 8-bit grayscale buffer for O(1) box averages.
 */
function buildIntegralImage(gray: Uint8Array, w: number, h: number): Float64Array {
  const stride = w + 1;
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const gRow = y * w;
    const iRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += gray[gRow + x];
      integral[iRow + x + 1] = integral[prevRow + x + 1] + rowSum;
    }
  }
  return integral;
}

function queryBoxMean(
  integral: Float64Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  const cx0 = Math.max(0, Math.min(w - 1, x0));
  const cy0 = Math.max(0, Math.min(h - 1, y0));
  const cx1 = Math.max(cx0, Math.min(w - 1, x1));
  const cy1 = Math.max(cy0, Math.min(h - 1, y1));
  const stride = w + 1;
  const sum =
    integral[(cy1 + 1) * stride + (cx1 + 1)] -
    integral[cy0 * stride + (cx1 + 1)] -
    integral[(cy1 + 1) * stride + cx0] +
    integral[cy0 * stride + cx0];
  const area = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
  return sum / Math.max(1, area);
}

/**
 * Computes signed area of a quadrilateral (positive for clockwise in screen Y-down coordinates).
 */
function quadSignedArea(q: CornerQuad): number {
  const pts = [q.tl, q.tr, q.br, q.bl];
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

function isStrictlyConvexQuad(q: CornerQuad): boolean {
  const pts = [q.tl, q.tr, q.br, q.bl];
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-3) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Orders 4 arbitrary corner points into [TL, TR, BR, BL] robustly even under rotation.
 */
function orderQuadCorners(pts: Point2D[]): CornerQuad {
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) * 0.25;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25;
  // Sort clockwise starting from top-left (-3pi/4)
  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );

  // Rotate array so index 0 is closest to top-left (smallest x + y)
  let tlIdx = 0;
  let bestSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = sorted[i].x + sorted[i].y;
    if (s < bestSum) {
      bestSum = s;
      tlIdx = i;
    }
  }
  const ordered = [
    sorted[tlIdx],
    sorted[(tlIdx + 1) % 4],
    sorted[(tlIdx + 2) % 4],
    sorted[(tlIdx + 3) % 4],
  ];
  return {
    tl: ordered[0],
    tr: ordered[1],
    br: ordered[2],
    bl: ordered[3],
  };
}

/**
 * Scans the entire downscaled image using relative local adaptive thresholding (integral image)
 * to extract all candidate dark square fiducial markers regardless of glare, shadows, or paper shift.
 * Also measures a 4-side white-paper halo around every square so real on-sheet corner squares
 * are cleanly separated from dark desk clutter.
 */
function extractFiducialCandidates(
  gray: Uint8Array,
  integral: Float64Array,
  dw: number,
  dh: number
): CandidateBlob[] {
  const halfWin = Math.max(12, Math.round(Math.min(dw, dh) * 0.045));
  const binary = new Uint8Array(dw * dh);

  // Relative adaptive local threshold: resilient under both overexposed glare and dim classroom shadow
  for (let y = 0; y < dh; y++) {
    const rowOff = y * dw;
    for (let x = 0; x < dw; x++) {
      const localMean = queryBoxMean(
        integral,
        dw,
        dh,
        x - halfWin,
        y - halfWin,
        x + halfWin,
        y + halfWin
      );
      const val = gray[rowOff + x];
      if (val < localMean * 0.78 && localMean - val >= 20 && val < 185) {
        binary[rowOff + x] = 1;
      }
    }
  }

  const visited = new Uint8Array(dw * dh);
  const queue = new Int32Array(dw * dh);
  const minSide = Math.max(4, Math.floor(Math.min(dw, dh) * 0.006));
  const maxSide = Math.max(24, Math.floor(Math.min(dw, dh) * 0.075));
  const candidates: CandidateBlob[] = [];

  for (let y = 1; y < dh - 1; y++) {
    for (let x = 1; x < dw - 1; x++) {
      const startIdx = y * dw + x;
      if (!binary[startIdx] || visited[startIdx]) continue;

      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = startIdx;
      visited[startIdx] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let sumX = 0;
      let sumY = 0;
      let area = 0;
      let graySum = 0;

      while (qHead < qTail) {
        const cur = queue[qHead++];
        const cy = (cur / dw) | 0;
        const cx = cur - cy * dw;
        area++;
        sumX += cx;
        sumY += cy;
        graySum += gray[cur];
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0) {
          const ni = cur - 1;
          if (binary[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[qTail++] = ni;
          }
        }
        if (cx + 1 < dw) {
          const ni = cur + 1;
          if (binary[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[qTail++] = ni;
          }
        }
        if (cy > 0) {
          const ni = cur - dw;
          if (binary[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[qTail++] = ni;
          }
        }
        if (cy + 1 < dh) {
          const ni = cur + dw;
          if (binary[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[qTail++] = ni;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < minSide || bh < minSide || bw > maxSide || bh > maxSide) continue;

      const aspect = bw / bh;
      if (aspect < 0.54 || aspect > 1.85) continue;

      // A solid square rotated up to 45 deg has fillRatio = 1/(cos+sin)^2 = 0.50
      const fillRatio = area / (bw * bh);
      if (fillRatio < 0.45) continue;

      const cx = sumX / area;
      const cy = sumY / area;
      // Rotation-invariant equivalent square side length: sqrt(area) === side for any tilt angle
      const size = Math.sqrt(area);
      const innerMean = graySum / area;

      // Measure bright local paper ring immediately around the square
      const ringPad = Math.max(3, Math.round(size * 0.75));
      const outerMean = queryBoxMean(
        integral,
        dw,
        dh,
        Math.round(cx - size * 0.5 - ringPad),
        Math.round(cy - size * 0.5 - ringPad),
        Math.round(cx + size * 0.5 + ringPad),
        Math.round(cy + size * 0.5 + ringPad)
      );
      const contrast = outerMean - innerMean;
      if (contrast < 24) continue;

      // Require a genuinely dark solid core at the blob centroid (rejects hollow rings & letters)
      const centerGray =
        gray[
          Math.min(dh - 1, Math.max(0, Math.round(cy))) * dw +
            Math.min(dw - 1, Math.max(0, Math.round(cx)))
        ];
      if (centerGray > outerMean - 22 || centerGray > 185) continue;

      // 4-side white-paper halo check (N, S, W, E): real CV 1239 black corner squares are framed
      // by bright paper on all 4 sides, whereas dark desk clutter or edge artifacts fail at least 1 side.
      const halfSpan = Math.max(2, Math.round(size * 0.45));
      const nearOff = Math.max(2, Math.round(size * 0.65));
      const farOff = Math.max(nearOff + 2, Math.round(size * 1.35));
      const sideMeans: number[] = [];

      if (Math.round(cy - farOff) >= 0 && Math.round(cy - nearOff) >= 1) {
        sideMeans.push(
          queryBoxMean(
            integral,
            dw,
            dh,
            Math.round(cx - halfSpan),
            Math.round(cy - farOff),
            Math.round(cx + halfSpan),
            Math.round(cy - nearOff)
          )
        );
      }
      if (Math.round(cy + farOff) < dh && Math.round(cy + nearOff) < dh - 1) {
        sideMeans.push(
          queryBoxMean(
            integral,
            dw,
            dh,
            Math.round(cx - halfSpan),
            Math.round(cy + nearOff),
            Math.round(cx + halfSpan),
            Math.round(cy + farOff)
          )
        );
      }
      if (Math.round(cx - farOff) >= 0 && Math.round(cx - nearOff) >= 1) {
        sideMeans.push(
          queryBoxMean(
            integral,
            dw,
            dh,
            Math.round(cx - farOff),
            Math.round(cy - halfSpan),
            Math.round(cx - nearOff),
            Math.round(cy + halfSpan)
          )
        );
      }
      if (Math.round(cx + farOff) < dw && Math.round(cx + nearOff) < dw - 1) {
        sideMeans.push(
          queryBoxMean(
            integral,
            dw,
            dh,
            Math.round(cx + nearOff),
            Math.round(cy - halfSpan),
            Math.round(cx + farOff),
            Math.round(cy + halfSpan)
          )
        );
      }

      const sortedSides = [...sideMeans].sort((a, b) => a - b);
      const paperHaloMin = sortedSides.length > 0 ? sortedSides[0] : outerMean;
      const paperHalo3 = sortedSides.length >= 3 ? sortedSides[1] : paperHaloMin;
      const haloMinContrast = paperHaloMin - innerMean;
      const halo3Contrast = paperHalo3 - innerMean;

      const squareness = 1 - Math.abs(1 - Math.min(aspect, 1 / aspect));
      candidates.push({
        cx,
        cy,
        w: bw,
        h: bh,
        size,
        area,
        fillRatio,
        squareness,
        contrast,
        paperHaloMin,
        haloMinContrast,
        paperHalo3,
        halo3Contrast,
      });
    }
  }

  return candidates;
}

/**
 * Full-resolution sub-pixel black square lock.
 * Crops a tight local ROI directly from the full-resolution RGBA image around an approximate corner
 * coordinate, isolates the solid black fiducial square via adaptive local thresholding, and computes
 * its darkness-weighted centroid to ±0.15px precision.
 *
 * Also exported for magnetic corner snapping when a teacher drags a corner handle manually.
 */
export function refineCornerSquareSubpixel(
  rgbaData: Uint8ClampedArray,
  width: number,
  height: number,
  approxPt: Point2D,
  expectedSidePx: number,
  searchMultiplier = 1.65
): SubpixelCornerResult {
  const safeSide = Math.max(6, expectedSidePx);
  const halfWin = Math.max(18, Math.round(safeSide * searchMultiplier));
  const x0 = Math.max(0, Math.floor(approxPt.x - halfWin));
  const y0 = Math.max(0, Math.floor(approxPt.y - halfWin));
  const x1 = Math.min(width - 1, Math.ceil(approxPt.x + halfWin));
  const y1 = Math.min(height - 1, Math.ceil(approxPt.y + halfWin));
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;

  if (rw < 8 || rh < 8) {
    return { point: approxPt, locked: false, contrast: 0, sidePx: safeSide };
  }

  const patch = new Uint8Array(rw * rh);
  const samples: number[] = [];
  const step = rw * rh > 3600 ? 2 : 1;

  for (let y = 0; y < rh; y++) {
    const srcRow = (y0 + y) * width + x0;
    const dstRow = y * rw;
    for (let x = 0; x < rw; x++) {
      const p = (srcRow + x) * 4;
      const rawG = (rgbaData[p] * 77 + rgbaData[p + 1] * 150 + rgbaData[p + 2] * 29) >> 8;
      const a = rgbaData[p + 3];
      const g = a === 255 ? rawG : ((rawG * a + 255 * (255 - a)) / 255) | 0;
      patch[dstRow + x] = g;
      if (y % step === 0 && x % step === 0) {
        samples.push(g);
      }
    }
  }

  samples.sort((a, b) => a - b);
  const n = samples.length;
  const darkIdx = Math.max(0, Math.floor(n * 0.04));
  const brightIdx = Math.min(n - 1, Math.floor(n * 0.85));
  const darkCore = samples[darkIdx] ?? 0;
  const paperBg = samples[brightIdx] ?? 255;
  const dynamicRange = paperBg - darkCore;

  if (dynamicRange < 28) {
    return { point: approxPt, locked: false, contrast: dynamicRange, sidePx: safeSide };
  }

  const thresh = Math.min(paperBg - 20, Math.min(195, darkCore + dynamicRange * 0.46));
  const binary = new Uint8Array(rw * rh);
  for (let i = 0; i < patch.length; i++) {
    if (patch[i] <= thresh) binary[i] = 1;
  }

  const visited = new Uint8Array(rw * rh);
  const queue = new Int32Array(rw * rh);
  const targetLocalX = approxPt.x - x0;
  const targetLocalY = approxPt.y - y0;
  const maxSearchDist = Math.max(12, safeSide * searchMultiplier * 0.9);

  let bestScore = -Infinity;
  let bestResult: SubpixelCornerResult | null = null;

  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const start = y * rw + x;
      if (!binary[start] || visited[start]) continue;

      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;
      let wSum = 0;
      let wxSum = 0;
      let wySum = 0;
      let gSum = 0;

      while (qHead < qTail) {
        const cur = queue[qHead++];
        const cy = (cur / rw) | 0;
        const cx = cur - cy * rw;
        const g = patch[cur];
        const w = Math.max(1, paperBg - g);
        area++;
        wSum += w;
        wxSum += cx * w;
        wySum += cy * w;
        gSum += g;

        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0 && binary[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          queue[qTail++] = cur - 1;
        }
        if (cx + 1 < rw && binary[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          queue[qTail++] = cur + 1;
        }
        if (cy > 0 && binary[cur - rw] && !visited[cur - rw]) {
          visited[cur - rw] = 1;
          queue[qTail++] = cur - rw;
        }
        if (cy + 1 < rh && binary[cur + rw] && !visited[cur + rw]) {
          visited[cur + rw] = 1;
          queue[qTail++] = cur + rw;
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const size = Math.sqrt(area);
      if (size < safeSide * 0.45 || size > safeSide * 1.95) continue;

      const aspect = bw / bh;
      if (aspect < 0.55 || aspect > 1.85) continue;

      const fillRatio = area / (bw * bh);
      if (fillRatio < 0.47) continue;

      // Reject unbounded background blobs spanning opposite edges of the ROI
      if ((minX === 0 && maxX === rw - 1) || (minY === 0 && maxY === rh - 1)) continue;

      const cx = wxSum / Math.max(1, wSum);
      const cy = wySum / Math.max(1, wSum);
      const dist = Math.hypot(cx - targetLocalX, cy - targetLocalY);
      if (dist > maxSearchDist) continue;

      const centerGray =
        patch[
          Math.min(rh - 1, Math.max(0, Math.round(cy))) * rw +
            Math.min(rw - 1, Math.max(0, Math.round(cx)))
        ];
      const innerMean = gSum / area;
      const contrast = paperBg - innerMean;
      if (contrast < 24 || centerGray > paperBg - 22) continue;

      const sizeErr = Math.abs(size / safeSide - 1);
      const score = -(dist / safeSide) * 1.15 - sizeErr * 0.65 + fillRatio * 0.35;

      if (score > bestScore) {
        bestScore = score;
        bestResult = {
          point: { x: x0 + cx, y: y0 + cy },
          locked: true,
          contrast,
          sidePx: size,
        };
      }
    }
  }

  return bestResult ?? { point: approxPt, locked: false, contrast: dynamicRange, sidePx: safeSide };
}

/**
 * Checks whether a warped/projected normalized coordinate (u, v) corresponds to a detected
 * dark fiducial square blob or a crisp dark square in the grayscale image.
 */
function matchInnerFiducials(
  quad: CornerQuad,
  candidates: CandidateBlob[],
  gray: Uint8Array,
  integral: Float64Array,
  dw: number,
  dh: number
): {
  matchedCount: number;
  matchedNormal: number;
  matchedFlipped: number;
  normalVote: number;
  flippedVote: number;
  orientationScore: number;
} {
  let H;
  try {
    H = computeRectToQuadHomography(1, 1, quad);
  } catch {
    return {
      matchedCount: 0,
      matchedNormal: 0,
      matchedFlipped: 0,
      normalVote: 0,
      flippedVote: 0,
      orientationScore: 0,
    };
  }

  const expectedWidth =
    (Math.hypot(quad.tr.x - quad.tl.x, quad.tr.y - quad.tl.y) +
      Math.hypot(quad.br.x - quad.bl.x, quad.br.y - quad.bl.y)) *
    0.5;
  const expectedFidSize = Math.max(3.5, expectedWidth * (107.4 / 5550.3));
  // Balance keystone residual tolerance (~6px) while preventing cross-match between M1 (0.322) and non-CV1239 markers
  const searchRadius = Math.max(7.2, expectedFidSize * 1.35);

  const innerMarkers = FIDUCIAL_MARKERS.slice(2, 8); // M1L, M1R, M2L, M2R, M3L, M3R
  let matchedNormal = 0;
  let matchedFlipped = 0;
  let blobHitsNormal = 0;
  let blobHitsFlipped = 0;

  const hasDarkSquareNear = (px: number, py: number): 'blob' | 'fallback' | null => {
    for (const c of candidates) {
      const d = Math.hypot(c.cx - px, c.cy - py);
      if (
        d <= searchRadius &&
        c.size >= expectedFidSize * 0.58 &&
        c.size <= expectedFidSize * 1.75 &&
        c.fillRatio >= 0.55 &&
        c.squareness >= 0.64
      ) {
        return 'blob';
      }
    }
    // Fallback direct local contrast check in grayscale buffer (for shadowed/dim fiducials)
    const ix = Math.round(px);
    const iy = Math.round(py);
    if (ix < 4 || iy < 4 || ix >= dw - 4 || iy >= dh - 4) return null;
    const half = Math.max(2, Math.round(expectedFidSize * 0.36));
    const inner = queryBoxMean(integral, dw, dh, ix - half, iy - half, ix + half, iy + half);
    const outer = queryBoxMean(
      integral,
      dw,
      dh,
      ix - half * 3,
      iy - half * 3,
      ix + half * 3,
      iy + half * 3
    );
    return outer - inner > 42 && inner < 145 ? 'fallback' : null;
  };

  for (const m of innerMarkers) {
    const pNorm = applyHomography(H, m.u, m.v);
    const normHit = hasDarkSquareNear(pNorm.x, pNorm.y);
    if (normHit) {
      matchedNormal++;
      if (normHit === 'blob') blobHitsNormal++;
    }

    const pFlip = applyHomography(H, 1 - m.u, 1 - m.v);
    const flipHit = hasDarkSquareNear(pFlip.x, pFlip.y);
    if (flipHit) {
      matchedFlipped++;
      if (flipHit === 'blob') blobHitsFlipped++;
    }
  }
  // Require at least 2 actual square blob detections when matching >=3 inner markers
  if (blobHitsNormal < 2) matchedNormal = Math.min(matchedNormal, blobHitsNormal);
  if (blobHitsFlipped < 2) matchedFlipped = Math.min(matchedFlipped, blobHitsFlipped);

  // Patch-based timing bar check along top-right vs 180°-rotated bottom-left edge
  const countEdgeBars = (u: number, vStart: number, vStep: number): number => {
    let hits = 0;
    for (let i = 0; i < 8; i++) {
      const pt = applyHomography(H, u, vStart + i * vStep);
      const ix = Math.round(pt.x);
      const iy = Math.round(pt.y);
      if (ix < 3 || iy < 3 || ix >= dw - 3 || iy >= dh - 3) continue;
      let minVal = 255;
      for (let oy = -2; oy <= 2; oy++) {
        const row = (iy + oy) * dw;
        for (let ox = -2; ox <= 2; ox++) {
          const v = gray[row + ix + ox];
          if (v < minVal) minVal = v;
        }
      }
      if (minVal < 135) hits++;
    }
    return hits;
  };

  const topRightDark = countEdgeBars(0.996, 0.06, 0.03);
  const botLeftDark = countEdgeBars(0.004, 0.94, -0.03);

  const normalVote = matchedNormal * 3 + (topRightDark > botLeftDark + 1 ? 2 : 0);
  const flippedVote = matchedFlipped * 3 + (botLeftDark > topRightDark + 1 ? 2 : 0);

  return {
    matchedCount: Math.max(matchedNormal, matchedFlipped),
    matchedNormal,
    matchedFlipped,
    normalVote,
    flippedVote,
    orientationScore: normalVote - flippedVote, // < 0 means sheet is upside-down (180°)
  };
}

/**
 * Finds candidate left/right edge endpoints from collinear chains of same-size black squares
 * matching the official CV 1239 intermediate marker ratios (0.322, 0.551, 0.698).
 * Guarantees true sheet corner squares enter the corner pools even when heavy dark desk clutter
 * surrounds the sheet outside its 4 corners.
 */
function findCollinearEdgeEndpoints(
  candidates: CandidateBlob[],
  dw: number,
  dh: number
): CandidateBlob[] {
  if (candidates.length < 4) return [];

  // Prioritize larger square-like blobs with bright paper halos (fiducials are ~1.9x larger in area than bubbles)
  const sorted = [...candidates]
    .sort((a, b) => b.size * (0.6 + b.squareness) - a.size * (0.6 + a.squareness))
    .slice(0, 44);

  const minEdgeLen = Math.min(dw, dh) * 0.28;
  const tRatios = [0.32195, 0.55136, 0.6982];
  const scoredEndpoints = new Map<CandidateBlob, number>();

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      const sMax = Math.max(a.size, b.size);
      const sMin = Math.min(a.size, b.size);
      if (sMax > sMin * 1.65) continue;

      const dist = Math.hypot(b.cx - a.cx, b.cy - a.cy);
      if (dist < minEdgeLen) continue;

      const avgSize = (a.size + b.size) * 0.5;
      const expectedEdgeLen = avgSize / (107.4 / 8009.4);
      if (dist < expectedEdgeLen * 0.45 || dist > expectedEdgeLen * 2.1) continue;

      const tol = Math.max(5.5, dist * 0.032);
      let hitsFwd = 0;
      let hitsRev = 0;

      for (const t of tRatios) {
        const fx = a.cx + (b.cx - a.cx) * t;
        const fy = a.cy + (b.cy - a.cy) * t;
        const rx = a.cx + (b.cx - a.cx) * (1 - t);
        const ry = a.cy + (b.cy - a.cy) * (1 - t);

        let foundF = false;
        let foundR = false;
        for (let k = 0; k < sorted.length; k++) {
          if (k === i || k === j) continue;
          const c = sorted[k];
          if (c.size < avgSize * 0.55 || c.size > avgSize * 1.7) continue;
          if (!foundF && Math.hypot(c.cx - fx, c.cy - fy) <= tol) foundF = true;
          if (!foundR && Math.hypot(c.cx - rx, c.cy - ry) <= tol) foundR = true;
          if (foundF && foundR) break;
        }
        if (foundF) hitsFwd++;
        if (foundR) hitsRev++;
      }

      const bestHits = Math.max(hitsFwd, hitsRev);
      if (bestHits >= 2) {
        const weight = bestHits * 10 + (a.haloMinContrast + b.haloMinContrast) * 0.02;
        scoredEndpoints.set(a, Math.max(scoredEndpoints.get(a) ?? 0, weight));
        scoredEndpoints.set(b, Math.max(scoredEndpoints.get(b) ?? 0, weight));
      }
    }
  }

  return [...scoredEndpoints.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([blob]) => blob);
}

/**
 * Robust, frame-free 4-corner black-square fiducial detector for CV 1239 answer sheets.
 *
 * Pipeline:
 *  1. Relative adaptive thresholding + 4-side white-paper halo check (rejects desk clutter & glare).
 *  2. Dual-source corner pools (collinear 5-marker edge chains + paper-halo-verified extremes + global extremes).
 *  3. Geometric 4-corner search verified against all 6 intermediate CV 1239 black squares.
 *  4. 3-corner geometric recovery fallback if 1 outer corner square is covered by a finger/glare.
 *  5. Full-resolution sub-pixel centroid lock (`refineCornerSquareSubpixel`) directly on the original RGBA pixels.
 */
export function detectFiducialCorners(
  rgbaData: Uint8ClampedArray,
  width: number,
  height: number,
  options: DetectFiducialOptions = {}
): CornerDetectionResult {
  const mode: FiducialDetectionMode = options.mode ?? 'auto';
  const allow180Flip = mode === 'four_corners_black' ? false : (options.allow180Flip ?? true);
  const hasExplicitAspect =
    typeof options.expectedAspectRatio === 'number' && Number.isFinite(options.expectedAspectRatio);
  const targetAspect = hasExplicitAspect ? options.expectedAspectRatio! : SHEET_ASPECT_RATIO;

  const scale = Math.min(1, 680 / Math.max(width, height));
  const dw = Math.max(100, Math.round(width * scale));
  const dh = Math.max(100, Math.round(height * scale));

  const gray = new Uint8Array(dw * dh);
  const bgSamples: number[] = [];
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const p = (sy * width + sx) * 4;
      const rawG = (rgbaData[p] * 77 + rgbaData[p + 1] * 150 + rgbaData[p + 2] * 29) >> 8;
      const a = rgbaData[p + 3];
      const g = a === 255 ? rawG : ((rawG * a + 255 * (255 - a)) / 255) | 0;
      gray[y * dw + x] = g;
      if ((y & 7) === 0 && (x & 7) === 0) bgSamples.push(g);
    }
  }

  bgSamples.sort((a, b) => a - b);
  const paperEst = bgSamples[Math.floor(bgSamples.length * 0.85)] ?? 220;

  const integral = buildIntegralImage(gray, dw, dh);
  const allCandidates = extractFiducialCandidates(gray, integral, dw, dh);

  // Separate paper-halo-verified square blobs from dark desk clutter outside the white sheet.
  // Use 3-of-4 side paper halo (`halo3Contrast`) so a corner square sitting next to a horizontal
  // header/footer rule still passes while desk clutter (dark on >=2 sides) stays rejected.
  const paperCandidates = allCandidates.filter(
    (c) => c.halo3Contrast >= 26 && c.paperHalo3 >= paperEst * 0.54 && c.fillRatio >= 0.48
  );

  // Detect endpoints of CV 1239 5-marker vertical edges so clutter can NEVER displace true corners
  const edgeEndpoints =
    mode === 'four_corners_black'
      ? []
      : findCollinearEdgeEndpoints(
          paperCandidates.length >= 4 ? paperCandidates : allCandidates,
          dw,
          dh
        );

  const tlSet = new Set<CandidateBlob>();
  const trSet = new Set<CandidateBlob>();
  const blSet = new Set<CandidateBlob>();
  const brSet = new Set<CandidateBlob>();

  // Also seed crisp, solid square-like paper candidates (keep top 48 so sheets with many interior timing squares retain all 4 outer corners)
  const crispSquareCandidates = paperCandidates
    .filter((c) => c.squareness >= 0.65 && c.fillRatio >= 0.54)
    .sort((a, b) => b.size * Math.max(1, b.halo3Contrast) - a.size * Math.max(1, a.halo3Contrast))
    .slice(0, 48);

  const addExtremesFrom = (
    source: CandidateBlob[],
    target: Set<CandidateBlob>,
    fn: (c: CandidateBlob) => number,
    k: number
  ) => {
    const sorted = [...source].sort((a, b) => fn(a) - fn(b));
    for (let i = 0; i < Math.min(k, sorted.length); i++) {
      target.add(sorted[i]);
    }
  };

  const sweepAngles = [
    [0, 3],
    [18, 2],
    [-18, 2],
    [36, 2],
    [-36, 2],
  ] as const;

  for (const [angleDeg, k] of sweepAngles) {
    const rad = (angleDeg * Math.PI) / 180;
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    const rx = (c: CandidateBlob) => c.cx * ca - c.cy * sa;
    const ry = (c: CandidateBlob) => c.cx * sa + c.cy * ca;

    // Source 1: All paper-halo-verified blobs extremes FIRST so outer corners always enter pools even with many inner timing markers
    if (paperCandidates.length >= 3) {
      addExtremesFrom(paperCandidates, tlSet, (c) => rx(c) + ry(c), k);
      addExtremesFrom(paperCandidates, trSet, (c) => -rx(c) + ry(c), k);
      addExtremesFrom(paperCandidates, blSet, (c) => rx(c) - ry(c), k);
      addExtremesFrom(paperCandidates, brSet, (c) => -rx(c) - ry(c), k);
    }

    // Source 2: Crisp square paper-halo-verified blobs
    if (crispSquareCandidates.length >= 3) {
      addExtremesFrom(crispSquareCandidates, tlSet, (c) => rx(c) + ry(c), k);
      addExtremesFrom(crispSquareCandidates, trSet, (c) => -rx(c) + ry(c), k);
      addExtremesFrom(crispSquareCandidates, blSet, (c) => rx(c) - ry(c), k);
      addExtremesFrom(crispSquareCandidates, brSet, (c) => -rx(c) - ry(c), k);
    }

    // Source 3: Global extremes (handles dim/low-contrast corner edge cases)
    addExtremesFrom(allCandidates, tlSet, (c) => rx(c) + ry(c), Math.max(1, k - 1));
    addExtremesFrom(allCandidates, trSet, (c) => -rx(c) + ry(c), Math.max(1, k - 1));
    addExtremesFrom(allCandidates, blSet, (c) => rx(c) - ry(c), Math.max(1, k - 1));
    addExtremesFrom(allCandidates, brSet, (c) => -rx(c) - ry(c), Math.max(1, k - 1));
  }

  // Append collinear edge-chain endpoints AFTER outer extremes so multi-column interior timing chains
  // (e.g. Classic 120-question 4x30 sheets) never crowd out the 4 outer corner squares.
  for (const ep of edgeEndpoints) {
    tlSet.add(ep);
    trSet.add(ep);
    blSet.add(ep);
    brSet.add(ep);
  }

  const tlPool = [...tlSet].slice(0, 18);
  const trPool = [...trSet].slice(0, 18);
  const blPool = [...blSet].slice(0, 18);
  const brPool = [...brSet].slice(0, 18);

  const best: {
    quad: CornerQuad | null;
    score: number;
    innerCount: number;
    wasRotated180: boolean;
    inferredCorner: boolean;
    avgBlobSize: number;
  } = {
    quad: null,
    score: -Infinity,
    innerCount: 0,
    wasRotated180: false,
    inferredCorner: false,
    avgBlobSize: 0,
  };

  const minArea = dw * dh * 0.12;

  const evaluateQuadCandidate = (
    quad: CornerQuad,
    avgBlobSize: number,
    avgSquareness: number,
    avgFillRatio: number,
    avgContrast: number,
    avgHaloContrast: number,
    sizeConsistencyRatio: number,
    isInferred: boolean
  ) => {
    if (!isStrictlyConvexQuad(quad)) return;
    const area = Math.abs(quadSignedArea(quad));
    if (area < minArea) return;

    const topW = Math.hypot(quad.tr.x - quad.tl.x, quad.tr.y - quad.tl.y);
    const botW = Math.hypot(quad.br.x - quad.bl.x, quad.br.y - quad.bl.y);
    const leftH = Math.hypot(quad.bl.x - quad.tl.x, quad.bl.y - quad.tl.y);
    const rightH = Math.hypot(quad.br.x - quad.tr.x, quad.br.y - quad.tr.y);

    const avgW = (topW + botW) * 0.5;
    const avgH = (leftH + rightH) * 0.5;
    if (avgW < dw * 0.25 || avgH < dh * 0.28) return;

    // Trapezoid ratio sanity (opposite edges shouldn't differ by > 1.7x)
    if (Math.max(topW, botW) / Math.max(1, Math.min(topW, botW)) > 1.7) return;
    if (Math.max(leftH, rightH) / Math.max(1, Math.min(leftH, rightH)) > 1.7) return;

    // Diagonal balance check ensures a genuine rectangle under perspective, not skewed internal junk
    const d1 = Math.hypot(quad.br.x - quad.tl.x, quad.br.y - quad.tl.y);
    const d2 = Math.hypot(quad.bl.x - quad.tr.x, quad.bl.y - quad.tr.y);
    const diagRatio = Math.max(d1, d2) / Math.max(1, Math.min(d1, d2));
    if (diagRatio > 1.45) return;

    const ratio = avgH / Math.max(1, avgW);
    const minRatio = mode === 'cv1239' ? 0.95 : 0.52;
    const maxRatio = 2.05;
    if (ratio < minRatio || ratio > maxRatio) return;

    const sizeFraction = avgBlobSize / Math.max(1, avgW);
    if (mode === 'cv1239') {
      const expectedSize = avgW * (107.4 / 5550.3);
      const sizeRatio = avgBlobSize / Math.max(1, expectedSize);
      if (sizeRatio < 0.52 || sizeRatio > 2.05) return;
    } else {
      // Custom 4-corner black squares can be slightly larger or smaller than CV 1239
      if (sizeFraction < 0.0055 || sizeFraction > 0.058) return;
    }

    const ratioDiff =
      hasExplicitAspect || mode === 'cv1239'
        ? Math.abs(ratio - targetAspect)
        : Math.min(Math.abs(ratio - SHEET_ASPECT_RATIO), Math.abs(ratio - 1 / SHEET_ASPECT_RATIO));
    const ratioFitness = 1 - Math.min(1, ratioDiff / 0.65);
    const diagBalanceFitness = 1 - Math.min(1, (diagRatio - 1) / 0.42);
    const consistencyFitness = 1 - Math.min(1, Math.max(0, sizeConsistencyRatio - 1) / 0.6);
    const squareFitness = Math.max(0, Math.min(1, avgSquareness));
    const fillFitness = Math.max(0, Math.min(1, (avgFillRatio - 0.5) / 0.45));
    const contrastFitness = Math.min(1, avgContrast / 120);
    const haloFitness = Math.min(1, Math.max(0, avgHaloContrast) / 100);

    const expectedCv1239Size = avgW * (107.4 / 5550.3);
    const cvSizeRatio = avgBlobSize / Math.max(1, expectedCv1239Size);
    const cvSizeFitness = 1 - Math.min(1, Math.abs(cvSizeRatio - 1) / 0.85);

    const avgCornerHalo = avgHaloContrast + avgContrast * 0; // halo contrast available
    void avgCornerHalo;

    // Sample 5 points inset 3% along each of the 4 quad edges and take the 2nd-brightest probe per edge:
    // true sheet edges always have bright paper gaps even when a bold title sits along the top edge,
    // while desk-clutter quads crossing a dark/beige desk are uniformly dark along that edge.
    const centerX = (quad.tl.x + quad.tr.x + quad.br.x + quad.bl.x) * 0.25;
    const centerY = (quad.tl.y + quad.tr.y + quad.br.y + quad.bl.y) * 0.25;
    const insetPt = (p: Point2D) => ({
      x: p.x + (centerX - p.x) * 0.03,
      y: p.y + (centerY - p.y) * 0.03,
    });
    const iTL = insetPt(quad.tl);
    const iTR = insetPt(quad.tr);
    const iBR = insetPt(quad.br);
    const iBL = insetPt(quad.bl);
    const edgePairs: Array<[Point2D, Point2D]> = [
      [iTL, iTR],
      [iTR, iBR],
      [iBR, iBL],
      [iBL, iTL],
    ];
    let minEdgePaper = 255;
    let sumEdgePaper = 0;
    const edgeSamples = [0, 0, 0, 0, 0];
    for (const [pA, pB] of edgePairs) {
      const ts = [0.18, 0.34, 0.5, 0.66, 0.82];
      for (let ti = 0; ti < 5; ti++) {
        const t = ts[ti];
        const ex = Math.round(pA.x + (pB.x - pA.x) * t);
        const ey = Math.round(pA.y + (pB.y - pA.y) * t);
        edgeSamples[ti] = queryBoxMean(integral, dw, dh, ex - 3, ey - 3, ex + 3, ey + 3);
      }
      edgeSamples.sort((a, b) => a - b);
      // 2nd-brightest of 5 probes ignores isolated bold header text while still penalizing off-sheet desk edges
      const edgeBright = edgeSamples[3];
      if (edgeBright < minEdgePaper) minEdgePaper = edgeBright;
      sumEdgePaper += edgeBright;
    }
    const avgEdgePaper = sumEdgePaper / 4;
    const offSheetEdgePenalty =
      minEdgePaper < paperEst * 0.68
        ? 10 + ((paperEst * 0.68 - minEdgePaper) / Math.max(40, paperEst)) * 12
        : 0;
    const sheetPerimeterBonus = Math.min(1, avgEdgePaper / Math.max(120, paperEst)) * 2.2;

    const baseGeomScore =
      ratioFitness * 2.2 +
      diagBalanceFitness * 1.2 +
      consistencyFitness * 1.5 +
      squareFitness * 1.2 +
      fillFitness * 1.4 +
      contrastFitness * 0.6 +
      haloFitness * 1.4 +
      sheetPerimeterBonus +
      (area / (dw * dh)) * 1.8 -
      offSheetEdgePenalty -
      (isInferred ? 2.2 : 0);

    // Check if strong paper-verified square blobs exist clearly OUTSIDE this quad (meaning quad is an interior sub-quad!)
    // Require bright paper halo relative to paperEst & sheet edge so medium-bright desk clutter never displaces true corners
    const padOut = Math.max(8, avgBlobSize * 1.4);
    const qMinX = Math.min(quad.tl.x, quad.tr.x, quad.br.x, quad.bl.x) - padOut;
    const qMaxX = Math.max(quad.tl.x, quad.tr.x, quad.br.x, quad.bl.x) + padOut;
    const qMinY = Math.min(quad.tl.y, quad.tr.y, quad.br.y, quad.bl.y) - padOut;
    const qMaxY = Math.max(quad.tl.y, quad.tr.y, quad.br.y, quad.bl.y) + padOut;
    const outsideHaloFloor = Math.max(paperEst * 0.68, avgEdgePaper * 0.8);
    let strongOutsideOnPaper = 0;
    for (const c of paperCandidates) {
      if (
        c.size >= avgBlobSize * 0.85 &&
        c.squareness >= 0.68 &&
        c.fillRatio >= 0.62 &&
        c.halo3Contrast >= 40 &&
        c.paperHalo3 >= outsideHaloFloor &&
        (c.cx < qMinX || c.cx > qMaxX || c.cy < qMinY || c.cy > qMaxY)
      ) {
        strongOutsideOnPaper++;
      }
    }
    const interiorSubQuadPenalty =
      strongOutsideOnPaper >= 2
        ? 12 + strongOutsideOnPaper * 2
        : strongOutsideOnPaper === 1
          ? 5.5
          : 0;

    if (mode === 'four_corners_black') {
      if (isInferred && avgHaloContrast < 28) return;
      const fourCornerScore = baseGeomScore - interiorSubQuadPenalty;
      if (fourCornerScore > best.score) {
        best.score = fourCornerScore;
        best.innerCount = 0;
        best.wasRotated180 = false;
        best.inferredCorner = isInferred;
        best.avgBlobSize = avgBlobSize;
        best.quad = quad;
      }
      return;
    }

    if (baseGeomScore - interiorSubQuadPenalty + 22.5 <= best.score) return;

    // CV 1239 is strictly portrait (~1.48 aspect); never award CV 1239 inner-marker bonus on landscape quads.
    const isPortraitForCv = ratio >= 1.05;
    const innerCheck = isPortraitForCv
      ? matchInnerFiducials(quad, allCandidates, gray, integral, dw, dh)
      : { matchedCount: 0, matchedNormal: 0, matchedFlipped: 0, normalVote: 0, flippedVote: 0 };
    if (isInferred && innerCheck.matchedCount < 4) return;
    if (mode === 'cv1239' && innerCheck.matchedCount < 2) return;

    // Require >=3 inner markers (or explicit cv1239 mode) and no larger outer corner squares outside quad
    // before awarding CV1239 inner-marker bonus; prevents filled student bubbles from beating outer corners.
    const allowCvBonus = isPortraitForCv && (strongOutsideOnPaper < 2 || mode === 'cv1239');
    const cvBonus = !allowCvBonus
      ? 0
      : mode === 'cv1239'
        ? innerCheck.matchedCount * 3.5 + cvSizeFitness * 1.2
        : innerCheck.matchedCount >= 4
          ? innerCheck.matchedCount * 3.5 + cvSizeFitness * 1.2
          : innerCheck.matchedCount === 3 &&
              strongOutsideOnPaper === 0 &&
              sizeConsistencyRatio <= 1.55 &&
              avgSquareness >= 0.65
            ? 2.5 + cvSizeFitness * 0.8
            : 0;

    const totalScore = baseGeomScore - interiorSubQuadPenalty + cvBonus;

    if (totalScore > best.score) {
      // Strict 180-deg flip guard: NEVER flip unless strong CV 1239 inner-marker evidence proves upside-down!
      const decisivelyFlipped =
        allow180Flip &&
        allowCvBonus &&
        innerCheck.matchedFlipped >= 4 &&
        innerCheck.flippedVote >= innerCheck.normalVote + 4;

      best.score = totalScore;
      best.innerCount =
        allowCvBonus && (innerCheck.matchedCount >= 3 || mode === 'cv1239')
          ? innerCheck.matchedCount
          : 0;
      best.wasRotated180 = decisivelyFlipped;
      best.inferredCorner = isInferred;
      best.avgBlobSize = avgBlobSize;
      best.quad = decisivelyFlipped
        ? { tl: quad.br, tr: quad.bl, br: quad.tl, bl: quad.tr }
        : quad;
    }
  };

  // Pass 1: Direct 4-corner black-square search
  if (tlPool.length > 0 && trPool.length > 0 && blPool.length > 0 && brPool.length > 0) {
    for (const bTL of tlPool) {
      for (const bTR of trPool) {
        if (bTR === bTL) continue;
        for (const bBR of brPool) {
          if (bBR === bTL || bBR === bTR) continue;
          for (const bBL of blPool) {
            if (bBL === bTL || bBL === bTR || bBL === bBR) continue;

            // Size consistency across the 4 corner fiducials (allowing perspective foreshortening)
            const sMin = Math.min(bTL.size, bTR.size, bBR.size, bBL.size);
            const sMax = Math.max(bTL.size, bTR.size, bBR.size, bBL.size);
            const consistencyRatio = sMax / Math.max(1, sMin);
            if (consistencyRatio > 2.05) continue;

            const quad = orderQuadCorners([
              { x: bTL.cx, y: bTL.cy },
              { x: bTR.cx, y: bTR.cy },
              { x: bBR.cx, y: bBR.cy },
              { x: bBL.cx, y: bBL.cy },
            ]);

            evaluateQuadCandidate(
              quad,
              (bTL.size + bTR.size + bBR.size + bBL.size) * 0.25,
              (bTL.squareness + bTR.squareness + bBR.squareness + bBL.squareness) * 0.25,
              (bTL.fillRatio + bTR.fillRatio + bBR.fillRatio + bBL.fillRatio) * 0.25,
              (bTL.contrast + bTR.contrast + bBR.contrast + bBL.contrast) * 0.25,
              (bTL.halo3Contrast + bTR.halo3Contrast + bBR.halo3Contrast + bBL.halo3Contrast) * 0.25,
              consistencyRatio,
              false
            );
          }
        }
      }
    }
  }

  // Pass 2: 3-corner geometric recovery fallback when 1 outer corner black square is glared/covered
  // Triggered in CV 1239 / auto mode when Pass 1 did not verify 5/6 intermediate markers,
  // or in four_corners_black only if Pass 1 failed to find a valid 4-corner quad.
  const shouldRunThreeCornerFallback =
    mode === 'four_corners_black' ? !best.quad : !best.quad || best.innerCount < 5;

  if (shouldRunThreeCornerFallback) {
    const pTL = tlPool.slice(0, 7);
    const pTR = trPool.slice(0, 7);
    const pBR = brPool.slice(0, 7);
    const pBL = blPool.slice(0, 7);
    const inBounds = (pt: Point2D) =>
      pt.x >= -dw * 0.08 && pt.x <= dw * 1.08 && pt.y >= -dh * 0.08 && pt.y <= dh * 1.08;

    const tryThreeCorners = (
      aPool: CandidateBlob[],
      bPool: CandidateBlob[],
      cPool: CandidateBlob[],
      predictMissing: (a: CandidateBlob, b: CandidateBlob, c: CandidateBlob) => Point2D
    ) => {
      for (const a of aPool) {
        for (const b of bPool) {
          if (b === a) continue;
          for (const c of cPool) {
            if (c === a || c === b) continue;
            const sMin = Math.min(a.size, b.size, c.size);
            const sMax = Math.max(a.size, b.size, c.size);
            const consistencyRatio = sMax / Math.max(1, sMin);
            if (consistencyRatio > 1.9) continue;

            const dPt = predictMissing(a, b, c);
            if (!inBounds(dPt)) continue;

            const quad = orderQuadCorners([
              { x: a.cx, y: a.cy },
              { x: b.cx, y: b.cy },
              { x: c.cx, y: c.cy },
              dPt,
            ]);

            evaluateQuadCandidate(
              quad,
              (a.size + b.size + c.size) / 3,
              (a.squareness + b.squareness + c.squareness) / 3,
              (a.fillRatio + b.fillRatio + c.fillRatio) / 3,
              (a.contrast + b.contrast + c.contrast) / 3,
              (a.halo3Contrast + b.halo3Contrast + c.halo3Contrast) / 3,
              consistencyRatio,
              true
            );
          }
        }
      }
    };

    // Missing BR: predict from TL, TR, BL -> BR = TR + BL - TL
    tryThreeCorners(pTL, pTR, pBL, (tl, tr, bl) => ({
      x: tr.cx + bl.cx - tl.cx,
      y: tr.cy + bl.cy - tl.cy,
    }));
    // Missing BL: predict from TL, TR, BR -> BL = TL + BR - TR
    tryThreeCorners(pTL, pTR, pBR, (tl, tr, br) => ({
      x: tl.cx + br.cx - tr.cx,
      y: tl.cy + br.cy - tr.cy,
    }));
    // Missing TR: predict from TL, BL, BR -> TR = TL + BR - BL
    tryThreeCorners(pTL, pBL, pBR, (tl, bl, br) => ({
      x: tl.cx + br.cx - bl.cx,
      y: tl.cy + br.cy - bl.cy,
    }));
    // Missing TL: predict from TR, BL, BR -> TL = TR + BL - BR
    tryThreeCorners(pTR, pBL, pBR, (tr, bl, br) => ({
      x: tr.cx + bl.cx - br.cx,
      y: tr.cy + bl.cy - br.cy,
    }));
  }

  const acceptDetection =
    best.quad !== null &&
    (mode === 'four_corners_black'
      ? best.score > 4.2
      : best.innerCount >= 2 || best.score > 5.0);

  if (acceptDetection && best.quad) {
    const bq = best.quad;
    const coarseQuad: CornerQuad = {
      tl: { x: (bq.tl.x + 0.5) / scale, y: (bq.tl.y + 0.5) / scale },
      tr: { x: (bq.tr.x + 0.5) / scale, y: (bq.tr.y + 0.5) / scale },
      br: { x: (bq.br.x + 0.5) / scale, y: (bq.br.y + 0.5) / scale },
      bl: { x: (bq.bl.x + 0.5) / scale, y: (bq.bl.y + 0.5) / scale },
    };

    // Pass 3: Full-resolution sub-pixel black-square centroid lock directly on the source RGBA pixels!
    // Uses dynamic measured corner square size so custom 4-corner sheets lock just as tightly as CV 1239.
    const fullAvgW =
      (Math.hypot(coarseQuad.tr.x - coarseQuad.tl.x, coarseQuad.tr.y - coarseQuad.tl.y) +
        Math.hypot(coarseQuad.br.x - coarseQuad.bl.x, coarseQuad.br.y - coarseQuad.bl.y)) *
      0.5;
    const expectedSideFull = Math.max(
      8,
      best.avgBlobSize > 0 ? best.avgBlobSize / scale : fullAvgW * (107.4 / 5550.3)
    );

    const refTL = refineCornerSquareSubpixel(rgbaData, width, height, coarseQuad.tl, expectedSideFull);
    const refTR = refineCornerSquareSubpixel(rgbaData, width, height, coarseQuad.tr, expectedSideFull);
    const refBR = refineCornerSquareSubpixel(rgbaData, width, height, coarseQuad.br, expectedSideFull);
    const refBL = refineCornerSquareSubpixel(rgbaData, width, height, coarseQuad.bl, expectedSideFull);

    const refinedCornersCount =
      (refTL.locked ? 1 : 0) +
      (refTR.locked ? 1 : 0) +
      (refBR.locked ? 1 : 0) +
      (refBL.locked ? 1 : 0);

    const refinedQuad: CornerQuad = {
      tl: refTL.point,
      tr: refTR.point,
      br: refBR.point,
      bl: refBL.point,
    };

    // Guard against refinement breaking quad convexity
    const finalQuad = isStrictlyConvexQuad(refinedQuad) ? refinedQuad : coarseQuad;

    const quality: CornerDetectionResult['alignmentQuality'] =
      (best.innerCount >= 4 && refinedCornersCount >= 3) ||
      (best.innerCount === 0 && !best.inferredCorner && refinedCornersCount >= 4)
        ? 'excellent'
        : 'good';
    const confidenceScore = Math.min(
      1,
      (best.innerCount > 0 ? 0.48 + best.innerCount * 0.065 : 0.62) +
        refinedCornersCount * 0.045 -
        (best.inferredCorner ? 0.06 : 0)
    );

    return {
      quad: finalQuad,
      autoDetected: true,
      foundCount: best.inferredCorner && refinedCornersCount < 4 ? 3 : 4,
      verifiedInnerMarkers: best.innerCount,
      wasRotated180: best.wasRotated180,
      alignmentQuality: quality,
      confidenceScore: Math.round(confidenceScore * 100) / 100,
      refinedCornersCount,
      inferredCorner: best.inferredCorner && refinedCornersCount < 4,
    };
  }

  // Fallback 1: White paper contour on darker desk OR large printed outer border frame
  const paperOrFrameQuad = detectPaperOrFrameQuad(
    gray,
    dw,
    dh,
    paperEst,
    hasExplicitAspect || mode === 'cv1239' ? targetAspect : null
  );
  if (paperOrFrameQuad) {
    const fullQuad: CornerQuad = {
      tl: { x: (paperOrFrameQuad.tl.x + 0.5) / scale, y: (paperOrFrameQuad.tl.y + 0.5) / scale },
      tr: { x: (paperOrFrameQuad.tr.x + 0.5) / scale, y: (paperOrFrameQuad.tr.y + 0.5) / scale },
      br: { x: (paperOrFrameQuad.br.x + 0.5) / scale, y: (paperOrFrameQuad.br.y + 0.5) / scale },
      bl: { x: (paperOrFrameQuad.bl.x + 0.5) / scale, y: (paperOrFrameQuad.bl.y + 0.5) / scale },
    };
    return {
      quad: fullQuad,
      autoDetected: true,
      foundCount: 4,
      verifiedInnerMarkers: 0,
      wasRotated180: false,
      alignmentQuality: 'good',
      confidenceScore: 0.72,
      refinedCornersCount: 0,
      inferredCorner: false,
    };
  }

  // Fallback proportional frame matching sheet ratio
  const fallbackMarginX = width * 0.05;
  const fallbackMarginY = height * 0.03;
  return {
    quad: {
      tl: { x: fallbackMarginX, y: fallbackMarginY },
      tr: { x: width - fallbackMarginX, y: fallbackMarginY },
      br: { x: width - fallbackMarginX, y: height - fallbackMarginY },
      bl: { x: fallbackMarginX, y: height - fallbackMarginY },
    },
    autoDetected: false,
    foundCount: Math.min(3, allCandidates.length),
    verifiedInnerMarkers: 0,
    wasRotated180: false,
    alignmentQuality: 'manual',
    confidenceScore: 0.3,
    refinedCornersCount: 0,
    inferredCorner: false,
  };
}

/**
 * Fallback frame detector when black corner squares are absent:
 * 1) Finds a large bright white paper sheet against a darker desk background, OR
 * 2) Finds a large crisp dark outer border rectangle printed on a white page.
 */
function detectPaperOrFrameQuad(
  gray: Uint8Array,
  dw: number,
  dh: number,
  paperEst: number,
  targetAspect: number | null
): CornerQuad | null {
  const totalPx = dw * dh;

  // Attempt A: White paper silhouette against darker desk
  const borderSamples: number[] = [];
  for (let x = 0; x < dw; x += 4) {
    borderSamples.push(gray[x], gray[(dh - 1) * dw + x]);
  }
  for (let y = 0; y < dh; y += 4) {
    borderSamples.push(gray[y * dw], gray[y * dw + (dw - 1)]);
  }
  borderSamples.sort((a, b) => a - b);
  const borderMedian = borderSamples[Math.floor(borderSamples.length * 0.45)] ?? paperEst;

  if (paperEst - borderMedian >= 24) {
    const cut = borderMedian + (paperEst - borderMedian) * 0.55;
    const mask = new Uint8Array(totalPx);
    for (let i = 0; i < totalPx; i++) {
      if (gray[i] >= cut) mask[i] = 1;
    }
    const visited = new Uint8Array(totalPx);
    const queue = new Int32Array(totalPx);
    let bestComponentPts: Point2D[] = [];
    let bestArea = 0;

    for (let y = 2; y < dh - 2; y += 2) {
      for (let x = 2; x < dw - 2; x += 2) {
        const start = y * dw + x;
        if (!mask[start] || visited[start]) continue;
        let qh = 0;
        let qt = 0;
        queue[qt++] = start;
        visited[start] = 1;
        const pts: Point2D[] = [];
        let area = 0;

        while (qh < qt) {
          const cur = queue[qh++];
          const cy = (cur / dw) | 0;
          const cx = cur - cy * dw;
          area++;
          if ((cx & 1) === 0 && (cy & 1) === 0) {
            pts.push({ x: cx, y: cy });
          }
          if (cx > 0 && mask[cur - 1] && !visited[cur - 1]) {
            visited[cur - 1] = 1;
            queue[qt++] = cur - 1;
          }
          if (cx + 1 < dw && mask[cur + 1] && !visited[cur + 1]) {
            visited[cur + 1] = 1;
            queue[qt++] = cur + 1;
          }
          if (cy > 0 && mask[cur - dw] && !visited[cur - dw]) {
            visited[cur - dw] = 1;
            queue[qt++] = cur - dw;
          }
          if (cy + 1 < dh && mask[cur + dw] && !visited[cur + dw]) {
            visited[cur + dw] = 1;
            queue[qt++] = cur + dw;
          }
        }

        if (area > bestArea) {
          bestArea = area;
          bestComponentPts = pts;
        }
      }
    }

    if (bestArea >= totalPx * 0.2 && bestArea <= totalPx * 0.94 && bestComponentPts.length >= 20) {
      let tl = bestComponentPts[0];
      let tr = bestComponentPts[0];
      let br = bestComponentPts[0];
      let bl = bestComponentPts[0];
      let minSum = Infinity;
      let maxSum = -Infinity;
      let minDiff = Infinity;
      let maxDiff = -Infinity;

      for (const p of bestComponentPts) {
        const s = p.x + p.y;
        const d = p.y - p.x;
        if (s < minSum) {
          minSum = s;
          tl = p;
        }
        if (s > maxSum) {
          maxSum = s;
          br = p;
        }
        if (d < minDiff) {
          minDiff = d;
          tr = p;
        }
        if (d > maxDiff) {
          maxDiff = d;
          bl = p;
        }
      }

      const cand = orderQuadCorners([tl, tr, br, bl]);
      if (isStrictlyConvexQuad(cand)) {
        const topW = Math.hypot(cand.tr.x - cand.tl.x, cand.tr.y - cand.tl.y);
        const botW = Math.hypot(cand.br.x - cand.bl.x, cand.br.y - cand.bl.y);
        const leftH = Math.hypot(cand.bl.x - cand.tl.x, cand.bl.y - cand.tl.y);
        const rightH = Math.hypot(cand.br.x - cand.tr.x, cand.br.y - cand.tr.y);
        const avgW = (topW + botW) * 0.5;
        const avgH = (leftH + rightH) * 0.5;
        const ratio = avgH / Math.max(1, avgW);
        const ratioDelta =
          targetAspect !== null
            ? Math.abs(ratio - targetAspect)
            : Math.min(Math.abs(ratio - SHEET_ASPECT_RATIO), Math.abs(ratio - 1 / SHEET_ASPECT_RATIO));
        if (
          Math.abs(quadSignedArea(cand)) >= totalPx * 0.18 &&
          ratio >= 0.52 &&
          ratio <= 2.05 &&
          ratioDelta <= 0.6
        ) {
          return cand;
        }
      }
    }
  }

  // Attempt B: Crisp large dark outer border frame printed inside white sheet
  const darkCut = Math.min(180, paperEst - 35);
  const visitedDark = new Uint8Array(totalPx);
  const queueDark = new Int32Array(totalPx);
  for (let y = 1; y < dh - 1; y += 2) {
    for (let x = 1; x < dw - 1; x += 2) {
      const start = y * dw + x;
      if (gray[start] > darkCut || visitedDark[start]) continue;
      let qh = 0;
      let qt = 0;
      queueDark[qt++] = start;
      visitedDark[start] = 1;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (qh < qt) {
        const cur = queueDark[qh++];
        const cy = (cur / dw) | 0;
        const cx = cur - cy * dw;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (cx > 0 && gray[cur - 1] <= darkCut && !visitedDark[cur - 1]) {
          visitedDark[cur - 1] = 1;
          queueDark[qt++] = cur - 1;
        }
        if (cx + 1 < dw && gray[cur + 1] <= darkCut && !visitedDark[cur + 1]) {
          visitedDark[cur + 1] = 1;
          queueDark[qt++] = cur + 1;
        }
        if (cy > 0 && gray[cur - dw] <= darkCut && !visitedDark[cur - dw]) {
          visitedDark[cur - dw] = 1;
          queueDark[qt++] = cur - dw;
        }
        if (cy + 1 < dh && gray[cur + dw] <= darkCut && !visitedDark[cur + dw]) {
          visitedDark[cur + dw] = 1;
          queueDark[qt++] = cur + dw;
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw >= dw * 0.55 && bh >= dh * 0.55 && area < bw * bh * 0.18) {
        return {
          tl: { x: minX, y: minY },
          tr: { x: maxX, y: minY },
          br: { x: maxX, y: maxY },
          bl: { x: minX, y: maxY },
        };
      }
    }
  }

  return null;
}

/**
 * Refines residual local drift (from slight paper curl or iPhone wide-angle barrel distortion)
 * by locating all 10 black fiducial squares inside the warped grayscale image to sub-pixel precision.
 */
function measureBandDrift(
  gray: Uint8Array,
  imgW: number,
  imgH: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number
): Array<{ v: number; duL: number; dvL: number; duR: number; dvR: number }> {
  const integral = buildIntegralImage(gray, imgW, imgH);
  const searchPx = 14;
  const fidHalf = Math.max(6, Math.round((innerW * (107.4 / 5550.3)) * 0.42));

  const findLocalShift = (u: number, v: number): { du: number; dv: number } => {
    const cx = offsetX + u * innerW;
    const cy = offsetY + v * innerH;
    const icx = Math.round(cx);
    const icy = Math.round(cy);

    let bestMean = 255;
    let bestDx = 0;
    let bestDy = 0;

    // Fast O(1) integral-image search across the local neighborhood
    for (let dy = -searchPx; dy <= searchPx; dy += 2) {
      for (let dx = -searchPx; dx <= searchPx; dx += 2) {
        const px = icx + dx;
        const py = icy + dy;
        if (px - fidHalf < 0 || py - fidHalf < 0 || px + fidHalf >= imgW || py + fidHalf >= imgH) {
          continue;
        }
        const mean = queryBoxMean(
          integral,
          imgW,
          imgH,
          px - fidHalf,
          py - fidHalf,
          px + fidHalf,
          py + fidHalf
        );
        if (mean < bestMean) {
          bestMean = mean;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    const peakX = icx + bestDx;
    const peakY = icy + bestDy;
    const outerHalf = fidHalf * 3;
    const outerMean = queryBoxMean(
      integral,
      imgW,
      imgH,
      peakX - outerHalf,
      peakY - outerHalf,
      peakX + outerHalf,
      peakY + outerHalf
    );

    // Require genuine relative contrast so occluded/white-out fiducials don't introduce bogus drift
    if (outerMean - bestMean < 24 || bestMean > 170) return { du: 0, dv: 0 };

    // Sub-pixel darkness-weighted centroid inside the located black square
    const pad = fidHalf + 2;
    const xMin = Math.max(0, peakX - pad);
    const xMax = Math.min(imgW - 1, peakX + pad);
    const yMin = Math.max(0, peakY - pad);
    const yMax = Math.min(imgH - 1, peakY + pad);
    const cutLevel = bestMean + (outerMean - bestMean) * 0.48;

    let wSum = 0;
    let wxSum = 0;
    let wySum = 0;
    for (let py = yMin; py <= yMax; py++) {
      const rowOff = py * imgW;
      for (let px = xMin; px <= xMax; px++) {
        const val = gray[rowOff + px];
        if (val <= cutLevel) {
          const w = Math.max(1, outerMean - val);
          wSum += w;
          wxSum += px * w;
          wySum += py * w;
        }
      }
    }

    if (wSum <= 0) return { du: bestDx / innerW, dv: bestDy / innerH };
    const subX = wxSum / wSum;
    const subY = wySum / wSum;
    return { du: (subX - cx) / innerW, dv: (subY - cy) / innerH };
  };

  const pairs = [
    { v: 0, l: FIDUCIAL_MARKERS[0], r: FIDUCIAL_MARKERS[1] },
    { v: 0.32195, l: FIDUCIAL_MARKERS[2], r: FIDUCIAL_MARKERS[3] },
    { v: 0.55136, l: FIDUCIAL_MARKERS[4], r: FIDUCIAL_MARKERS[5] },
    { v: 0.6982, l: FIDUCIAL_MARKERS[6], r: FIDUCIAL_MARKERS[7] },
    { v: 1.0, l: FIDUCIAL_MARKERS[8], r: FIDUCIAL_MARKERS[9] },
  ];

  return pairs.map((p) => {
    const sl = findLocalShift(p.l.u, p.l.v);
    const sr = findLocalShift(p.r.u, p.r.v);
    return { v: p.v, duL: sl.du, dvL: sl.dv, duR: sr.du, dvR: sr.dv };
  });
}

function applyBandCorrection(
  bands: Array<{ v: number; duL: number; dvL: number; duR: number; dvR: number }>,
  u: number,
  v: number
): { u: number; v: number } {
  let b0 = bands[0];
  let b1 = bands[bands.length - 1];
  for (let i = 0; i < bands.length - 1; i++) {
    if (v >= bands[i].v && v <= bands[i + 1].v) {
      b0 = bands[i];
      b1 = bands[i + 1];
      break;
    }
  }
  const tV = b1.v > b0.v ? (v - b0.v) / (b1.v - b0.v) : 0;
  const duL = b0.duL + (b1.duL - b0.duL) * tV;
  const dvL = b0.dvL + (b1.dvL - b0.dvL) * tV;
  const duR = b0.duR + (b1.duR - b0.duR) * tV;
  const dvR = b0.dvR + (b1.dvR - b0.dvR) * tV;

  const tU = Math.max(0, Math.min(1, u));
  return {
    u: u + duL + (duR - duL) * tU,
    v: v + dvL + (dvR - dvL) * tU,
  };
}

/**
 * Samples a single circular bubble in a warped grayscale image with local ring paper subtraction.
 */
export function sampleBubbleDarkness(
  gray: Uint8Array,
  imgW: number,
  imgH: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number,
  u: number,
  v: number,
  ru: number,
  rv: number
): BubbleSample {
  const cx = offsetX + u * innerW;
  const cy = offsetY + v * innerH;
  const rx = Math.max(3, ru * innerW);
  const ry = Math.max(3, rv * innerH);

  const rInnerX = rx * 0.7;
  const rInnerY = ry * 0.7;
  const xMinIn = Math.max(0, Math.floor(cx - rInnerX));
  const xMaxIn = Math.min(imgW - 1, Math.ceil(cx + rInnerX));
  const yMinIn = Math.max(0, Math.floor(cy - rInnerY));
  const yMaxIn = Math.min(imgH - 1, Math.ceil(cy + rInnerY));

  let innerSum = 0;
  let innerCount = 0;
  for (let y = yMinIn; y <= yMaxIn; y++) {
    const ny = (y - cy) / rInnerY;
    for (let x = xMinIn; x <= xMaxIn; x++) {
      const nx = (x - cx) / rInnerX;
      if (nx * nx + ny * ny <= 1) {
        innerSum += gray[y * imgW + x];
        innerCount++;
      }
    }
  }
  const innerMean = innerCount > 0 ? innerSum / innerCount : 255;

  const rOutMaxX = rx * 2.05;
  const rOutMaxY = ry * 2.05;
  const xMinOut = Math.max(0, Math.floor(cx - rOutMaxX));
  const xMaxOut = Math.min(imgW - 1, Math.ceil(cx + rOutMaxX));
  const yMinOut = Math.max(0, Math.floor(cy - rOutMaxY));
  const yMaxOut = Math.min(imgH - 1, Math.ceil(cy + rOutMaxY));

  const ringPixels: number[] = [];
  for (let y = yMinOut; y <= yMaxOut; y += 2) {
    const ny = (y - cy) / ry;
    for (let x = xMinOut; x <= xMaxOut; x += 2) {
      const nx = (x - cx) / rx;
      const d2 = nx * nx + ny * ny;
      if (d2 >= 1.35 * 1.35 && d2 <= 2.05 * 2.05) {
        ringPixels.push(gray[y * imgW + x]);
      }
    }
  }

  let ringMean = 240;
  if (ringPixels.length > 0) {
    ringPixels.sort((a, b) => b - a);
    const topCount = Math.max(1, Math.floor(ringPixels.length * 0.6));
    let rSum = 0;
    for (let i = 0; i < topCount; i++) rSum += ringPixels[i];
    ringMean = rSum / topCount;
  }

  const denom = Math.max(55, ringMean);
  const fillScore = Math.max(0, Math.min(1, (ringMean - innerMean) / denom));

  return { u, v, ru, rv, fillScore, innerMean, ringMean };
}

/**
 * Classifies a mutually-exclusive bubble group into winning index, 'MULTI', or null (blank).
 */
export function classifyBubbleGroup(
  scores: number[],
  absThreshold = 0.24,
  marginThreshold = 0.11
): { index: number | 'MULTI' | null; confidence: number } {
  if (scores.length === 0) return { index: null, confidence: 1 };

  let bestIdx = 0;
  let bestVal = scores[0];
  let secondVal = -1;

  for (let i = 1; i < scores.length; i++) {
    const s = scores[i];
    if (s > bestVal) {
      secondVal = bestVal;
      bestVal = s;
      bestIdx = i;
    } else if (s > secondVal) {
      secondVal = s;
    }
  }

  if (bestVal < absThreshold) {
    return { index: null, confidence: Math.max(0.5, 1 - bestVal / absThreshold) };
  }

  if (secondVal >= absThreshold + 0.08 && bestVal - secondVal < marginThreshold) {
    return { index: 'MULTI', confidence: 0.4 };
  }

  const gap = secondVal >= 0 ? bestVal - secondVal : bestVal;
  if (gap < 0.085) {
    return { index: null, confidence: 0.55 };
  }

  return { index: bestIdx, confidence: Math.min(1, 0.5 + gap * 1.4) };
}

/**
 * Reads all SBD, Mã đề, Phần I, Phần II, and Phần III bubbles from a perspective-warped RGBA buffer,
 * applying piecewise intermediate-fiducial drift correction to handle paper curl & wide-angle distortion.
 */
export function analyzeWarpedSheetRgba(
  warpedData: Uint8ClampedArray,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  innerW: number,
  innerH: number,
  config: ExamConfig,
  sensitivity = 0.24,
  autoCalibrate = false
): DetectedSheetData {
  const gray = rgbaToGrayscale(warpedData, width, height);
  const bands = measureBandDrift(gray, width, height, offsetX, offsetY, innerW, innerH);
  const warnings: string[] = [];
  let confSum = 0;
  let confCount = 0;

  const sample = (u: number, v: number, ru: number, rv: number) => {
    const adj = applyBandCorrection(bands, u, v);
    return sampleBubbleDarkness(
      gray,
      width,
      height,
      offsetX,
      offsetY,
      innerW,
      innerH,
      adj.u,
      adj.v,
      ru,
      rv
    ).fillScore;
  };

  // Pass 1: Sample all bubble score groups so optional auto-threshold calibration can inspect the full sheet distribution
  const sbdGroups: number[][] = SBD_COLS_U.map((colU) => {
    const scores = SBD_ROWS_V.map((v) => sample(colU, v, SBD_RADIUS_U, SBD_RADIUS_V));
    const sorted = [...scores].sort((a, b) => a - b);
    const baseline = sorted[Math.floor(sorted.length * 0.4)] ?? 0;
    return scores.map((s) => Math.max(0, s - baseline * 0.85));
  });

  const examCodeGroups: number[][] = EXAM_CODE_COLS_U.map((colU) => {
    const scores = EXAM_CODE_ROWS_V.map((v) => sample(colU, v, EXAM_CODE_RADIUS_U, EXAM_CODE_RADIUS_V));
    const sorted = [...scores].sort((a, b) => a - b);
    const baseline = sorted[Math.floor(sorted.length * 0.4)] ?? 0;
    return scores.map((s) => Math.max(0, s - baseline * 0.85));
  });

  const p1Count = Math.min(40, config.part1Count);
  const p1Groups: number[][] = [];
  for (let q = 1; q <= p1Count; q++) {
    const block = Math.floor((q - 1) / 10);
    const row = (q - 1) % 10;
    const v = PART1_ROWS_V[row];
    p1Groups.push(PART1_BLOCK_COLS_U[block].map((u) => sample(u, v, PART1_RADIUS_U, PART1_RADIUS_V)));
  }

  const p2Count = Math.min(8, config.part2Count);
  const p2Groups: number[][][] = [];
  for (let q = 1; q <= p2Count; q++) {
    const cols = PART2_QUESTION_COLS_U[q - 1];
    const qSubs: number[][] = [];
    for (let si = 0; si < 4; si++) {
      const v = PART2_ROWS_V[si];
      qSubs.push([
        sample(cols[0], v, PART2_RADIUS_U, PART2_RADIUS_V),
        sample(cols[1], v, PART2_RADIUS_U, PART2_RADIUS_V),
      ]);
    }
    p2Groups.push(qSubs);
  }

  const p3Count = Math.min(6, config.part3Count);
  const p3Groups: Array<Array<{ allowedRows: number[]; scores: number[] }>> = [];
  for (let q = 1; q <= p3Count; q++) {
    const colsU = PART3_QUESTION_COLS_U[q - 1];
    const qCols: Array<{ allowedRows: number[]; scores: number[] }> = [];
    for (let c = 0; c < 4; c++) {
      const allowedRows = getPart3AllowedRowIndices(c);
      const scores = allowedRows.map((r) =>
        sample(colsU[c], PART3_ROWS_V[r], PART3_RADIUS_U, PART3_RADIUS_V)
      );
      qCols.push({ allowedRows, scores });
    }
    p3Groups.push(qCols);
  }

  const calibration = autoCalibrate
    ? calibrateSheetSensitivity(
        [
          ...sbdGroups,
          ...examCodeGroups,
          ...p1Groups,
          ...p2Groups.flat(),
          ...p3Groups.flat().map((g) => g.scores),
        ],
        sensitivity
      )
    : null;
  const effectiveSens = calibration ? calibration.effectiveSensitivity : sensitivity;
  const digitMargin = calibration ? Math.min(0.1, Math.max(0.055, effectiveSens * 0.42)) : 0.1;
  const answerMargin = calibration ? Math.min(0.11, Math.max(0.06, effectiveSens * 0.45)) : 0.11;

  // 1. SBD (8 digits, 0..9)
  const sbdDigits: (string | null)[] = [];
  for (let col = 0; col < sbdGroups.length; col++) {
    const res = classifyBubbleGroup(sbdGroups[col], effectiveSens, digitMargin);
    confSum += res.confidence;
    confCount++;
    if (res.index === 'MULTI') {
      sbdDigits.push('?');
      warnings.push(`SBD cột ${col + 1} tô nhiều hơn 1 ô`);
    } else if (res.index === null) {
      sbdDigits.push(null);
    } else {
      sbdDigits.push(String(res.index));
    }
  }
  const sbd = sbdDigits.map((d) => d ?? '?').join('');
  if (sbd.includes('?')) {
    warnings.push('Số báo danh chưa tô đủ 8 chữ số — hãy kiểm tra lại.');
  }

  // 2. Mã đề thi (4 digits, 0..9)
  const examCodeDigits: (string | null)[] = [];
  for (let col = 0; col < examCodeGroups.length; col++) {
    const res = classifyBubbleGroup(examCodeGroups[col], effectiveSens, digitMargin);
    confSum += res.confidence;
    confCount++;
    if (res.index === 'MULTI') {
      examCodeDigits.push('?');
      warnings.push(`Mã đề cột ${col + 1} tô nhiều hơn 1 ô`);
    } else if (res.index === null) {
      examCodeDigits.push(null);
    } else {
      examCodeDigits.push(String(res.index));
    }
  }
  const examCode = examCodeDigits.map((d) => d ?? '?').join('');
  if (examCode.includes('?')) {
    warnings.push('Mã đề thi chưa nhận diện đủ 4 chữ số — có thể chọn mã đề thủ công.');
  }

  // 3. PHẦN I (up to 40 questions, A/B/C/D)
  const p1Opts: Part1Choice[] = ['A', 'B', 'C', 'D'];
  const part1: DetectedSheetData['part1'] = {};
  for (let q = 1; q <= p1Groups.length; q++) {
    const res = classifyBubbleGroup(p1Groups[q - 1], effectiveSens, answerMargin);
    confSum += res.confidence;
    confCount++;
    if (res.index === 'MULTI') {
      part1[q] = 'MULTI';
      warnings.push(`Phần I - Câu ${q}: tô nhiều phương án`);
    } else if (res.index === null) {
      part1[q] = null;
    } else {
      part1[q] = p1Opts[res.index];
    }
  }

  // 4. PHẦN II (up to 8 questions, a/b/c/d x Đúng/Sai)
  const subKeys: Part2SubKey[] = ['a', 'b', 'c', 'd'];
  const p2Opts: Part2Choice[] = ['D', 'S'];
  const part2: DetectedSheetData['part2'] = {};
  for (let q = 1; q <= p2Groups.length; q++) {
    const rowObj = {} as Record<Part2SubKey, Part2Choice | 'MULTI' | null>;
    for (let si = 0; si < 4; si++) {
      const res = classifyBubbleGroup(p2Groups[q - 1][si], effectiveSens, answerMargin);
      confSum += res.confidence;
      confCount++;
      if (res.index === 'MULTI') {
        rowObj[subKeys[si]] = 'MULTI';
        warnings.push(`Phần II - Câu ${q}${subKeys[si]}: tô cả Đúng và Sai`);
      } else if (res.index === null) {
        rowObj[subKeys[si]] = null;
      } else {
        rowObj[subKeys[si]] = p2Opts[res.index];
      }
    }
    part2[q] = rowObj;
  }

  // 5. PHẦN III (up to 6 questions, 4 columns each)
  const part3: Record<number, string> = {};
  const part3Columns: Record<number, (string | null)[]> = {};
  for (let q = 1; q <= p3Groups.length; q++) {
    const detectedCols: (string | null)[] = [];
    for (let c = 0; c < 4; c++) {
      const { allowedRows, scores } = p3Groups[q - 1][c];
      const res = classifyBubbleGroup(scores, effectiveSens, answerMargin);
      confSum += res.confidence;
      confCount++;
      if (res.index === 'MULTI') {
        detectedCols.push('?');
        warnings.push(`Phần III - Câu ${q} (cột ${c + 1}): tô nhiều ô`);
      } else if (res.index === null) {
        detectedCols.push(null);
      } else {
        detectedCols.push(PART3_ROW_SYMBOLS[allowedRows[res.index]]);
      }
    }
    part3Columns[q] = detectedCols;
    part3[q] = joinPart3Columns(detectedCols);
  }

  return {
    sbd,
    sbdDigits,
    examCode,
    examCodeDigits,
    part1,
    part2,
    part3,
    part3Columns,
    warnings,
    averageConfidence: confCount > 0 ? Math.round((confSum / confCount) * 100) / 100 : 1,
    ...(calibration
      ? {
          calibratedSensitivity: calibration.effectiveSensitivity,
          autoCalibrated: calibration.adjusted,
          calibrationReason: calibration.reason,
        }
      : {}),
  };
}

/**
 * End-to-end pure RGBA pipeline: warps the source RGBA image using the 4 corner fiducial points
 * and reads all bubbles with piecewise intermediate-fiducial drift correction.
 */
export function warpAndScanSheetRgba(
  srcData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  quad: CornerQuad,
  config: ExamConfig,
  sensitivity = 0.24,
  autoCalibrate = false
) {
  const warped = warpRgbaPerspective(srcData, srcW, srcH, quad, WARP_WIDTH, WARP_HEIGHT);
  const detected = analyzeWarpedSheetRgba(
    warped.data,
    warped.width,
    warped.height,
    warped.offsetX,
    warped.offsetY,
    warped.innerW,
    warped.innerH,
    config,
    sensitivity,
    autoCalibrate
  );
  return { warped, detected };
}
