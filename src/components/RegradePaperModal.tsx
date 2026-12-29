import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Crop,
  Eye,
  Lock,
  RefreshCw,
  RotateCw,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type CornerQuad,
  type DetectedSheetData,
  type Exam,
  type GradeBreakdown,
  type GradedPaper,
  type SheetTemplate,
  type StudentNameSource,
} from '../types/exam';
import { buildDetectFiducialOptions } from '../omr/customTemplates';
import { detectCornersAsync, warpAndScanAsync } from '../omr/omrWorkerClient';
import { gradeSheet } from '../omr/scoring';
import { cropStudentNameStrip, drawGradingOverlay } from '../omr/sampleSheet';
import { countAnswerDiffs } from '../utils/rosterUtils';
import {
  type PaperSourceMeta,
  loadPaperSourceBundleFromVault,
  releaseCanvas,
  savePaperSourceBundleToVault,
  savePaperSourceMetaToVault,
} from '../utils/mediaVault';
import { recognizePhachInfoBatch } from '../utils/nameOcrClient';
import { CornerAlignCanvas } from './CornerAlignCanvas';
import { ModalSheet } from './ui/ModalSheet';
import { Button } from './ui/Button';
import { SkeletonBlock } from './ui/SkeletonBlock';

interface RegradePaperModalProps {
  paper: GradedPaper;
  exam: Exam;
  templates: SheetTemplate[];
  onLoadPaperThumbnail?: (paperId: string) => Promise<string | null>;
  onClose: () => void;
  onCommitRegrade: (updatedPaper: GradedPaper) => void;
}

type SourceOrigin = 'raw_vault' | 'warped_vault' | 'overlay_thumb' | 'uploaded' | 'none';

/**
 * Computes the exact inner fiducial rectangle for an already-warped sheet image,
 * matching `warpRgbaPerspective` margins exactly:
 *  - CV 1239: marginU = 0.045, marginV = 0.030  (outW = innerW * 1.09, outH = innerH * 1.06)
 *  - Custom / Rọc Phách: marginU = 0.050, marginV = 0.035 (outW = innerW * 1.10, outH = innerH * 1.07)
 */
function buildExactWarpedInnerQuad(
  width: number,
  height: number,
  templateIdUsed?: string
): CornerQuad {
  const isCv1239 = templateIdUsed === BUILT_IN_CV1239_TEMPLATE_ID;
  const marginU = isCv1239 ? 0.045 : 0.05;
  const marginV = isCv1239 ? 0.03 : 0.035;
  const padX = (width * marginU) / (1 + marginU * 2);
  const padY = (height * marginV) / (1 + marginV * 2);
  return {
    tl: { x: padX, y: padY },
    tr: { x: width - padX, y: padY },
    br: { x: width - padX, y: height - padY },
    bl: { x: padX, y: height - padY },
  };
}

/**
 * Loads an image URL/dataUrl into a canvas preserving its EXACT original resolution
 * (no lossy downscaling for stored vault sources; only caps huge fresh camera uploads > 3200px).
 */
function loadDataUrlToCanvasExact(
  dataUrl: string,
  maxDim?: number
): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const natW = Math.max(1, img.naturalWidth);
      const natH = Math.max(1, img.naturalHeight);
      const ratio = maxDim ? Math.min(1, maxDim / Math.max(natW, natH)) : 1;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(natW * ratio));
      c.height = Math.max(1, Math.round(natH * ratio));
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error('Không khởi tạo được bộ xử lý ảnh.'));
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve(c);
    };
    img.onerror = () => reject(new Error('Không thể tải ảnh phiếu này.'));
    img.src = dataUrl;
  });
}

/**
 * Checks whether a pixel closely matches one of the 3 drawn grading overlay ring colors
 * (#059669 emerald, #DC2626 red, #D97706 amber) so we only heal overlay strokes without
 * damaging real pencil/pen marks or creating bright white halos on shadowed paper.
 */
function isOverlayRingPixel(r: number, g: number, b: number): boolean {
  const distSq = (tr: number, tg: number, tb: number) =>
    (r - tr) * (r - tr) + (g - tg) * (g - tg) + (b - tb) * (b - tb);
  const sat = Math.max(r, g, b) - Math.min(r, g, b);
  if (sat < 48) return false;
  return (
    distSq(5, 150, 105) < 5200 || // #059669 emerald
    distSq(220, 38, 38) < 5600 || // #DC2626 red
    distSq(217, 119, 6) < 5600 // #D97706 amber
  );
}

/**
 * Replaces drawn grading-overlay ring strokes with local neutral paper brightness
 * when re-grading legacy overlay thumbnails that lack an un-annotated original image.
 */
