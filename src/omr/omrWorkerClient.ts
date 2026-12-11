import type {
  AnswerKey,
  CornerQuad,
  ExamConfig,
  GradeBreakdown,
  SheetTemplate,
} from '../types/exam';
import {
  type CornerDetectionResult,
  type DetectFiducialOptions,
  detectFiducialCorners,
} from './detector';
import {
  type WarpAndScanTemplateResult,
  warpAndScanWithTemplateAutoDetect,
} from './customTemplates';
import { gradeSheet } from './scoring';
import { assessFrameQuality } from './calibration';
import type {
  OmrWorkerRequest,
  OmrWorkerResponse,
  OmrWorkerSuccessPayload,
} from '../workers/omrWorker';

export interface DetectCornersWorkerInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  options?: DetectFiducialOptions;
  /** When true, also computes blur/glare/low-light frame quality metrics on the same frame buffer. */
  includeQuality?: boolean;
  /** Set true when the caller no longer reads `rgba` after posting (zero-copy Transferable). */
  transferRgba?: boolean;
}

export interface WarpAndScanWorkerInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  quad: CornerQuad;
  config: ExamConfig;
  sensitivity: number;
  autoCalibrate?: boolean;
  templates: SheetTemplate[];
  preferredTemplateId?: string;
  verifiedCv1239InnerMarkers?: number;
  transferRgba?: boolean;
}

export interface DetectAndScanWorkerInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  detectOptions?: DetectFiducialOptions;
  config: ExamConfig;
  sensitivity: number;
  autoCalibrate?: boolean;
  templates: SheetTemplate[];
  preferredTemplateId?: string;
  answerKeys?: AnswerKey[];
  part4Score?: number;
  transferRgba?: boolean;
}

export interface DetectAndScanWorkerResult extends WarpAndScanTemplateResult {
  cornerInfo: CornerDetectionResult;
  breakdown: GradeBreakdown | null;
}

interface PendingRequest {
  resolve: (payload: OmrWorkerSuccessPayload) => void;
  reject: (err: Error) => void;
}

let workerInstance: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function rejectAllPending(err: Error) {
  for (const [, pending] of pendingRequests) {
    pending.reject(err);
  }
  pendingRequests.clear();
}

