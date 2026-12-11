/**
 * Pure Computer Vision calibration & live frame-quality assessment utilities.
 * Zero DOM dependencies — runs safely in Web Workers and Node unit tests.
 */

export type FrameQualityIssue = 'blur' | 'glare' | 'low_light' | null;

export interface FrameQualityMetrics {
  /** Mean absolute 4-neighbor Laplacian gradient on luma inside central ROI. */
  sharpness: number;
  /** Fraction (0..1) of ROI pixels near clipping white (>= 246). */
  glareRatio: number;
  /** Average luma (0..255) inside central ROI. */
  meanLuma: number;
  isBlurry: boolean;
  isGlare: boolean;
  isLowLight: boolean;
  issue: FrameQualityIssue;
  hint: string | null;
}

export interface CalibrationResult {
  effectiveSensitivity: number;
  baseSensitivity: number;
  adjusted: boolean;
  emptyP90: number;
  filledP25: number;
  filledCount: number;
  reason: string;
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.max(0, Math.min(sortedAsc.length - 1, Math.floor((sortedAsc.length - 1) * p)));
  return sortedAsc[idx];
}

/**
 * Evaluates live camera frame quality (blur, specular glare, low light)
 * on the central 70% ROI using a strided 4-neighbor Laplacian operator.
 * Fast enough (<1ms on 420px frames) to run alongside live fiducial tracking.
 */
export function assessFrameQuality(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): FrameQualityMetrics {
  if (width < 16 || height < 16 || rgba.length < width * height * 4) {
    return {
      sharpness: 0,
      glareRatio: 0,
      meanLuma: 128,
      isBlurry: false,
      isGlare: false,
      isLowLight: false,
      issue: null,
      hint: null,
    };
  }

  const x0 = Math.max(2, Math.floor(width * 0.15));
  const x1 = Math.min(width - 3, Math.floor(width * 0.85));
  const y0 = Math.max(2, Math.floor(height * 0.15));
  const y1 = Math.min(height - 3, Math.floor(height * 0.85));
  const step = Math.max(2, Math.round(Math.min(width, height) / 140));

  let sampleCount = 0;
  let lumaSum = 0;
  let glareCount = 0;
  let lapSum = 0;
  let lapCount = 0;

  const lumaAt = (x: number, y: number): number => {
    const idx = (y * width + x) * 4;
    return 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
  };

  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const c = lumaAt(x, y);
      lumaSum += c;
      sampleCount += 1;
      if (c >= 246) {
        glareCount += 1;
      }
      const lap = Math.abs(
        4 * c - lumaAt(x - 1, y) - lumaAt(x + 1, y) - lumaAt(x, y - 1) - lumaAt(x, y + 1)
      );
      lapSum += lap;
      lapCount += 1;
    }
  }

  const meanLuma = sampleCount > 0 ? lumaSum / sampleCount : 128;
  const glareRatio = sampleCount > 0 ? glareCount / sampleCount : 0;
  const sharpness = lapCount > 0 ? lapSum / lapCount : 0;

  const isLowLight = meanLuma < 72;
  // Glare: substantial blown-out specular area on a bright frame
  const isGlare = !isLowLight && glareRatio >= 0.22 && meanLuma >= 185;
  // Blur: very low high-frequency edge energy on a reasonably lit sheet
  const isBlurry = !isLowLight && !isGlare && meanLuma >= 40 && sharpness < 5.2;

  let issue: FrameQualityIssue = null;
  let hint: string | null = null;
  if (isLowLight) {
    issue = 'low_light';
    hint = 'Thiếu sáng — bật đèn Flash hoặc thêm ánh sáng';
  } else if (isGlare) {
    issue = 'glare';
    hint = 'Bị lóa đèn — nghiêng nhẹ tờ giấy';
  } else if (isBlurry) {
    issue = 'blur';
    hint = 'Giữ chắc tay — hình ảnh hơi mờ';
  }

  return {
    sharpness: Math.round(sharpness * 100) / 100,
    glareRatio: Math.round(glareRatio * 1000) / 1000,
    meanLuma: Math.round(meanLuma * 10) / 10,
    isBlurry,
    isGlare,
    isLowLight,
    issue,
    hint,
  };
}

