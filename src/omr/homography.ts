import type { CornerQuad, Point2D } from '../types/exam';

/**
 * 3x3 projective homography matrix in row-major order:
 *   [ h0 h1 h2 ]
 *   [ h3 h4 h5 ]
 *   [ h6 h7  1 ]
 */
export type HomographyMatrix = [
  number, number, number,
  number, number, number,
  number, number, number,
];

/**
 * Solves an 8x8 linear system Ax = b via Gaussian elimination with partial pivoting.
 */
function solveLinear8(A: number[][], b: number[]): number[] {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }

    if (maxAbs < 1e-12) {
      throw new Error('Singular corner configuration: corners are collinear or degenerate.');
    }

    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) {
      M[col][c] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (Math.abs(factor) < 1e-15) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Computes homography H mapping canonical normalized coordinates (u, v) in [0, 1]^2
 * (or destination rectangle [0, dstW] x [0, dstH]) to source image coordinates (sx, sy).
 *
 * Specifically:
 *   (0, 0)         -> quad.tl
 *   (dstW, 0)      -> quad.tr
 *   (dstW, dstH)   -> quad.br
 *   (0, dstH)      -> quad.bl
 */
export function computeRectToQuadHomography(
  dstW: number,
  dstH: number,
  quad: CornerQuad
): HomographyMatrix {
  const srcPts: Point2D[] = [
    { x: 0, y: 0 },
    { x: dstW, y: 0 },
    { x: dstW, y: dstH },
    { x: 0, y: dstH },
  ];
  const dstPts: Point2D[] = [quad.tl, quad.tr, quad.br, quad.bl];

  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const x = srcPts[i].x;
    const y = srcPts[i].y;
    const u = dstPts[i].x;
    const v = dstPts[i].y;

    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);

    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinear8(A, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Applies homography matrix H to point (x, y).
 */
export function applyHomography(H: HomographyMatrix, x: number, y: number): Point2D {
  const w = H[6] * x + H[7] * y + H[8];
  const invW = Math.abs(w) > 1e-12 ? 1 / w : 1;
  return {
    x: (H[0] * x + H[1] * y + H[2]) * invW,
    y: (H[3] * x + H[4] * y + H[5]) * invW,
  };
}

/**
 * Perspective-warps an RGBA source buffer defined by the 4 fiducial corners `quad`
 * into a flat canonical RGBA buffer of size `dstW x dstH` with bilinear interpolation.
 *
 * Adds optional margin padding around the fiducial frame so outer fiducials and headers
 * remain visible in the warped preview image while keeping normalized (u, v) exact.
 */
export function warpRgbaPerspective(
  srcData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  quad: CornerQuad,
  dstW: number,
  dstH: number,
  marginU = 0.045,
  marginV = 0.03
): {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  innerW: number;
  innerH: number;
} {
  const padX = Math.round(dstW * marginU);
  const padY = Math.round(dstH * marginV);
  const outW = dstW + padX * 2;
  const outH = dstH + padY * 2;
  const out = new Uint8ClampedArray(outW * outH * 4);

  const H = computeRectToQuadHomography(dstW, dstH, quad);
  const maxSx = srcW - 2;
  const maxSy = srcH - 2;

  for (let oy = 0; oy < outH; oy++) {
    const dy = oy - padY;
    for (let ox = 0; ox < outW; ox++) {
      const dx = ox - padX;
      const denom = H[6] * dx + H[7] * dy + 1;
      const sx = (H[0] * dx + H[1] * dy + H[2]) / denom;
      const sy = (H[3] * dx + H[4] * dy + H[5]) / denom;

      const outIdx = (oy * outW + ox) * 4;

      if (sx < 0 || sy < 0 || sx > maxSx || sy > maxSy) {
        out[outIdx] = 246;
        out[outIdx + 1] = 247;
        out[outIdx + 2] = 249;
        out[outIdx + 3] = 255;
        continue;
      }

      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const idx00 = (y0 * srcW + x0) * 4;
      const idx10 = idx00 + 4;
      const idx01 = idx00 + srcW * 4;
      const idx11 = idx01 + 4;

      out[outIdx] =
        srcData[idx00] * w00 +
        srcData[idx10] * w10 +
        srcData[idx01] * w01 +
        srcData[idx11] * w11;
      out[outIdx + 1] =
        srcData[idx00 + 1] * w00 +
        srcData[idx10 + 1] * w10 +
        srcData[idx01 + 1] * w01 +
        srcData[idx11 + 1] * w11;
      out[outIdx + 2] =
        srcData[idx00 + 2] * w00 +
        srcData[idx10 + 2] * w10 +
        srcData[idx01 + 2] * w01 +
        srcData[idx11 + 2] * w11;
      out[outIdx + 3] = 255;
    }
  }

  return {
    data: out,
    width: outW,
    height: outH,
    offsetX: padX,
    offsetY: padY,
    innerW: dstW,
    innerH: dstH,
  };
}
