/**
 * iOS Safari / iPhone PWA-resilient camera stream acquisition utilities.
 *
 * Addresses the primary causes of black camera screens on iPhone after permission is granted:
 *  1. Portrait 5MP constraints (width < height, e.g. 1920x2560) stalling iOS AVCaptureSession.
 *  2. Opening a new stream before the previous MediaStreamTrack has fully closed on iOS.
 *  3. Silent stalled streams where getUserMedia resolves but videoWidth stays 0 or track stays muted.
 *  4. iOS Safari / Low Power Mode requiring playsInline + webkit-playsinline + muted properties
 *     and explicit play() retries on loadedmetadata/canplay.
 */

export interface CameraDeviceOption {
  deviceId: string;
  label: string;
  isBack: boolean;
}

export interface CameraAttemptResult {
  stream: MediaStream;
  needsUserTapToPlay: boolean;
  constraintLabel: string;
  usedDeviceId?: string;
}

const BACK_CAMERA_REGEX = /back|rear|environment|sau|tr sau|camera sau/i;
const FRONT_CAMERA_REGEX = /front|user|trước|selfie|facetime/i;
const AVOID_SECONDARY_LENS_REGEX = /ultra\s*wide|telephoto|lidar|depth|macro|desk\s*view/i;

export function buildIosSafeConstraintLadder(
  preferredDeviceId?: string
): Array<{ label: string; constraints: MediaStreamConstraints }> {
  const ladder: Array<{ label: string; constraints: MediaStreamConstraints }> = [];

  if (preferredDeviceId) {
    ladder.push({
      label: 'device-1080p',
      constraints: {
        video: {
          deviceId: { exact: preferredDeviceId },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      },
    });
    ladder.push({
      label: 'device-basic',
      constraints: {
        video: {
          deviceId: { exact: preferredDeviceId },
        },
        audio: false,
      },
    });
  }

  // Landscape-native HD dims: iOS Safari automatically rotates the frame buffer to portrait
  // when held upright, avoiding the iOS 16-18 portrait-constraint black-screen bug.
  ladder.push({
    label: 'env-1080p',
    constraints: {
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    },
  });

  ladder.push({
    label: 'env-720p',
    constraints: {
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    },
  });

  ladder.push({
    label: 'env-bare',
    constraints: {
      video: {
        facingMode: 'environment',
      },
      audio: false,
    },
  });

  ladder.push({
    label: 'any-video',
    constraints: {
      video: true,
      audio: false,
    },
  });

  return ladder;
}

export function sortCameraDevicesForIos(devices: MediaDeviceInfo[]): CameraDeviceOption[] {
  const videoInputs = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
  const mapped: CameraDeviceOption[] = videoInputs.map((d, idx) => {
    const rawLabel = (d.label || '').trim();
    const isFront = FRONT_CAMERA_REGEX.test(rawLabel);
    const isBack = BACK_CAMERA_REGEX.test(rawLabel) || (!isFront && videoInputs.length > 1 && idx > 0);
    return {
      deviceId: d.deviceId,
      label: rawLabel || (isBack ? `Camera sau ${idx + 1}` : `Camera ${idx + 1}`),
      isBack,
    };
  });

  const scoreDevice = (opt: CameraDeviceOption): number => {
    let score = 0;
    if (opt.isBack) score += 100;
    if (/back\s*(dual|triple)?\s*wide|back\s*camera/i.test(opt.label)) score += 30;
    if (AVOID_SECONDARY_LENS_REGEX.test(opt.label)) score -= 25;
    if (FRONT_CAMERA_REGEX.test(opt.label)) score -= 50;
    return score;
  };

  return [...mapped].sort((a, b) => scoreDevice(b) - scoreDevice(a));
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped tracks
    }
  }
}

/**
 * Checks whether the active video track exposes hardware Torch (flashlight) capability.
 */
export function getCameraTorchSupport(stream: MediaStream | null | undefined): boolean {
  const track = stream?.getVideoTracks?.()[0];
  if (!track || typeof track.getCapabilities !== 'function') return false;
  try {
    const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
    return Boolean(caps?.torch);
  } catch {
    return false;
  }
}

/**
 * Enables or disables the hardware camera flashlight (Torch API).
 * Returns true if the constraint applied cleanly, false if unsupported or rejected.
 */
export async function setCameraTorchEnabled(
  stream: MediaStream | null | undefined,
  enabled: boolean
): Promise<boolean> {
  const track = stream?.getVideoTracks?.()[0];
  if (!track || typeof track.applyConstraints !== 'function') return false;
  try {
    const torchConstraint = { torch: enabled } as MediaTrackConstraintSet;
    await track.applyConstraints({ advanced: [torchConstraint] });
    return true;
  } catch {
    return false;
  }
}

export function prepareIosVideoElement(video: HTMLVideoElement): void {
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.controls = false;
  video.setAttribute('playsinline', 'true');
  video.setAttribute('webkit-playsinline', 'true');
  video.setAttribute('muted', '');
  video.setAttribute('autoplay', '');
}

/**
 * Attaches a MediaStream to an HTMLVideoElement and waits until actual video dimensions
 * (`videoWidth > 0 && videoHeight > 0`) are decoded or detects autoplay lock / stalled stream.
 */
