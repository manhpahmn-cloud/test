import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Crop,
  Eye,
  RefreshCw,
  RotateCw,
  Sparkles,
  Upload,
} from 'lucide-react';
import type {
  CornerQuad,
  DetectedSheetData,
  Exam,
  GradeBreakdown,
  GradedPaper,
  SheetTemplate,
  StudentNameSource,
} from '../types/exam';
import { buildDetectFiducialOptions } from '../omr/customTemplates';
import { detectCornersAsync, warpAndScanAsync } from '../omr/omrWorkerClient';
import { gradeSheet } from '../omr/scoring';
import { cropStudentNameStrip, drawGradingOverlay } from '../omr/sampleSheet';
import { countAnswerDiffs } from '../utils/rosterUtils';
import {
  loadPaperSourceFromVault,
  releaseCanvas,
  savePaperSourceToVault,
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

type SourceOrigin = 'clean_vault' | 'overlay_thumb' | 'uploaded' | 'none';

/**
 * Loads a data URL / image URL into an offscreen HTMLCanvasElement scaled safely for OMR.
 */
function loadDataUrlToCanvas(dataUrl: string, maxDim = 1500): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const ratio = Math.min(1, maxDim / Math.max(1, img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * ratio));
      c.height = Math.max(1, Math.round(img.naturalHeight * ratio));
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
 * Reduces saturated colored overlay grading rings (emerald/red/amber) when re-grading
 * a legacy overlay thumbnail so drawn rings do not interfere with grayscale bubble sampling.
 */
function neutralizeOverlayRings(rgba: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC - minC;
    if (sat >= 42) {
      // Push strongly chromatic ring pixels toward light paper tone
      out[i] = 242;
      out[i + 1] = 242;
      out[i + 2] = 242;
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
  const uploadedSourceUrlRef = useRef<string | null>(null);

  const [sourceCanvas, setSourceCanvas] = useState<HTMLCanvasElement | null>(null);
  const [sourceOrigin, setSourceOrigin] = useState<SourceOrigin>('none');
  const [loadingSource, setLoadingSource] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrNotice, setOcrNotice] = useState('');

  const [templateId, setTemplateId] = useState<string>(
    paper.templateIdUsed || paper.detected?.templateIdUsed || exam.templateId || 'auto'
  );
  const [sensitivity, setSensitivity] = useState<number>(
    paper.detected?.calibratedSensitivity ?? 0.24
  );
  const [autoCalibrate, setAutoCalibrate] = useState(true);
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

  const runScanOnCanvas = useCallback(
    async (
      canvas: HTMLCanvasElement,
      origin: SourceOrigin,
      customQuad: CornerQuad | null,
      prefTemplateId: string,
      sens: number,
      autoCal: boolean
    ) => {
      setScanning(true);
      setErrorMsg('');
      try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Không đọc được dữ liệu ảnh.');
        const rawImg = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const workingRgba =
          origin === 'overlay_thumb' ? neutralizeOverlayRings(rawImg.data) : new Uint8ClampedArray(rawImg.data);

        let useQuad = customQuad;
        let innerMarkers = verifiedInnerMarkers;

        if (!useQuad) {
          const detectOpts = buildDetectFiducialOptions(prefTemplateId, templates);
          const cornerRes = await detectCornersAsync({
            rgba: new Uint8ClampedArray(workingRgba),
            width: canvas.width,
            height: canvas.height,
            options: detectOpts,
            transferRgba: true,
          });
          if (origin === 'overlay_thumb' && !cornerRes.autoDetected) {
            // Overlay thumbnails are already warped with small outer border margins
            useQuad = {
              tl: { x: canvas.width * 0.048, y: canvas.height * 0.034 },
              tr: { x: canvas.width * 0.952, y: canvas.height * 0.034 },
              br: { x: canvas.width * 0.952, y: canvas.height * 0.966 },
              bl: { x: canvas.width * 0.048, y: canvas.height * 0.966 },
            };
            innerMarkers = 0;
          } else {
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

        setWarpedBuffer(scanRes.warped);
        setNewDetected(scanRes.detected);
        setNewTemplateUsed(scanRes.templateUsed);
        if (scanRes.wasFlipped180) {
          setQuad(scanRes.effectiveQuad);
        }
      } catch (err: unknown) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Không thể chấm lại từ ảnh này.'
        );
      } finally {
        setScanning(false);
      }
    },
    [exam.config, templates, verifiedInnerMarkers]
  );

  // Load best available image for this paper on mount
  useEffect(() => {
    let active = true;
    const init = async () => {
      setLoadingSource(true);
      setErrorMsg('');
      try {
        // Priority 1: Clean un-annotated source photo in IndexedDB
        const cleanUrl = await loadPaperSourceFromVault(paper.id);
        if (!active) return;
        if (cleanUrl) {
          const canvas = await loadDataUrlToCanvas(cleanUrl);
          if (!active) {
            releaseCanvas(canvas);
            return;
          }
          setSourceCanvas(canvas);
          setSourceOrigin('clean_vault');
          setLoadingSource(false);
          await runScanOnCanvas(canvas, 'clean_vault', null, templateId, sensitivity, autoCalibrate);
          return;
        }

        // Priority 2: Existing overlay thumbnail (in memory, cloudThumb, or IndexedDB)
        const thumbUrl =
          paper.thumbnailDataUrl ||
          (onLoadPaperThumbnail ? await onLoadPaperThumbnail(paper.id) : null);
        if (!active) return;
        if (thumbUrl) {
          const canvas = await loadDataUrlToCanvas(thumbUrl);
          if (!active) {
            releaseCanvas(canvas);
            return;
          }
          setSourceCanvas(canvas);
          setSourceOrigin('overlay_thumb');
          setLoadingSource(false);
          await runScanOnCanvas(canvas, 'overlay_thumb', null, templateId, sensitivity, autoCalibrate);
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

  // Clean up offscreen canvas on unmount
  useEffect(() => {
    return () => {
      releaseCanvas(sourceCanvas);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  // Draw live grading overlay preview whenever scan result updates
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
      const canvas = await loadDataUrlToCanvas(dataUrl);
      releaseCanvas(sourceCanvas);
      uploadedSourceUrlRef.current = dataUrl;
      setSourceCanvas(canvas);
      setSourceOrigin('uploaded');
      setQuad(null);
      setAlignMode(false);
      await runScanOnCanvas(canvas, 'uploaded', null, templateId, sensitivity, autoCalibrate);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Không đọc được tệp ảnh.');
    } finally {
      setLoadingSource(false);
    }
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
    void runScanOnCanvas(sourceCanvas, sourceOrigin, flipped, templateId, sensitivity, autoCalibrate);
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

    if (sourceOrigin === 'uploaded' && uploadedSourceUrlRef.current) {
      await savePaperSourceToVault(paper.id, uploadedSourceUrlRef.current);
    }

    const finalSbd = isPhachTemplate
      ? aiPhach?.soPhach || paper.sbd || newDetected.sbd
      : newDetected.sbd.replace(/\?/g, '') || paper.sbd;
    const finalName = isPhachTemplate && aiPhach?.soThuTu
      ? `STT ${aiPhach.soThuTu}`
      : paper.studentName;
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
        ...(aiPhach?.soThuTu ? { soThuTu: aiPhach.soThuTu } : paper.detected?.soThuTu ? { soThuTu: paper.detected.soThuTu } : {}),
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
          <p className="text-center text-xs text-ink-muted">Đang tải ảnh phiếu để chấm lại...</p>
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
          {/* Left: Live Overlay Preview OR 4-Corner Re-alignment */}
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

            {sourceOrigin === 'overlay_thumb' && (
              <div className="px-3 py-2 rounded-lg bg-warning-soft/80 border border-warning/30 text-[11px] text-ink-secondary">
                Đang dùng ảnh bản xem trước (bài cũ trước khi lưu ảnh gốc riêng). Hệ thống đã tự khử vòng màu cũ để chấm lại — bạn cũng có thể bấm <strong>Ảnh khác</strong> nếu có ảnh gốc nét hơn.
              </div>
            )}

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
                    void runScanOnCanvas(
                      sourceCanvas,
                      sourceOrigin,
                      quad,
                      templateId,
                      sensitivity,
                      autoCalibrate
                    );
                  }}
                  icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                >
                  Quét lại theo 4 góc mới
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
            {/* Old vs New Score Comparison */}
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

            {/* Scan Parameters */}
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
                    void runScanOnCanvas(
                      sourceCanvas,
                      sourceOrigin,
                      quad,
                      nextTpl,
                      sensitivity,
                      autoCalibrate
                    );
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
                    Độ nhạy ô tô
                  </label>
                  <span className="font-mono font-bold text-ink">
                    {sensitivity.toFixed(2)}
                  </span>
                </div>
                <input
                  id="regrade-sens-slider"
                  type="range"
                  min={0.12}
                  max={0.45}
                  step={0.01}
                  value={sensitivity}
                  onChange={(e) => setSensitivity(Number(e.target.value))}
                  onPointerUp={() =>
                    void runScanOnCanvas(
                      sourceCanvas,
                      sourceOrigin,
                      quad,
                      templateId,
                      sensitivity,
                      autoCalibrate
                    )
                  }
                  className="w-full accent-brand cursor-pointer"
                />
                <label className="mt-2 flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoCalibrate}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoCalibrate(next);
                      void runScanOnCanvas(
                        sourceCanvas,
                        sourceOrigin,
                        quad,
                        templateId,
                        sensitivity,
                        next
                      );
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
                onClick={() =>
                  void runScanOnCanvas(
                    sourceCanvas,
                    sourceOrigin,
                    quad,
                    templateId,
                    sensitivity,
                    autoCalibrate
                  )
                }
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
                  AI đọc lại Số phách & STT
                </Button>
              )}

              {ocrNotice && (
                <p className="text-[11px] text-warning">{ocrNotice}</p>
              )}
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
