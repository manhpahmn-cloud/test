import React, {
  Suspense,
  forwardRef,
  lazy,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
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
  Moon,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  RotateCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Sun,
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
import type { CornerDetectionResult } from '../omr/detector';
import type { FrameQualityIssue } from '../omr/calibration';
import {
  buildDetectFiducialOptions,
  createClassic50Template,
  renderCustomTemplateSampleRgba,
} from '../omr/customTemplates';
import {
  detectCornersAsync,
  warpAndScanAsync,
} from '../omr/omrWorkerClient';
import { releaseCanvas } from '../utils/mediaVault';
import {
  cropStudentNameStrip,
  drawGradingOverlay,
  renderSampleSheetCanvas,
} from '../omr/sampleSheet';
import { gradeSheet, splitPart3ToColumns } from '../omr/scoring';
import type { BatchDuplicatePolicy } from '../omr/batch';
import { recognizeStudentNamesBatch } from '../utils/nameOcrClient';
import { playScanSuccessTone } from '../utils/feedback';
import {
  acquireVerifiedCameraStream,
  getCameraTorchSupport,
  prepareIosVideoElement,
  setCameraTorchEnabled,
  sortCameraDevicesForIos,
  stopMediaStream,
  type CameraDeviceOption,
} from '../utils/cameraStream';
import { computeRosterProgress, lookupRosterName } from '../utils/rosterUtils';
import { CornerAlignCanvas } from './CornerAlignCanvas';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { SegmentedTabs } from './ui/SegmentedTabs';
import { SkeletonBlock } from './ui/SkeletonBlock';
import { Button } from './ui/Button';

const BatchScannerView = lazy(() =>
  import('./BatchScannerView').then((m) => ({ default: m.BatchScannerView }))
);

interface ScannerViewProps {
  exam: Exam;
  templates: SheetTemplate[];
  scanMode: ScanMode;
  isDark?: boolean;
  onToggleTheme?: () => void;
  onChangeScanMode: (mode: ScanMode) => void;
  onSavePaper: (paper: GradedPaper, replacePaperId?: string) => void;
  onDeletePaper: (paperId: string) => void;
  onSaveBatchPapers: (papers: GradedPaper[], policy: BatchDuplicatePolicy) => void;
  onUpdateRoster: (roster: Record<string, string> | undefined) => void;
  onSaveMasterKey: (key: AnswerKey) => void;
  onOpenTemplateStudio: () => void;
  onGoToResults: () => void;
  onUnsavedBatchChange?: (dirty: boolean) => void;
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
const AUTO_CALIBRATE_STORAGE_KEY = 'omr_auto_calibrate_v1';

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

function loadStoredBoolean(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Ignore storage read errors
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
  return sum / Math.max(1, a.length);
}

interface ScannerCountdownHandle {
  updateTiming: (timing: {
    captureCountdownSec: number | null;
    captureProgress: number;
    swapCooldownSec: number;
  }) => void;
}

interface ScannerLiveStatusPillProps {
  continuousMode: boolean;
  continuousStage: 'ready' | 'awaiting_swap';
  continuousCount: number;
  continuousSwapDelayMs: number;
  autoCapture: boolean;
  liveStatus: 'searching' | 'aligning' | 'locking' | 'locked';
  liveMarkersFound: number;
  liveIsFourCorner: boolean;
  swapDetected: boolean;
}

const ScannerLiveStatusPill = forwardRef<ScannerCountdownHandle, ScannerLiveStatusPillProps>(
  (
    {
      continuousMode,
      continuousStage,
      continuousCount,
      continuousSwapDelayMs,
      autoCapture,
      liveStatus,
      liveMarkersFound,
      liveIsFourCorner,
      swapDetected,
    },
    ref
  ) => {
    const [timing, setTiming] = useState<{
      captureCountdownSec: number | null;
      captureProgress: number;
      swapCooldownSec: number;
    }>({
      captureCountdownSec: null,
      captureProgress: 0,
      swapCooldownSec: 0,
    });

    useImperativeHandle(
      ref,
      () => ({
        updateTiming: (next) => {
          setTiming((prev) => {
            const nextCd = next.captureCountdownSec === null ? null : Math.round(next.captureCountdownSec * 10) / 10;
            const nextProg = Math.round(next.captureProgress * 50) / 50;
            const nextSwap = Math.round(next.swapCooldownSec * 10) / 10;
            if (
              prev.captureCountdownSec === nextCd &&
              prev.captureProgress === nextProg &&
              prev.swapCooldownSec === nextSwap
            ) {
              return prev;
            }
            return {
              captureCountdownSec: nextCd,
              captureProgress: nextProg,
              swapCooldownSec: nextSwap,
            };
          });
        },
      }),
      []
    );

    const { captureCountdownSec, captureProgress, swapCooldownSec } = timing;

    return (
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
    );
  }
);

export const ScannerView: React.FC<ScannerViewProps> = ({
  exam,
  templates,
  scanMode,
  isDark = false,
  onToggleTheme,
  onChangeScanMode,
  onSavePaper,
  onDeletePaper,
  onSaveBatchPapers,
  onUpdateRoster,
  onSaveMasterKey,
  onOpenTemplateStudio,
  onGoToResults,
  onUnsavedBatchChange,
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
  const [frameQualityHint, setFrameQualityHint] = useState<{
    issue: FrameQualityIssue;
    hint: string;
  } | null>(null);
  const qualityTrackerRef = useRef<{
    pendingIssue: FrameQualityIssue | null;
    pendingTicks: number;
    cleanTicks: number;
    shownIssue: FrameQualityIssue | null;
  }>({
    pendingIssue: null,
    pendingTicks: 0,
    cleanTicks: 0,
    shownIssue: null,
  });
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

  const countdownOverlayRef = useRef<ScannerCountdownHandle | null>(null);
  const liveStatusRef = useRef<'searching' | 'aligning' | 'locking' | 'locked'>('searching');
  const liveMarkersFoundRef = useRef<number>(0);
  const liveIsFourCornerRef = useRef<boolean>(false);
  const continuousStageStateRef = useRef<'ready' | 'awaiting_swap'>('ready');
  const swapDetectedStateRef = useRef<boolean>(false);

  const setLiveStatusIfChanged = useCallback(
    (next: 'searching' | 'aligning' | 'locking' | 'locked') => {
      if (liveStatusRef.current !== next) {
        liveStatusRef.current = next;
        setLiveStatus(next);
      }
    },
    []
  );

  const setLiveMarkersIfChanged = useCallback((next: number) => {
    if (liveMarkersFoundRef.current !== next) {
      liveMarkersFoundRef.current = next;
      setLiveMarkersFound(next);
    }
  }, []);

  const setLiveFourCornerIfChanged = useCallback((next: boolean) => {
    if (liveIsFourCornerRef.current !== next) {
      liveIsFourCornerRef.current = next;
      setLiveIsFourCorner(next);
    }
  }, []);

  const setContinuousStageIfChanged = useCallback((next: 'ready' | 'awaiting_swap') => {
    continuousStageRef.current = next;
    if (continuousStageStateRef.current !== next) {
      continuousStageStateRef.current = next;
      setContinuousStage(next);
    }
  }, []);

  const setSwapDetectedIfChanged = useCallback((next: boolean) => {
    swapDetectedRef.current = next;
    if (swapDetectedStateRef.current !== next) {
      swapDetectedStateRef.current = next;
      setSwapDetected(next);
    }
  }, []);

  const hasAnyFilledAnswer = useMemo(() => {
    return exam.answerKeys.some((key) => {
      if (Object.values(key.part1).some((v) => v != null)) return true;
      if (
        Object.values(key.part2).some((row) =>
          row ? Object.values(row).some((v) => v != null) : false
        )
      ) {
        return true;
      }
      return Object.values(key.part3).some((v) => Boolean(v && v.trim().length > 0));
    });
  }, [exam.answerKeys]);
  const [swapDetected, setSwapDetected] = useState<boolean>(false);
  const [showScanOptions, setShowScanOptions] = useState<boolean>(false);
  const [showSampleTests, setShowSampleTests] = useState<boolean>(false);

  const handleSelectAutoCaptureDelay = useCallback((ms: number) => {
    setAutoCaptureDelayMs(ms);
    lockStartAtRef.current = null;
    lockAnchorQuadRef.current = null;
    prevLockedQuadRef.current = null;
    countdownOverlayRef.current?.updateTiming({
      captureCountdownSec: null,
      captureProgress: 0,
      swapCooldownSec: 0,
    });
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
  const [autoCalibrate, setAutoCalibrate] = useState<boolean>(() =>
    loadStoredBoolean(AUTO_CALIBRATE_STORAGE_KEY, true)
  );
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
  const [savedPaperId, setSavedPaperId] = useState<string | null>(null);
  const [continuousWarningQueue, setContinuousWarningQueue] = useState<
    Array<{ paperId: string; sbd: string; examCode: string }>
  >([]);
  const [hasUnsavedBatchLocal, setHasUnsavedBatchLocal] = useState(false);
  const [pendingSubMode, setPendingSubMode] = useState<ScanMode | null>(null);
  const [reviewSection, setReviewSection] = useState<'p1' | 'p2' | 'p3'>('p1');
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  const handleBatchDirtyChange = useCallback(
    (dirty: boolean) => {
      setHasUnsavedBatchLocal(dirty);
      onUnsavedBatchChange?.(dirty);
    },
    [onUnsavedBatchChange]
  );

  const requestScanModeSwitch = (targetMode: ScanMode) => {
    if (scanMode === 'batch' && targetMode !== 'batch' && hasUnsavedBatchLocal) {
      setPendingSubMode(targetMode);
      return;
    }
    if (targetMode === 'batch') stopCamera();
    onChangeScanMode(targetMode);
  };

  const stopCamera = useCallback(() => {
    cameraSessionIdRef.current += 1;
    if (streamRef.current) {
      void setCameraTorchEnabled(streamRef.current, false);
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
    setContinuousStageIfChanged('ready');
    setCameraActive(false);
    setCameraStarting(false);
    setNeedsTapToPlay(false);
    setTorchOn(false);
    setTorchSupported(false);
    qualityTrackerRef.current = {
      pendingIssue: null,
      pendingTicks: 0,
      cleanTicks: 0,
      shownIssue: null,
    };
    setFrameQualityHint(null);
    setLiveStatusIfChanged('searching');
    setLiveMarkersIfChanged(0);
    setLiveFourCornerIfChanged(false);
    setSwapDetectedIfChanged(false);
    countdownOverlayRef.current?.updateTiming({
      captureCountdownSec: null,
      captureProgress: 0,
      swapCooldownSec: 0,
    });
  }, [
    setContinuousStageIfChanged,
    setLiveFourCornerIfChanged,
    setLiveMarkersIfChanged,
    setLiveStatusIfChanged,
    setSwapDetectedIfChanged,
  ]);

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

  // Keep screen awake via Screen Wake Lock API while camera is actively scanning
  useEffect(() => {
    if (!cameraActive) {
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const requestWakeLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (!nav.wakeLock || document.visibilityState !== 'visible') return;
        const sentinel = await nav.wakeLock.request('screen');
        if (cancelled) {
          void sentinel.release().catch(() => {});
        } else {
          wakeLockRef.current = sentinel;
        }
      } catch {
        // Ignore if unsupported or denied
      }
    };

    void requestWakeLock();
    const handleVis = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVis);
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [cameraActive]);

  const runWarpAndScan = useCallback(
    async (
      src: HTMLCanvasElement,
      corners: CornerQuad,
      sens: number,
      verifiedInnerMarkers = 0,
      overrideTemplateId?: string,
      overrideAutoCalibrate?: boolean
    ) => {
      const ctx = src.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const imgData = ctx.getImageData(0, 0, src.width, src.height);
      const useAutoCalibrate = overrideAutoCalibrate ?? autoCalibrate;
      const { warped, detected: det, effectiveQuad, wasFlipped180 } = await warpAndScanAsync({
        rgba: imgData.data,
        width: src.width,
        height: src.height,
        quad: corners,
        config: exam.config,
        sensitivity: sens,
        autoCalibrate: useAutoCalibrate,
        templates,
        preferredTemplateId: overrideTemplateId ?? selectedTemplateId,
        verifiedCv1239InnerMarkers: verifiedInnerMarkers,
        transferRgba: true,
      });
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
      setSavedPaperId(null);
    },
    [autoCalibrate, exam.config, exam.roster, selectedTemplateId, templates]
  );

  const processCapturedCanvas = useCallback(
    async (canvas: HTMLCanvasElement) => {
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
        releaseCanvas(canvas);
        workingCanvas = scaled;
      }

      const ctx = workingCanvas.getContext('2d', { willReadFrequently: true })!;
      const imgData = ctx.getImageData(0, 0, workingCanvas.width, workingCanvas.height);
      const cornerRes = await detectCornersAsync({
        rgba: imgData.data,
        width: workingCanvas.width,
        height: workingCanvas.height,
        options: detectOptions,
        transferRgba: true,
      });

      setSourceCanvas(workingCanvas);
      setQuad(cornerRes.quad);
      setCornerInfo(cornerRes);
      setAlignMode(!cornerRes.autoDetected);
      await runWarpAndScan(workingCanvas, cornerRes.quad, sensitivity, cornerRes.verifiedInnerMarkers);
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
    void processCapturedCanvas(c);
  }, [processCapturedCanvas]);

  const captureAndSaveContinuous = useCallback(
    async (frameSignature: Uint8Array) => {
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
          releaseCanvas(raw);
          working = scaled;
        }

        const ctx = working.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        const imgData = ctx.getImageData(0, 0, working.width, working.height);
        const cornerRes = await detectCornersAsync({
          rgba: imgData.data,
          width: working.width,
          height: working.height,
          options: detectOptions,
          transferRgba: true,
        });
        const imgDataForWarp = ctx.getImageData(0, 0, working.width, working.height);
        const { warped, detected: det, templateUsed } = await warpAndScanAsync({
          rgba: imgDataForWarp.data,
          width: working.width,
          height: working.height,
          quad: cornerRes.quad,
          config: exam.config,
          sensitivity,
          autoCalibrate,
          templates,
          preferredTemplateId: selectedTemplateId,
          verifiedCv1239InnerMarkers: cornerRes.verifiedInnerMarkers,
          transferRgba: true,
        });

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
          releaseCanvas(working);
          // Same paper held steady — enter swap-cooldown without duplicate save
          const duplicateCooldown = Math.min(1500, continuousSwapDelayMs);
          lastSwapLumaRef.current = frameSignature;
          missingSheetTicksRef.current = 0;
          swapCooldownUntilRef.current = Date.now() + duplicateCooldown;
          lockStartAtRef.current = null;
          lockAnchorQuadRef.current = null;
          prevLockedQuadRef.current = null;
          setContinuousStageIfChanged('awaiting_swap');
          setSwapDetectedIfChanged(false);
          countdownOverlayRef.current?.updateTiming({
            captureCountdownSec: null,
            captureProgress: 0,
            swapCooldownSec: duplicateCooldown / 1000,
          });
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
        releaseCanvas(thumb);
        releaseCanvas(overlayCanvas);
        releaseCanvas(working);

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
        lockStartAtRef.current = null;
        lockAnchorQuadRef.current = null;
        prevLockedQuadRef.current = null;
        setContinuousStageIfChanged('awaiting_swap');
        setSwapDetectedIfChanged(false);
        countdownOverlayRef.current?.updateTiming({
          captureCountdownSec: null,
          captureProgress: 0,
          swapCooldownSec: continuousSwapDelayMs / 1000,
        });

        if (hasWarning) {
          setContinuousWarningQueue((prev) => [
            ...prev,
            { paperId, sbd: paper.sbd, examCode: paper.examCode },
          ]);
        }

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
      autoCalibrate,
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
      setContinuousStageIfChanged,
      setSwapDetectedIfChanged,
      soundEnabled,
      stopCamera,
      templates,
    ]
  );

  // Self-paced rAF + Web Worker fiducial tracking loop while camera is live
  useEffect(() => {
    if (!cameraActive) return;

    let cancelled = false;
    let inFlight = false;
    let rafId = 0;
    let lastSubmittedAt = 0;

    const processFrame = async () => {
      if (cancelled) return;
      const now = Date.now();
      if (inFlight || now - lastSubmittedAt < 90) {
        rafId = window.requestAnimationFrame(() => void processFrame());
        return;
      }

      const video = videoRef.current;
      const overlay = trackingCanvasRef.current;
      if (!video || !overlay || video.readyState < 2 || !video.videoWidth) {
        rafId = window.requestAnimationFrame(() => void processFrame());
        return;
      }

      inFlight = true;
      lastSubmittedAt = now;
      try {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const targetW = 420;
        const targetH = Math.max(120, Math.round((targetW * vh) / vw));

        if (!scratchCanvasRef.current) {
          scratchCanvasRef.current = document.createElement('canvas');
        }
        const scratch = scratchCanvasRef.current;
        if (scratch.width !== targetW || scratch.height !== targetH) {
          scratch.width = targetW;
          scratch.height = targetH;
        }
        const sctx = scratch.getContext('2d', { willReadFrequently: true });
        if (!sctx) return;
        sctx.drawImage(video, 0, 0, targetW, targetH);

        const frameData = sctx.getImageData(0, 0, targetW, targetH);
        const isContinuousGrading = continuousMode && scanMode === 'grade';
        const continuousFrameSig = isContinuousGrading
          ? computeCenterSignature16x16(frameData.data, targetW, targetH)
          : null;

        const res = await detectCornersAsync({
          rgba: frameData.data,
          width: targetW,
          height: targetH,
          options: detectOptions,
          includeQuality: true,
          transferRgba: true,
        });
        if (cancelled) return;

        // Hysteresis update for real-time blur / glare / low-light viewfinder hints
        const fq = res.frameQuality;
        if (fq) {
          const qt = qualityTrackerRef.current;
          if (fq.issue && fq.hint) {
            qt.cleanTicks = 0;
            if (qt.pendingIssue === fq.issue) {
              qt.pendingTicks += 1;
            } else {
              qt.pendingIssue = fq.issue;
              qt.pendingTicks = 1;
            }
            if (qt.pendingTicks >= 2 && qt.shownIssue !== fq.issue) {
              qt.shownIssue = fq.issue;
              setFrameQualityHint({ issue: fq.issue, hint: fq.hint });
            }
          } else {
            qt.pendingIssue = null;
            qt.pendingTicks = 0;
            qt.cleanTicks += 1;
            if (qt.cleanTicks >= 2 && qt.shownIssue !== null) {
              qt.shownIssue = null;
              setFrameQualityHint(null);
            }
          }
        }

        // Draw live quadrilateral tracking overlay directly over the video
        if (overlay.width !== targetW || overlay.height !== targetH) {
          overlay.width = targetW;
          overlay.height = targetH;
        }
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

        const hasFourCornerTemplates = templates.some((t) => t.id !== BUILT_IN_CV1239_TEMPLATE_ID);
        const allowFourCornerCustom =
          res.foundCount === 4 &&
          (res.refinedCornersCount ?? 0) >= 3 &&
          hasFourCornerTemplates &&
          selectedTemplateId !== BUILT_IN_CV1239_TEMPLATE_ID;
        const isSheetLocked =
          res.autoDetected && (res.verifiedInnerMarkers >= 3 || allowFourCornerCustom);
        const isFourCornerOnly = res.verifiedInnerMarkers === 0 && res.foundCount === 4;
        setLiveFourCornerIfChanged(isFourCornerOnly);
        const displayCount = isFourCornerOnly ? res.foundCount : 4 + res.verifiedInnerMarkers;

        const tickNow = Date.now();

        // Continuous rapid scan state machine
        if (isContinuousGrading && continuousFrameSig) {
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
              setSwapDetectedIfChanged(true);
            }

            const cooldownLeftMs = Math.max(0, swapCooldownUntilRef.current - tickNow);

            if (cooldownLeftMs <= 0 && swapDetectedRef.current) {
              setContinuousStageIfChanged('ready');
              lastSwapLumaRef.current = null;
              missingSheetTicksRef.current = 0;
              setSwapDetectedIfChanged(false);
              lockStartAtRef.current = null;
              lockAnchorQuadRef.current = null;
              prevLockedQuadRef.current = null;
              countdownOverlayRef.current?.updateTiming({
                captureCountdownSec: null,
                captureProgress: 0,
                swapCooldownSec: 0,
              });
              setLiveStatusIfChanged('searching');
              return;
            }

            countdownOverlayRef.current?.updateTiming({
              captureCountdownSec: null,
              captureProgress: 0,
              swapCooldownSec: cooldownLeftMs > 0 ? cooldownLeftMs / 1000 : 0,
            });
            setLiveStatusIfChanged('locked');
            setLiveMarkersIfChanged(displayCount);
            return;
          }
        }

        if (!isSheetLocked) {
          lockStartAtRef.current = null;
          lockAnchorQuadRef.current = null;
          prevLockedQuadRef.current = null;
          countdownOverlayRef.current?.updateTiming({
            captureCountdownSec: null,
            captureProgress: 0,
            swapCooldownSec: 0,
          });
          setLiveStatusIfChanged('searching');
          setLiveMarkersIfChanged(res.foundCount);
          return;
        }

        setLiveMarkersIfChanged(displayCount);

        // Manual capture mode
        if (!isContinuousGrading && !autoCapture) {
          lockStartAtRef.current = null;
          lockAnchorQuadRef.current = null;
          prevLockedQuadRef.current = null;
          countdownOverlayRef.current?.updateTiming({
            captureCountdownSec: null,
            captureProgress: 0,
            swapCooldownSec: 0,
          });
          setLiveStatusIfChanged('locked');
          return;
        }

        // Grace period right after starting camera
        if (tickNow < cameraReadyAtRef.current) {
          lockStartAtRef.current = null;
          lockAnchorQuadRef.current = null;
          prevLockedQuadRef.current = null;
          countdownOverlayRef.current?.updateTiming({
            captureCountdownSec: autoCaptureDelayMs / 1000,
            captureProgress: 0,
            swapCooldownSec: 0,
          });
          setLiveStatusIfChanged('aligning');
          return;
        }

        // Start stability-verified countdown before auto-capturing
        if (!lockStartAtRef.current || !lockAnchorQuadRef.current || !prevLockedQuadRef.current) {
          lockStartAtRef.current = tickNow;
          lockAnchorQuadRef.current = res.quad;
          prevLockedQuadRef.current = res.quad;
          countdownOverlayRef.current?.updateTiming({
            captureCountdownSec: autoCaptureDelayMs / 1000,
            captureProgress: 0,
            swapCooldownSec: 0,
          });
          setLiveStatusIfChanged('locking');
          return;
        }

        const stepMove = quadMaxCornerDelta(res.quad, prevLockedQuadRef.current);
        const anchorDrift = quadMaxCornerDelta(res.quad, lockAnchorQuadRef.current);
        prevLockedQuadRef.current = res.quad;

        if (stepMove > QUAD_STEP_STABILITY_PX || anchorDrift > QUAD_ANCHOR_STABILITY_PX) {
          lockStartAtRef.current = tickNow;
          lockAnchorQuadRef.current = res.quad;
          countdownOverlayRef.current?.updateTiming({
            captureCountdownSec: autoCaptureDelayMs / 1000,
            captureProgress: 0,
            swapCooldownSec: 0,
          });
          setLiveStatusIfChanged('aligning');
          return;
        }

        const elapsedMs = tickNow - lockStartAtRef.current;
        const remainingMs = Math.max(0, autoCaptureDelayMs - elapsedMs);
        const progress = Math.min(1, elapsedMs / Math.max(1, autoCaptureDelayMs));

        if (remainingMs <= 0) {
          setLiveStatusIfChanged('locked');
          countdownOverlayRef.current?.updateTiming({
            captureCountdownSec: 0,
            captureProgress: 1,
            swapCooldownSec: 0,
          });
          if (isContinuousGrading && continuousFrameSig) {
            void captureAndSaveContinuous(continuousFrameSig);
          } else {
            captureFromCamera();
          }
        } else {
          setLiveStatusIfChanged('locking');
          countdownOverlayRef.current?.updateTiming({
            captureCountdownSec: remainingMs / 1000,
            captureProgress: progress,
            swapCooldownSec: 0,
          });
        }
      } finally {
        inFlight = false;
        if (!cancelled) {
          rafId = window.requestAnimationFrame(() => void processFrame());
        }
      }
    };

    rafId = window.requestAnimationFrame(() => void processFrame());
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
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
    setContinuousStageIfChanged,
    setLiveFourCornerIfChanged,
    setLiveMarkersIfChanged,
    setLiveStatusIfChanged,
    setSwapDetectedIfChanged,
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
      setSwapDetectedIfChanged(false);
      countdownOverlayRef.current?.updateTiming({
        captureCountdownSec: null,
        captureProgress: 0,
        swapCooldownSec: 0,
      });
      setCameraActive(true);
      setNeedsTapToPlay(result.needsUserTapToPlay);
      setActiveDeviceId(result.usedDeviceId || '');

      const videoTrack = result.stream.getVideoTracks()[0];
      setTorchSupported(getCameraTorchSupport(result.stream));
      setTorchOn(false);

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

  const toggleTorch = useCallback(async () => {
    const stream = streamRef.current;
    if (!stream) return;
    const next = !torchOn;
    const ok = await setCameraTorchEnabled(stream, next);
    if (ok) {
      setTorchOn(next);
    } else {
      setTorchSupported(false);
      setTorchOn(false);
    }
  }, [torchOn]);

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
    setSavedPaperId(null);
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
    void runWarpAndScan(sourceCanvas, flipped, sensitivity);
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
      for (let q = 1; q <= Math.max(1, exam.config.part1Count); q++) {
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
    const effectiveReplaceId = options?.replaceId ?? savedPaperId ?? undefined;
    const paperId = effectiveReplaceId ?? `paper-${Date.now()}`;

    const paper: GradedPaper = {
      id: paperId,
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

    onSavePaper(paper, effectiveReplaceId);
    playScanSuccessTone(soundEnabled);

    if (options?.scanNext) {
      resetScanner();
      return;
    }

    setSavedPaperId(paperId);
    setSavedNotice(
      `${effectiveReplaceId ? 'Đã cập nhật' : 'Đã lưu'} SBD ${finalSbd} · Đề ${finalCode} · ${breakdown.totalScore.toFixed(2)}/${breakdown.totalMax.toFixed(2)} điểm.`
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & 3-Way Mode Switcher + Low-Light Toggle */}
      <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs sm:text-sm text-ink-muted">
            {exam.name} ·{' '}
            {hasAnyFilledAnswer
              ? `${exam.answerKeys.length} mã đề sẵn sàng`
              : 'Chưa có đáp án gốc'}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            {scanMode === 'batch'
              ? 'Chấm bài hàng loạt'
              : scanMode === 'grade'
                ? 'Quét & chấm phiếu'
                : 'Quét phiếu đáp án gốc'}
          </h1>
        </div>

        <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto">
          <SegmentedTabs
            layoutId="scanner-mode-tabs"
            ariaLabel="Chọn chế độ chấm bài"
            value={scanMode}
            onChange={requestScanModeSwitch}
            tabs={[
              { id: 'grade', label: 'Chấm từng bài' },
              { id: 'batch', label: 'Chấm hàng loạt', testId: 'scan-mode-batch-tab', tone: 'brand' },
              { id: 'masterKey', label: 'Đáp án gốc' },
            ]}
          />

          {onToggleTheme && (
            <button
              type="button"
              data-testid="scanner-theme-toggle-btn"
              onClick={onToggleTheme}
              aria-pressed={isDark}
              aria-label={isDark ? 'Chuyển sang giao diện Sáng' : 'Bật chế độ Tối cho phòng thiếu sáng'}
              title={isDark ? 'Chế độ Sáng' : 'Chế độ Tối (Thiếu sáng)'}
              className="focus-ring min-h-[44px] min-w-[44px] px-3 inline-flex items-center justify-center gap-1.5 rounded-xl border border-border-subtle bg-surface text-ink-secondary hover:text-ink hover:bg-subtle transition whitespace-nowrap"
            >
              {isDark ? (
                <Sun className="w-4 h-4 text-amber-400" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4 text-brand-text" aria-hidden="true" />
              )}
              <span className="hidden md:inline text-xs font-medium">
                {isDark ? 'Sáng' : 'Tối'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Warning banner when all answer keys are empty */}
      {!hasAnyFilledAnswer && scanMode !== 'masterKey' && (
        <div
          role="alert"
          data-testid="empty-answer-keys-banner"
          className="no-print flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-amber-50 dark:bg-amber-950/55 border border-amber-200 dark:border-amber-800/70 text-xs sm:text-sm text-amber-950 dark:text-amber-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Kỳ thi chưa có câu đáp án nào được điền. Bài chấm sẽ ra <strong>0.00 điểm</strong> cho đến khi bạn nhập đáp án ở tab <strong>Đáp án</strong> hoặc quét phiếu <strong>Đáp án gốc</strong>.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onChangeScanMode('masterKey')}
            className="focus-ring min-h-[40px] px-3.5 py-1.5 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold whitespace-nowrap self-start sm:self-auto transition"
          >
            Quét đáp án gốc
          </button>
        </div>
      )}

      {/* BATCH MODE */}
      {scanMode === 'batch' ? (
        <Suspense
          fallback={
            <div className="bg-surface border border-border-subtle rounded-2xl p-6 space-y-4">
              <div className="flex items-center gap-2.5 text-sm text-ink-secondary">
                <Loader2 className="w-4 h-4 animate-spin text-brand-text" aria-hidden="true" />
                <span>Đang tải chế độ chấm hàng loạt...</span>
              </div>
              <SkeletonBlock className="h-28 rounded-xl" />
            </div>
          }
        >
          <BatchScannerView
            exam={exam}
            templates={templates}
            soundEnabled={soundEnabled}
            onSaveBatchPapers={onSaveBatchPapers}
            onUpdateRoster={onUpdateRoster}
            onGoToResults={onGoToResults}
            onUnsavedBatchChange={handleBatchDirtyChange}
          />
        </Suspense>
      ) : !detected ? (
        <div key="stage-capture" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Primary Camera Stage */}
          <div className="lg:col-span-8 bg-surface border border-border-subtle rounded-2xl p-4 sm:p-5 space-y-4">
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
                  {/* Viewfinder edge guide + pulse feedback on locked corners */}
                  <div className="pointer-events-none absolute inset-4 border border-white/15 rounded-xl" />
                  {liveStatus === 'locked' && (
                    <motion.div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-3 rounded-2xl border-2 border-emerald-400"
                      initial={{ opacity: 0.35 }}
                      animate={{ opacity: [0.35, 0.95, 0.35] }}
                      transition={{ duration: 0.85, repeat: Infinity, ease: 'easeInOut' }}
                    />
                  )}

                  {needsTapToPlay && (
                    <button
                      type="button"
                      onClick={handleResumeVideoPlayback}
                      className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-slate-950/75 text-white p-6 text-center"
                    >
                      <span className="w-14 h-14 rounded-2xl bg-brand flex items-center justify-center shadow-lg">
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

                  {/* Top-right floating Torch quick-toggle inside live viewfinder */}
                  {torchSupported && !needsTapToPlay && (
                    <button
                      type="button"
                      onClick={() => void toggleTorch()}
                      aria-label={torchOn ? 'Tắt đèn Flash' : 'Bật đèn Flash'}
                      aria-pressed={torchOn}
                      className={`focus-ring absolute top-3 right-3 z-20 min-h-[40px] px-3 py-1.5 rounded-full text-xs font-semibold backdrop-blur-md border transition inline-flex items-center gap-1.5 ${
                        torchOn
                          ? 'bg-amber-500/95 border-amber-300 text-white shadow-md'
                          : 'bg-slate-950/70 border-white/20 text-white hover:bg-slate-900/85'
                      }`}
                    >
                      <Flashlight className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{torchOn ? 'Flash Bật' : 'Flash'}</span>
                    </button>
                  )}

                  {/* Real-time blur / glare / low-light frame quality warning pill */}
                  {frameQualityHint && !needsTapToPlay && (
                    <div
                      role="status"
                      data-testid="camera-quality-hint"
                      className="absolute top-3 left-3 right-28 z-20 flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-950/85 border border-amber-400/50 text-amber-100 text-xs font-medium backdrop-blur-md shadow-sm"
                    >
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" aria-hidden="true" />
                      <span className="truncate">{frameQualityHint.hint}</span>
                      {frameQualityHint.issue === 'low_light' && torchSupported && !torchOn && (
                        <button
                          type="button"
                          onClick={() => void toggleTorch()}
                          className="ml-auto shrink-0 px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[11px] font-bold hover:bg-amber-300 transition"
                        >
                          Bật Flash
                        </button>
                      )}
                    </div>
                  )}

                  <ScannerLiveStatusPill
                    ref={countdownOverlayRef}
                    continuousMode={continuousMode}
                    continuousStage={continuousStage}
                    continuousCount={continuousCount}
                    continuousSwapDelayMs={continuousSwapDelayMs}
                    autoCapture={autoCapture}
                    liveStatus={liveStatus}
                    liveMarkersFound={liveMarkersFound}
                    liveIsFourCorner={liveIsFourCorner}
                    swapDetected={swapDetected}
                  />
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
                      className="focus-ring w-full sm:w-auto sm:min-w-[220px] min-h-[52px] px-6 py-2.5 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-70 text-white text-sm font-semibold transition inline-flex items-center justify-center gap-2"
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
            <AnimatePresence>
              {continuousLastCard && (
                <motion.div
                  key={continuousLastCard.paperId}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.2 }}
                  data-testid="continuous-last-saved-hud"
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/55 border border-emerald-200/80 dark:border-emerald-800/70 text-xs sm:text-sm"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-emerald-950 dark:text-emerald-200 flex items-center gap-1.5 flex-wrap">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                      <span>
                        Đã lưu #{continuousLastCard.order} · SBD{' '}
                        <span className="font-mono">{continuousLastCard.sbd}</span>
                        {continuousLastCard.studentName ? ` (${continuousLastCard.studentName})` : ''}
                      </span>
                    </div>
                    <p className="text-xs text-emerald-800 dark:text-emerald-300 mt-0.5 font-mono tabular-nums">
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
                        setContinuousWarningQueue((q) =>
                          q.filter((item) => item.paperId !== continuousLastCard.paperId)
                        );
                        setContinuousLastCard(null);
                        setContinuousCount((c) => Math.max(0, c - 1));
                        lastSavedFingerprintRef.current = '';
                        swapCooldownUntilRef.current = Date.now() + 1500;
                        setSwapDetectedIfChanged(false);
                        countdownOverlayRef.current?.updateTiming({
                          captureCountdownSec: null,
                          captureProgress: 0,
                          swapCooldownSec: 1.5,
                        });
                      }}
                      className="focus-ring min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-300 bg-surface border border-rose-200 dark:border-rose-800/70 hover:bg-rose-500/10 rounded-lg transition whitespace-nowrap"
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
                      className="focus-ring min-h-[38px] px-3 py-1.5 text-xs font-semibold text-white bg-brand hover:bg-brand-hover rounded-lg transition whitespace-nowrap"
                    >
                      Bảng điểm
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {continuousWarningQueue.length > 0 && (
              <div
                role="status"
                data-testid="continuous-warning-queue-banner"
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/55 border border-amber-200 dark:border-amber-800/70 text-xs sm:text-sm text-amber-950 dark:text-amber-200"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <span className="font-semibold">
                      Hàng đợi rà soát cuối phiên ({continuousWarningQueue.length} bài có cảnh báo):
                    </span>{' '}
                    <span className="font-mono text-xs text-amber-900 dark:text-amber-300">
                      {continuousWarningQueue
                        .slice(-5)
                        .map((w) => w.sbd || '????')
                        .join(', ')}
                      {continuousWarningQueue.length > 5 ? '…' : ''}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      stopCamera();
                      setContinuousWarningQueue([]);
                      onGoToResults();
                    }}
                    className="focus-ring min-h-[38px] px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg transition whitespace-nowrap"
                  >
                    Xem lại bài có cảnh báo
                  </button>
                  <button
                    type="button"
                    onClick={() => setContinuousWarningQueue([])}
                    className="focus-ring min-h-[38px] px-2.5 py-1.5 text-xs font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-500/15 rounded-lg transition"
                  >
                    Bỏ qua
                  </button>
                </div>
              </div>
            )}

            {cameraError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/55 border border-amber-200/80 dark:border-amber-800/70 text-xs sm:text-sm text-amber-900 dark:text-amber-200"
              >
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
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
                    className="focus-ring flex-1 min-h-[52px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-brand hover:bg-brand-hover active:scale-[0.98] rounded-xl transition"
                  >
                    <Camera className="w-5 h-5" aria-hidden="true" />
                    <span>Chụp & chấm ngay</span>
                  </button>
                  {torchSupported && (
                    <button
                      type="button"
                      data-testid="camera-torch-btn"
                      onClick={() => void toggleTorch()}
                      aria-label={torchOn ? 'Tắt đèn flash' : 'Bật đèn flash'}
                      aria-pressed={torchOn}
                      className={`focus-ring min-h-[52px] min-w-[52px] sm:px-3.5 inline-flex items-center justify-center gap-1.5 rounded-xl border text-xs font-semibold transition ${
                        torchOn
                          ? 'bg-amber-500 border-amber-500 text-white'
                          : 'bg-surface border-border-subtle text-ink-secondary hover:border-brand'
                      }`}
                    >
                      <Flashlight className="w-5 h-5" aria-hidden="true" />
                      <span className="hidden sm:inline">{torchOn ? 'Tắt Flash' : 'Đèn Flash'}</span>
                    </button>
                  )}
                  {availableCameras.length > 1 && (
                    <button
                      type="button"
                      onClick={handleSwitchCamera}
                      aria-label="Đổi ống kính camera"
                      title="Đổi ống kính camera"
                      className="focus-ring min-h-[52px] min-w-[52px] flex items-center justify-center rounded-xl border border-border-subtle bg-surface text-ink-secondary hover:border-brand transition"
                    >
                      <SwitchCamera className="w-5 h-5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void startCamera(activeDeviceId || undefined)}
                    aria-label="Tải lại camera"
                    title="Tải lại camera"
                    className="focus-ring min-h-[52px] min-w-[52px] flex items-center justify-center rounded-xl border border-border-subtle bg-surface text-ink-secondary hover:border-brand transition"
                  >
                    <RefreshCw className={`w-4 h-4 ${cameraStarting ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="focus-ring min-h-[52px] px-4 py-2 text-sm font-medium text-ink-secondary bg-subtle hover:bg-border-subtle/70 rounded-xl transition"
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
                  className="focus-ring flex-1 min-h-[52px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-brand-text bg-brand-soft hover:opacity-90 border border-brand/25 rounded-xl transition whitespace-nowrap"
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
                } focus-ring min-h-[52px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-ink-secondary bg-subtle hover:bg-border-subtle/70 rounded-xl transition whitespace-nowrap`}
              >
                <ImageUp className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Chọn ảnh từ thư viện</span>
              </button>
            </div>

            {/* Compact Template + Scan Mode Utility Row + Collapsible Settings Popover */}
            <div className="pt-3.5 border-t border-border-subtle space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <LayoutGrid className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                  <label htmlFor="scanner-template-select" className="sr-only">
                    Chọn mẫu phiếu
                  </label>
                  <select
                    id="scanner-template-select"
                    data-testid="scanner-template-select"
                    value={selectedTemplateId}
                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                    className="focus-ring flex-1 min-w-[155px] max-w-[280px] min-h-[40px] px-2.5 py-1.5 text-base sm:text-xs font-medium text-ink bg-subtle border border-border-subtle rounded-xl focus:border-brand focus:bg-surface"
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
                    className="focus-ring min-h-[40px] px-2.5 text-xs font-semibold text-brand-text hover:bg-brand-soft rounded-lg transition whitespace-nowrap"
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
                          lockStartAtRef.current = null;
                          lockAnchorQuadRef.current = null;
                          prevLockedQuadRef.current = null;
                          setContinuousStageIfChanged('ready');
                          setSwapDetectedIfChanged(false);
                          countdownOverlayRef.current?.updateTiming({
                            captureCountdownSec: null,
                            captureProgress: 0,
                            swapCooldownSec: 0,
                          });
                          return next;
                        });
                      }}
                      className={`focus-ring min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl border transition whitespace-nowrap ${
                        continuousMode
                          ? 'border-brand bg-brand text-white'
                          : 'border-border-subtle bg-surface text-ink-secondary hover:border-border-strong'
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
                    className="focus-ring min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink bg-subtle hover:bg-border-subtle/70 rounded-xl transition whitespace-nowrap"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Tùy chỉnh</span>
                    {showScanOptions ? (
                      <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {/* Compact Popover Panel for Delay & Behavior Switches */}
              {showScanOptions && (
                <div className="p-3 rounded-xl bg-subtle/80 border border-border-subtle space-y-3 text-xs">
                  {(autoCapture || (continuousMode && scanMode === 'grade')) && (
                    <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
                      <div
                        data-testid="auto-capture-delay-group"
                        className="flex items-center justify-between sm:justify-start gap-2"
                      >
                        <span className="inline-flex items-center gap-1.5 text-ink-secondary font-medium whitespace-nowrap">
                          <Clock className="w-3.5 h-3.5 text-brand-text shrink-0" aria-hidden="true" />
                          <span>Độ trễ tự chụp:</span>
                        </span>
                        <div className="inline-flex items-center p-0.5 bg-surface border border-border-subtle rounded-lg">
                          {AUTO_CAPTURE_DELAY_OPTIONS.map((opt) => (
                            <button
                              key={opt.ms}
                              type="button"
                              onClick={() => handleSelectAutoCaptureDelay(opt.ms)}
                              aria-pressed={autoCaptureDelayMs === opt.ms}
                              className={`focus-ring min-h-[30px] px-2.5 py-1 rounded-md text-xs font-mono tabular-nums font-semibold transition ${
                                autoCaptureDelayMs === opt.ms
                                  ? 'bg-brand text-white shadow-xs'
                                  : 'text-ink-secondary hover:text-ink'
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
                          className="flex items-center justify-between sm:justify-start gap-2 sm:pl-2.5 sm:border-l sm:border-border-subtle"
                        >
                          <span className="inline-flex items-center gap-1.5 text-ink-secondary font-medium whitespace-nowrap">
                            <Timer className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                            <span>Chờ đổi tờ mới:</span>
                          </span>
                          <div className="inline-flex items-center p-0.5 bg-surface border border-border-subtle rounded-lg">
                            {CONTINUOUS_SWAP_DELAY_OPTIONS.map((opt) => (
                              <button
                                key={opt.ms}
                                type="button"
                                onClick={() => handleSelectContinuousSwapDelay(opt.ms)}
                                aria-pressed={continuousSwapDelayMs === opt.ms}
                                className={`focus-ring min-h-[30px] px-2.5 py-1 rounded-md text-xs font-mono tabular-nums font-semibold transition ${
                                  continuousSwapDelayMs === opt.ms
                                    ? 'bg-amber-600 text-white shadow-xs'
                                    : 'text-ink-secondary hover:text-ink'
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

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoCapture}
                      onClick={() => setAutoCapture((v) => !v)}
                      className={`focus-ring min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border transition whitespace-nowrap ${
                        autoCapture
                          ? 'border-brand/35 bg-brand-soft text-brand-text'
                          : 'border-border-subtle bg-surface text-ink-secondary'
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
                        className={`focus-ring min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border transition whitespace-nowrap ${
                          pauseOnWarning
                            ? 'border-amber-400/50 bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200'
                            : 'border-border-subtle bg-surface text-ink-secondary'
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
                      className={`focus-ring min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border transition whitespace-nowrap ${
                        soundEnabled
                          ? 'border-brand/35 bg-brand-soft text-brand-text'
                          : 'border-border-subtle bg-surface text-ink-secondary'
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
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Live Progress & Recent Graded Papers + Quiet Collapsible Sample Sheets */}
          <div className="lg:col-span-4 space-y-4">
            <section className="bg-surface border border-border-subtle rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-ink">Tiến độ chấm bài</h2>
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    onGoToResults();
                  }}
                  className="focus-ring inline-flex items-center gap-1 text-xs font-semibold text-brand-text hover:underline rounded px-1 whitespace-nowrap"
                >
                  <span>Bảng điểm</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>

              {rosterProgress.totalStudents > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-mono tabular-nums font-semibold text-ink">
                      {rosterProgress.gradedFromRosterCount}/{rosterProgress.totalStudents} học sinh
                    </span>
                    <span className="text-ink-muted font-mono tabular-nums">
                      Còn {rosterProgress.missingStudents.length} chưa chấm
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-subtle overflow-hidden">
                    <div
                      className="h-full bg-brand rounded-full transition-all"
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
                <p className="text-xs text-ink-muted font-mono tabular-nums">
                  {exam.papers.length} bài đã chấm · {exam.answerKeys.length} mã đề
                </p>
              )}

              {recentPapers.length > 0 ? (
                <div className="pt-2 border-t border-border-subtle">
                  <div className="text-xs font-medium text-ink-muted mb-2">Vừa chấm gần nhất</div>
                  <div className="divide-y divide-border-subtle">
                    {recentPapers.map((p) => (
                      <div
                        key={p.id}
                        className="py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-ink truncate">
                            <span className="font-mono tabular-nums">{p.sbd}</span>
                            {p.studentName ? ` · ${p.studentName}` : ''}
                          </div>
                          <div className="text-[11px] text-ink-muted font-mono tabular-nums mt-0.5">
                            Đề {p.examCode}
                          </div>
                        </div>
                        <span className="font-mono tabular-nums text-sm font-bold text-brand-text shrink-0">
                          {p.breakdown.totalScore.toFixed(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="pt-2 border-t border-border-subtle text-xs text-ink-muted leading-relaxed">
                  Chưa có bài nào được lưu. Bạn có thể chụp trực tiếp, chọn ảnh từ thư viện hoặc chuyển sang chế độ Chấm hàng loạt.
                </p>
              )}
            </section>

            {/* Quiet Collapsible Sample Sheets Disclosure */}
            <section className="bg-surface border border-border-subtle rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowSampleTests((v) => !v)}
                aria-expanded={showSampleTests}
                className="focus-ring w-full min-h-[48px] px-5 py-3 flex items-center justify-between gap-2 text-left text-xs font-semibold text-ink-secondary hover:text-ink hover:bg-subtle/70 transition"
              >
                <span>Dùng thử với phiếu mẫu</span>
                {showSampleTests ? (
                  <ChevronUp className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                )}
              </button>

              {showSampleTests && (
                <div className="border-t border-border-subtle divide-y divide-border-subtle">
                  <button
                    type="button"
                    onClick={() => handleRunSampleSheet('standard')}
                    className="focus-ring w-full text-left px-5 py-3 hover:bg-subtle/60 transition"
                  >
                    <div className="text-xs font-semibold text-ink">
                      Phiếu mẫu chuẩn · SBD 24010589
                    </div>
                    <div className="text-[11px] text-ink-muted mt-0.5">
                      Đề {exam.answerKeys[0]?.code ?? '0101'} · Tô đầy đủ Phần I, II, III
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRunSampleSheet('offFrame')}
                    className="focus-ring w-full text-left px-5 py-3 hover:bg-subtle/60 transition"
                  >
                    <div className="text-xs font-semibold text-ink">
                      Phiếu lệch khung · nghiêng 10.5° · đổ bóng
                    </div>
                    <div className="text-[11px] text-ink-muted mt-0.5">
                      SBD 24010614 · Có câu sai & bỏ trống
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRunSampleSheet('upsideDown')}
                    className="focus-ring w-full text-left px-5 py-3 hover:bg-subtle/60 transition"
                  >
                    <div className="text-xs font-semibold text-ink">
                      Phiếu đặt ngược đầu 180°
                    </div>
                    <div className="text-[11px] text-ink-muted mt-0.5">
                      SBD 24010722 · Đề {exam.answerKeys[1]?.code ?? exam.answerKeys[0]?.code ?? '0101'}
                    </div>
                  </button>

                  {templates.length > 1 && (
                    <button
                      type="button"
                      data-testid="sample-custom-50-btn"
                      onClick={handleRunCustom50Sample}
                      className="focus-ring w-full text-left px-5 py-3 hover:bg-subtle/60 transition"
                    >
                      <div className="text-xs font-semibold text-brand-text">
                        Phiếu 50 câu A–D (Tự nhận diện mẫu)
                      </div>
                      <div className="text-[11px] text-ink-muted mt-0.5">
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
          <div className="lg:col-span-6 bg-surface border border-border-subtle rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-ink">
                  {alignMode ? 'Căn chỉnh 4 mốc vuông góc' : 'Phiếu đã phân tích OMR'}
                </div>
                {cornerInfo && (
                  <p
                    data-testid="alignment-quality-summary"
                    className="text-xs text-ink-muted mt-0.5"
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
                  className="focus-ring inline-flex items-center justify-center min-h-[40px] min-w-[40px] text-ink-secondary bg-subtle hover:bg-border-subtle/70 rounded-lg transition"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setAlignMode((v) => !v)}
                  className="focus-ring inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-medium text-ink-secondary bg-subtle hover:bg-border-subtle/70 rounded-lg transition whitespace-nowrap"
                >
                  <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{alignMode ? 'Xem kết quả' : 'Chỉnh 4 góc'}</span>
                </button>
                <button
                  type="button"
                  onClick={resetScanner}
                  className="focus-ring inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-medium text-ink-secondary bg-subtle hover:bg-border-subtle/70 rounded-lg transition whitespace-nowrap"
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
                    activeTemplateUsed && activeTemplateUsed.id !== BUILT_IN_CV1239_TEMPLATE_ID
                      ? 0.022
                      : undefined
                  }
                  onChange={(nextQuad) => setQuad(nextQuad)}
                  onAutoReset={() => {
                    const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true })!;
                    const imgData = ctx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
                    void detectCornersAsync({
                      rgba: imgData.data,
                      width: sourceCanvas.width,
                      height: sourceCanvas.height,
                      options: detectOptions,
                      transferRgba: true,
                    }).then((res) => {
                      setQuad(res.quad);
                      setCornerInfo(res);
                    });
                  }}
                />
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  onClick={() => {
                    void runWarpAndScan(
                      sourceCanvas,
                      quad,
                      sensitivity,
                      cornerInfo?.verifiedInnerMarkers ?? 0
                    );
                    setAlignMode(false);
                  }}
                  className="w-full"
                >
                  Quét lại theo 4 góc mới
                </Button>
              </div>
            ) : (
              <>
                <div className="rounded-xl overflow-hidden border border-border-subtle bg-subtle">
                  <canvas
                    ref={overlayCanvasRef}
                    data-testid="graded-overlay-canvas"
                    className="w-full h-auto block"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-secondary">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    Xanh lá: Đúng
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                    Đỏ: Sai
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                    Nét đứt vàng: Đáp án chuẩn
                  </span>
                </div>
              </>
            )}

            {/* Sensitivity calibration slider + Auto-threshold Calibration */}
            {sourceCanvas && quad && (
              <div className="pt-3 border-t border-border-subtle space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <label htmlFor="omr-sensitivity" className="font-medium text-ink-secondary">
                      Ngưỡng nhận diện nét bút chì
                    </label>
                    <button
                      type="button"
                      data-testid="auto-calibrate-toggle"
                      aria-pressed={autoCalibrate}
                      onClick={() => {
                        const nextAuto = !autoCalibrate;
                        setAutoCalibrate(nextAuto);
                        try {
                          window.localStorage.setItem(AUTO_CALIBRATE_STORAGE_KEY, String(nextAuto));
                        } catch {
                          // Ignore storage write errors
                        }
                        void runWarpAndScan(
                          sourceCanvas,
                          quad,
                          sensitivity,
                          cornerInfo?.verifiedInnerMarkers ?? 0,
                          undefined,
                          nextAuto
                        );
                      }}
                      className={`focus-ring min-h-[28px] px-2.5 py-0.5 rounded-full text-[11px] font-semibold border transition inline-flex items-center gap-1 ${
                        autoCalibrate
                          ? 'bg-brand-soft border-brand/40 text-brand-text'
                          : 'bg-subtle border-border-subtle text-ink-muted hover:text-ink'
                      }`}
                    >
                      <Sparkles className="w-3 h-3" aria-hidden="true" />
                      <span>Tự cân chỉnh {autoCalibrate ? 'Bật' : 'Tắt'}</span>
                    </button>
                  </div>
                  <span className="font-mono tabular-nums text-ink font-semibold">
                    {Math.round(
                      (autoCalibrate && detected?.calibratedSensitivity != null
                        ? detected.calibratedSensitivity
                        : sensitivity) * 100
                    )}
                    %
                  </span>
                </div>
                {autoCalibrate && detected?.autoCalibrated && (
                  <p
                    data-testid="auto-calibrate-badge"
                    className="text-[11px] text-brand-text bg-brand-soft/70 border border-brand/20 rounded-lg px-2.5 py-1.5"
                  >
                    <strong>Auto {Math.round((detected.calibratedSensitivity ?? sensitivity) * 100)}%</strong>
                    {detected.calibrationReason ? ` · ${detected.calibrationReason}` : ''}
                  </p>
                )}
                <input
                  id="omr-sensitivity"
                  type="range"
                  min={0.12}
                  max={0.36}
                  step={0.02}
                  value={
                    autoCalibrate && detected?.calibratedSensitivity != null
                      ? Math.max(0.12, Math.min(0.36, detected.calibratedSensitivity))
                      : sensitivity
                  }
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setSensitivity(next);
                    if (autoCalibrate) {
                      setAutoCalibrate(false);
                      try {
                        window.localStorage.setItem(AUTO_CALIBRATE_STORAGE_KEY, 'false');
                      } catch {
                        // Ignore storage write errors
                      }
                    }
                    void runWarpAndScan(
                      sourceCanvas,
                      quad,
                      next,
                      cornerInfo?.verifiedInnerMarkers ?? 0,
                      undefined,
                      false
                    );
                  }}
                  className="w-full accent-brand"
                />
                <div className="flex justify-between text-[11px] text-ink-muted">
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
                className="bg-surface border border-border-subtle rounded-2xl p-5 space-y-4"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium text-ink-muted">Tổng điểm bài thi</p>
                    <div className="mt-1 flex items-baseline gap-1.5">
                      <span
                        data-testid="detected-total-score"
                        className="text-4xl font-bold font-mono tabular-nums text-ink"
                      >
                        {breakdown.totalScore.toFixed(2)}
                      </span>
                      <span className="text-base font-mono tabular-nums text-ink-muted">
                        / {breakdown.totalMax.toFixed(2)}
                      </span>
                    </div>
                  </div>
                  <div className="text-right text-xs text-ink-secondary font-mono tabular-nums space-y-1">
                    <div>
                      Phần I: <strong className="text-ink">{breakdown.part1Score.toFixed(2)}</strong>/{breakdown.part1Max.toFixed(2)}
                    </div>
                    {exam.config.part2Count > 0 && (
                      <div>
                        Phần II: <strong className="text-ink">{breakdown.part2Score.toFixed(2)}</strong>/{breakdown.part2Max.toFixed(2)}
                      </div>
                    )}
                    {exam.config.part3Count > 0 && (
                      <div>
                        Phần III: <strong className="text-ink">{breakdown.part3Score.toFixed(2)}</strong>/{breakdown.part3Max.toFixed(2)}
                      </div>
                    )}
                  </div>
                </div>

                {!matchedKey && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/55 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-200"
                  >
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      Mã đề <strong className="font-mono">{examCodeInput || '----'}</strong> chưa có trong danh sách đáp án. Chọn mã đề đúng bên dưới.
                    </span>
                  </div>
                )}

                {existingDuplicatePaper && !savedNotice && (
                  <div
                    role="alert"
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/55 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-200"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        SBD <strong className="font-mono">{existingDuplicatePaper.sbd}</strong> đã được chấm trước đó (
                        <strong className="font-mono">{existingDuplicatePaper.breakdown.totalScore.toFixed(2)}đ</strong>).
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSave({ replaceId: existingDuplicatePaper.id })}
                      className="focus-ring min-h-[36px] px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold whitespace-nowrap self-start sm:self-auto"
                    >
                      Ghi đè bài cũ
                    </button>
                  </div>
                )}

                {detected.warnings.length > 0 && (
                  <div className="text-xs text-amber-800 dark:text-amber-200 bg-amber-50/70 dark:bg-amber-950/45 border border-amber-200/80 dark:border-amber-800/60 rounded-xl p-3 space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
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
            <section className="bg-surface border border-border-subtle rounded-2xl p-5 space-y-3.5">
              <h2 className="text-sm font-semibold text-ink">
                Thông tin nhận diện từ phiếu
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {scanMode === 'grade' && (
                  <div>
                    <label htmlFor="scan-sbd-input" className="block text-xs font-medium text-ink-secondary">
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
                      className="focus-ring mt-1 w-full min-h-[44px] px-3 py-2 text-base font-mono tabular-nums font-semibold bg-subtle text-ink border border-border-strong rounded-xl focus:bg-surface focus:border-brand"
                    />
                  </div>
                )}

                <div>
                  <label htmlFor="scan-code-input" className="block text-xs font-medium text-ink-secondary">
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
                      className="focus-ring w-24 min-h-[44px] px-3 py-2 text-base font-mono tabular-nums font-semibold bg-subtle text-ink border border-border-strong rounded-xl focus:bg-surface focus:border-brand"
                    />
                    {scanMode === 'grade' && exam.answerKeys.length > 0 && (
                      <select
                        aria-label="Chọn mã đề có sẵn"
                        value={matchedKey ? matchedKey.code : ''}
                        onChange={(e) => {
                          if (e.target.value) setExamCodeInput(e.target.value);
                        }}
                        className="focus-ring flex-1 min-h-[44px] px-3 py-2 text-base sm:text-sm bg-subtle text-ink border border-border-strong rounded-xl"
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
                      <label htmlFor="scan-student-name" className="block text-xs font-medium text-ink-secondary">
                        Họ tên thí sinh {studentNameSource === 'roster' ? '(Danh sách lớp)' : studentNameSource === 'ai' ? '(AI đọc tay)' : '(tùy chọn)'}
                      </label>
                      {warpedBuffer && (
                        <button
                          type="button"
                          disabled={singleOcrLoading}
                          onClick={handleSingleAiOcrName}
                          className="focus-ring inline-flex items-center gap-1 text-xs font-semibold text-brand-text hover:underline rounded px-1 disabled:opacity-50"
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
                      className="focus-ring mt-1 w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-subtle text-ink border border-border-strong rounded-xl focus:bg-surface focus:border-brand"
                    />
                    {singleOcrNotice && (
                      <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{singleOcrNotice}</p>
                    )}
                  </div>
                  {exam.config.includePart4Essay && (
                    <div>
                      <label htmlFor="scan-part4-score" className="block text-xs font-medium text-ink-secondary">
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
                        className="focus-ring mt-1 w-full min-h-[44px] px-3 py-2 text-base font-mono tabular-nums bg-subtle text-ink border border-border-strong rounded-xl focus:bg-surface focus:border-brand"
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
                className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/55 border border-emerald-200 dark:border-emerald-800/70 text-xs sm:text-sm text-emerald-900 dark:text-emerald-200"
              >
                <span className="font-medium">{savedNotice}</span>
                {scanMode === 'grade' && (
                  <button
                    type="button"
                    onClick={onGoToResults}
                    className="focus-ring font-semibold text-brand-text underline rounded px-1 whitespace-nowrap shrink-0"
                  >
                    Xem bảng điểm
                  </button>
                )}
              </div>
            )}

            <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+4.25rem)] lg:static z-20 bg-surface/95 lg:bg-transparent backdrop-blur-md lg:backdrop-blur-none border border-border-subtle lg:border-0 rounded-2xl lg:rounded-none p-2.5 lg:p-0 shadow-lg lg:shadow-none flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={() => handleSave()}
                className="focus-ring flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-brand hover:bg-brand-hover active:scale-[0.99] rounded-xl transition"
              >
                <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{scanMode === 'grade' ? 'Lưu bài chấm' : 'Lưu làm bộ đáp án gốc'}</span>
              </button>
              {scanMode === 'grade' && (
                <button
                  type="button"
                  onClick={() => handleSave({ scanNext: true })}
                  className="focus-ring min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-brand-text bg-surface border border-brand/35 hover:bg-brand-soft rounded-xl transition whitespace-nowrap"
                >
                  <CornerUpLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Lưu & quét tiếp</span>
                </button>
              )}
            </div>

            {/* Interactive Manual Override Review by Part */}
            <section className="bg-surface border border-border-subtle rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-ink">
                  Chi tiết từng câu (chạm để sửa nhanh)
                </h2>
                <div className="inline-flex p-1 bg-subtle rounded-lg text-xs border border-border-subtle">
                  {exam.config.part1Count > 0 && (
                    <button
                      type="button"
                      onClick={() => setReviewSection('p1')}
                      className={`focus-ring px-3 py-1.5 rounded-md font-medium transition whitespace-nowrap ${
                        reviewSection === 'p1' ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary'
                      }`}
                    >
                      Phần I ({exam.config.part1Count})
                    </button>
                  )}
                  {exam.config.part2Count > 0 && (
                    <button
                      type="button"
                      onClick={() => setReviewSection('p2')}
                      className={`focus-ring px-3 py-1.5 rounded-md font-medium transition whitespace-nowrap ${
                        reviewSection === 'p2' ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary'
                      }`}
                    >
                      Phần II ({exam.config.part2Count})
                    </button>
                  )}
                  {exam.config.part3Count > 0 && (
                    <button
                      type="button"
                      onClick={() => setReviewSection('p3')}
                      className={`focus-ring px-3 py-1.5 rounded-md font-medium transition whitespace-nowrap ${
                        reviewSection === 'p3' ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary'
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
                        className="flex items-center justify-between gap-2 py-1.5 border-b border-border-subtle"
                      >
                        <div className="flex items-center gap-1.5 min-w-[54px]">
                          <span className="text-xs font-mono tabular-nums font-semibold text-ink-secondary">
                            {String(q).padStart(2, '0')}
                          </span>
                          {scanMode === 'grade' && cor && (
                            isCorrect ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-label="Đúng" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" aria-label="Sai" />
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
                                className={`focus-ring min-h-[44px] min-w-[44px] rounded-full text-xs font-semibold transition flex items-center justify-center ${
                                  active
                                    ? scanMode === 'grade' && cor
                                      ? isCorrect
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-rose-600 text-white'
                                      : 'bg-brand text-white'
                                    : isRightKey
                                      ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-400 dark:border-amber-600'
                                      : 'bg-subtle text-ink-secondary hover:bg-border-subtle/70'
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
                      <div key={q} className="rounded-xl border border-border-subtle bg-subtle/40 p-3 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-ink">Câu {q}</span>
                          {scanMode === 'grade' && item && (
                            <span className="font-mono tabular-nums text-ink-secondary">
                              {item.correctSubCount}/4 ý · +{item.points.toFixed(2)}đ
                            </span>
                          )}
                        </div>
                        {P2_SUBS.map((sk) => {
                          const val = row[sk];
                          const cor = matchedKey?.part2[q]?.[sk] ?? null;
                          return (
                            <div key={sk} className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-mono font-semibold text-ink-secondary w-5">{sk})</span>
                              <div className="grid grid-cols-2 gap-1 flex-1">
                                {(['D', 'S'] as const).map((opt) => {
                                  const active = val === opt;
                                  const ok = cor === opt;
                                  return (
                                    <button
                                      key={opt}
                                      type="button"
                                      onClick={() => overridePart2(q, sk, opt)}
                                      className={`focus-ring min-h-[44px] rounded-lg font-semibold transition ${
                                        active
                                          ? scanMode === 'grade' && cor
                                            ? ok
                                              ? 'bg-emerald-600 text-white'
                                              : 'bg-rose-600 text-white'
                                            : 'bg-brand text-white'
                                          : scanMode === 'grade' && ok
                                            ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-400 dark:border-amber-600'
                                            : 'bg-surface border border-border-subtle text-ink-secondary'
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
                      <div key={q} className="rounded-xl border border-border-subtle bg-subtle/40 p-3 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor={`override-p3-${q}`} className="font-semibold text-ink">
                            Câu {q}
                          </label>
                          {scanMode === 'grade' && item && (
                            <span
                              className={`font-mono font-semibold ${
                                item.isCorrect
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : 'text-rose-600 dark:text-rose-400'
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
                          className="focus-ring w-full min-h-[40px] px-3 py-1.5 text-base sm:text-sm font-mono tabular-nums bg-surface text-ink border border-border-strong rounded-lg focus:border-brand"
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

      <ConfirmDialog
        open={pendingSubMode !== null}
        title="Rời khỏi Chấm hàng loạt?"
        description="Lô hiện tại đang có phiếu chưa lưu vào Bảng điểm. Nếu chuyển chế độ ngay, danh sách đang chờ sẽ bị xóa."
        confirmLabel="Chuyển chế độ"
        tone="warning"
        onCancel={() => setPendingSubMode(null)}
        onConfirm={() => {
          const target = pendingSubMode;
          setPendingSubMode(null);
          handleBatchDirtyChange(false);
          if (target) onChangeScanMode(target);
        }}
      />
    </div>
  );
};