function neutralizeOverlayRingsAdaptive(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!isOverlayRingPixel(rgba[i], rgba[i + 1], rgba[i + 2])) continue;

      // Sample nearest neutral pixels around a small ring (r=4) to match local paper illumination
      let sum = 0;
      let count = 0;
      const step = 4;
      for (const [dx, dy] of [
        [-step, 0],
        [step, 0],
        [0, -step],
        [0, step],
        [-step, -step],
        [step, -step],
        [-step, step],
        [step, step],
      ]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = (ny * width + nx) * 4;
        if (!isOverlayRingPixel(rgba[ni], rgba[ni + 1], rgba[ni + 2])) {
          const lum = 0.299 * rgba[ni] + 0.587 * rgba[ni + 1] + 0.114 * rgba[ni + 2];
          sum += lum;
          count++;
        }
      }
      const fillLum = count > 0 ? Math.round(sum / count) : 228;
      out[i] = fillLum;
      out[i + 1] = fillLum;
      out[i + 2] = fillLum;
    }
  }
  return out;
}

export const RegradePaperModal: React.FC<RegradePaperModalProps> = ({
  paper,
  exam,
  templates,
  onLoadPaperThumbnail,
  onClose,
  onCommitRegrade,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadedSourceUrlRef = useRef<string | null>(null);
  const scanSeqRef = useRef(0);
  const sliderDebounceRef = useRef<number | null>(null);
  const savedMetaRef = useRef<PaperSourceMeta | null>(null);

  const [sourceCanvas, setSourceCanvas] = useState<HTMLCanvasElement | null>(null);
  const [sourceOrigin, setSourceOrigin] = useState<SourceOrigin>('none');
  const [quadLockedFromOriginal, setQuadLockedFromOriginal] = useState(false);
  const [loadingSource, setLoadingSource] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrNotice, setOcrNotice] = useState('');

  const [templateId, setTemplateId] = useState<string>(
    paper.templateIdUsed || paper.detected?.templateIdUsed || exam.templateId || 'auto'
  );
  // IMPORTANT: Always start from base sensitivity (0.24), NEVER feed calibratedSensitivity back as input!
  const [sensitivity, setSensitivity] = useState<number>(0.24);
  const [autoCalibrate, setAutoCalibrate] = useState<boolean>(true);
  const [alignMode, setAlignMode] = useState(false);

  const [quad, setQuad] = useState<CornerQuad | null>(null);
  const [verifiedInnerMarkers, setVerifiedInnerMarkers] = useState(0);
  const [warpedBuffer, setWarpedBuffer] = useState<{
    data: Uint8ClampedArray;
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
    innerW: number;
    innerH: number;
  } | null>(null);
  const [newDetected, setNewDetected] = useState<DetectedSheetData | null>(null);
  const [newTemplateUsed, setNewTemplateUsed] = useState<SheetTemplate | null>(null);
  const [aiPhach, setAiPhach] = useState<{ soPhach: string; soThuTu: string } | null>(null);

  // Keep sourceCanvasRef in sync and release backing memory cleanly on unmount
  useEffect(() => {
    sourceCanvasRef.current = sourceCanvas;
  }, [sourceCanvas]);

  useEffect(() => {
    return () => {
      if (sliderDebounceRef.current !== null) {
        window.clearTimeout(sliderDebounceRef.current);
      }
      releaseCanvas(sourceCanvasRef.current);
    };
  }, []);

  const runScanOnCanvas = useCallback(
    async (params: {
      canvas: HTMLCanvasElement;
      origin: SourceOrigin;
      explicitQuad: CornerQuad | null;
      explicitInnerMarkers: number;
      prefTemplateId: string;
      sens: number;
      autoCal: boolean;
    }) => {
      const {
        canvas,
        origin,
        explicitQuad,
        explicitInnerMarkers,
        prefTemplateId,
        sens,
        autoCal,
      } = params;
      const seq = ++scanSeqRef.current;
      setScanning(true);
      setErrorMsg('');

      try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Không đọc được dữ liệu ảnh.');
        const rawImg = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const workingRgba =
          origin === 'overlay_thumb'
            ? neutralizeOverlayRingsAdaptive(rawImg.data, canvas.width, canvas.height)
            : new Uint8ClampedArray(rawImg.data);

        let useQuad = explicitQuad;
        let innerMarkers = explicitInnerMarkers;

        if (!useQuad) {
          if (origin === 'warped_vault' || origin === 'overlay_thumb') {
            useQuad = buildExactWarpedInnerQuad(
              canvas.width,
              canvas.height,
              prefTemplateId !== 'auto'
                ? prefTemplateId
                : (paper.templateIdUsed ?? paper.detected?.templateIdUsed)
            );
            innerMarkers = 0;
          } else {
            const detectOpts = buildDetectFiducialOptions(prefTemplateId, templates);
            const cornerRes = await detectCornersAsync({
              rgba: new Uint8ClampedArray(workingRgba),
              width: canvas.width,
              height: canvas.height,
              options: detectOpts,
              transferRgba: true,
            });
            if (seq !== scanSeqRef.current) return;
            useQuad = cornerRes.quad;
            innerMarkers = cornerRes.verifiedInnerMarkers;
          }
          setQuad(useQuad);
          setVerifiedInnerMarkers(innerMarkers);
        }

        const scanRes = await warpAndScanAsync({
          rgba: workingRgba,
          width: canvas.width,
          height: canvas.height,
          quad: useQuad,
          config: exam.config,
          sensitivity: sens,
          autoCalibrate: autoCal,
          templates,
          preferredTemplateId: prefTemplateId,
          verifiedCv1239InnerMarkers: innerMarkers,
          transferRgba: true,
        });

        if (seq !== scanSeqRef.current) return;

        setWarpedBuffer(scanRes.warped);
        setNewDetected(scanRes.detected);
        setNewTemplateUsed(scanRes.templateUsed);
        if (scanRes.wasFlipped180) {
          setQuad(scanRes.effectiveQuad);
        }
      } catch (err: unknown) {
        if (seq === scanSeqRef.current) {
          setErrorMsg(err instanceof Error ? err.message : 'Không thể chấm lại từ ảnh này.');
        }
      } finally {
        if (seq === scanSeqRef.current) {
          setScanning(false);
        }
      }
    },
    [exam.config, paper.detected?.templateIdUsed, paper.templateIdUsed, templates]
  );

  // Load EXACT original image, exact original resolution, and exact original 4 corners
  useEffect(() => {
    let active = true;
    const init = async () => {
      setLoadingSource(true);
      setErrorMsg('');
      setQuadLockedFromOriginal(false);
      savedMetaRef.current = null;
      try {
        // Priority 1: Exact un-annotated image + exact 4-corner metadata from IndexedDB
        const bundle = await loadPaperSourceBundleFromVault(paper.id);
        if (!active) return;

        if (bundle?.dataUrl) {
          const canvas = await loadDataUrlToCanvasExact(bundle.dataUrl);
          if (!active) {
            releaseCanvas(canvas);
            return;
          }

          const meta = bundle.meta;
          savedMetaRef.current = meta;
          const initialTplId =
            meta?.templateIdUsed ||
            paper.templateIdUsed ||
            paper.detected?.templateIdUsed ||
            exam.templateId ||
            'auto';
          const initialSens =
            typeof meta?.sensitivity === 'number' && Number.isFinite(meta.sensitivity)
              ? meta.sensitivity
              : 0.24;
          const initialAutoCal =
            typeof meta?.autoCalibrated === 'boolean' ? meta.autoCalibrated : true;

          setTemplateId(initialTplId);
          setSensitivity(initialSens);
          setAutoCalibrate(initialAutoCal);
          setSourceCanvas(canvas);

          if (meta && !meta.isAlreadyWarped) {
            // Scale quad only if naturalWidth/naturalHeight ever differed from saved meta dimensions
            const sx = meta.width > 0 ? canvas.width / meta.width : 1;
            const sy = meta.height > 0 ? canvas.height / meta.height : 1;
            const exactQuad: CornerQuad = {
              tl: { x: meta.quad.tl.x * sx, y: meta.quad.tl.y * sy },
              tr: { x: meta.quad.tr.x * sx, y: meta.quad.tr.y * sy },
              br: { x: meta.quad.br.x * sx, y: meta.quad.br.y * sy },
              bl: { x: meta.quad.bl.x * sx, y: meta.quad.bl.y * sy },
            };
            setSourceOrigin('raw_vault');
            setQuadLockedFromOriginal(true);
            setQuad(exactQuad);
            setVerifiedInnerMarkers(meta.verifiedInnerMarkers);
            setLoadingSource(false);
            await runScanOnCanvas({
              canvas,
              origin: 'raw_vault',
              explicitQuad: exactQuad,
              explicitInnerMarkers: meta.verifiedInnerMarkers,
              prefTemplateId: initialTplId,
              sens: initialSens,
              autoCal: initialAutoCal,
            });
            return;
          }

          // Legacy clean warped vault image: lock exact mathematical inner frame matching warpRgbaPerspective
          const innerQuad = buildExactWarpedInnerQuad(canvas.width, canvas.height, initialTplId);
          setSourceOrigin('warped_vault');
          setQuadLockedFromOriginal(true);
          setQuad(innerQuad);
          setVerifiedInnerMarkers(0);
          setLoadingSource(false);
          await runScanOnCanvas({
            canvas,
            origin: 'warped_vault',
            explicitQuad: innerQuad,
            explicitInnerMarkers: 0,
            prefTemplateId: initialTplId,
            sens: initialSens,
            autoCal: initialAutoCal,
          });
          return;
        }

        // Priority 2: Legacy overlay thumbnail (in memory, cloudThumb, or IndexedDB)
        const thumbUrl =
          paper.thumbnailDataUrl ||
          (onLoadPaperThumbnail ? await onLoadPaperThumbnail(paper.id) : null);
        if (!active) return;

        if (thumbUrl) {
          const canvas = await loadDataUrlToCanvasExact(thumbUrl);
          if (!active) {
            releaseCanvas(canvas);
            return;
          }
          const tplUsed = paper.templateIdUsed || paper.detected?.templateIdUsed || 'auto';
          const innerQuad = buildExactWarpedInnerQuad(canvas.width, canvas.height, tplUsed);
          setSourceCanvas(canvas);
          setSourceOrigin('overlay_thumb');
          setQuadLockedFromOriginal(true);
          setQuad(innerQuad);
          setVerifiedInnerMarkers(0);
          setLoadingSource(false);
          await runScanOnCanvas({
            canvas,
            origin: 'overlay_thumb',
            explicitQuad: innerQuad,
            explicitInnerMarkers: 0,
            prefTemplateId: tplUsed,
            sens: 0.24,
            autoCal: true,
          });
          return;
        }

        setSourceOrigin('none');
      } catch (err: unknown) {
        if (active) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Không tải được ảnh phiếu để chấm lại.'
          );
        }
      } finally {
        if (active) setLoadingSource(false);
      }
    };
    void init();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper.id]);

  const nextExamCode = useMemo(() => {
    if (!newDetected) return paper.examCode;
    const clean = newDetected.examCode.replace(/\?/g, '');
    return clean || paper.examCode;
  }, [newDetected, paper.examCode]);

  const matchedKey = useMemo(
    () => exam.answerKeys.find((k) => k.code === nextExamCode) ?? null,
    [exam.answerKeys, nextExamCode]
  );

  const newBreakdown: GradeBreakdown | null = useMemo(() => {
    if (!newDetected) return null;
    return gradeSheet(newDetected, matchedKey, exam.config, paper.part4Score);
  }, [newDetected, matchedKey, exam.config, paper.part4Score]);

  const diffCount = useMemo(() => {
    if (!newDetected) return 0;
    return countAnswerDiffs(paper.detected, newDetected, exam.config);
  }, [exam.config, newDetected, paper.detected]);

  const isPhachTemplate = Boolean(
    newTemplateUsed?.geometry.phachRegion || paper.detected?.soPhach
  );

  useEffect(() => {
    if (!overlayCanvasRef.current || !warpedBuffer || !newDetected || !newBreakdown || alignMode) {
      return;
    }
    drawGradingOverlay(
      overlayCanvasRef.current,
      warpedBuffer,
      newDetected,
      matchedKey,
      exam.config,
      newBreakdown,
      newTemplateUsed
    );
  }, [alignMode, exam.config, matchedKey, newBreakdown, newDetected, newTemplateUsed, warpedBuffer]);

  const handleUploadReplacement = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLoadingSource(true);
    setErrorMsg('');
    try {
      const reader = new FileReader();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Không đọc được tệp ảnh.'));
        reader.readAsDataURL(file);
      });
      const canvas = await loadDataUrlToCanvasExact(dataUrl, 2200);
      releaseCanvas(sourceCanvasRef.current);
      uploadedSourceUrlRef.current = canvas.toDataURL('image/jpeg', 0.92);
      setSourceCanvas(canvas);
      setSourceOrigin('uploaded');
      setQuadLockedFromOriginal(false);
      setQuad(null);
      setAlignMode(false);
      await runScanOnCanvas({
        canvas,
        origin: 'uploaded',
        explicitQuad: null,
        explicitInnerMarkers: 0,
        prefTemplateId: templateId,
        sens: sensitivity,
        autoCal: autoCalibrate,
      });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Không đọc được tệp ảnh.');
    } finally {
      setLoadingSource(false);
    }
  };

  const handleSensitivityChange = (nextSens: number) => {
    setSensitivity(nextSens);
    if (!sourceCanvas || !quad) return;
    if (sliderDebounceRef.current !== null) {
      window.clearTimeout(sliderDebounceRef.current);
    }
    sliderDebounceRef.current = window.setTimeout(() => {
      sliderDebounceRef.current = null;
      void runScanOnCanvas({
        canvas: sourceCanvas,
        origin: sourceOrigin,
        explicitQuad: quad,
        explicitInnerMarkers: verifiedInnerMarkers,
        prefTemplateId: templateId,
        sens: nextSens,
        autoCal: autoCalibrate,
      });
    }, 160);
  };

  const handleRotate180 = () => {
    if (!sourceCanvas || !quad) return;
    const flipped: CornerQuad = {
      tl: quad.br,
      tr: quad.bl,
      br: quad.tl,
      bl: quad.tr,
    };
    setQuad(flipped);
    void runScanOnCanvas({
      canvas: sourceCanvas,
      origin: sourceOrigin,
      explicitQuad: flipped,
      explicitInnerMarkers: verifiedInnerMarkers,
      prefTemplateId: templateId,
      sens: sensitivity,
      autoCal: autoCalibrate,
    });
  };

  const handleRunAiPhach = async () => {
    if (!warpedBuffer || !newTemplateUsed?.geometry.phachRegion) return;
    setOcrBusy(true);
    setOcrNotice('');
    try {
      const strip = cropStudentNameStrip(warpedBuffer, newTemplateUsed.geometry.phachRegion);
      const { results, error } = await recognizePhachInfoBatch([
        { id: 'regrade', mimeType: strip.mimeType, data: strip.data },
      ]);
      if (error) {
        setOcrNotice(error);
        return;
      }
      const hit = results.regrade;
      if (hit && (hit.soPhach || hit.soThuTu)) {
        setAiPhach({ soPhach: hit.soPhach, soThuTu: hit.soThuTu });
        setNewDetected((prev) =>
          prev
            ? {
                ...prev,
                sbd: hit.soPhach || prev.sbd,
                soPhach: hit.soPhach || prev.soPhach,
                soThuTu: hit.soThuTu || prev.soThuTu,
              }
            : prev
        );
      } else {
        setOcrNotice('Chưa đọc rõ Số phách / STT viết tay trên ảnh này.');
      }
    } finally {
      setOcrBusy(false);
    }
  };

  const handleCommit = async () => {
    if (!newDetected || !newBreakdown) return;

    let nextThumb = paper.thumbnailDataUrl;
    if (overlayCanvasRef.current) {
      const thumb = document.createElement('canvas');
      thumb.width = 480;
      thumb.height = Math.max(
        1,
        Math.round(
          (480 * overlayCanvasRef.current.height) / Math.max(1, overlayCanvasRef.current.width)
        )
      );
      thumb
        .getContext('2d', { willReadFrequently: true })!
        .drawImage(overlayCanvasRef.current, 0, 0, thumb.width, thumb.height);
      nextThumb = thumb.toDataURL('image/jpeg', 0.72);
      releaseCanvas(thumb);
    }

    // Persist exact source image + exact updated 4 corners & resolution in IndexedDB
    if (sourceCanvas && quad) {
      if (sourceOrigin === 'uploaded' && uploadedSourceUrlRef.current) {
        await savePaperSourceBundleToVault(paper.id, uploadedSourceUrlRef.current, {
          width: sourceCanvas.width,
          height: sourceCanvas.height,
          quad,
          verifiedInnerMarkers,
          isAlreadyWarped: false,
          templateIdUsed: newTemplateUsed?.id ?? paper.templateIdUsed,
          sensitivity,
          autoCalibrated: autoCalibrate,
        });
      } else if (sourceOrigin === 'raw_vault') {
        // Keep exact original raw bytes untouched — update only the corner/sensitivity metadata
        await savePaperSourceMetaToVault(paper.id, {
          width: sourceCanvas.width,
          height: sourceCanvas.height,
          quad,
          verifiedInnerMarkers,
          isAlreadyWarped: false,
          templateIdUsed: newTemplateUsed?.id ?? paper.templateIdUsed,
          sensitivity,
          autoCalibrated: autoCalibrate,
        });
      }
    }

    const finalSbd = isPhachTemplate
      ? aiPhach?.soPhach || paper.sbd || newDetected.sbd
      : newDetected.sbd.replace(/\?/g, '') || paper.sbd;
    const finalName =
      isPhachTemplate && aiPhach?.soThuTu ? `STT ${aiPhach.soThuTu}` : paper.studentName;
    const finalNameSource: StudentNameSource =
      isPhachTemplate && aiPhach?.soThuTu ? 'ai' : (paper.studentNameSource ?? 'none');

    const updatedPaper: GradedPaper = {
      ...paper,
      sbd: finalSbd,
      studentName: finalName,
      studentNameSource: finalNameSource,
      examCode: nextExamCode,
      detected: {
        ...newDetected,
        sbd: finalSbd,
        examCode: nextExamCode,
        ...(isPhachTemplate && finalSbd ? { soPhach: finalSbd } : {}),
        ...(aiPhach?.soThuTu
          ? { soThuTu: aiPhach.soThuTu }
          : paper.detected?.soThuTu
            ? { soThuTu: paper.detected.soThuTu }
            : {}),
      },
      breakdown: newBreakdown,
      thumbnailDataUrl: nextThumb,
      templateIdUsed: newTemplateUsed?.id ?? paper.templateIdUsed,
    };

    onCommitRegrade(updatedPaper);
    onClose();
  };

  const scoreDelta = newBreakdown
    ? Math.round((newBreakdown.totalScore - paper.breakdown.totalScore) * 100) / 100
    : 0;

  return (
    <ModalSheet
      open
      onClose={onClose}
      size="xl"
      headerTone="ochre"
      title="Chấm lại bài từ ảnh"
      subtitle={`${isPhachTemplate ? 'Số phách' : 'SBD'} ${paper.sbd || '—'}${
        paper.studentName ? ` · ${paper.studentName}` : ''
      } · Đề cũ ${paper.examCode} · Điểm cũ ${paper.breakdown.totalScore.toFixed(2)}đ`}
      closeLabel="Đóng cửa sổ chấm lại bài"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-ink-muted">
            {newBreakdown ? (
              <span>
                Thay đổi: <strong>{diffCount} câu</strong> · Điểm mới:{' '}
                <strong className="text-ochre font-mono">
                  {newBreakdown.totalScore.toFixed(2)}đ
                </strong>
                {scoreDelta !== 0 && (
                  <span
                    className={`ml-1.5 font-mono font-bold ${
                      scoreDelta > 0 ? 'text-success' : 'text-danger'
                    }`}
                  >
                    ({scoreDelta > 0 ? '+' : ''}
                    {scoreDelta.toFixed(2)}đ)
                  </span>
                )}
              </span>
            ) : (
              'Sẵn sàng quét lại từ ảnh phiếu.'
            )}
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <Button type="button" variant="secondary" size="md" onClick={onClose}>
              Hủy
            </Button>
            <Button
              type="button"
              variant="lime"
              size="md"
              data-testid="confirm-regrade-save-btn"
              disabled={!newDetected || !newBreakdown || scanning || loadingSource}
              onClick={() => void handleCommit()}
              icon={<Check className="w-4 h-4" aria-hidden="true" />}
            >
              Lưu kết quả chấm lại
            </Button>
          </div>
        </div>
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleUploadReplacement(e)}
      />

      {loadingSource ? (
        <div className="space-y-3 py-4">
          <SkeletonBlock className="h-64 rounded-xl" />
          <p className="text-center text-xs text-ink-muted">Đang tải ảnh gốc &amp; 4 góc cũ...</p>
        </div>
      ) : !sourceCanvas ? (
        <div className="p-8 rounded-card-sm bg-subtle/70 border border-dashed border-border-strong text-center space-y-3">
          <AlertTriangle className="w-8 h-8 text-warning mx-auto" aria-hidden="true" />
          <p className="text-sm font-semibold text-ink">
            Chưa tìm thấy ảnh phiếu lưu trên thiết bị này
          </p>
          <p className="text-xs text-ink-muted max-w-md mx-auto">
            Nếu bài này được quét từ điện thoại trước đó, hãy bấm Đồng bộ ngay trên điện thoại hoặc chọn ảnh gốc của bài từ máy để chấm lại ngay.
          </p>
          <Button
            type="button"
            variant="lime"
            size="md"
            onClick={() => fileInputRef.current?.click()}
            icon={<Upload className="w-4 h-4" aria-hidden="true" />}
          >
            Chọn ảnh bài từ máy
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Live Overlay Preview OR Exact 4-Corner Re-alignment */}
          <div className="lg:col-span-7 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-subtle border border-border-subtle">
                <button
                  type="button"
                  onClick={() => setAlignMode(false)}
                  className={`focus-ring px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                    !alignMode ? 'bg-lime text-lime-ink shadow-card' : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Kết quả chấm lại</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAlignMode(true)}
                  className={`focus-ring px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                    alignMode ? 'bg-ochre-soft text-ochre border border-border-ochre' : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  <Crop className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Căn 4 góc</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={scanning || !quad}
                  onClick={handleRotate180}
                  icon={<RotateCw className="w-3.5 h-3.5" aria-hidden="true" />}
                >
                  Xoay 180°
                </Button>
                <Button
                  type="button"
                  variant="surface"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  icon={<Upload className="w-3.5 h-3.5" aria-hidden="true" />}
                >
                  Ảnh khác
                </Button>
              </div>
            </div>

            {/* Source Fidelity Badge: Exact Resolution + Exact 4-Corner Lock Status */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-subtle/80 border border-border-subtle text-[11px] font-mono text-ink-secondary">
              <span className="inline-flex items-center gap-1.5 font-sans font-semibold text-ink">
                <Lock className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
                {sourceOrigin === 'raw_vault' && quadLockedFromOriginal
                  ? 'Đang dùng ảnh gốc & đúng 4 góc cũ'
                  : sourceOrigin === 'warped_vault'
                    ? 'Ảnh phẳng sạch cũ · khóa đúng khung chuẩn'
                    : sourceOrigin === 'overlay_thumb'
                      ? 'Ảnh xem trước cũ · khử màu vòng chấm'
                      : 'Ảnh mới tải lên'}
              </span>
              <span>
                {sourceCanvas.width}×{sourceCanvas.height}px
              </span>
            </div>

            {errorMsg && (
              <div className="px-3 py-2 rounded-lg bg-danger-soft border border-danger/25 text-xs text-danger font-medium">
                {errorMsg}
              </div>
            )}

            {alignMode && quad ? (
              <div className="space-y-2.5">
                <CornerAlignCanvas
                  imageCanvas={sourceCanvas}
                  quad={quad}
                  onChange={setQuad}
                />
                <Button
                  type="button"
                  variant="forest"
                  size="md"
                  fullWidth
                  loading={scanning}
                  onClick={() => {
                    setAlignMode(false);
                    void runScanOnCanvas({
                      canvas: sourceCanvas,
                      origin: sourceOrigin,
                      explicitQuad: quad,
                      explicitInnerMarkers: verifiedInnerMarkers,
                      prefTemplateId: templateId,
                      sens: sensitivity,
                      autoCal: autoCalibrate,
                    });
                  }}
                  icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                >
                  Quét lại theo 4 góc này
                </Button>
              </div>
            ) : (
              <div className="relative rounded-xl overflow-hidden border border-border-subtle bg-forest-deep/10">
                <canvas
                  ref={overlayCanvasRef}
                  className="w-full h-auto max-h-[65vh] object-contain mx-auto block"
                />
                {scanning && (
                  <div className="absolute inset-0 bg-forest-deep/55 backdrop-blur-xs flex items-center justify-center">
                    <div className="px-4 py-2.5 rounded-xl bg-surface border border-border-subtle shadow-modal text-xs font-semibold text-ink inline-flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin text-brand-text" aria-hidden="true" />
                      <span>Đang quét lại OMR...</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right: Controls & Old vs New Score Comparison */}
          <div className="lg:col-span-5 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl bg-subtle border border-border-subtle">
                <p className="text-[11px] font-medium text-ink-muted">Kết quả cũ</p>
                <p className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-ink-secondary">
                  {paper.breakdown.totalScore.toFixed(2)}
                </p>
                <p className="text-[11px] font-mono text-ink-muted">
                  Đề {paper.examCode || '????'}
                </p>
              </div>
              <div className="p-3.5 rounded-xl bg-ochre-soft border border-border-ochre">
                <p className="text-[11px] font-semibold text-ochre">Chấm lại mới</p>
                <p className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-ink">
                  {newBreakdown ? newBreakdown.totalScore.toFixed(2) : '—'}
                </p>
                <p className="text-[11px] font-mono text-ink-secondary">
                  Đề {nextExamCode || '????'}
                  {!matchedKey && ' (thiếu key)'}
                </p>
              </div>
            </div>

            {newBreakdown && (
              <div className="p-3 rounded-xl bg-surface border border-border-subtle text-xs font-mono tabular-nums text-ink-secondary flex flex-wrap items-center justify-between gap-2">
                <span>P.I: {newBreakdown.part1Score.toFixed(2)}</span>
                {exam.config.part2Count > 0 && (
                  <span>P.II: {newBreakdown.part2Score.toFixed(2)}</span>
                )}
                {exam.config.part3Count > 0 && (
                  <span>P.III: {newBreakdown.part3Score.toFixed(2)}</span>
                )}
                <span className="font-sans font-semibold text-ink">
                  {diffCount === 0 ? 'Khớp kết quả cũ' : `Khác ${diffCount} câu`}
                </span>
              </div>
            )}

            <div className="p-4 rounded-xl bg-surface border border-border-subtle space-y-3.5">
              <div>
                <label
                  htmlFor="regrade-template-select"
                  className="block text-xs font-medium text-ink-secondary mb-1"
                >
                  Mẫu phiếu dùng để chấm lại
                </label>
                <select
                  id="regrade-template-select"
                  value={templateId}
                  onChange={(e) => {
                    const nextTpl = e.target.value;
                    setTemplateId(nextTpl);
                    // For legacy warped images, recompute exact margin quad for the selected template
                    const nextQuad =
                      (sourceOrigin === 'warped_vault' || sourceOrigin === 'overlay_thumb') &&
                      sourceCanvas
                        ? buildExactWarpedInnerQuad(
                            sourceCanvas.width,
                            sourceCanvas.height,
                            nextTpl !== 'auto' ? nextTpl : paper.templateIdUsed
                          )
                        : quad;
                    if (nextQuad && nextQuad !== quad) setQuad(nextQuad);
                    if (sourceCanvas) {
                      void runScanOnCanvas({
                        canvas: sourceCanvas,
                        origin: sourceOrigin,
                        explicitQuad: nextQuad,
                        explicitInnerMarkers: verifiedInnerMarkers,
                        prefTemplateId: nextTpl,
                        sens: sensitivity,
                        autoCal: autoCalibrate,
                      });
                    }
                  }}
                  className="focus-ring w-full min-h-[40px] px-3 py-1.5 text-xs font-semibold bg-subtle text-ink border border-border-strong rounded-lg"
                >
                  <option value="auto">Tự nhận diện ({templates.length} mẫu)</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between text-xs mb-1">
                  <label htmlFor="regrade-sens-slider" className="font-medium text-ink-secondary">
                    Độ nhạy gốc
                  </label>
                  <span className="font-mono font-bold text-ink">
                    {sensitivity.toFixed(2)}
                    {autoCalibrate && newDetected?.calibratedSensitivity !== undefined
                      ? ` → ${newDetected.calibratedSensitivity.toFixed(2)}`
                      : ''}
                  </span>
                </div>
                <input
                  id="regrade-sens-slider"
                  type="range"
                  min={0.12}
                  max={0.45}
                  step={0.01}
                  value={sensitivity}
                  onChange={(e) => handleSensitivityChange(Number(e.target.value))}
                  className="w-full accent-brand cursor-pointer"
                />
                <label className="mt-2 flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoCalibrate}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoCalibrate(next);
                      if (sourceCanvas) {
                        void runScanOnCanvas({
                          canvas: sourceCanvas,
                          origin: sourceOrigin,
                          explicitQuad: quad,
                          explicitInnerMarkers: verifiedInnerMarkers,
                          prefTemplateId: templateId,
                          sens: sensitivity,
                          autoCal: next,
                        });
                      }
                    }}
                    className="rounded border-border-strong accent-brand"
                  />
                  <span>Tự cân chỉnh cho bút chì mờ</span>
                </label>
              </div>

              <Button
                type="button"
                variant="forest"
                size="md"
                fullWidth
                loading={scanning}
                onClick={() => {
                  if (!sourceCanvas) return;
                  void runScanOnCanvas({
                    canvas: sourceCanvas,
                    origin: sourceOrigin,
                    explicitQuad: quad,
                    explicitInnerMarkers: verifiedInnerMarkers,
                    prefTemplateId: templateId,
                    sens: sensitivity,
                    autoCal: autoCalibrate,
                  });
                }}
                icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
              >
                Chấm lại ngay
              </Button>

              {isPhachTemplate && (
                <Button
                  type="button"
                  variant="ochre"
                  size="sm"
                  fullWidth
                  loading={ocrBusy}
                  onClick={() => void handleRunAiPhach()}
                  icon={<Sparkles className="w-3.5 h-3.5" aria-hidden="true" />}
                >
                  AI đọc lại Số phách &amp; STT
                </Button>
              )}

              {ocrNotice && <p className="text-[11px] text-warning">{ocrNotice}</p>}
              {aiPhach && (aiPhach.soPhach || aiPhach.soThuTu) && (
                <p className="text-xs font-medium text-success">
                  AI đọc mới: {aiPhach.soPhach ? `Phách ${aiPhach.soPhach}` : ''}{' '}
                  {aiPhach.soThuTu ? `STT ${aiPhach.soThuTu}` : ''}
                </p>
              )}
            </div>

            {newDetected && newDetected.warnings.length > 0 && (
              <div className="p-3 rounded-xl bg-warning-soft border border-warning/30 text-xs text-ink space-y-1">
                <p className="font-semibold text-warning">
                  {newDetected.warnings.length} cảnh báo mới:
                </p>
                <ul className="list-disc pl-4 space-y-0.5 text-ink-secondary">
                  {newDetected.warnings.slice(0, 4).map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </ModalSheet>
  );
};