export async function attachStreamAndWaitForVideo(
  video: HTMLVideoElement,
  stream: MediaStream,
  timeoutMs = 2600
): Promise<{ ok: boolean; needsUserTapToPlay: boolean }> {
  prepareIosVideoElement(video);

  // Detach cleanly before assigning new stream (important for iOS WebKit reuse)
  if (video.srcObject && video.srcObject !== stream) {
    try {
      video.pause();
    } catch {
      // ignore
    }
    video.srcObject = null;
  }

  video.srcObject = stream;

  let needsUserTapToPlay = false;

  const tryPlay = async () => {
    try {
      const p = video.play();
      if (p && typeof p.then === 'function') {
        await p;
      }
      needsUserTapToPlay = false;
    } catch (err: unknown) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError') {
        needsUserTapToPlay = true;
      }
    }
  };

  await tryPlay();

  const hasLiveDimensions = () =>
    video.videoWidth > 0 &&
    video.videoHeight > 0 &&
    video.readyState >= 2 &&
    stream.getVideoTracks().some((t) => t.readyState === 'live');

  if (hasLiveDimensions() && (!video.paused || needsUserTapToPlay)) {
    return { ok: true, needsUserTapToPlay };
  }

  return new Promise((resolve) => {
    let settled = false;

    const primaryTrack = stream.getVideoTracks()[0];

    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onEvent);
      video.removeEventListener('loadeddata', onEvent);
      video.removeEventListener('canplay', onEvent);
      video.removeEventListener('playing', onEvent);
      primaryTrack?.removeEventListener?.('unmute', onEvent);
      window.clearInterval(pollId);
      window.clearTimeout(timerId);
    };

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ok, needsUserTapToPlay: needsUserTapToPlay || (ok && video.paused) });
    };

    const checkNow = () => {
      if (video.srcObject !== stream) {
        finish(false);
        return;
      }
      if (hasLiveDimensions()) {
        if (video.paused && !needsUserTapToPlay) {
          void tryPlay().then(() => {
            if (!settled && hasLiveDimensions()) {
              finish(true);
            }
          });
        } else {
          finish(true);
        }
      }
    };

    const onEvent = () => {
      void tryPlay().then(() => checkNow());
    };

    video.addEventListener('loadedmetadata', onEvent);
    video.addEventListener('loadeddata', onEvent);
    video.addEventListener('canplay', onEvent);
    video.addEventListener('playing', onEvent);
    primaryTrack?.addEventListener?.('unmute', onEvent);

    const pollId = window.setInterval(checkNow, 180);
    const timerId = window.setTimeout(() => {
      // Accept if dimensions arrived even if Low Power Mode kept video paused
      const dimsReady = video.videoWidth > 0 && video.videoHeight > 0;
      finish(dimsReady);
    }, timeoutMs);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * Acquires a verified, frame-producing camera MediaStream using a progressive iOS-safe
 * constraint ladder. Automatically recovers from iPhone portrait-constraint stalls or
 * virtual-camera black frames by falling back to simpler constraints or an explicit back lens.
 */
export async function acquireVerifiedCameraStream(
  video: HTMLVideoElement,
  options: {
    preferredDeviceId?: string;
    isCancelled?: () => boolean;
  } = {}
): Promise<CameraAttemptResult> {
  const mediaDevices = navigator.mediaDevices;
  if (!mediaDevices || !mediaDevices.getUserMedia) {
    throw new Error('UNSUPPORTED');
  }

  const ladder = buildIosSafeConstraintLadder(options.preferredDeviceId);
  let lastError: unknown = null;
  let sawPermissionDenied = false;

  const tryStep = async (
    label: string,
    constraints: MediaStreamConstraints
  ): Promise<CameraAttemptResult | null> => {
    if (options.isCancelled?.()) return null;
    let stream: MediaStream;
    try {
      stream = await mediaDevices.getUserMedia(constraints);
    } catch (err: unknown) {
      lastError = err;
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'SecurityError') {
        sawPermissionDenied = true;
      }
      return null;
    }

    if (options.isCancelled?.()) {
      stopMediaStream(stream);
      return null;
    }

    const attached = await attachStreamAndWaitForVideo(video, stream, 2400);
    if (options.isCancelled?.()) {
      stopMediaStream(stream);
      return null;
    }

    if (attached.ok) {
      const activeTrack = stream.getVideoTracks()[0];
      const usedDeviceId = activeTrack?.getSettings?.().deviceId || options.preferredDeviceId;
      return {
        stream,
        needsUserTapToPlay: attached.needsUserTapToPlay,
        constraintLabel: label,
        usedDeviceId,
      };
    }

    // Stream opened but delivered 0 frames (classic iOS Safari black-screen stall) — release & wait!
    stopMediaStream(stream);
    if (video.srcObject === stream) {
      video.srcObject = null;
    }
    await sleep(160);
    return null;
  };

  for (const step of ladder) {
    const result = await tryStep(step.label, step.constraints);
    if (result) return result;
    if (options.isCancelled?.() || sawPermissionDenied) break;
  }

  // Final iPhone multi-lens recovery: enumerate devices (labels are available once permitted)
  // and explicitly request the primary wide back camera by deviceId.
  if (!options.isCancelled?.() && !sawPermissionDenied && mediaDevices.enumerateDevices) {
    try {
      const devices = await mediaDevices.enumerateDevices();
      const sorted = sortCameraDevicesForIos(devices);
      for (const cam of sorted.slice(0, 3)) {
        if (cam.deviceId === options.preferredDeviceId) continue;
        const result = await tryStep(`enum-${cam.deviceId.slice(0, 6)}`, {
          video: { deviceId: { exact: cam.deviceId } },
          audio: false,
        });
        if (result) return result;
        if (options.isCancelled?.()) break;
      }
    } catch {
      // Ignore enumeration failure
    }
  }

  if (sawPermissionDenied) {
    const permErr = new Error('PERMISSION_DENIED');
    permErr.name = 'NotAllowedError';
    throw permErr;
  }
  if (lastError instanceof Error) {
    throw lastError;
  }
  throw new Error('CAMERA_BLACK_STREAM');
}
