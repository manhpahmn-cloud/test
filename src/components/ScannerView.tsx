import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CornerUpLeft,
  Crosshair,
  Flashlight,
  ImageUp,
  LayoutGrid,
  Loader2,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  RotateCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  SwitchCamera,
  Timer,
  Undo2,
  Volume2,
  VolumeX,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type AnswerKey,
  type CornerQuad,
  type DetectedSheetData,
  type Exam,
  type GradedPaper,
  type Part1Choice,
  type Part2Choice,
  type Part2SubKey,
  type ScanMode,
  type SheetTemplate,
  type StudentNameSource,
} from '../types/exam';
import {
  type CornerDetectionResult,
  detectFiducialCorners,
} from '../omr/detector';
import {
  buildDetectFiducialOptions,
  createClassic50Template,
  renderCustomTemplateSampleRgba,
  warpAndScanWithTemplateAutoDetect,
} from '../omr/customTemplates';
import {
  cropStudentNameStrip,
  drawGradingOverlay,
  renderSampleSheetCanvas,
} from '../omr/sampleSheet';
import { gradeSheet, splitPart3ToColumns } from '../omr/scoring';
import type { BatchDuplicatePolicy } from '../omr/batch';
import { lookupRosterName } from '../utils/excelExport';
import { recognizeStudentNamesBatch } from '../utils/nameOcrClient';
import { playScanSuccessTone } from '../utils/feedback';
import {
  acquireVerifiedCameraStream,
  prepareIosVideoElement,
  sortCameraDevicesForIos,
  stopMediaStream,
  type CameraDeviceOption,
} from '../utils/cameraStream';
import { computeRosterProgress } from '../utils/rosterUtils';
import { CornerAlignCanvas } from './CornerAlignCanvas';
import { BatchScannerView } from './BatchScannerView';

interface ScannerViewProps {
  exam: Exam;
  templates: SheetTemplate[];
  scanMode: ScanMode;
  onChangeScanMode: (mode: ScanMode) => void;
  onSavePaper: (paper: GradedPaper, replacePaperId?: string) => void;
  onDeletePaper: (paperId: string) => void;
  onSaveBatchPapers: (papers: GradedPaper[], policy: BatchDuplicatePolicy) => void;
  onUpdateRoster: (roster: Record<string, string> | undefined) => void;
  onSaveMasterKey: (key: AnswerKey) => void;
  onOpenTemplateStudio: () => void;
  onGoToResults: () => void;
}

interface WarpedBufferState {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  innerW: number;
  innerH: number;
}

interface ContinuousSavedCard {
  paperId: string;
  order: number;
  sbd: string;
  studentName?: string;
  examCode: string;
  score: number;
  totalMax: number;
  templateName?: string;
  hadWarning: boolean;
}

const P1_CHOICES: Part1Choice[] = ['A', 'B', 'C', 'D'];
const P2_SUBS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

const AUTO_CAPTURE_DELAY_STORAGE_KEY = 'omr_auto_capture_delay_ms';
const CONTINUOUS_SWAP_DELAY_STORAGE_KEY = 'omr_continuous_swap_delay_ms';

const AUTO_CAPTURE_DELAY_OPTIONS = [
  { ms: 800, label: '0.8s' },
  { ms: 1500, label: '1.5s' },
  { ms: 2000, label: '2s' },
  { ms: 3000, label: '3s' },
] as const;

const CONTINUOUS_SWAP_DELAY_OPTIONS = [
  { ms: 1500, label: '1.5s' },
  { ms: 2500, label: '2.5s' },
  { ms: 3500, label: '3.5s' },
  { ms: 5000, label: '5s' },
] as const;

const DEFAULT_AUTO_CAPTURE_DELAY_MS = 1500;
const DEFAULT_CONTINUOUS_SWAP_DELAY_MS = 2500;
const CAMERA_START_GRACE_MS = 600;
const QUAD_STEP_STABILITY_PX = 14;
const QUAD_ANCHOR_STABILITY_PX = 24;

function loadStoredDelayMs(key: string, fallback: number, allowed: readonly number[]): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && allowed.includes(parsed)) {
      return parsed;
    }
  } catch {
    // Ignore storage read errors in private mode
  }
  return fallback;
}

function quadMaxCornerDelta(a: CornerQuad, b: CornerQuad): number {
  const corners: Array<keyof CornerQuad> = ['tl', 'tr', 'br', 'bl'];
  let maxDist = 0;
  for (const key of corners) {
    const dx = a[key].x - b[key].x;
    const dy = a[key].y - b[key].y;
    const dist = Math.hypot(dx, dy);
    if (dist > maxDist) maxDist = dist;
  }
  return maxDist;
}

function computeCenterSignature16x16(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const sig = new Uint8Array(256);
  const startX = Math.floor(w * 0.2);
  const spanX = Math.max(1, Math.floor(w * 0.6));
  const startY = Math.floor(h * 0.2);
  const spanY = Math.max(1, Math.floor(h * 0.6));
  for (let gy = 0; gy < 16; gy++) {
    const y = Math.min(h - 1, startY + Math.floor(((gy + 0.5) * spanY) / 16));
    for (let gx = 0; gx < 16; gx++) {
      const x = Math.min(w - 1, startX + Math.floor(((gx + 0.5) * spanX) / 16));
      const p = (y * w + x) * 4;
      sig[gy * 16 + gx] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
    }
  }
  return sig;
}

function signatureMeanAbsDiff(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / a.length;
}