/**
 * Automatically calibrates the OMR bubble fill sensitivity threshold from the sheet's own
 * gray-level distribution between empty bubbles and filled marks (e.g., light 2B pencil or faded print).
 * Falls back conservatively to `baseSensitivity` on blank or nearly-blank sheets to avoid false positives.
 */
export function calibrateSheetSensitivity(
  scoreGroups: readonly (readonly number[])[],
  baseSensitivity = 0.24
): CalibrationResult {
  const safeBase = Math.max(0.12, Math.min(0.45, Number.isFinite(baseSensitivity) ? baseSensitivity : 0.24));
  const emptyScores: number[] = [];
  const potentialFilled: number[] = [];

  for (const group of scoreGroups) {
    if (group.length < 2) continue;
    let best = -1;
    let second = -1;
    let bestIdx = -1;

    for (let i = 0; i < group.length; i++) {
      const s = group[i];
      if (!Number.isFinite(s)) continue;
      if (s > best) {
        second = best;
        best = s;
        bestIdx = i;
      } else if (s > second) {
        second = s;
      }
    }

    if (bestIdx < 0) continue;
    for (let i = 0; i < group.length; i++) {
      if (i !== bestIdx && Number.isFinite(group[i])) {
        emptyScores.push(group[i]);
      }
    }

    if (best - Math.max(0, second) >= 0.055) {
      potentialFilled.push(best);
    }
  }

  if (emptyScores.length < 10) {
    return {
      effectiveSensitivity: safeBase,
      baseSensitivity: safeBase,
      adjusted: false,
      emptyP90: 0,
      filledP25: 0,
      filledCount: 0,
      reason: 'Độ nhạy chuẩn',
    };
  }

  emptyScores.sort((a, b) => a - b);
  const emptyP90 = percentile(emptyScores, 0.9);
  const minSignalFloor = Math.max(0.105, emptyP90 + 0.045);

  const validGroupCount = scoreGroups.filter((g) => g.length >= 2).length;
  const filledCandidates = potentialFilled.filter((s) => s >= minSignalFloor);
  const minRequiredCandidates = Math.max(4, Math.min(8, Math.ceil(validGroupCount * 0.12)));
  if (filledCandidates.length < minRequiredCandidates) {
    return {
      effectiveSensitivity: safeBase,
      baseSensitivity: safeBase,
      adjusted: false,
      emptyP90: Math.round(emptyP90 * 1000) / 1000,
      filledP25: 0,
      filledCount: filledCandidates.length,
      reason: 'Độ nhạy chuẩn',
    };
  }

  filledCandidates.sort((a, b) => a - b);
  const filledP25 = percentile(filledCandidates, 0.25);
  const rawThreshold = Math.max(
    emptyP90 + 0.045,
    emptyP90 + (filledP25 - emptyP90) * 0.42
  );
  const effectiveSensitivity =
    Math.round(Math.max(0.12, Math.min(0.4, rawThreshold)) * 100) / 100;
  const delta = effectiveSensitivity - safeBase;
  const adjusted = Math.abs(delta) >= 0.02;

  let reason = 'Độ nhạy chuẩn';
  if (adjusted && delta < 0) {
    reason = 'Tự cân chỉnh: nét bút nhạt / phiếu mờ';
  } else if (adjusted && delta > 0) {
    reason = 'Tự cân chỉnh: lọc nền giấy tối';
  }

  return {
    effectiveSensitivity: adjusted ? effectiveSensitivity : safeBase,
    baseSensitivity: safeBase,
    adjusted,
    emptyP90: Math.round(emptyP90 * 1000) / 1000,
    filledP25: Math.round(filledP25 * 1000) / 1000,
    filledCount: filledCandidates.length,
    reason,
  };
}