function getOrCreateWorker(): Worker | null {
  if (workerDisabled || typeof Worker === 'undefined') {
    return null;
  }
  if (workerInstance) {
    return workerInstance;
  }
  try {
    const worker = new Worker(new URL('../workers/omrWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<OmrWorkerResponse>) => {
      const msg = event.data;
      const pending = pendingRequests.get(msg.id);
      if (!pending) return;
      pendingRequests.delete(msg.id);
      if (msg.ok) {
        pending.resolve(msg.payload);
      } else {
        pending.reject(new Error(msg.error || 'OMR worker execution failed'));
      }
    };
    worker.onerror = (event) => {
      const err = new Error(event.message || 'OMR worker crashed');
      workerInstance = null;
      workerDisabled = true;
      rejectAllPending(err);
    };
    workerInstance = worker;
    return worker;
  } catch {
    workerDisabled = true;
    return null;
  }
}

function toTransferableBuffer(rgba: Uint8ClampedArray, transferRgba: boolean): ArrayBuffer {
  if (
    transferRgba &&
    rgba.byteOffset === 0 &&
    rgba.byteLength === rgba.buffer.byteLength &&
    rgba.buffer instanceof ArrayBuffer
  ) {
    return rgba.buffer;
  }
  return rgba.slice().buffer;
}

function postToWorker(
  request: OmrWorkerRequest,
  transfer: Transferable[]
): Promise<OmrWorkerSuccessPayload> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.reject(new Error('WORKER_UNAVAILABLE'));
  }
  return new Promise<OmrWorkerSuccessPayload>((resolve, reject) => {
    pendingRequests.set(request.id, { resolve, reject });
    try {
      worker.postMessage(request, transfer);
    } catch (err) {
      pendingRequests.delete(request.id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function hydrateWarpResult(
  payload: Extract<OmrWorkerSuccessPayload, { type: 'warpAndScan' | 'detectAndScanSheet' }>
): WarpAndScanTemplateResult {
  return {
    warped: {
      data: new Uint8ClampedArray(payload.warpedBuffer),
      width: payload.warpedWidth,
      height: payload.warpedHeight,
      offsetX: payload.warpedOffsetX,
      offsetY: payload.warpedOffsetY,
      innerW: payload.warpedInnerW,
      innerH: payload.warpedInnerH,
    },
    detected: payload.detected,
    templateUsed: payload.templateUsed,
    matchScore: payload.matchScore,
    effectiveQuad: payload.effectiveQuad,
    wasFlipped180: payload.wasFlipped180,
  };
}

/**
 * Detects sheet fiducial corners in the background OMR Web Worker (with automatic in-process fallback).
 */
export async function detectCornersAsync(
  input: DetectCornersWorkerInput
): Promise<CornerDetectionResult> {
  const options = input.options ?? { mode: 'auto', allow180Flip: true };
  const worker = getOrCreateWorker();
  if (!worker) {
    const res = detectFiducialCorners(input.rgba, input.width, input.height, options);
    if (input.includeQuality) {
      res.frameQuality = assessFrameQuality(input.rgba, input.width, input.height);
    }
    return res;
  }

  const rgbaBuffer = toTransferableBuffer(input.rgba, Boolean(input.transferRgba));
  const id = nextRequestId++;
  try {
    const payload = await postToWorker(
      {
        id,
        type: 'detectCorners',
        rgbaBuffer,
        width: input.width,
        height: input.height,
        options,
        includeQuality: input.includeQuality,
      },
      [rgbaBuffer]
    );
    if (payload.type !== 'detectCorners') {
      throw new Error('Unexpected OMR worker payload');
    }
    return payload.result;
  } catch (err) {
    if (workerDisabled || (err instanceof Error && err.message === 'WORKER_UNAVAILABLE')) {
      const res = detectFiducialCorners(input.rgba, input.width, input.height, options);
      if (input.includeQuality) {
        res.frameQuality = assessFrameQuality(input.rgba, input.width, input.height);
      }
      return res;
    }
    throw err;
  }
}

/**
 * Warps and scans an already-captured sheet using an explicit quad in the OMR Web Worker.
 */
export async function warpAndScanAsync(
  input: WarpAndScanWorkerInput
): Promise<WarpAndScanTemplateResult> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return warpAndScanWithTemplateAutoDetect(
      input.rgba,
      input.width,
      input.height,
      input.quad,
      input.config,
      input.sensitivity,
      input.templates,
      input.preferredTemplateId ?? 'auto',
      input.verifiedCv1239InnerMarkers ?? 0,
      Boolean(input.autoCalibrate)
    );
  }

  const rgbaBuffer = toTransferableBuffer(input.rgba, Boolean(input.transferRgba));
  const id = nextRequestId++;
  try {
    const payload = await postToWorker(
      {
        id,
        type: 'warpAndScan',
        rgbaBuffer,
        width: input.width,
        height: input.height,
        quad: input.quad,
        config: input.config,
        sensitivity: input.sensitivity,
        autoCalibrate: input.autoCalibrate,
        templates: input.templates,
        preferredTemplateId: input.preferredTemplateId,
        verifiedCv1239InnerMarkers: input.verifiedCv1239InnerMarkers,
      },
      [rgbaBuffer]
    );
    if (payload.type !== 'warpAndScan') {
      throw new Error('Unexpected OMR worker payload');
    }
    return hydrateWarpResult(payload);
  } catch (err) {
    if (workerDisabled || (err instanceof Error && err.message === 'WORKER_UNAVAILABLE')) {
      return warpAndScanWithTemplateAutoDetect(
        input.rgba,
        input.width,
        input.height,
        input.quad,
        input.config,
        input.sensitivity,
        input.templates,
        input.preferredTemplateId ?? 'auto',
        input.verifiedCv1239InnerMarkers ?? 0,
        Boolean(input.autoCalibrate)
      );
    }
    throw err;
  }
}

/**
 * Runs full corner detection + perspective warp + bubble scan + optional grading inside the OMR Web Worker.
 */
export async function detectAndScanSheetAsync(
  input: DetectAndScanWorkerInput
): Promise<DetectAndScanWorkerResult> {
  const detectOptions = input.detectOptions ?? { mode: 'auto', allow180Flip: true };

  const runFallback = (): DetectAndScanWorkerResult => {
    const cornerRes = detectFiducialCorners(input.rgba, input.width, input.height, detectOptions);
    const scanRes = warpAndScanWithTemplateAutoDetect(
      input.rgba,
      input.width,
      input.height,
      cornerRes.quad,
      input.config,
      input.sensitivity,
      input.templates,
      input.preferredTemplateId ?? 'auto',
      cornerRes.verifiedInnerMarkers,
      Boolean(input.autoCalibrate)
    );
    const alignedCornerInfo: CornerDetectionResult = scanRes.wasFlipped180
      ? {
          ...cornerRes,
          quad: scanRes.effectiveQuad,
          wasRotated180: true,
        }
      : cornerRes;
    let breakdown: GradeBreakdown | null = null;
    if (Array.isArray(input.answerKeys)) {
      const cleanCode = scanRes.detected.examCode.replace(/\?/g, '');
      const matchedKey = input.answerKeys.find((k) => k.code === cleanCode) ?? null;
      breakdown = gradeSheet(scanRes.detected, matchedKey, input.config, input.part4Score ?? 0);
    }
    return {
      ...scanRes,
      cornerInfo: alignedCornerInfo,
      breakdown,
    };
  };

  const worker = getOrCreateWorker();
  if (!worker) {
    return runFallback();
  }

  const rgbaBuffer = toTransferableBuffer(input.rgba, Boolean(input.transferRgba));
  const id = nextRequestId++;
  try {
    const payload = await postToWorker(
      {
        id,
        type: 'detectAndScanSheet',
        rgbaBuffer,
        width: input.width,
        height: input.height,
        detectOptions,
        config: input.config,
        sensitivity: input.sensitivity,
        autoCalibrate: input.autoCalibrate,
        templates: input.templates,
        preferredTemplateId: input.preferredTemplateId,
        answerKeys: input.answerKeys,
        part4Score: input.part4Score,
      },
      [rgbaBuffer]
    );
    if (payload.type !== 'detectAndScanSheet') {
      throw new Error('Unexpected OMR worker payload');
    }
    return {
      ...hydrateWarpResult(payload),
      cornerInfo: payload.cornerInfo,
      breakdown: payload.breakdown,
    };
  } catch (err) {
    if (workerDisabled || (err instanceof Error && err.message === 'WORKER_UNAVAILABLE')) {
      return runFallback();
    }
    throw err;
  }
}

/**
 * Terminates the singleton OMR Web Worker if active (e.g. on app teardown or tests).
 */
export function terminateOmrWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  rejectAllPending(new Error('OMR worker terminated'));
}
