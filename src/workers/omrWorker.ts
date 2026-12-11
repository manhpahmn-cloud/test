import type {
  AnswerKey,
  CornerQuad,
  DetectedSheetData,
  ExamConfig,
  GradeBreakdown,
  SheetTemplate,
} from '../types/exam';
import {
  type CornerDetectionResult,
  type DetectFiducialOptions,
  detectFiducialCorners,
} from '../omr/detector';
import {
  type WarpAndScanTemplateResult,
  warpAndScanWithTemplateAutoDetect,
} from '../omr/customTemplates';
import { gradeSheet } from '../omr/scoring';
import { assessFrameQuality } from '../omr/calibration';

export type OmrWorkerRequest =
  | {
      id: number;
      type: 'detectCorners';
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      options: DetectFiducialOptions;
      includeQuality?: boolean;
    }
  | {
      id: number;
      type: 'warpAndScan';
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      quad: CornerQuad;
      config: ExamConfig;
      sensitivity: number;
      autoCalibrate?: boolean;
      templates: SheetTemplate[];
      preferredTemplateId?: string;
      verifiedCv1239InnerMarkers?: number;
    }
  | {
      id: number;
      type: 'detectAndScanSheet';
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      detectOptions: DetectFiducialOptions;
      config: ExamConfig;
      sensitivity: number;
      autoCalibrate?: boolean;
      templates: SheetTemplate[];
      preferredTemplateId?: string;
      answerKeys?: AnswerKey[];
      part4Score?: number;
    };

export type OmrWorkerSuccessPayload =
  | {
      type: 'detectCorners';
      result: CornerDetectionResult;
    }
  | {
      type: 'warpAndScan';
      warpedBuffer: ArrayBuffer;
      warpedWidth: number;
      warpedHeight: number;
      warpedOffsetX: number;
      warpedOffsetY: number;
      warpedInnerW: number;
      warpedInnerH: number;
      detected: DetectedSheetData;
      templateUsed: SheetTemplate;
      matchScore: number;
      effectiveQuad: CornerQuad;
      wasFlipped180: boolean;
    }
  | {
      type: 'detectAndScanSheet';
      cornerInfo: CornerDetectionResult;
      warpedBuffer: ArrayBuffer;
      warpedWidth: number;
      warpedHeight: number;
      warpedOffsetX: number;
      warpedOffsetY: number;
      warpedInnerW: number;
      warpedInnerH: number;
      detected: DetectedSheetData;
      templateUsed: SheetTemplate;
      matchScore: number;
      effectiveQuad: CornerQuad;
      wasFlipped180: boolean;
      breakdown: GradeBreakdown | null;
    };

export type OmrWorkerResponse =
  | { id: number; ok: true; payload: OmrWorkerSuccessPayload }
  | { id: number; ok: false; error: string };

function getTightBuffer(arr: Uint8ClampedArray): ArrayBuffer {
  if (arr.byteOffset === 0 && arr.byteLength === arr.buffer.byteLength) {
    return arr.buffer as ArrayBuffer;
  }
  return arr.slice().buffer;
}

function serializeWarpResult(res: WarpAndScanTemplateResult) {
  const warpedBuffer = getTightBuffer(res.warped.data);
  return {
    warpedBuffer,
    warpedWidth: res.warped.width,
    warpedHeight: res.warped.height,
    warpedOffsetX: res.warped.offsetX,
    warpedOffsetY: res.warped.offsetY,
    warpedInnerW: res.warped.innerW,
    warpedInnerH: res.warped.innerH,
    detected: res.detected,
    templateUsed: res.templateUsed,
    matchScore: res.matchScore,
    effectiveQuad: res.effectiveQuad,
    wasFlipped180: res.wasFlipped180,
  };
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<OmrWorkerRequest>) => void) | null;
  postMessage: (message: OmrWorkerResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = (event: MessageEvent<OmrWorkerRequest>) => {
  const req = event.data;
  try {
    const rgba = new Uint8ClampedArray(req.rgbaBuffer);

    if (req.type === 'detectCorners') {
      const result = detectFiducialCorners(rgba, req.width, req.height, req.options);
      if (req.includeQuality) {
        result.frameQuality = assessFrameQuality(rgba, req.width, req.height);
      }
      workerScope.postMessage({
        id: req.id,
        ok: true,
        payload: { type: 'detectCorners', result },
      });
      return;
    }

    if (req.type === 'warpAndScan') {
      const scanRes = warpAndScanWithTemplateAutoDetect(
        rgba,
        req.width,
        req.height,
        req.quad,
        req.config,
        req.sensitivity,
        req.templates,
        req.preferredTemplateId ?? 'auto',
        req.verifiedCv1239InnerMarkers ?? 0,
        Boolean(req.autoCalibrate)
      );
      const serialized = serializeWarpResult(scanRes);
      workerScope.postMessage(
        {
          id: req.id,
          ok: true,
          payload: { type: 'warpAndScan', ...serialized },
        },
        [serialized.warpedBuffer]
      );
      return;
    }

    if (req.type === 'detectAndScanSheet') {
      const cornerRes = detectFiducialCorners(rgba, req.width, req.height, req.detectOptions);
      const scanRes = warpAndScanWithTemplateAutoDetect(
        rgba,
        req.width,
        req.height,
        cornerRes.quad,
        req.config,
        req.sensitivity,
        req.templates,
        req.preferredTemplateId ?? 'auto',
        cornerRes.verifiedInnerMarkers,
        Boolean(req.autoCalibrate)
      );
      const alignedCornerInfo: CornerDetectionResult = scanRes.wasFlipped180
        ? {
            ...cornerRes,
            quad: scanRes.effectiveQuad,
            wasRotated180: true,
          }
        : cornerRes;

      let breakdown: GradeBreakdown | null = null;
      if (Array.isArray(req.answerKeys)) {
        const cleanCode = scanRes.detected.examCode.replace(/\?/g, '');
        const matchedKey = req.answerKeys.find((k) => k.code === cleanCode) ?? null;
        breakdown = gradeSheet(scanRes.detected, matchedKey, req.config, req.part4Score ?? 0);
      }

      const serialized = serializeWarpResult(scanRes);
      workerScope.postMessage(
        {
          id: req.id,
          ok: true,
          payload: {
            type: 'detectAndScanSheet',
            cornerInfo: alignedCornerInfo,
            ...serialized,
            breakdown,
          },
        },
        [serialized.warpedBuffer]
      );
      return;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Lỗi xử lý OMR trong Web Worker.';
    workerScope.postMessage({ id: req.id, ok: false, error: message });
  }
};