export const ScannerView: React.FC<ScannerViewProps> = ({
  exam,
  templates,
  scanMode,
  onChangeScanMode,
  onSavePaper,
  onDeletePaper,
  onSaveBatchPapers,
  onUpdateRoster,
  onSaveMasterKey,
  onOpenTemplateStudio,
  onGoToResults,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lockStartAtRef = useRef<number | null>(null);
  const lockAnchorQuadRef = useRef<CornerQuad | null>(null);
  const prevLockedQuadRef = useRef<CornerQuad | null>(null);
  const cameraReadyAtRef = useRef<number>(0);
  const cameraSessionIdRef = useRef<number>(0);

  // Continuous rapid scan refs
  const continuousStageRef = useRef<'ready' | 'awaiting_swap'>('ready');
  const lastSwapLumaRef = useRef<Uint8Array | null>(null);
  const missingSheetTicksRef = useRef<number>(0);
  const swapCooldownUntilRef = useRef<number>(0);
  const swapDetectedRef = useRef<boolean>(false);
  const lastSavedFingerprintRef = useRef<string>('');
  const continuousBusyRef = useRef<boolean>(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [availableCameras, setAvailableCameras] = useState<CameraDeviceOption[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState('');
  const [cameraError, setCameraError] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [autoCaptureDelayMs, setAutoCaptureDelayMs] = useState<number>(() =>
    loadStoredDelayMs(
      AUTO_CAPTURE_DELAY_STORAGE_KEY,
      DEFAULT_AUTO_CAPTURE_DELAY_MS,
      AUTO_CAPTURE_DELAY_OPTIONS.map((o) => o.ms)
    )
  );
  const [continuousMode, setContinuousMode] = useState(false);
  const [continuousSwapDelayMs, setContinuousSwapDelayMs] = useState<number>(() =>
    loadStoredDelayMs(
      CONTINUOUS_SWAP_DELAY_STORAGE_KEY,
      DEFAULT_CONTINUOUS_SWAP_DELAY_MS,
      CONTINUOUS_SWAP_DELAY_OPTIONS.map((o) => o.ms)
    )
  );
  const [pauseOnWarning, setPauseOnWarning] = useState(true);
  const [continuousStage, setContinuousStage] = useState<'ready' | 'awaiting_swap'>('ready');
  const [continuousCount, setContinuousCount] = useState(0);
  const [continuousLastCard, setContinuousLastCard] = useState<ContinuousSavedCard | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(exam.templateId || 'auto');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [liveStatus, setLiveStatus] = useState<'searching' | 'aligning' | 'locking' | 'locked'>('searching');
  const [liveMarkersFound, setLiveMarkersFound] = useState<number>(0);
  const [liveIsFourCorner, setLiveIsFourCorner] = useState<boolean>(false);
  const [captureCountdownSec, setCaptureCountdownSec] = useState<number | null>(null);
  const [captureProgress, setCaptureProgress] = useState<number>(0);
  const [swapCooldownSec, setSwapCooldownSec] = useState<number>(0);
  const [swapDetected, setSwapDetected] = useState<boolean>(false);
  const [showScanOptions, setShowScanOptions] = useState<boolean>(false);
  const [showSampleTests, setShowSampleTests] = useState<boolean>(false);

  const handleSelectAutoCaptureDelay = useCallback((ms: number) => {
    setAutoCaptureDelayMs(ms);
    lockStartAtRef.current = null;
    lockAnchorQuadRef.current = null;
    prevLockedQuadRef.current = null;
    setCaptureCountdownSec(null);
    setCaptureProgress(0);
    try {
      window.localStorage.setItem(AUTO_CAPTURE_DELAY_STORAGE_KEY, String(ms));
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const handleSelectContinuousSwapDelay = useCallback((ms: number) => {
    setContinuousSwapDelayMs(ms);
    try {
      window.localStorage.setItem(CONTINUOUS_SWAP_DELAY_STORAGE_KEY, String(ms));
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const detectOptions = useMemo(
    () => buildDetectFiducialOptions(selectedTemplateId, templates),
    [selectedTemplateId, templates]
  );

  const rosterProgress = useMemo(
    () => computeRosterProgress(exam.roster, exam.papers),
    [exam.roster, exam.papers]
  );

  const recentPapers = useMemo(
    () =>
      [...exam.papers]
        .sort((a, b) => new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime())
        .slice(0, 5),
    [exam.papers]
  );

  // Scanned sheet states
  const [sourceCanvas, setSourceCanvas] = useState<HTMLCanvasElement | null>(null);
  const [quad, setQuad] = useState<CornerQuad | null>(null);
  const [cornerInfo, setCornerInfo] = useState<CornerDetectionResult | null>(null);
  const [warpedBuffer, setWarpedBuffer] = useState<WarpedBufferState | null>(null);
  const [detected, setDetected] = useState<DetectedSheetData | null>(null);
  const [sensitivity, setSensitivity] = useState<number>(0.24);
  const [alignMode, setAlignMode] = useState<boolean>(false);

  // Editable review fields
  const [sbdInput, setSbdInput] = useState('');
  const [studentName, setStudentName] = useState('');
  const [studentNameSource, setStudentNameSource] = useState<StudentNameSource>('none');
  const [singleOcrLoading, setSingleOcrLoading] = useState(false);
  const [singleOcrNotice, setSingleOcrNotice] = useState('');
  const [examCodeInput, setExamCodeInput] = useState('');
  const [part4Score, setPart4Score] = useState<number>(0);
  const [savedNotice, setSavedNotice] = useState('');
  const [reviewSection, setReviewSection] = useState<'p1' | 'p2' | 'p3'>('p1');

  const stopCamera = useCallback(() => {
    cameraSessionIdRef.current += 1;
    if (streamRef.current) {
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        // Ignore pause errors on detached elements
      }
      video.srcObject = null;
    }
    const overlay = trackingCanvasRef.current;
    if (overlay) {
      overlay.getContext('2d')?.clearRect(0, 0, overlay.width, overlay.height);
    }
    lockStartAtRef.current = null;
    lockAnchorQuadRef.current = null;
    prevLockedQuadRef.current = null;
    cameraReadyAtRef.current = 0;
    continuousStageRef.current = 'ready';
    lastSwapLumaRef.current = null;
    missingSheetTicksRef.current = 0;
    swapCooldownUntilRef.current = 0;
    swapDetectedRef.current = false;
    continuousBusyRef.current = false;
    setContinuousStage('ready');
    setCameraActive(false);
    setCameraStarting(false);
    setNeedsTapToPlay(false);
    setTorchOn(false);
    setTorchSupported(false);
    setLiveStatus('searching');
    setLiveMarkersFound(0);
    setCaptureCountdownSec(null);
    setCaptureProgress(0);
    setSwapCooldownSec(0);
    setSwapDetected(false);
  }, []);

  // Ensure iOS WebKit attributes (playsinline + webkit-playsinline + muted) are set on mount
  useEffect(() => {
    if (!detected && videoRef.current) {
      prepareIosVideoElement(videoRef.current);
    }
  }, [detected]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const runWarpAndScan = useCallback(
    (
      src: HTMLCanvasElement,
      corners: CornerQuad,
      sens: number,
      verifiedInnerMarkers = 0,
      overrideTemplateId?: string
    ) => {
      const ctx = src.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const imgData = ctx.getImageData(0, 0, src.width, src.height);
      const { warped, detected: det, effectiveQuad, wasFlipped180 } = warpAndScanWithTemplateAutoDetect(
        imgData.data,
        src.width,
        src.height,
        corners,
        exam.config,
        sens,
        templates,
        overrideTemplateId ?? selectedTemplateId,
        verifiedInnerMarkers
      );
      if (wasFlipped180) {
        setQuad(effectiveQuad);
      }
      setWarpedBuffer(warped);
      setDetected(det);
      const cleanSbd = det.sbd.replace(/\?/g, '');
      setSbdInput(cleanSbd);
      setExamCodeInput(det.examCode.replace(/\?/g, ''));
      const rosterHit = lookupRosterName(exam.roster, cleanSbd);
      if (rosterHit) {
        setStudentName(rosterHit);
        setStudentNameSource('roster');
      } else {
        setStudentName('');
        setStudentNameSource('none');
      }
      setSingleOcrNotice('');
      setPart4Score(0);
      setSavedNotice('');
    },
    [exam.config, exam.roster, selectedTemplateId, templates]
  );

  const processCapturedCanvas = useCallback(
    (canvas: HTMLCanvasElement) => {
      stopCamera();
      const maxDim = 1500;
      let workingCanvas = canvas;
      if (Math.max(canvas.width, canvas.height) > maxDim) {
        const ratio = maxDim / Math.max(canvas.width, canvas.height);
        const scaled = document.createElement('canvas');
        scaled.width = Math.round(canvas.width * ratio);
        scaled.height = Math.round(canvas.height * ratio);
        scaled
          .getContext('2d', { willReadFrequently: true })!
          .drawImage(canvas, 0, 0, scaled.width, scaled.height);
        workingCanvas = scaled;
      }

      const ctx = workingCanvas.getContext('2d', { willReadFrequently: true })!;
      const imgData = ctx.getImageData(0, 0, workingCanvas.width, workingCanvas.height);
      const cornerRes = detectFiducialCorners(
        imgData.data,
        workingCanvas.width,
        workingCanvas.height,
        detectOptions
      );

      setSourceCanvas(workingCanvas);
      setQuad(cornerRes.quad);
      setCornerInfo(cornerRes);
      setAlignMode(!cornerRes.autoDetected);
      runWarpAndScan(workingCanvas, cornerRes.quad, sensitivity, cornerRes.verifiedInnerMarkers);
      if (cornerRes.autoDetected) {
        playScanSuccessTone(soundEnabled);
      }
    },
    [detectOptions, runWarpAndScan, sensitivity, soundEnabled, stopCamera]
  );

  const captureFromCamera = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d', { willReadFrequently: true })!.drawImage(video, 0, 0);
    processCapturedCanvas(c);
  }, [processCapturedCanvas]);

  const captureAndSaveContinuous = useCallback(
    (frameSignature: Uint8Array) => {
      const video = videoRef.current;
      if (!video || !video.videoWidth || continuousBusyRef.current) return;
      continuousBusyRef.current = true;
      try {
        const raw = document.createElement('canvas');
        raw.width = video.videoWidth;
        raw.height = video.videoHeight;
        raw.getContext('2d', { willReadFrequently: true })!.drawImage(video, 0, 0);

        const maxDim = 1400;
        let working = raw;
        if (Math.max(raw.width, raw.height) > maxDim) {
          const ratio = maxDim / Math.max(raw.width, raw.height);
          const scaled = document.createElement('canvas');
          scaled.width = Math.round(raw.width * ratio);
          scaled.height = Math.round(raw.height * ratio);
          scaled
            .getContext('2d', { willReadFrequently: true })!
            .drawImage(raw, 0, 0, scaled.width, scaled.height);
          working = scaled;
        }

        const ctx = working.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        const imgData = ctx.getImageData(0, 0, working.width, working.height);
        const cornerRes = detectFiducialCorners(
          imgData.data,
          working.width,
          working.height,
          detectOptions
        );
        const { warped, detected: det, templateUsed } = warpAndScanWithTemplateAutoDetect(
          imgData.data,
          working.width,
          working.height,
          cornerRes.quad,
          exam.config,
          sensitivity,
          templates,
          selectedTemplateId,
          cornerRes.verifiedInnerMarkers
        );

        const cleanSbd = det.sbd.replace(/\?/g, '');
        const cleanCode = det.examCode.replace(/\?/g, '');
        const matched = exam.answerKeys.find((k) => k.code === cleanCode) ?? null;
        const bd = gradeSheet(det, matched, exam.config, 0);

        const hasMulti = Object.values(det.part1).some((v) => v === 'MULTI');
        const hasWarning =
          !cornerRes.autoDetected ||
          !matched ||
          det.sbd.includes('?') ||
          det.examCode.includes('?') ||
          hasMulti;

        // If teacher wants to pause on warnings, stop camera and drop into manual review!
        if (pauseOnWarning && hasWarning) {
          stopCamera();
          setSourceCanvas(working);
          setQuad(cornerRes.quad);
          setCornerInfo(cornerRes);
          setAlignMode(!cornerRes.autoDetected);
          setWarpedBuffer(warped);
          setDetected(det);
          setSbdInput(cleanSbd);
          setExamCodeInput(cleanCode);
          const rosterHit = lookupRosterName(exam.roster, cleanSbd);
          setStudentName(rosterHit ?? '');
          setStudentNameSource(rosterHit ? 'roster' : 'none');
          setSavedNotice('Đã tạm dừng quét liên tục vì phiếu có cảnh báo cần kiểm tra.');
          return;
        }

        const p1Sig = Array.from({ length: Math.min(12, exam.config.part1Count) }, (_, i) => det.part1[i + 1] ?? '_').join('');
        const fingerprint = `${cleanSbd || det.sbd}|${cleanCode || det.examCode}|${p1Sig}`;
        if (fingerprint === lastSavedFingerprintRef.current) {
          // Same paper held steady — enter swap-cooldown without duplicate save
          const duplicateCooldown = Math.min(1500, continuousSwapDelayMs);
          lastSwapLumaRef.current = frameSignature;
          missingSheetTicksRef.current = 0;
          swapCooldownUntilRef.current = Date.now() + duplicateCooldown;
          swapDetectedRef.current = false;
          lockStartAtRef.current = null;
          lockAnchorQuadRef.current = null;
          prevLockedQuadRef.current = null;
          continuousStageRef.current = 'awaiting_swap';
          setContinuousStage('awaiting_swap');
          setSwapDetected(false);
          setSwapCooldownSec(duplicateCooldown / 1000);
          setCaptureCountdownSec(null);
          setCaptureProgress(0);
          return;
        }

        // Render compact thumbnail for IndexedDB vault
        const overlayCanvas = document.createElement('canvas');
        drawGradingOverlay(overlayCanvas, warped, det, matched, exam.config, bd, templateUsed);
        const thumb = document.createElement('canvas');
        thumb.width = 420;
        thumb.height = Math.max(
          1,
          Math.round((420 * overlayCanvas.height) / Math.max(1, overlayCanvas.width))
        );
        thumb
          .getContext('2d', { willReadFrequently: true })!
          .drawImage(overlayCanvas, 0, 0, thumb.width, thumb.height);
        const thumbnailDataUrl = thumb.toDataURL('image/jpeg', 0.72);

        const rosterHit = lookupRosterName(exam.roster, cleanSbd);
        const paperId = `paper-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const paper: GradedPaper = {
          id: paperId,
          examId: exam.id,
          sbd: cleanSbd || det.sbd,
          studentName: rosterHit ?? undefined,
          studentNameSource: rosterHit ? 'roster' : 'none',
          examCode: cleanCode || det.examCode,
          scannedAt: new Date().toISOString(),
          detected: {
            ...det,
            sbd: cleanSbd || det.sbd,
            examCode: cleanCode || det.examCode,
          },
          part4Score: 0,
          breakdown: bd,
          thumbnailDataUrl,
          templateIdUsed: templateUsed.id,
        };

        onSavePaper(paper);
        playScanSuccessTone(soundEnabled);
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(45);
        }

        lastSavedFingerprintRef.current = fingerprint;
        lastSwapLumaRef.current = frameSignature;
        missingSheetTicksRef.current = 0;
        swapCooldownUntilRef.current = Date.now() + continuousSwapDelayMs;
        swapDetectedRef.current = false;
        lockStartAtRef.current = null;
        lockAnchorQuadRef.current = null;
        prevLockedQuadRef.current = null;
        continuousStageRef.current = 'awaiting_swap';
        setContinuousStage('awaiting_swap');
        setSwapDetected(false);
        setSwapCooldownSec(continuousSwapDelayMs / 1000);
        setCaptureCountdownSec(null);
        setCaptureProgress(0);

        setContinuousCount((prev) => {
          const nextOrder = prev + 1;
          setContinuousLastCard({
            paperId,
            order: nextOrder,
            sbd: paper.sbd,
            studentName: paper.studentName,
            examCode: paper.examCode,
            score: bd.totalScore,
            totalMax: bd.totalMax,
            templateName: templateUsed.name,
            hadWarning: hasWarning,
          });
          return nextOrder;
        });
      } finally {
        continuousBusyRef.current = false;
      }
    },
    [
      continuousSwapDelayMs,
      detectOptions,
      exam.answerKeys,
      exam.config,
      exam.id,
      exam.roster,
      onSavePaper,
      pauseOnWarning,
      selectedTemplateId,
      sensitivity,
      soundEnabled,
      stopCamera,
      templates,
    ]
  );

  // Real-time frame-free fiducial tracking loop while camera is live
  useEffect(() => {
    if (!cameraActive) return;

    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const overlay = trackingCanvasRef.current;
      if (!video || !overlay || video.readyState < 2 || !video.videoWidth) return;

      const now = Date.now();
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const targetW = 420;
      const targetH = Math.max(120, Math.round((targetW * vh) / vw));

      if (!scratchCanvasRef.current) {
        scratchCanvasRef.current = document.createElement('canvas');
      }
      const scratch = scratchCanvasRef.current;
      scratch.width = targetW;
      scratch.height = targetH;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      if (!sctx) return;
      sctx.drawImage(video, 0, 0, targetW, targetH);

      const frameData = sctx.getImageData(0, 0, targetW, targetH);
      const res = detectFiducialCorners(frameData.data, targetW, targetH, detectOptions);

      // Draw live quadrilateral tracking overlay directly over the video
      overlay.width = targetW;
      overlay.height = targetH;
      const octx = overlay.getContext('2d');
      if (octx) {
        octx.clearRect(0, 0, targetW, targetH);
        if (res.autoDetected) {
          const q = res.quad;
          const awaitingSwap = continuousMode && continuousStageRef.current === 'awaiting_swap';
          octx.save();
          octx.beginPath();
          octx.moveTo(q.tl.x, q.tl.y);
          octx.lineTo(q.tr.x, q.tr.y);
          octx.lineTo(q.br.x, q.br.y);
          octx.lineTo(q.bl.x, q.bl.y);
          octx.closePath();
          octx.fillStyle = awaitingSwap
            ? 'rgba(245, 158, 11, 0.14)'
            : 'rgba(16, 185, 129, 0.14)';
          octx.fill();
          octx.strokeStyle = awaitingSwap ? '#F59E0B' : '#34D399';
          octx.lineWidth = 3;
          octx.stroke();

          for (const pt of [q.tl, q.tr, q.br, q.bl]) {
            const half = 9;
            octx.fillStyle = awaitingSwap
              ? 'rgba(245, 158, 11, 0.22)'
              : 'rgba(16, 185, 129, 0.22)';
            octx.fillRect(pt.x - half, pt.y - half, half * 2, half * 2);
            octx.strokeStyle = awaitingSwap ? '#F59E0B' : '#34D399';
            octx.lineWidth = 2.5;
            octx.strokeRect(pt.x - half, pt.y - half, half * 2, half * 2);

            octx.beginPath();
            octx.arc(pt.x, pt.y, 2.5, 0, Math.PI * 2);
            octx.fillStyle = '#FFFFFF';
            octx.fill();
          }
          octx.restore();
        }
      }

      const hasCustomTemplates = templates.some((t) => !t.isBuiltIn);
      const allowFourCornerCustom =
        res.foundCount === 4 &&
        (res.refinedCornersCount ?? 0) >= 3 &&
        hasCustomTemplates &&
        selectedTemplateId !== BUILT_IN_CV1239_TEMPLATE_ID;
      const isSheetLocked =
        res.autoDetected && (res.verifiedInnerMarkers >= 3 || allowFourCornerCustom);
      const isFourCornerOnly = res.verifiedInnerMarkers === 0 && res.foundCount === 4;
      setLiveIsFourCorner(isFourCornerOnly);
      const displayCount = isFourCornerOnly ? res.foundCount : 4 + res.verifiedInnerMarkers;

      const isContinuousGrading = continuousMode && scanMode === 'grade';
      let continuousFrameSig: Uint8Array | null = null;

      // Continuous rapid scan state machine: enforce both real sheet swap AND configurable cooldown delay
      if (isContinuousGrading) {
        continuousFrameSig = computeCenterSignature16x16(frameData.data, targetW, targetH);
        if (continuousStageRef.current === 'awaiting_swap') {
          if (!isSheetLocked) {
            missingSheetTicksRef.current += 1;
          } else {
            missingSheetTicksRef.current = 0;
          }
          const diff = lastSwapLumaRef.current
            ? signatureMeanAbsDiff(continuousFrameSig, lastSwapLumaRef.current)
            : 99;
          if (diff > 18 || missingSheetTicksRef.current >= 2) {
            swapDetectedRef.current = true;
            setSwapDetected(true);
          }

          const cooldownLeftMs = Math.max(0, swapCooldownUntilRef.current - now);
          setSwapCooldownSec(cooldownLeftMs > 0 ? cooldownLeftMs / 1000 : 0);

          if (cooldownLeftMs <= 0 && swapDetectedRef.current) {
            continuousStageRef.current = 'ready';
            setContinuousStage('ready');
            lastSwapLumaRef.current = null;
            missingSheetTicksRef.current = 0;
            swapDetectedRef.current = false;
            setSwapDetected(false);
            setSwapCooldownSec(0);
            lockStartAtRef.current = null;
            lockAnchorQuadRef.current = null;
            prevLockedQuadRef.current = null;
            setCaptureCountdownSec(null);
            setCaptureProgress(0);
            setLiveStatus('searching');
            return;
          }

          setLiveStatus('locked');
          setLiveMarkersFound(displayCount);
          return;
        }
      }

      if (!isSheetLocked) {
        lockStartAtRef.current = null;
        lockAnchorQuadRef.current = null;
        prevLockedQuadRef.current = null;
        setCaptureCountdownSec(null);
        setCaptureProgress(0);
        setLiveStatus('searching');
        setLiveMarkersFound(res.foundCount);
        return;
      }

      setLiveMarkersFound(displayCount);

      // Manual capture mode (auto-capture disabled and not in continuous mode)
      if (!isContinuousGrading && !autoCapture) {
        lockStartAtRef.current = null;
        lockAnchorQuadRef.current = null;
        prevLockedQuadRef.current = null;
        setCaptureCountdownSec(null);
        setCaptureProgress(0);
        setLiveStatus('locked');
        return;
      }

      // Brief grace period right after starting camera so teacher can raise & frame the sheet
      if (now < cameraReadyAtRef.current) {
        lockStartAtRef.current = null;
        lockAnchorQuadRef.current = null;
        prevLockedQuadRef.current = null;
        setCaptureCountdownSec(autoCaptureDelayMs / 1000);
        setCaptureProgress(0);
        setLiveStatus('aligning');
        return;
      }

      // Start stability-verified countdown before auto-capturing
      if (!lockStartAtRef.current || !lockAnchorQuadRef.current || !prevLockedQuadRef.current) {
        lockStartAtRef.current = now;
        lockAnchorQuadRef.current = res.quad;
        prevLockedQuadRef.current = res.quad;
        setCaptureCountdownSec(autoCaptureDelayMs / 1000);
        setCaptureProgress(0);
        setLiveStatus('locking');
        return;
      }

      const stepMove = quadMaxCornerDelta(res.quad, prevLockedQuadRef.current);
      const anchorDrift = quadMaxCornerDelta(res.quad, lockAnchorQuadRef.current);
      prevLockedQuadRef.current = res.quad;

      // If user is still moving/aligning the phone or sheet, reset countdown until steady
      if (stepMove > QUAD_STEP_STABILITY_PX || anchorDrift > QUAD_ANCHOR_STABILITY_PX) {
        lockStartAtRef.current = now;
        lockAnchorQuadRef.current = res.quad;
        setCaptureCountdownSec(autoCaptureDelayMs / 1000);
        setCaptureProgress(0);
        setLiveStatus('aligning');
        return;
      }

      const elapsedMs = now - lockStartAtRef.current;
      const remainingMs = Math.max(0, autoCaptureDelayMs - elapsedMs);
      const progress = Math.min(1, elapsedMs / Math.max(1, autoCaptureDelayMs));

      if (remainingMs <= 0) {
        setLiveStatus('locked');
        setCaptureCountdownSec(0);
        setCaptureProgress(1);
        if (isContinuousGrading && continuousFrameSig) {
          captureAndSaveContinuous(continuousFrameSig);
        } else {
          captureFromCamera();
        }
      } else {
        setLiveStatus('locking');
        setCaptureCountdownSec(remainingMs / 1000);
        setCaptureProgress(progress);
      }
    }, 200);

    return () => window.clearInterval(timer);
  }, [
    autoCapture,
    autoCaptureDelayMs,
    cameraActive,
    captureAndSaveContinuous,
    captureFromCamera,
    continuousMode,
    detectOptions,
    scanMode,
    selectedTemplateId,
    templates,
  ]);

  const startCamera = useCallback(async (preferredDeviceId?: string) => {
    setCameraError('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Trình duyệt không hỗ trợ mở camera trực tiếp. Hãy dùng nút "Chụp bằng Camera iPhone" hoặc "Chọn ảnh phiếu từ thư viện".'
      );
      return;
    }

    const sessionId = ++cameraSessionIdRef.current;
    setCameraStarting(true);
    setNeedsTapToPlay(false);

    // Release any prior iOS AVCaptureSession before opening a new stream
    if (streamRef.current) {
      stopMediaStream(streamRef.current);
      streamRef.current = null;
      if (videoRef.current) {
        try {
          videoRef.current.pause();
        } catch {
          // ignore
        }
        videoRef.current.srcObject = null;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 150));
      if (cameraSessionIdRef.current !== sessionId) return;
    }

    const video = videoRef.current;
    if (!video) {
      setCameraStarting(false);
      return;
    }

    // Configure iOS inline muted attributes synchronously before awaiting getUserMedia
    prepareIosVideoElement(video);

    try {
      const result = await acquireVerifiedCameraStream(video, {
        preferredDeviceId,
        isCancelled: () => cameraSessionIdRef.current !== sessionId,
      });

      if (cameraSessionIdRef.current !== sessionId) {
        stopMediaStream(result.stream);
        return;
      }

      streamRef.current = result.stream;
      lockStartAtRef.current = null;
      lockAnchorQuadRef.current = null;
      prevLockedQuadRef.current = null;
      cameraReadyAtRef.current = Date.now() + CAMERA_START_GRACE_MS;
      swapCooldownUntilRef.current = 0;
      swapDetectedRef.current = false;
      setCaptureCountdownSec(null);
      setCaptureProgress(0);
      setSwapCooldownSec(0);
      setSwapDetected(false);
      setCameraActive(true);
      setNeedsTapToPlay(result.needsUserTapToPlay);
      setActiveDeviceId(result.usedDeviceId || '');

      const videoTrack = result.stream.getVideoTracks()[0];
      const caps =
        videoTrack && typeof videoTrack.getCapabilities === 'function'
          ? (videoTrack.getCapabilities() as { torch?: boolean })
          : {};
      setTorchSupported(Boolean(caps.torch));

      if (videoTrack) {
        videoTrack.addEventListener(
          'ended',
          () => {
            if (streamRef.current !== result.stream) return;
            streamRef.current = null;
            setCameraActive(false);
            setTorchOn(false);
            setTorchSupported(false);
            if (document.visibilityState === 'visible') {
              setCameraError(
                'Camera vừa bị tạm ngắt bởi hệ thống. Bấm "Bật camera sau iPhone" để mở lại.'
              );
            }
          },
          { once: true }
        );
      }

      // Enumerate rear/front lenses now that permission has been granted
      if (navigator.mediaDevices.enumerateDevices) {
        navigator.mediaDevices
          .enumerateDevices()
          .then((devices) => {
            if (cameraSessionIdRef.current !== sessionId) return;
            setAvailableCameras(sortCameraDevicesForIos(devices));
          })
          .catch(() => {});
      }
    } catch (err: unknown) {
      if (cameraSessionIdRef.current !== sessionId) return;
      const errName = err instanceof Error ? err.name : '';
      const errMsg = err instanceof Error ? err.message : '';
      if (errName === 'NotAllowedError' || errName === 'SecurityError') {
        setCameraError(
          'Safari/iPhone đang chặn quyền camera hoặc chưa mở bằng HTTPS. Hãy kiểm tra Cài đặt > Safari > Camera, hoặc dùng nút "Chụp bằng Camera iPhone" bên dưới.'
        );
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        setCameraError(
          'Camera đang bận bởi ứng dụng khác trên iPhone. Hãy đóng các tab/ứng dụng camera khác rồi thử bật lại, hoặc dùng "Chụp bằng Camera iPhone".'
        );
      } else if (errMsg === 'CAMERA_BLACK_STREAM') {
        setCameraError(
          'iPhone không trả về khung hình video trực tiếp trong trình duyệt này (thường gặp trong trình duyệt tích hợp Zalo/Facebook hoặc Chế độ nguồn điện thấp). Hãy mở bằng Safari hoặc dùng nút "Chụp bằng Camera iPhone" bên dưới.'
        );
      } else {
        setCameraError(
          'Không thể mở camera sau trên thiết bị này. Bạn có thể bấm "Chụp bằng Camera iPhone" để chụp trực tiếp và chấm ngay.'
        );
      }
      setCameraActive(false);
    } finally {
      if (cameraSessionIdRef.current === sessionId) {
        setCameraStarting(false);
      }
    }
  }, []);

  const handleResumeVideoPlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    prepareIosVideoElement(video);
    const playPromise = video.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => setNeedsTapToPlay(false))
        .catch(() => {
          void startCamera(activeDeviceId || undefined);
        });
    } else {
      setNeedsTapToPlay(false);
    }
  }, [activeDeviceId, startCamera]);

  const handleSwitchCamera = useCallback(() => {
    if (availableCameras.length < 2) return;
    const currentIdx = availableCameras.findIndex((c) => c.deviceId === activeDeviceId);
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % availableCameras.length : 1;
    const nextCamera = availableCameras[nextIdx];
    if (nextCamera) {
      void startCamera(nextCamera.deviceId);
    }
  }, [activeDeviceId, availableCameras, startCamera]);

  // Recover iOS Safari camera stream after backgrounding, Lock Screen, or app switching
  useEffect(() => {
    if (!cameraActive) return;

    const handleResume = () => {
      if (document.visibilityState !== 'visible') return;
      const stream = streamRef.current;
      const track = stream?.getVideoTracks()[0];
      const video = videoRef.current;
      if (!stream || !track || track.readyState !== 'live') {
        void startCamera(activeDeviceId || undefined);
        return;
      }
      if (video && (video.paused || video.readyState < 2)) {
        prepareIosVideoElement(video);
        video.play().catch(() => setNeedsTapToPlay(true));
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
    };
  }, [activeDeviceId, cameraActive, startCamera]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d', { willReadFrequently: true })!.drawImage(img, 0, 0);
        processCapturedCanvas(c);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // Sample realistic CV 1239 sheets showcasing normal, off-frame tilted/shadowed, and 180-deg upside-down shots
  const handleRunSampleSheet = (variant: 'standard' | 'offFrame' | 'upsideDown') => {
    const firstKey = exam.answerKeys[0];
    const secondKey = exam.answerKeys[1] ?? firstKey;
    const refKey = variant === 'upsideDown' ? secondKey : firstKey;
    const code = refKey?.code ?? '0101';

    const p1: Record<number, Part1Choice | null> = {};
    const p2: Record<number, Record<Part2SubKey, Part2Choice | null>> = {};
    const p3: Record<number, string> = {};

    const altChoices: Part1Choice[] = ['A', 'B', 'C', 'D'];
    for (let q = 1; q <= exam.config.part1Count; q++) {
      const correct = refKey?.part1[q] ?? altChoices[(q - 1) % 4];
      if (variant === 'offFrame' && (q === 3 || q === 7)) {
        p1[q] = altChoices[(altChoices.indexOf(correct) + 1) % 4];
      } else if (variant === 'offFrame' && q === 10) {
        p1[q] = null;
      } else {
        p1[q] = correct;
      }
    }

    for (let q = 1; q <= exam.config.part2Count; q++) {
      const refRow = refKey?.part2[q] ?? { a: 'D', b: 'S', c: 'D', d: 'S' };
      p2[q] = {
        a: refRow.a ?? 'D',
        b: variant === 'offFrame' && q === 2 ? (refRow.b === 'D' ? 'S' : 'D') : (refRow.b ?? 'S'),
        c: refRow.c ?? 'D',
        d: variant === 'standard' && q === 4 ? (refRow.d === 'D' ? 'S' : 'D') : (refRow.d ?? 'S'),
      };
    }

    for (let q = 1; q <= exam.config.part3Count; q++) {
      const refVal = refKey?.part3[q] || (q === 1 ? '-1,5' : String(q * 12));
      p3[q] = variant === 'offFrame' && q === 2 ? '99' : refVal;
    }

    const sbd =
      variant === 'standard' ? '24010589' : variant === 'offFrame' ? '24010614' : '24010722';
    const sampleName =
      variant === 'standard'
        ? 'Nguyễn Minh Anh'
        : variant === 'offFrame'
          ? 'Trần Hoàng Nam'
          : 'Lê Thảo Nguyên';

    const canvas = renderSampleSheetCanvas({
      sbd,
      examCode: code,
      studentName: sampleName,
      part1: p1,
      part2: p2,
      part3: p3,
      tiltDeg: variant === 'upsideDown' ? 182.5 : variant === 'offFrame' ? 10.5 : 1.2,
      offsetXFrac: variant === 'offFrame' ? 0.065 : 0,
      offsetYFrac: variant === 'offFrame' ? 0.045 : 0,
      scale: variant === 'offFrame' ? 0.84 : variant === 'upsideDown' ? 0.92 : 0.96,
      unevenShadow: variant === 'offFrame',
    });

    processCapturedCanvas(canvas);
  };

  // Sample custom 50-question A-D sheet on angled desk surface to test 4-corner detection & auto-template matching
  const handleRunCustom50Sample = () => {
    const customTpl =
      templates.find((t) => !t.isBuiltIn) ?? createClassic50Template();
    const firstKey = exam.answerKeys[0];
    const p1: Record<number, Part1Choice> = {};
    const altChoices: Part1Choice[] = ['A', 'B', 'C', 'D'];
    for (let q = 1; q <= 50; q++) {
      p1[q] = firstKey?.part1[q] ?? altChoices[(q - 1) % 4];
    }
    const rendered = renderCustomTemplateSampleRgba(customTpl, {
      width: 1000,
      sbd: '105892',
      examCode: (firstKey?.code ?? '101').slice(-3),
      part1Answers: p1,
    });
    const sheetCanvas = document.createElement('canvas');
    sheetCanvas.width = rendered.width;
    sheetCanvas.height = rendered.height;
    sheetCanvas
      .getContext('2d', { willReadFrequently: true })!
      .putImageData(
        new ImageData(new Uint8ClampedArray(rendered.data), rendered.width, rendered.height),
        0,
        0
      );

    // Place sheet onto desk surface with 5.5° tilt & realistic scale so 4-corner lock runs end-to-end
    const outCanvas = document.createElement('canvas');
    outCanvas.width = Math.round(rendered.width * 1.18);
    outCanvas.height = Math.round(rendered.height * 1.18);
    const octx = outCanvas.getContext('2d', { willReadFrequently: true })!;
    octx.fillStyle = '#C7D0DB';
    octx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    octx.save();
    octx.translate(outCanvas.width * 0.52, outCanvas.height * 0.51);
    octx.rotate((5.5 * Math.PI) / 180);
    octx.scale(0.9, 0.9);
    octx.shadowColor = 'rgba(15, 23, 42, 0.25)';
    octx.shadowBlur = 20;
    octx.drawImage(sheetCanvas, -rendered.width / 2, -rendered.height / 2);
    octx.restore();

    processCapturedCanvas(outCanvas);
  };

  const activeTemplateUsed = useMemo(
    () => templates.find((t) => t.id === (detected?.templateIdUsed || selectedTemplateId)) ?? null,
    [detected?.templateIdUsed, selectedTemplateId, templates]
  );

  const handleSingleAiOcrName = async () => {
    if (!warpedBuffer) return;
    setSingleOcrLoading(true);
    setSingleOcrNotice('');
    try {
      const strip = cropStudentNameStrip(
        warpedBuffer,
        activeTemplateUsed?.geometry.nameStripRegion
      );
      const { results, error } = await recognizeStudentNamesBatch([
        { id: 'single', mimeType: strip.mimeType, data: strip.data },
      ]);
      if (error) {
        setSingleOcrNotice(error);
      } else {
        const hit = results.single;
        if (hit?.studentName) {
          setStudentName(hit.studentName);
          setStudentNameSource('ai');
        } else {
          setSingleOcrNotice('Chưa đọc rõ chữ viết tay trên dòng Họ và tên. Bạn có thể nhập thủ công.');
        }
      }
    } finally {
      setSingleOcrLoading(false);
    }
  };

  const matchedKey = useMemo(() => {
    return exam.answerKeys.find((k) => k.code === examCodeInput) ?? null;
  }, [exam.answerKeys, examCodeInput]);

  const existingDuplicatePaper = useMemo(() => {
    const cleanSbd = sbdInput.trim();
    if (!cleanSbd || cleanSbd.includes('?')) return null;
    return exam.papers.find((p) => p.sbd === cleanSbd) ?? null;
  }, [exam.papers, sbdInput]);

  const breakdown = useMemo(() => {
    if (!detected) return null;
    return gradeSheet(detected, matchedKey, exam.config, part4Score);
  }, [detected, matchedKey, exam.config, part4Score]);

  useEffect(() => {
    if (!overlayCanvasRef.current || !warpedBuffer || !detected || !breakdown || alignMode) return;
    drawGradingOverlay(
      overlayCanvasRef.current,
      warpedBuffer,
      detected,
      matchedKey,
      exam.config,
      breakdown,
      activeTemplateUsed
    );
  }, [warpedBuffer, detected, matchedKey, exam.config, breakdown, alignMode, activeTemplateUsed]);

  const overridePart1 = (q: number, ch: Part1Choice) => {
    if (!detected) return;
    const cur = detected.part1[q];
    setDetected({
      ...detected,
      part1: { ...detected.part1, [q]: cur === ch ? null : ch },
    });
  };

  const overridePart2 = (q: number, sub: Part2SubKey, val: Part2Choice) => {
    if (!detected) return;
    const prev = detected.part2[q] ?? { a: null, b: null, c: null, d: null };
    setDetected({
      ...detected,
      part2: {
        ...detected.part2,
        [q]: { ...prev, [sub]: prev[sub] === val ? null : val },
      },
    });
  };

  const overridePart3 = (q: number, val: string) => {
    if (!detected) return;
    const clean = val.replace(/\./g, ',').replace(/[^0-9,\-]/g, '').slice(0, 4);
    setDetected({
      ...detected,
      part3: { ...detected.part3, [q]: clean },
      part3Columns: { ...detected.part3Columns, [q]: splitPart3ToColumns(clean) },
    });
  };

  const resetScanner = useCallback(() => {
    setSourceCanvas(null);
    setQuad(null);
    setCornerInfo(null);
    setWarpedBuffer(null);
    setDetected(null);
    setAlignMode(false);
    setSavedNotice('');
  }, []);

  const handleRotateManual180 = () => {
    if (!sourceCanvas || !quad) return;
    const flipped: CornerQuad = {
      tl: quad.br,
      tr: quad.bl,
      br: quad.tl,
      bl: quad.tr,
    };
    setQuad(flipped);
    runWarpAndScan(sourceCanvas, flipped, sensitivity);
  };

  const handleSave = (options?: { replaceId?: string; scanNext?: boolean }) => {
    if (!detected) return;

    if (scanMode === 'masterKey') {
      const cleanCode = examCodeInput.replace(/\D/g, '').slice(0, 4);
      if (cleanCode.length !== 4) {
        setSavedNotice('Vui lòng nhập đủ 4 chữ số Mã đề trước khi lưu làm đáp án gốc.');
        return;
      }
      const keyPart1: AnswerKey['part1'] = {};
      for (let q = 1; q <= 40; q++) {
        const v = detected.part1[q];
        keyPart1[q] = v && v !== 'MULTI' ? v : null;
      }
      const keyPart2: AnswerKey['part2'] = {};
      for (let q = 1; q <= 8; q++) {
        const row = detected.part2[q];
        keyPart2[q] = {
          a: row?.a && row.a !== 'MULTI' ? row.a : null,
          b: row?.b && row.b !== 'MULTI' ? row.b : null,
          c: row?.c && row.c !== 'MULTI' ? row.c : null,
          d: row?.d && row.d !== 'MULTI' ? row.d : null,
        };
      }
      const keyPart3: AnswerKey['part3'] = {};
      for (let q = 1; q <= 6; q++) {
        keyPart3[q] = detected.part3[q] ?? '';
      }

      onSaveMasterKey({
        code: cleanCode,
        part1: keyPart1,
        part2: keyPart2,
        part3: keyPart3,
      });
      playScanSuccessTone(soundEnabled);
      setSavedNotice(`Đã lưu bộ đáp án chuẩn cho Mã đề ${cleanCode}.`);
      return;
    }

    if (!breakdown) return;

    let thumbnailDataUrl: string | undefined;
    if (overlayCanvasRef.current) {
      const thumb = document.createElement('canvas');
      thumb.width = 480;
      thumb.height = Math.round(
        (480 * overlayCanvasRef.current.height) / Math.max(1, overlayCanvasRef.current.width)
      );
      thumb
        .getContext('2d', { willReadFrequently: true })!
        .drawImage(overlayCanvasRef.current, 0, 0, thumb.width, thumb.height);
      thumbnailDataUrl = thumb.toDataURL('image/jpeg', 0.72);
    }

    const finalSbd = sbdInput.trim() || detected.sbd;
    const finalCode = examCodeInput.trim() || detected.examCode;

    const paper: GradedPaper = {
      id: options?.replaceId ?? `paper-${Date.now()}`,
      examId: exam.id,
      sbd: finalSbd,
      studentName: studentName.trim() || undefined,
      studentNameSource: studentName.trim() ? studentNameSource : 'none',
      examCode: finalCode,
      scannedAt: new Date().toISOString(),
      detected: {
        ...detected,
        sbd: finalSbd,
        examCode: finalCode,
      },
      part4Score,
      breakdown,
      thumbnailDataUrl,
      templateIdUsed: detected.templateIdUsed,
    };

    onSavePaper(paper, options?.replaceId);
    playScanSuccessTone(soundEnabled);

    if (options?.scanNext) {
      resetScanner();
      return;
    }

    setSavedNotice(
      `${options?.replaceId ? 'Đã cập nhật' : 'Đã lưu'} SBD ${finalSbd} · Đề ${finalCode} · ${breakdown.totalScore.toFixed(2)}/${breakdown.totalMax.toFixed(2)} điểm.`
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & 3-Way Mode Switcher */}
      <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs sm:text-sm text-slate-500">
            {exam.name} · {exam.answerKeys.length} mã đề sẵn sàng
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            {scanMode === 'batch'
              ? 'Chấm bài hàng loạt'
              : scanMode === 'grade'
                ? 'Quét & chấm phiếu'
                : 'Quét phiếu đáp án gốc'}
          </h1>
        </div>

        <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-xl overflow-x-auto max-w-full self-start sm:self-auto">
          <button
            type="button"
            onClick={() => onChangeScanMode('grade')}
            className={`min-h-[40px] px-3.5 py-1.5 text-xs sm:text-sm font-medium rounded-lg transition whitespace-nowrap ${
              scanMode === 'grade'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Chấm từng bài
          </button>
          <button
            type="button"
            data-testid="scan-mode-batch-tab"
            onClick={() => {
              stopCamera();
              onChangeScanMode('batch');
            }}
            className={`min-h-[40px] px-3.5 py-1.5 text-xs sm:text-sm font-medium rounded-lg transition whitespace-nowrap ${
              scanMode === 'batch'
                ? 'bg-white text-[#0D5C63] font-semibold shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Chấm hàng loạt
          </button>
          <button
            type="button"
            onClick={() => onChangeScanMode('masterKey')}
            className={`min-h-[40px] px-3.5 py-1.5 text-xs sm:text-sm font-medium rounded-lg transition whitespace-nowrap ${
              scanMode === 'masterKey'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Đáp án gốc
          </button>
        </div>
      </div>

      {/* BATCH MODE */}
      {scanMode === 'batch' ? (
        <BatchScannerView
          exam={exam}
          templates={templates}
          soundEnabled={soundEnabled}
          onSaveBatchPapers={onSaveBatchPapers}
          onUpdateRoster={onUpdateRoster}
          onGoToResults={onGoToResults}
        />
      ) : !detected ? (
        <div key="stage-capture" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Primary Camera Stage */}
          <div className="lg:col-span-8 bg-white border border-slate-200/75 rounded-2xl p-4 sm:p-5 space-y-4">
            <div
              className={`relative w-full mx-auto rounded-2xl overflow-hidden bg-gradient-to-b from-[#0E2228] to-[#0B161B] ${
                cameraActive
                  ? 'aspect-[3/4] min-h-[380px] max-h-[560px]'
                  : 'min-h-[260px] sm:min-h-[320px] lg:aspect-[16/10]'
              }`}
            >
              {/* Always mounted in DOM so iOS Safari attaches srcObject synchronously without rAF race */}
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                controls={false}
                disablePictureInPicture
                className="absolute inset-0 w-full h-full object-cover transform-gpu"
              />

              {cameraActive ? (
                <>
                  {/* Real-time dynamic quadrilateral tracking canvas */}
                  <canvas
                    ref={trackingCanvasRef}
                    className="pointer-events-none absolute inset-0 w-full h-full object-cover"
                  />
                  {/* Soft unobtrusive edge guide */}
                  <div className="pointer-events-none absolute inset-4 border border-white/15 rounded-xl" />

                  {needsTapToPlay && (
                    <button
                      type="button"
                      onClick={handleResumeVideoPlayback}
                      className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-slate-950/75 text-white p-6 text-center"
                    >
                      <span className="w-14 h-14 rounded-2xl bg-[#0D5C63] flex items-center justify-center shadow-lg">
                        <Play className="w-7 h-7 fill-white text-white ml-0.5" aria-hidden="true" />
                      </span>
                      <span className="text-sm font-semibold">
                        Chạm để phát hình ảnh camera
                      </span>
                      <span className="text-xs text-slate-300 max-w-xs">
                        iPhone (Chế độ nguồn điện thấp) yêu cầu chạm 1 lần để bắt đầu hiển thị video trực tiếp.
                      </span>
                    </button>
                  )}

                  <div className="absolute bottom-3 inset-x-4 z-10 flex justify-center">
                    <div
                      className={`relative overflow-hidden inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium backdrop-blur-md shadow-sm ${
                        continuousMode && continuousStage === 'awaiting_swap'
                          ? 'bg-amber-600/95 text-white'
                          : liveStatus === 'locked'
                            ? 'bg-emerald-600/90 text-white'
                            : liveStatus === 'locking'
                              ? 'bg-[#0D5C63]/95 text-white'
                              : liveStatus === 'aligning'
                                ? 'bg-sky-700/90 text-white'
                                : 'bg-slate-950/75 text-slate-100'
                      }`}
                    >
                      <span className="relative z-10 tabular-nums">
                        {continuousMode && continuousStage === 'awaiting_swap'
                          ? swapCooldownSec > 0
                            ? swapDetected
                              ? `Đã đổi tờ — Bắt đầu căn sau ${swapCooldownSec.toFixed(1)}s`
                              : `Đã lưu bài #${continuousCount} — Đổi tờ mới (${swapCooldownSec.toFixed(1)}s)`
                            : `Đã lưu bài #${continuousCount} — Rút tờ cũ và đặt tờ tiếp theo`
                          : liveStatus === 'locked'
                            ? !continuousMode && !autoCapture
                              ? 'Đã khóa góc — Bấm "Chụp & chấm ngay"'
                              : continuousMode
                                ? `Đã khóa góc — Đang chấm & lưu bài #${continuousCount + 1}...`
                                : liveIsFourCorner
                                  ? 'Đã khóa 4/4 góc — Đang chụp...'
                                  : `Đã khóa ${liveMarkersFound}/10 mốc — Đang chụp...`
                            : liveStatus === 'aligning'
                              ? 'Đang căn chỉnh — Giữ yên tay...'
                              : liveStatus === 'locking'
                                ? captureCountdownSec !== null
                                  ? continuousMode
                                    ? `Giữ yên — Tự quét bài #${continuousCount + 1} sau ${captureCountdownSec.toFixed(1)}s`
                                    : `Giữ yên — Tự chụp sau ${captureCountdownSec.toFixed(1)}s`
                                  : liveIsFourCorner
                                    ? `Tìm thấy ${liveMarkersFound}/4 góc — Giữ yên tay...`
                                    : `Tìm thấy ${liveMarkersFound}/10 mốc — Giữ yên tay...`
                                : 'Đưa trọn tờ phiếu vào khung hình'}
                      </span>

                      {continuousMode && continuousStage === 'awaiting_swap' && swapCooldownSec > 0 && (
                        <span
                          aria-hidden="true"
                          className="absolute bottom-0 left-0 h-1 bg-amber-200/95 transition-all duration-150"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round(((swapCooldownSec * 1000) / Math.max(1, continuousSwapDelayMs)) * 100)
                            )}%`,
                          }}
                        />
                      )}

                      {!(continuousMode && continuousStage === 'awaiting_swap') &&
                        liveStatus === 'locking' &&
                        captureProgress > 0 && (
                          <span
                            aria-hidden="true"
                            className="absolute bottom-0 left-0 h-1 bg-emerald-300/95 transition-all duration-150"
                            style={{ width: `${Math.round(captureProgress * 100)}%` }}
                          />
                        )}
                    </div>
                  </div>
                </>
              ) : (
                <div className="relative z-10 w-full h-full min-h-[260px] sm:min-h-[320px] flex items-center justify-center p-6 bg-gradient-to-b from-[#0E2228] to-[#0B161B]">
                  <div className="text-center max-w-sm space-y-4">
                    <div className="w-14 h-14 rounded-2xl bg-white/10 text-emerald-300 mx-auto flex items-center justify-center">
                      {cameraStarting ? (
                        <Loader2 className="w-7 h-7 animate-spin" aria-hidden="true" />
                      ) : (
                        <Camera className="w-7 h-7" aria-hidden="true" />
                      )}
                    </div>
                    <div>
                      <h2 className="text-lg font-semibold text-white">
                        {continuousMode
                          ? 'Quét liên tục từng tờ phiếu'
                          : 'Sẵn sàng quét phiếu bài làm'}
                      </h2>
                      <p className="mt-1.5 text-xs sm:text-sm text-slate-300 leading-relaxed">
                        {continuousMode
                          ? 'Đặt từng tờ vào khung camera. Máy tự chấm, lưu điểm và chờ bạn đổi tờ tiếp theo.'
                          : 'Đặt trọn tờ phiếu vào khung hình. Máy tự khóa góc, xoay chiều và nhận diện mẫu phiếu.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={cameraStarting}
                      onClick={() => void startCamera()}
                      className="w-full sm:w-auto sm:min-w-[220px] min-h-[48px] px-6 py-2.5 rounded-xl bg-[#0D5C63] hover:bg-[#11727A] disabled:opacity-70 text-white text-sm font-semibold transition inline-flex items-center justify-center gap-2"
                    >
                      {cameraStarting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                      <span>
                        {cameraStarting
                          ? 'Đang bật camera...'
                          : continuousMode
                            ? 'Bắt đầu quét liên tục'
                            : 'Bật camera chấm bài'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Non-blocking Continuous Scan Last-Saved HUD */}
            {continuousLastCard && (
              <div
                data-testid="continuous-last-saved-hud"
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200/80 text-xs sm:text-sm"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-emerald-950 flex items-center gap-1.5 flex-wrap">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                    <span>
                      Đã lưu #{continuousLastCard.order} · SBD{' '}
                      <span className="font-mono">{continuousLastCard.sbd}</span>
                      {continuousLastCard.studentName ? ` (${continuousLastCard.studentName})` : ''}
                    </span>
                  </div>
                  <p className="text-xs text-emerald-800 mt-0.5 font-mono tabular-nums">
                    Đề {continuousLastCard.examCode} ·{' '}
                    <strong>
                      {continuousLastCard.score.toFixed(2)}/{continuousLastCard.totalMax.toFixed(2)}đ
                    </strong>
                    {continuousLastCard.templateName ? ` · ${continuousLastCard.templateName}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      onDeletePaper(continuousLastCard.paperId);
                      setContinuousLastCard(null);
                      setContinuousCount((c) => Math.max(0, c - 1));
                      lastSavedFingerprintRef.current = '';
                      swapCooldownUntilRef.current = Date.now() + 1500;
                      swapDetectedRef.current = false;
                      setSwapDetected(false);
                      setSwapCooldownSec(1.5);
                    }}
                    className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-700 bg-white border border-rose-200 hover:bg-rose-50 rounded-lg transition whitespace-nowrap"
                  >
                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Hoàn tác</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      stopCamera();
                      onGoToResults();
                    }}
                    className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-lg transition whitespace-nowrap"
                  >
                    Bảng điểm
                  </button>
                </div>
              </div>
            )}

            {cameraError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 border border-amber-200/80 text-xs sm:text-sm text-amber-900"
              >
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{cameraError}</span>
              </div>
            )}

            {/* Primary Thumb-Zone Capture & Upload Actions */}
            <div className="flex items-center gap-2.5 flex-wrap">
              {cameraActive && (
                <>
                  <button
                    type="button"
                    onClick={captureFromCamera}
                    className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition"
                  >
                    <Camera className="w-5 h-5" aria-hidden="true" />
                    <span>Chụp & chấm ngay</span>
                  </button>
                  {torchSupported && (
                    <button
                      type="button"
                      onClick={toggleTorch}
                      aria-label={torchOn ? 'Tắt đèn flash' : 'Bật đèn flash'}
                      className={`min-h-[48px] min-w-[48px] flex items-center justify-center rounded-xl border transition ${
                        torchOn
                          ? 'bg-amber-500 border-amber-500 text-white'
                          : 'bg-white border-slate-200 text-slate-700'
                      }`}
                    >
                      <Flashlight className="w-5 h-5" />
                    </button>
                  )}
                  {availableCameras.length > 1 && (
                    <button
                      type="button"
                      onClick={handleSwitchCamera}
                      aria-label="Đổi ống kính camera"
                      title="Đổi ống kính camera"
                      className="min-h-[48px] min-w-[48px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:border-[#0D5C63] transition"
                    >
                      <SwitchCamera className="w-5 h-5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void startCamera(activeDeviceId || undefined)}
                    aria-label="Tải lại camera"
                    title="Tải lại camera"
                    className="min-h-[48px] min-w-[48px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:border-[#0D5C63] transition"
                  >
                    <RefreshCw className={`w-4 h-4 ${cameraStarting ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="min-h-[48px] px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition"
                  >
                    Tắt
                  </button>
                </>
              )}

              <input
                ref={nativeCameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFileUpload}
                className="hidden"
                aria-label="Chụp trực tiếp bằng ứng dụng Camera của thiết bị"
              />
              {!cameraActive && (
                <button
                  type="button"
                  onClick={() => nativeCameraInputRef.current?.click()}
                  className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-[#0D5C63] bg-teal-50/80 hover:bg-teal-100/70 border border-teal-200/70 rounded-xl transition whitespace-nowrap"
                >
                  <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Chụp bằng Camera iPhone</span>
                </button>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleFileUpload}
                className="hidden"
                aria-label="Tải ảnh phiếu trả lời trắc nghiệm"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={`${
                  cameraActive ? '' : 'flex-1'
                } min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition whitespace-nowrap`}
              >
                <ImageUp className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Chọn ảnh từ thư viện</span>
              </button>
            </div>

            {/* Compact Template + Scan Mode Utility Row */}
            <div className="pt-3.5 border-t border-slate-100 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <LayoutGrid className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                  <label htmlFor="scanner-template-select" className="sr-only">
                    Chọn mẫu phiếu
                  </label>
                  <select
                    id="scanner-template-select"
                    data-testid="scanner-template-select"
                    value={selectedTemplateId}
                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                    className="flex-1 min-w-[155px] max-w-[280px] min-h-[40px] px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200/80 rounded-xl focus:outline-none focus:border-[#0D5C63] focus:bg-white"
                  >
                    <option value="auto">Tự nhận diện mẫu ({templates.length})</option>
                    {templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={onOpenTemplateStudio}
                    className="min-h-[40px] px-2.5 text-xs font-semibold text-[#0D5C63] hover:bg-teal-50 rounded-lg transition whitespace-nowrap"
                  >
                    + Mẫu mới
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {scanMode === 'grade' && (
                    <button
                      type="button"
                      role="switch"
                      data-testid="continuous-scan-toggle"
                      aria-checked={continuousMode}
                      onClick={() => {
                        setContinuousMode((v) => {
                          const next = !v;
                          if (next) setAutoCapture(true);
                          continuousStageRef.current = 'ready';
                          swapCooldownUntilRef.current = 0;
                          swapDetectedRef.current = false;
                          lockStartAtRef.current = null;
                          lockAnchorQuadRef.current = null;
                          prevLockedQuadRef.current = null;
                          setContinuousStage('ready');
                          setSwapDetected(false);
                          setSwapCooldownSec(0);
                          setCaptureCountdownSec(null);
                          setCaptureProgress(0);
                          return next;
                        });
                      }}
                      className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl border transition whitespace-nowrap ${
                        continuousMode
                          ? 'border-[#0D5C63] bg-[#0D5C63] text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <Repeat className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Quét liên tục</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowScanOptions((v) => !v)}
                    aria-expanded={showScanOptions}
                    className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100/80 hover:bg-slate-200/70 rounded-xl transition whitespace-nowrap"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Tùy chọn</span>
                    {showScanOptions ? (
                      <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {/* Delay Controls for Auto-Capture & Continuous Sheet Swap */}
              {(autoCapture || (continuousMode && scanMode === 'grade')) && (
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 pt-2.5 border-t border-slate-100/80 text-xs">
                  <div
                    data-testid="auto-capture-delay-group"
                    className="flex items-center justify-between sm:justify-start gap-2"
                  >
                    <span className="inline-flex items-center gap-1.5 text-slate-600 font-medium whitespace-nowrap">
                      <Clock className="w-3.5 h-3.5 text-[#0D5C63] shrink-0" aria-hidden="true" />
                      <span>Độ trễ tự chụp:</span>
                    </span>
                    <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
                      {AUTO_CAPTURE_DELAY_OPTIONS.map((opt) => (
                        <button
                          key={opt.ms}
                          type="button"
                          onClick={() => handleSelectAutoCaptureDelay(opt.ms)}
                          aria-pressed={autoCaptureDelayMs === opt.ms}
                          className={`min-h-[30px] px-2.5 py-1 rounded-md text-xs font-mono tabular-nums font-semibold transition ${
                            autoCaptureDelayMs === opt.ms
                              ? 'bg-[#0D5C63] text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {continuousMode && scanMode === 'grade' && (
                    <div
                      data-testid="continuous-swap-delay-group"
                      className="flex items-center justify-between sm:justify-start gap-2 sm:pl-2.5 sm:border-l sm:border-slate-200"
                    >
                      <span className="inline-flex items-center gap-1.5 text-slate-600 font-medium whitespace-nowrap">
                        <Timer className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
                        <span>Chờ đổi tờ mới:</span>
                      </span>
                      <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
                        {CONTINUOUS_SWAP_DELAY_OPTIONS.map((opt) => (
                          <button
                            key={opt.ms}
                            type="button"
                            onClick={() => handleSelectContinuousSwapDelay(opt.ms)}
                            aria-pressed={continuousSwapDelayMs === opt.ms}
                            className={`min-h-[30px] px-2.5 py-1 rounded-md text-xs font-mono tabular-nums font-semibold transition ${
                              continuousSwapDelayMs === opt.ms
                                ? 'bg-amber-600 text-white shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {showScanOptions && (
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoCapture}
                    onClick={() => setAutoCapture((v) => !v)}
                    className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border transition whitespace-nowrap ${
                      autoCapture
                        ? 'border-[#0D5C63]/30 bg-teal-50/70 text-[#0D5C63]'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    <Zap className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Tự chụp khi khóa góc: {autoCapture ? 'Bật' : 'Tắt'}</span>
                  </button>

                  {continuousMode && scanMode === 'grade' && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={pauseOnWarning}
                      onClick={() => setPauseOnWarning((v) => !v)}
                      className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border transition whitespace-nowrap ${
                        pauseOnWarning
                          ? 'border-amber-300 bg-amber-50 text-amber-900'
                          : 'border-slate-200 bg-white text-slate-600'
                      }`}
                    >
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Dừng khi có cảnh báo: {pauseOnWarning ? 'Bật' : 'Tắt'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    role="switch"
                    aria-checked={soundEnabled}
                    onClick={() => setSoundEnabled((v) => !v)}
                    className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border transition whitespace-nowrap ${
                      soundEnabled
                        ? 'border-[#0D5C63]/30 bg-teal-50/70 text-[#0D5C63]'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {soundEnabled ? (
                      <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <VolumeX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>Âm báo: {soundEnabled ? 'Bật' : 'Tắt'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Live Progress & Recent Graded Papers + Quiet Collapsible Sample Sheets */}
          <div className="lg:col-span-4 space-y-4">
            <section className="bg-white border border-slate-200/75 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">Tiến độ chấm bài</h2>
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    onGoToResults();
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#0D5C63] hover:underline whitespace-nowrap"
                >
                  <span>Bảng điểm</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>

              {rosterProgress.totalStudents > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                      {rosterProgress.gradedFromRosterCount}/{rosterProgress.totalStudents} học sinh
                    </span>
                    <span className="text-slate-500 font-mono tabular-nums">
                      Còn {rosterProgress.missingStudents.length} chưa chấm
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full bg-[#0D5C63] rounded-full transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            (rosterProgress.gradedFromRosterCount / rosterProgress.totalStudents) * 100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  {exam.papers.length} bài đã chấm · {exam.answerKeys.length} mã đề
                </p>
              )}

              {recentPapers.length > 0 ? (
                <div className="pt-2 border-t border-slate-100">
                  <div className="text-xs font-medium text-slate-400 mb-2">Vừa chấm gần nhất</div>
                  <div className="divide-y divide-slate-100">
                    {recentPapers.map((p) => (
                      <div
                        key={p.id}
                        className="py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            <span className="font-mono tabular-nums">{p.sbd}</span>
                            {p.studentName ? ` · ${p.studentName}` : ''}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                            Đề {p.examCode}
                          </div>
                        </div>
                        <span className="font-mono tabular-nums text-sm font-bold text-[#0D5C63] shrink-0">
                          {p.breakdown.totalScore.toFixed(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="pt-2 border-t border-slate-100 text-xs text-slate-500 leading-relaxed">
                  Chưa có bài nào được lưu. Bạn có thể chụp trực tiếp, chọn ảnh từ thư viện hoặc chuyển sang chế độ Chấm hàng loạt.
                </p>
              )}
            </section>

            {/* Quiet Collapsible Sample Sheets Disclosure (for testing/demo without clutter) */}
            <section className="bg-white border border-slate-200/75 rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowSampleTests((v) => !v)}
                aria-expanded={showSampleTests}
                className="w-full min-h-[48px] px-5 py-3 flex items-center justify-between gap-2 text-left text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-50/70 transition"
              >
                <span>Dùng thử với phiếu mẫu</span>
                {showSampleTests ? (
                  <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                )}
              </button>

              {showSampleTests && (
                <div className="border-t border-slate-100 divide-y divide-slate-100">
                  <button
                    type="button"
                    onClick={() => handleRunSampleSheet('standard')}
                    className="w-full text-left px-5 py-3 hover:bg-slate-50 transition"
                  >
                    <div className="text-xs font-semibold text-slate-900">
                      Phiếu mẫu chuẩn · SBD 24010589
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Đề {exam.answerKeys[0]?.code ?? '0101'} · Tô đầy đủ Phần I, II, III
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRunSampleSheet('offFrame')}
                    className="w-full text-left px-5 py-3 hover:bg-slate-50 transition"
                  >
                    <div className="text-xs font-semibold text-slate-900">
                      Phiếu lệch khung · nghiêng 10.5° · đổ bóng
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      SBD 24010614 · Có câu sai & bỏ trống
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRunSampleSheet('upsideDown')}
                    className="w-full text-left px-5 py-3 hover:bg-slate-50 transition"
                  >
                    <div className="text-xs font-semibold text-slate-900">
                      Phiếu đặt ngược đầu 180°
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      SBD 24010722 · Đề {exam.answerKeys[1]?.code ?? exam.answerKeys[0]?.code ?? '0101'}
                    </div>
                  </button>

                  {templates.length > 1 && (
                    <button
                      type="button"
                      data-testid="sample-custom-50-btn"
                      onClick={handleRunCustom50Sample}
                      className="w-full text-left px-5 py-3 hover:bg-slate-50 transition"
                    >
                      <div className="text-xs font-semibold text-[#0D5C63]">
                        Phiếu 50 câu A–D (Tự nhận diện mẫu)
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Thử tự động phân biệt mẫu tự nhập và CV 1239
                      </div>
                    </button>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      ) : (
        /* STAGE 2: Review Graded Overlay + Magnifier Corner Adjustment + Rapid Batch Save */
        <div key="stage-review" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Annotated Sheet Canvas OR Corner Alignment Editor with 2.6x Loupe */}
          <div className="lg:col-span-6 bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  {alignMode ? 'Căn chỉnh 4 mốc vuông góc' : 'Phiếu đã phân tích OMR'}
                </div>
                {cornerInfo && (
                  <p
                    data-testid="alignment-quality-summary"
                    className="text-xs text-slate-500 mt-0.5"
                  >
                    {cornerInfo.autoDetected
                      ? cornerInfo.verifiedInnerMarkers === 0
                        ? `Đã tự bắt ${cornerInfo.refinedCornersCount ?? cornerInfo.foundCount}/4 ô vuông góc đen${
                            cornerInfo.inferredCorner ? ' · Suy luận góc bị che' : ''
                          }`
                        : cornerInfo.inferredCorner
                          ? `Đã tự bắt ${cornerInfo.refinedCornersCount ?? 3}/4 ô vuông đen · Suy luận góc bị che · ${cornerInfo.verifiedInnerMarkers}/6 mốc giữa`
                          : `Đã tự bắt ${cornerInfo.refinedCornersCount ?? 4}/4 ô vuông đen ở 4 góc · ${cornerInfo.verifiedInnerMarkers}/6 mốc giữa${
                              cornerInfo.wasRotated180 ? ' · Tự xoay 180°' : ''
                            }`
                      : 'Chưa tự bắt đủ 4 ô vuông đen — kéo 4 vòng tâm vào 4 góc (tự hít tâm)'}
                    {detected.templateNameUsed ? ` · Mẫu: ${detected.templateNameUsed}` : ''}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={handleRotateManual180}
                  aria-label="Xoay phiếu 180 độ"
                  title="Xoay phiếu 180°"
                  className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setAlignMode((v) => !v)}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition whitespace-nowrap"
                >
                  <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{alignMode ? 'Xem kết quả' : 'Chỉnh 4 góc'}</span>
                </button>
                <button
                  type="button"
                  onClick={resetScanner}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Chụp lại</span>
                </button>
              </div>
            </div>

            {alignMode && sourceCanvas && quad ? (
              <div className="space-y-3">
                <CornerAlignCanvas
                  imageCanvas={sourceCanvas}
                  quad={quad}
                  expectedCornerSideRatio={
                    activeTemplateUsed && !activeTemplateUsed.isBuiltIn ? 0.022 : undefined
                  }
                  onChange={(nextQuad) => setQuad(nextQuad)}
                  onAutoReset={() => {
                    const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true })!;
                    const imgData = ctx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
                    const res = detectFiducialCorners(
                      imgData.data,
                      sourceCanvas.width,
                      sourceCanvas.height,
                      detectOptions
                    );
                    setQuad(res.quad);
                    setCornerInfo(res);
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    runWarpAndScan(sourceCanvas, quad, sensitivity, cornerInfo?.verifiedInnerMarkers ?? 0);
                    setAlignMode(false);
                  }}
                  className="w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] rounded-xl"
                >
                  Quét lại theo 4 góc mới
                </button>
              </div>
            ) : (
              <>
                <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-50">
                  <canvas
                    ref={overlayCanvasRef}
                    data-testid="graded-overlay-canvas"
                    className="w-full h-auto block"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                    Xanh lá: Đúng
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <XCircle className="w-3.5 h-3.5 text-red-600" aria-hidden="true" />
                    Đỏ: Sai
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                    Nét đứt vàng: Đáp án chuẩn
                  </span>
                </div>
              </>
            )}

            {/* Sensitivity calibration slider */}
            {sourceCanvas && quad && (
              <div className="pt-3 border-t border-slate-100 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="omr-sensitivity" className="font-medium text-slate-700">
                    Ngưỡng nhận diện nét bút chì
                  </label>
                  <span className="font-mono tabular-nums text-slate-900 font-semibold">
                    {Math.round(sensitivity * 100)}%
                  </span>
                </div>
                <input
                  id="omr-sensitivity"
                  type="range"
                  min={0.14}
                  max={0.36}
                  step={0.02}
                  value={sensitivity}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setSensitivity(next);
                    runWarpAndScan(sourceCanvas, quad, next, cornerInfo?.verifiedInnerMarkers ?? 0);
                  }}
                  className="w-full accent-[#0D5C63]"
                />
                <div className="flex justify-between text-[11px] text-slate-500">
                  <span>Nhạy hơn (tô nhạt)</span>
                  <span>Mặc định 24%</span>
                  <span>Chặt hơn (tránh lem tẩy)</span>
                </div>
              </div>
            )}
          </div>

          {/* Right: Score Summary, Metadata Edit, Duplicate SBD Guard, Batch Save, Manual Override */}
          <div className="lg:col-span-6 space-y-4">
            {scanMode === 'grade' && breakdown && (
              <section
                data-testid="scan-score-summary"
                className="bg-white border border-slate-200/90 rounded-2xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium text-slate-500">Tổng điểm bài thi</p>
                    <div className="mt-1 flex items-baseline gap-1.5">
                      <span
                        data-testid="detected-total-score"
                        className="text-4xl font-bold font-mono tabular-nums text-slate-900"
                      >
                        {breakdown.totalScore.toFixed(2)}
                      </span>
                      <span className="text-base font-mono tabular-nums text-slate-400">
                        / {breakdown.totalMax.toFixed(2)}
                      </span>
                    </div>
                  </div>
                  <div className="text-right text-xs text-slate-600 font-mono tabular-nums space-y-1">
                    <div>
                      Phần I: <strong className="text-slate-900">{breakdown.part1Score.toFixed(2)}</strong>/{breakdown.part1Max.toFixed(2)}
                    </div>
                    {exam.config.part2Count > 0 && (
                      <div>
                        Phần II: <strong className="text-slate-900">{breakdown.part2Score.toFixed(2)}</strong>/{breakdown.part2Max.toFixed(2)}
                      </div>
                    )}
                    {exam.config.part3Count > 0 && (
                      <div>
                        Phần III: <strong className="text-slate-900">{breakdown.part3Score.toFixed(2)}</strong>/{breakdown.part3Max.toFixed(2)}
                      </div>
                    )}
                  </div>
                </div>

                {!matchedKey && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900"
                  >
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      Mã đề <strong className="font-mono">{examCodeInput || '----'}</strong> chưa có trong danh sách đáp án. Chọn mã đề đúng bên dưới.
                    </span>
                  </div>
                )}

                {existingDuplicatePaper && !savedNotice && (
                  <div
                    role="alert"
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        SBD <strong className="font-mono">{existingDuplicatePaper.sbd}</strong> đã được chấm trước đó (
                        <strong className="font-mono">{existingDuplicatePaper.breakdown.totalScore.toFixed(2)}đ</strong>).
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSave({ replaceId: existingDuplicatePaper.id })}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold whitespace-nowrap self-start sm:self-auto"
                    >
                      Ghi đè bài cũ
                    </button>
                  </div>
                )}

                {detected.warnings.length > 0 && (
                  <div className="text-xs text-amber-800 bg-amber-50/70 border border-amber-200/80 rounded-xl p-3 space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                      <span>Cần kiểm tra nhanh ({detected.warnings.length})</span>
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {detected.warnings.slice(0, 4).map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {/* Candidate Info & Exam Code Verification */}
            <section className="bg-white border border-slate-200/90 rounded-2xl p-5 space-y-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <h2 className="text-sm font-semibold text-slate-900">
                Thông tin nhận diện từ phiếu
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {scanMode === 'grade' && (
                  <div>
                    <label htmlFor="scan-sbd-input" className="block text-xs font-medium text-slate-600">
                      Số báo danh (8 số)
                    </label>
                    <input
                      id="scan-sbd-input"
                      type="text"
                      inputMode="numeric"
                      maxLength={8}
                      value={sbdInput}
                      onChange={(e) => {
                        const clean = e.target.value.replace(/\D/g, '').slice(0, 8);
                        setSbdInput(clean);
                        const rosterHit = lookupRosterName(exam.roster, clean);
                        if (rosterHit && studentNameSource !== 'manual') {
                          setStudentName(rosterHit);
                          setStudentNameSource('roster');
                        }
                      }}
                      className="mt-1 w-full min-h-[44px] px-3 py-2 text-base font-mono tabular-nums font-semibold bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0D5C63]"
                    />
                  </div>
                )}

                <div>
                  <label htmlFor="scan-code-input" className="block text-xs font-medium text-slate-600">
                    Mã đề thi (4 số)
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      id="scan-code-input"
                      type="text"
                      inputMode="numeric"
                      maxLength={4}
                      value={examCodeInput}
                      onChange={(e) => setExamCodeInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      className="w-24 min-h-[44px] px-3 py-2 text-base font-mono tabular-nums font-semibold bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0D5C63]"
                    />
                    {scanMode === 'grade' && exam.answerKeys.length > 0 && (
                      <select
                        aria-label="Chọn mã đề có sẵn"
                        value={matchedKey ? matchedKey.code : ''}
                        onChange={(e) => {
                          if (e.target.value) setExamCodeInput(e.target.value);
                        }}
                        className="flex-1 min-h-[44px] px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-xl"
                      >
                        <option value="">Chọn mã đề...</option>
                        {exam.answerKeys.map((k) => (
                          <option key={k.code} value={k.code}>
                            Đề {k.code}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              </div>

              {scanMode === 'grade' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="scan-student-name" className="block text-xs font-medium text-slate-600">
                        Họ tên thí sinh {studentNameSource === 'roster' ? '(Danh sách lớp)' : studentNameSource === 'ai' ? '(AI đọc tay)' : '(tùy chọn)'}
                      </label>
                      {warpedBuffer && (
                        <button
                          type="button"
                          disabled={singleOcrLoading}
                          onClick={handleSingleAiOcrName}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#0D5C63] hover:underline disabled:opacity-50"
                        >
                          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{singleOcrLoading ? 'Đang đọc...' : 'AI đọc tên'}</span>
                        </button>
                      )}
                    </div>
                    <input
                      id="scan-student-name"
                      type="text"
                      value={studentName}
                      onChange={(e) => {
                        setStudentName(e.target.value);
                        setStudentNameSource(e.target.value.trim() ? 'manual' : 'none');
                      }}
                      placeholder="Nhập hoặc bấm AI đọc tên"
                      className="mt-1 w-full min-h-[44px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0D5C63]"
                    />
                    {singleOcrNotice && (
                      <p className="mt-1 text-[11px] text-amber-700">{singleOcrNotice}</p>
                    )}
                  </div>
                  {exam.config.includePart4Essay && (
                    <div>
                      <label htmlFor="scan-part4-score" className="block text-xs font-medium text-slate-600">
                        Điểm Phần IV tự luận (tối đa {exam.config.part4MaxPoints}đ)
                      </label>
                      <input
                        id="scan-part4-score"
                        type="number"
                        step="0.25"
                        min={0}
                        max={exam.config.part4MaxPoints}
                        value={part4Score}
                        onChange={(e) => setPart4Score(Math.max(0, Number(e.target.value) || 0))}
                        className="mt-1 w-full min-h-[44px] px-3 py-2 text-base font-mono tabular-nums bg-white border border-slate-300 rounded-xl"
                      />
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Primary Save & Continuous Batch Grading Actions */}
            {savedNotice && (
              <div
                role="status"
                className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-900"
              >
                <span className="font-medium">{savedNotice}</span>
                {scanMode === 'grade' && (
                  <button
                    type="button"
                    onClick={onGoToResults}
                    className="font-semibold text-[#0D5C63] underline whitespace-nowrap shrink-0"
                  >
                    Xem bảng điểm
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => handleSave()}
                className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] active:scale-[0.99] rounded-xl transition"
              >
                <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{scanMode === 'grade' ? 'Lưu bài chấm' : 'Lưu làm bộ đáp án gốc'}</span>
              </button>
              {scanMode === 'grade' && (
                <button
                  type="button"
                  onClick={() => handleSave({ scanNext: true })}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-[#0D5C63] bg-white border border-[#0D5C63]/35 hover:bg-[#0D5C63]/5 rounded-xl transition whitespace-nowrap"
                >
                  <CornerUpLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Lưu & quét tiếp</span>
                </button>
              )}
            </div>

            {/* Interactive Manual Override Review by Part */}
            <section className="bg-white border border-slate-200/90 rounded-2xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-slate-900">
                  Chi tiết từng câu (chạm để sửa nhanh)
                </h2>
                <div className="inline-flex p-1 bg-slate-100 rounded-lg text-xs">
                  {exam.config.part1Count > 0 && (
                    <button
                      type="button"
                      onClick={() => setReviewSection('p1')}
                      className={`px-3 py-1.5 rounded-md font-medium transition whitespace-nowrap ${
                        reviewSection === 'p1' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      Phần I ({exam.config.part1Count})
                    </button>
                  )}
                  {exam.config.part2Count > 0 && (
                    <button
                      type="button"
                      onClick={() => setReviewSection('p2')}
                      className={`px-3 py-1.5 rounded-md font-medium transition whitespace-nowrap ${
                        reviewSection === 'p2' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      Phần II ({exam.config.part2Count})
                    </button>
                  )}
                  {exam.config.part3Count > 0 && (
                    <button
                      type="button"
                      onClick={() => setReviewSection('p3')}
                      className={`px-3 py-1.5 rounded-md font-medium transition whitespace-nowrap ${
                        reviewSection === 'p3' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      Phần III ({exam.config.part3Count})
                    </button>
                  )}
                </div>
              </div>

              {reviewSection === 'p1' && exam.config.part1Count > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2 max-h-72 overflow-y-auto pr-1">
                  {Array.from({ length: exam.config.part1Count }, (_, idx) => {
                    const q = idx + 1;
                    const sel = detected.part1[q] ?? null;
                    const cor = matchedKey?.part1[q] ?? null;
                    const isCorrect = Boolean(cor && sel && sel !== 'MULTI' && sel === cor);
                    return (
                      <div
                        key={q}
                        className="flex items-center justify-between gap-2 py-1.5 border-b border-slate-100"
                      >
                        <div className="flex items-center gap-1.5 min-w-[54px]">
                          <span className="text-xs font-mono tabular-nums font-semibold text-slate-700">
                            {String(q).padStart(2, '0')}
                          </span>
                          {scanMode === 'grade' && cor && (
                            isCorrect ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" aria-label="Đúng" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-red-600" aria-label="Sai" />
                            )
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          {P1_CHOICES.map((ch) => {
                            const active = sel === ch;
                            const isRightKey = scanMode === 'grade' && cor === ch;
                            return (
                              <button
                                key={ch}
                                type="button"
                                onClick={() => overridePart1(q, ch)}
                                aria-label={`Sửa Phần I Câu ${q} thành ${ch}`}
                                className={`w-8 h-8 rounded-full text-xs font-semibold transition ${
                                  active
                                    ? scanMode === 'grade' && cor
                                      ? isCorrect
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-red-600 text-white'
                                      : 'bg-[#0D5C63] text-white'
                                    : isRightKey
                                      ? 'bg-amber-100 text-amber-900 border border-amber-400'
                                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                                }`}
                              >
                                {ch}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {reviewSection === 'p2' && exam.config.part2Count > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-72 overflow-y-auto pr-1">
                  {Array.from({ length: exam.config.part2Count }, (_, idx) => {
                    const q = idx + 1;
                    const row = detected.part2[q] ?? { a: null, b: null, c: null, d: null };
                    const item = breakdown?.part2Items[idx];
                    return (
                      <div key={q} className="rounded-xl border border-slate-200 p-3 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-900">Câu {q}</span>
                          {scanMode === 'grade' && item && (
                            <span className="font-mono tabular-nums text-slate-600">
                              {item.correctSubCount}/4 ý · +{item.points.toFixed(2)}đ
                            </span>
                          )}
                        </div>
                        {P2_SUBS.map((sk) => {
                          const val = row[sk];
                          const cor = matchedKey?.part2[q]?.[sk] ?? null;
                          return (
                            <div key={sk} className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-mono font-semibold text-slate-700 w-5">{sk})</span>
                              <div className="grid grid-cols-2 gap-1 flex-1">
                                {(['D', 'S'] as const).map((opt) => {
                                  const active = val === opt;
                                  const ok = cor === opt;
                                  return (
                                    <button
                                      key={opt}
                                      type="button"
                                      onClick={() => overridePart2(q, sk, opt)}
                                      className={`min-h-[34px] rounded-lg font-semibold transition ${
                                        active
                                          ? scanMode === 'grade' && cor
                                            ? ok
                                              ? 'bg-emerald-600 text-white'
                                              : 'bg-red-600 text-white'
                                            : 'bg-[#0D5C63] text-white'
                                          : scanMode === 'grade' && ok
                                            ? 'bg-amber-100 text-amber-900 border border-amber-400'
                                            : 'bg-slate-100 text-slate-700'
                                      }`}
                                    >
                                      {opt === 'D' ? 'Đúng' : 'Sai'}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}

              {reviewSection === 'p3' && exam.config.part3Count > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {Array.from({ length: exam.config.part3Count }, (_, idx) => {
                    const q = idx + 1;
                    const detStr = detected.part3[q] ?? '';
                    const item = breakdown?.part3Items[idx];
                    return (
                      <div key={q} className="rounded-xl border border-slate-200 p-3 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor={`override-p3-${q}`} className="font-semibold text-slate-900">
                            Câu {q}
                          </label>
                          {scanMode === 'grade' && item && (
                            <span
                              className={`font-mono font-semibold ${
                                item.isCorrect ? 'text-emerald-700' : 'text-red-600'
                              }`}
                            >
                              {item.isCorrect ? 'Đúng' : `Đ/A: ${item.correct || '—'}`}
                            </span>
                          )}
                        </div>
                        <input
                          id={`override-p3-${q}`}
                          type="text"
                          maxLength={4}
                          value={detStr}
                          onChange={(e) => overridePart3(q, e.target.value)}
                          className="w-full min-h-[40px] px-3 py-1.5 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D5C63]"
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
};
