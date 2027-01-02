import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../firebase';
import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type Exam,
  type GradedPaper,
  type SheetTemplate,
} from '../types/exam';
import { sanitizeId } from './cloudMerge';

export { sanitizeId };

function stripUndefinedDeep<T>(input: T): T {
  if (typeof input === 'number') {
    return (Number.isFinite(input) ? input : 0) as unknown as T;
  }
  if (Array.isArray(input)) {
    return input.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return input;
}

function buildExamFirestoreFields(exam: Exam, ownerId: string) {
  const safeRoster: Record<string, string> = {};
  if (exam.roster) {
    const entries = Object.entries(exam.roster).slice(0, 500);
    for (const [k, v] of entries) {
      if (k && typeof v === 'string') {
        safeRoster[k.slice(0, 32)] = v.slice(0, 160);
      }
    }
  }

  return stripUndefinedDeep({
    ownerId: sanitizeId(ownerId),
    name: (exam.name || 'Kỳ thi').trim().slice(0, 200),
    subject: (exam.subject || 'Tổng hợp').trim().slice(0, 120),
    date: /^\d{4}-\d{2}-\d{2}$/.test(exam.date)
      ? exam.date
      : new Date().toISOString().slice(0, 10),
    presetId: (exam.presetId || 'custom').trim().slice(0, 64),
    templateId: sanitizeId(exam.templateId || 'auto'),
    config: {
      part1Count: Math.max(0, Math.min(120, Math.round(Number(exam.config.part1Count) || 0))),
      part1PointsPerQ: Math.max(0, Math.min(10, Number(exam.config.part1PointsPerQ) || 0)),
      part2Count: Math.max(0, Math.min(20, Math.round(Number(exam.config.part2Count) || 0))),
      part2MaxPointsPerQ: Math.max(0, Math.min(10, Number(exam.config.part2MaxPointsPerQ) || 0)),
      part3Count: Math.max(0, Math.min(20, Math.round(Number(exam.config.part3Count) || 0))),
      part3PointsPerQ: Math.max(0, Math.min(10, Number(exam.config.part3PointsPerQ) || 0)),
      includePart4Essay: Boolean(exam.config.includePart4Essay),
      part4MaxPoints: Math.max(0, Math.min(10, Number(exam.config.part4MaxPoints) || 0)),
    },
    answerKeys: exam.answerKeys.slice(0, 50).map((k) => ({
      code: (k.code || '0000').trim().slice(0, 32) || '0000',
      part1: k.part1 ?? {},
      part2: k.part2 ?? {},
      part3: k.part3 ?? {},
    })),
    roster: safeRoster,
  });
}

// Keep cloud thumbnails compact (opt-in only) to protect Firestore free-tier egress & write limits
export const MAX_CLOUD_THUMB_CHARS = 64_000;
const TARGET_CLOUD_THUMB_CHARS = 48_000;
const STORAGE_KEY_CLOUD_META = 'chamthi2025_cloud_meta_v1';

/**
 * Fast deterministic fingerprint for a thumbnail data URL (`<length>:<fnv1a32>`).
 * Used for 2-way delta thumbnail sync so unchanged photos are never re-compressed or re-uploaded.
 */
export function computeThumbSignature(dataUrl: string | undefined): string {
  if (typeof dataUrl !== 'string' || dataUrl.length === 0) return '';
  let hash = 0x811c9dc5;
  const len = dataUrl.length;
  // Sample every char for small strings, or ~512 evenly spaced points + head/tail for large strings
  const step = len > 2048 ? Math.max(1, Math.floor(len / 512)) : 1;
  for (let i = 0; i < len; i += step) {
    hash ^= dataUrl.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const tailStart = Math.max(0, len - 64);
  for (let i = tailStart; i < len; i++) {
    hash ^= dataUrl.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${len}:${(hash >>> 0).toString(36)}`;
}

const CLOUD_THUMB_STEPS: ReadonlyArray<{ maxW: number; quality: number }> = [
  { maxW: 340, quality: 0.56 },
  { maxW: 300, quality: 0.5 },
  { maxW: 260, quality: 0.44 },
  { maxW: 220, quality: 0.38 },
  { maxW: 190, quality: 0.32 },
];

/**
 * Downscales & re-compresses a local JPEG/PNG thumbnail data URL so it fits tightly inside
 * `TARGET_CLOUD_THUMB_CHARS` / `MAX_CLOUD_THUMB_CHARS` for minimal Firestore egress
 * (local IndexedDB keeps the sharper original copy).
 */
export async function compressThumbnailForCloud(
  dataUrl: string | undefined,
  maxChars = MAX_CLOUD_THUMB_CHARS
): Promise<string | undefined> {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return undefined;
  }
  const targetChars = Math.min(TARGET_CLOUD_THUMB_CHARS, maxChars);
  if (dataUrl.length <= targetChars) {
    return dataUrl;
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return dataUrl.length <= maxChars ? dataUrl : undefined;
  }

  return new Promise<string | undefined>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const srcW = Math.max(1, img.naturalWidth || img.width);
      const srcH = Math.max(1, img.naturalHeight || img.height);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl.length <= maxChars ? dataUrl : undefined);
        return;
      }

      let best: string | undefined;
      for (const step of CLOUD_THUMB_STEPS) {
        const scale = Math.min(1, step.maxW / srcW);
        canvas.width = Math.max(1, Math.round(srcW * scale));
        canvas.height = Math.max(1, Math.round(srcH * scale));
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const candidate = canvas.toDataURL('image/jpeg', step.quality);
        if (candidate.length <= maxChars) {
          best = candidate;
          if (candidate.length <= targetChars) {
            break;
          }
        }
      }

      canvas.width = 0;
      canvas.height = 0;
      resolve(best ?? (dataUrl.length <= maxChars ? dataUrl : undefined));
    };
    img.onerror = () => resolve(dataUrl.length <= maxChars ? dataUrl : undefined);
    img.src = dataUrl;
  });
}

function buildPaperFirestoreFields(
  paper: GradedPaper,
  examId: string,
  ownerId: string,
  options?: { includeThumbnails?: boolean }
) {
  const validSource =
    paper.studentNameSource === 'roster' ||
    paper.studentNameSource === 'ai' ||
    paper.studentNameSource === 'manual' ||
    paper.studentNameSource === 'none'
      ? paper.studentNameSource
      : 'none';

  const includeThumbnails = Boolean(options?.includeThumbnails);
  const rawThumb = includeThumbnails
    ? typeof paper.thumbnailDataUrl === 'string' &&
      paper.thumbnailDataUrl.startsWith('data:image/') &&
      paper.thumbnailDataUrl.length <= MAX_CLOUD_THUMB_CHARS
      ? paper.thumbnailDataUrl
      : typeof paper.detected?.cloudThumb === 'string' &&
          paper.detected.cloudThumb.startsWith('data:image/') &&
          paper.detected.cloudThumb.length <= MAX_CLOUD_THUMB_CHARS
        ? paper.detected.cloudThumb
        : undefined
    : undefined;

  const { cloudThumb: _omitIncomingThumb, ...cleanDetected } = (paper.detected ??
    {}) as unknown as Record<string, unknown>;
  const detectedPayload = {
    ...cleanDetected,
    ...(rawThumb ? { cloudThumb: rawThumb } : {}),
  };

  return stripUndefinedDeep({
    ownerId: sanitizeId(ownerId),
    examId: sanitizeId(examId),
    sbd: (paper.sbd || '').slice(0, 32),
    studentName: (paper.studentName || '').slice(0, 160),
    studentNameSource: validSource,
    examCode: (paper.examCode || '').slice(0, 32),
    templateIdUsed: sanitizeId(
      paper.templateIdUsed || paper.detected?.templateIdUsed || BUILT_IN_CV1239_TEMPLATE_ID
    ),
    scannedAt: (paper.scannedAt || new Date().toISOString()).slice(0, 64),
    part4Score: Math.max(0, Math.min(10, Number(paper.part4Score) || 0)),
    detected: detectedPayload,
    breakdown: paper.breakdown ?? {},
  });
}

function buildTemplateFirestoreFields(tpl: SheetTemplate, ownerId: string) {
  const validStyle =
    tpl.fiducialStyle === 'four_corners_black' ||
    tpl.fiducialStyle === 'cv1239_ten_squares' ||
    tpl.fiducialStyle === 'page_frame'
      ? tpl.fiducialStyle
      : 'four_corners_black';

  return stripUndefinedDeep({
    ownerId: sanitizeId(ownerId),
    name: (tpl.name || 'Mẫu phiếu tùy biến').trim().slice(0, 160),
    description: (tpl.description || '').trim().slice(0, 400),
    aspectRatio: Math.max(0.4, Math.min(3.0, Number(tpl.aspectRatio) || 1.414)),
    fiducialStyle: validStyle,
    geometry: tpl.geometry,
  });
}

const FIRESTORE_BATCH_SIZE = 450;
const FETCH_PAPERS_CONCURRENCY = 6;

// Session + localStorage-persisted cloud existence & updatedAt caches.
// Persisting `exam.updatedAt` across page reloads avoids re-downloading unchanged exams' papers & thumbnails!
let cachedOwnerId: string | null = null;
const knownCloudExamIds = new Set<string>();
const knownCloudPaperIds = new Set<string>();
const knownCloudTemplateIds = new Set<string>();
const knownCloudExamUpdatedAt = new Map<string, string>();
let hasCloudMetaBaseline = false;

interface PersistedCloudMeta {
  ownerId: string;
  examIds: string[];
  paperIds: string[];
  templateIds: string[];
  examUpdatedAt: Record<string, string>;
}

function hydratePersistedCloudMeta(ownerId: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CLOUD_META);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<PersistedCloudMeta>;
    if (!parsed || parsed.ownerId !== ownerId) return false;

    cachedOwnerId = ownerId;
    knownCloudExamIds.clear();
    knownCloudPaperIds.clear();
    knownCloudTemplateIds.clear();
    knownCloudExamUpdatedAt.clear();

    if (Array.isArray(parsed.examIds)) {
      for (const id of parsed.examIds) knownCloudExamIds.add(String(id));
    }
    if (Array.isArray(parsed.paperIds)) {
      for (const id of parsed.paperIds) knownCloudPaperIds.add(String(id));
    }
    if (Array.isArray(parsed.templateIds)) {
      for (const id of parsed.templateIds) knownCloudTemplateIds.add(String(id));
    }
    if (parsed.examUpdatedAt && typeof parsed.examUpdatedAt === 'object') {
      for (const [k, v] of Object.entries(parsed.examUpdatedAt)) {
        if (typeof v === 'string' && v.length > 0) {
          knownCloudExamUpdatedAt.set(k, v);
        }
      }
    }
    hasCloudMetaBaseline = knownCloudExamUpdatedAt.size > 0 || knownCloudExamIds.size > 0;
    return hasCloudMetaBaseline;
  } catch {
    return false;
  }
}

function persistCloudMetaSnapshot(ownerId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const examUpdatedAt: Record<string, string> = {};
    for (const [k, v] of knownCloudExamUpdatedAt.entries()) {
      examUpdatedAt[k] = v;
    }
    const payload: PersistedCloudMeta = {
      ownerId,
      examIds: Array.from(knownCloudExamIds),
      paperIds: Array.from(knownCloudPaperIds),
      templateIds: Array.from(knownCloudTemplateIds),
      examUpdatedAt,
    };
    localStorage.setItem(STORAGE_KEY_CLOUD_META, JSON.stringify(payload));
  } catch {
    // ignore quota errors
  }
}

function extractDocTimestampToken(raw: unknown): string {
  if (!raw) return '';
  if (typeof raw === 'object' && raw !== null) {
    if ('toMillis' in raw && typeof (raw as { toMillis?: unknown }).toMillis === 'function') {
      try {
        return String((raw as { toMillis: () => number }).toMillis());
      } catch {
        return '';
      }
    }
    if ('seconds' in raw && typeof (raw as { seconds?: unknown }).seconds === 'number') {
      const nanos =
        'nanoseconds' in raw && typeof (raw as { nanoseconds?: unknown }).nanoseconds === 'number'
          ? (raw as { nanoseconds: number }).nanoseconds
          : 0;
      return `${(raw as { seconds: number }).seconds}.${nanos}`;
    }
  }
  return String(raw);
}

function ensureCacheOwner(ownerId: string): boolean {
  if (cachedOwnerId === ownerId) {
    return true;
  }
  if (hydratePersistedCloudMeta(ownerId)) {
    return true;
  }
  cachedOwnerId = ownerId;
  knownCloudExamIds.clear();
  knownCloudPaperIds.clear();
  knownCloudTemplateIds.clear();
  knownCloudExamUpdatedAt.clear();
  hasCloudMetaBaseline = false;
  return false;
}

function examKey(ownerId: string, examId: string): string {
  return `${ownerId}::${examId}`;
}

function paperKey(ownerId: string, examId: string, paperId: string): string {
  return `${ownerId}::${examId}::${paperId}`;
}

function templateKey(ownerId: string, tplId: string): string {
  return `${ownerId}::${tplId}`;
}

export function resetCloudSyncSessionCache(): void {
  cachedOwnerId = null;
  knownCloudExamIds.clear();
  knownCloudPaperIds.clear();
  knownCloudTemplateIds.clear();
  knownCloudExamUpdatedAt.clear();
  hasCloudMetaBaseline = false;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY_CLOUD_META);
    } catch {
      // ignore
    }
  }
}

export function isFirestoreQuotaError(error: unknown): boolean {
  if (!error) return false;
  const code =
    typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  const msg = error instanceof Error ? error.message : String(error);
  return (
    code === 'resource-exhausted' ||
    /resource-exhausted|quota exceeded|too many requests/i.test(msg)
  );
}

function isFirestoreNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code) : '';
  const msg = error instanceof Error ? error.message : String(error);
  return code === 'not-found' || msg.includes('No document to update');
}

function isFirestorePermissionDenied(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code) : '';
  const msg = error instanceof Error ? error.message : String(error);
  return code === 'permission-denied' || msg.includes('Missing or insufficient permissions');
}

function buildExamUpdatePayload(fields: ReturnType<typeof buildExamFirestoreFields>) {
  return {
    name: fields.name,
    subject: fields.subject,
    date: fields.date,
    presetId: fields.presetId,
    templateId: fields.templateId,
    config: fields.config,
    answerKeys: fields.answerKeys,
    roster: fields.roster,
    updatedAt: serverTimestamp(),
  };
}

function buildPaperUpdatePayload(fields: ReturnType<typeof buildPaperFirestoreFields>) {
  return {
    sbd: fields.sbd,
    studentName: fields.studentName,
    studentNameSource: fields.studentNameSource,
    examCode: fields.examCode,
    templateIdUsed: fields.templateIdUsed,
    scannedAt: fields.scannedAt,
    part4Score: fields.part4Score,
    detected: fields.detected,
    breakdown: fields.breakdown,
    updatedAt: serverTimestamp(),
  };
}

export async function pushExamToCloud(exam: Exam, ownerIdRaw: string): Promise<void> {
  const ownerId = sanitizeId(ownerIdRaw);
  const examId = sanitizeId(exam.id);
  const path = `users/${ownerId}/exams/${examId}`;
  const ref = doc(db, 'users', ownerId, 'exams', examId);
  const fields = buildExamFirestoreFields(exam, ownerId);
  const key = examKey(ownerId, examId);
  const cacheReady = ensureCacheOwner(ownerId);

  const runCreate = () =>
    setDoc(ref, {
      ...fields,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  const runUpdate = () => updateDoc(ref, buildExamUpdatePayload(fields));

  try {
    if (knownCloudExamIds.has(key)) {
      try {
        await runUpdate();
      } catch (err) {
        if (!isFirestoreNotFound(err)) throw err;
        await runCreate();
      }
    } else if (cacheReady) {
      try {
        await runCreate();
      } catch (err) {
        // Multi-device race: doc already exists on cloud -> fall back to updateDoc
        if (!isFirestorePermissionDenied(err)) throw err;
        await runUpdate();
      }
    } else {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await runUpdate();
      } else {
        await runCreate();
      }
    }
    knownCloudExamIds.add(key);
    persistCloudMetaSnapshot(ownerId);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Lightweight 1-field touch (`updatedAt: serverTimestamp()`) on an exam document so other devices'
 * incremental `exam.updatedAt` check immediately detects paper additions/edits/deletes/thumbnails
 * without re-sending answerKeys/roster or forcing a full workspace download.
 */
export async function touchExamUpdatedAt(exam: Exam, ownerIdRaw: string): Promise<void> {
  const ownerId = sanitizeId(ownerIdRaw);
  const examId = sanitizeId(exam.id);
  const path = `users/${ownerId}/exams/${examId}`;
  const ref = doc(db, 'users', ownerId, 'exams', examId);
  const key = examKey(ownerId, examId);
  ensureCacheOwner(ownerId);

  try {
    await updateDoc(ref, { updatedAt: serverTimestamp() });
    knownCloudExamIds.add(key);
    persistCloudMetaSnapshot(ownerId);
  } catch (err) {
    if (isFirestoreNotFound(err)) {
      await pushExamToCloud(exam, ownerId);
      return;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteExamFromCloud(examIdRaw: string, ownerIdRaw: string): Promise<void> {
  const ownerId = sanitizeId(ownerIdRaw);
  const examId = sanitizeId(examIdRaw);
  const path = `users/${ownerId}/exams/${examId}`;
  const key = examKey(ownerId, examId);
  const cacheReady = ensureCacheOwner(ownerId);

  try {
    if (cacheReady && !knownCloudExamIds.has(key)) {
      // Never existed on cloud (e.g., created & deleted offline) -> skip deleteDoc to satisfy rules
      return;
    }

    const papersQuery = query(
      collection(db, 'users', ownerId, 'exams', examId, 'papers'),
      where('ownerId', '==', ownerId)
    );
    const papersSnap = await getDocs(papersQuery).catch((err) => {
      if (isFirestorePermissionDenied(err)) return null;
      throw err;
    });
    if (papersSnap && !papersSnap.empty) {
      for (let i = 0; i < papersSnap.docs.length; i += FIRESTORE_BATCH_SIZE) {
        const batch = writeBatch(db);
        const chunk = papersSnap.docs.slice(i, i + FIRESTORE_BATCH_SIZE);
        for (const d of chunk) {
          batch.delete(d.ref);
        }
        await batch.commit();
      }
    }

    try {
      await deleteDoc(doc(db, 'users', ownerId, 'exams', examId));
    } catch (err) {
      if (!isFirestoreNotFound(err) && !isFirestorePermissionDenied(err)) {
        throw err;
      }
      // If doc already absent on cloud, existing().ownerId rule fails; confirm absence
      const snap = await getDoc(doc(db, 'users', ownerId, 'exams', examId)).catch(() => null);
      if (snap?.exists()) throw err;
    }

    knownCloudExamIds.delete(key);
    knownCloudExamUpdatedAt.delete(key);
    const prefix = `${ownerId}::${examId}::`;
    for (const pk of Array.from(knownCloudPaperIds)) {
      if (pk.startsWith(prefix)) {
        knownCloudPaperIds.delete(pk);
      }
    }
    persistCloudMetaSnapshot(ownerId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function pushPaperToCloud(
  exam: Exam,
  paper: GradedPaper,
  ownerIdRaw: string,
  options?: { skipParentCheck?: boolean; includeThumbnails?: boolean }
): Promise<void> {
  const ownerId = sanitizeId(ownerIdRaw);
  const examId = sanitizeId(exam.id);
  const paperId = sanitizeId(paper.id);
  const path = `users/${ownerId}/exams/${examId}/papers/${paperId}`;
  const ref = doc(db, 'users', ownerId, 'exams', examId, 'papers', paperId);
  const eKey = examKey(ownerId, examId);
  const pKey = paperKey(ownerId, examId, paperId);
  const cacheReady = ensureCacheOwner(ownerId);

  try {
    // Ensure parent exam doc exists first (Master Gate isExamOwner invariant)
    if (!options?.skipParentCheck && !knownCloudExamIds.has(eKey)) {
      if (cacheReady) {
        await pushExamToCloud(exam, ownerId);
      } else {
        const parentRef = doc(db, 'users', ownerId, 'exams', examId);
        const parentSnap = await getDoc(parentRef);
        if (parentSnap.exists()) {
          knownCloudExamIds.add(eKey);
        } else {
          await pushExamToCloud(exam, ownerId);
        }
      }
    }

    const fields = buildPaperFirestoreFields(paper, examId, ownerId, {
      includeThumbnails: options?.includeThumbnails,
    });
    const runCreate = () =>
      setDoc(ref, {
        ...fields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    const runUpdate = () => updateDoc(ref, buildPaperUpdatePayload(fields));

    if (knownCloudPaperIds.has(pKey)) {
      try {
        await runUpdate();
      } catch (err) {
        if (!isFirestoreNotFound(err)) throw err;
        await runCreate();
      }
    } else if (cacheReady) {
      try {
        await runCreate();
      } catch (err) {
        if (!isFirestorePermissionDenied(err)) throw err;
        await runUpdate();
      }
    } else {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await runUpdate();
      } else {
        await runCreate();
      }
    }
    knownCloudPaperIds.add(pKey);
    persistCloudMetaSnapshot(ownerId);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Commits multiple graded papers for one exam in Firestore writeBatch chunks (<= 450 docs per batch).
 * Ensures the parent exam document is committed first so `isExamOwner` rules evaluate cleanly.
 */
export async function pushPapersBatchToCloud(
  exam: Exam,
  papers: GradedPaper[],
  ownerIdRaw: string,
  options?: {
    skipParentEnsure?: boolean;
    includeThumbnails?: boolean;
    chunkSize?: number;
    onChunkCommitted?: (chunkPapers: GradedPaper[]) => void;
  }
): Promise<void> {
  if (papers.length === 0) return;
  const ownerId = sanitizeId(ownerIdRaw);
  const examId = sanitizeId(exam.id);
  const eKey = examKey(ownerId, examId);
  const cacheReady = ensureCacheOwner(ownerId);
  const effectiveBatchSize = Math.max(
    1,
    Math.min(FIRESTORE_BATCH_SIZE, options?.chunkSize ?? FIRESTORE_BATCH_SIZE)
  );

  if (!options?.skipParentEnsure || !knownCloudExamIds.has(eKey)) {
    await pushExamToCloud(exam, ownerId);
  }

  for (let i = 0; i < papers.length; i += effectiveBatchSize) {
    const chunk = papers.slice(i, i + effectiveBatchSize);
    const batch = writeBatch(db);
    const chunkKeys: string[] = [];

    for (const paper of chunk) {
      const paperId = sanitizeId(paper.id);
      const ref = doc(db, 'users', ownerId, 'exams', examId, 'papers', paperId);
      const fields = buildPaperFirestoreFields(paper, examId, ownerId, {
        includeThumbnails: options?.includeThumbnails,
      });
      const pKey = paperKey(ownerId, examId, paperId);
      chunkKeys.push(pKey);

      if (knownCloudPaperIds.has(pKey)) {
        batch.update(ref, buildPaperUpdatePayload(fields));
      } else {
        batch.set(ref, {
          ...fields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    try {
      await batch.commit();
      for (const pk of chunkKeys) {
        knownCloudPaperIds.add(pk);
      }
      persistCloudMetaSnapshot(ownerId);
      options?.onChunkCommitted?.(chunk);
    } catch (err) {
      // If cache was stale on any item in the batch (not-found or existing doc), fall back per-paper cleanly
      if (cacheReady && !isFirestoreNotFound(err) && !isFirestorePermissionDenied(err)) {
        handleFirestoreError(err, OperationType.WRITE, `users/${ownerId}/exams/${examId}/papers`);
      }
      for (const paper of chunk) {
        await pushPaperToCloud(exam, paper, ownerId, {
          skipParentCheck: true,
          includeThumbnails: options?.includeThumbnails,
        });
        options?.onChunkCommitted?.([paper]);
      }
    }
  }
}

export async function deletePaperFromCloud(
  examIdRaw: string,
  paperIdRaw: string,
  ownerIdRaw: string
): Promise<void> {
  const ownerId = sanitizeId(ownerIdRaw);
  const examId = sanitizeId(examIdRaw);
  const paperId = sanitizeId(paperIdRaw);
  const path = `users/${ownerId}/exams/${examId}/papers/${paperId}`;
  const pKey = paperKey(ownerId, examId, paperId);
  const cacheReady = ensureCacheOwner(ownerId);

  try {
    if (cacheReady && !knownCloudPaperIds.has(pKey)) {
      return;
    }
    try {
      await deleteDoc(doc(db, 'users', ownerId, 'exams', examId, 'papers', paperId));
    } catch (err) {
      if (!isFirestoreNotFound(err) && !isFirestorePermissionDenied(err)) {
        throw err;
      }
      const snap = await getDoc(doc(db, 'users', ownerId, 'exams', examId, 'papers', paperId)).catch(
        () => null
      );
      if (snap?.exists()) throw err;
    }
    knownCloudPaperIds.delete(pKey);
    persistCloudMetaSnapshot(ownerId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Deletes multiple papers from one exam in Firestore `writeBatch` chunks (<= 450 docs per commit).
 * Saves quota & latency compared to N sequential `deleteDoc` calls.
 */
export async function deletePapersBatchFromCloud(
  examIdRaw: string,
  paperIdsRaw: string[],
  ownerIdRaw: string
): Promise<void> {
  if (paperIdsRaw.length === 0) return;
  const ownerId = sanitizeId(ownerIdRaw);
  const examId = sanitizeId(examIdRaw);
  const cacheReady = ensureCacheOwner(ownerId);

  const uniquePaperIds = Array.from(new Set(paperIdsRaw.map((id) => sanitizeId(id))));
  const targetIds = cacheReady
    ? uniquePaperIds.filter((pid) => knownCloudPaperIds.has(paperKey(ownerId, examId, pid)))
    : uniquePaperIds;

  if (targetIds.length === 0) return;

  for (let i = 0; i < targetIds.length; i += FIRESTORE_BATCH_SIZE) {
    const chunk = targetIds.slice(i, i + FIRESTORE_BATCH_SIZE);
    const batch = writeBatch(db);
    for (const pid of chunk) {
      batch.delete(doc(db, 'users', ownerId, 'exams', examId, 'papers', pid));
    }
    try {
      await batch.commit();
      for (const pid of chunk) {
        knownCloudPaperIds.delete(paperKey(ownerId, examId, pid));
      }
      persistCloudMetaSnapshot(ownerId);
    } catch (err) {
      if (cacheReady && !isFirestoreNotFound(err) && !isFirestorePermissionDenied(err)) {
        handleFirestoreError(err, OperationType.DELETE, `users/${ownerId}/exams/${examId}/papers`);
      }
      for (const pid of chunk) {
        await deletePaperFromCloud(examId, pid, ownerId);
      }
    }
  }
}

export async function pushTemplateToCloud(tpl: SheetTemplate, ownerIdRaw: string): Promise<void> {
  if (tpl.isBuiltIn) return;
  const ownerId = sanitizeId(ownerIdRaw);
  const tplId = sanitizeId(tpl.id);
  const path = `users/${ownerId}/templates/${tplId}`;
  const ref = doc(db, 'users', ownerId, 'templates', tplId);
  const fields = buildTemplateFirestoreFields(tpl, ownerId);
  const key = templateKey(ownerId, tplId);
  const cacheReady = ensureCacheOwner(ownerId);

  const runCreate = () =>
    setDoc(ref, {
      ...fields,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  const runUpdate = () =>
    updateDoc(ref, {
      name: fields.name,
      description: fields.description,
      aspectRatio: fields.aspectRatio,
      fiducialStyle: fields.fiducialStyle,
      geometry: fields.geometry,
      updatedAt: serverTimestamp(),
    });

  try {
    if (knownCloudTemplateIds.has(key)) {
      try {
        await runUpdate();
      } catch (err) {
        if (!isFirestoreNotFound(err)) throw err;
        await runCreate();
      }
    } else if (cacheReady) {
      try {
        await runCreate();
      } catch (err) {
        if (!isFirestorePermissionDenied(err)) throw err;
        await runUpdate();
      }
    } else {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await runUpdate();
      } else {
        await runCreate();
      }
    }
    knownCloudTemplateIds.add(key);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteTemplateFromCloud(
  templateIdRaw: string,
  ownerIdRaw: string
): Promise<void> {
  const ownerId = sanitizeId(ownerIdRaw);
  const tplId = sanitizeId(templateIdRaw);
  const path = `users/${ownerId}/templates/${tplId}`;
  const key = templateKey(ownerId, tplId);
  const cacheReady = ensureCacheOwner(ownerId);

  try {
    if (cacheReady && !knownCloudTemplateIds.has(key)) {
      return;
    }
    try {
      await deleteDoc(doc(db, 'users', ownerId, 'templates', tplId));
    } catch (err) {
      if (!isFirestoreNotFound(err) && !isFirestorePermissionDenied(err)) {
        throw err;
      }
      const snap = await getDoc(doc(db, 'users', ownerId, 'templates', tplId)).catch(() => null);
      if (snap?.exists()) throw err;
    }
    knownCloudTemplateIds.delete(key);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Fetches cloud snapshot for an authenticated owner.
 * When `incrementalFrom` is provided and `forceAllPapers` is false, skips re-reading the `papers`
 * subcollection for exams whose `updatedAt` timestamp has not changed since the last fetch.
 */
export async function fetchUserCloudWorkspace(
  ownerIdRaw: string,
  options?: {
    forceAllPapers?: boolean;
    localExams?: Exam[];
  }
): Promise<{
  exams: Exam[];
  templates: SheetTemplate[];
  fetchedExamPaperIds: Set<string>;
  skippedExamCount: number;
}> {
  const ownerId = sanitizeId(ownerIdRaw);
  const cacheReady = ensureCacheOwner(ownerId);
  const forceAllPapers = Boolean(options?.forceAllPapers) || !cacheReady || !hasCloudMetaBaseline;

  const localPapersByExamId = new Map<string, GradedPaper[]>();
  if (options?.localExams) {
    for (const le of options.localExams) {
      localPapersByExamId.set(sanitizeId(le.id), le.papers);
    }
  }

  const examsQuery = query(
    collection(db, 'users', ownerId, 'exams'),
    where('ownerId', '==', ownerId)
  );
  const templatesQuery = query(
    collection(db, 'users', ownerId, 'templates'),
    where('ownerId', '==', ownerId)
  );

  let examSnaps;
  let tplSnaps;
  try {
    [examSnaps, tplSnaps] = await Promise.all([getDocs(examsQuery), getDocs(templatesQuery)]);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${ownerId}/exams`);
  }

  const nextExamUpdatedAt = new Map<string, string>();
  const fetchedExamPaperIds = new Set<string>();
  const docsToFetchPapers: typeof examSnaps.docs = [];
  const reusedExams = new Map<string, Exam>();
  let skippedExamCount = 0;

  for (const d of examSnaps.docs) {
    const data = d.data();
    const normExId = sanitizeId(d.id);
    const eKey = examKey(ownerId, normExId);
    const tsToken = extractDocTimestampToken(data.updatedAt);
    nextExamUpdatedAt.set(eKey, tsToken);

    const prevToken = knownCloudExamUpdatedAt.get(eKey);
    const cachedPapers = localPapersByExamId.get(normExId);
    const canReusePapers =
      !forceAllPapers &&
      tsToken.length > 0 &&
      prevToken === tsToken &&
      cachedPapers !== undefined;

    if (canReusePapers) {
      skippedExamCount += 1;
      reusedExams.set(normExId, {
        id: d.id,
        name: String(data.name ?? ''),
        subject: String(data.subject ?? ''),
        date: String(data.date ?? ''),
        presetId: String(data.presetId ?? 'custom'),
        templateId: String(data.templateId ?? 'auto'),
        config: data.config,
        answerKeys: Array.isArray(data.answerKeys) ? data.answerKeys : [],
        roster: data.roster && Object.keys(data.roster).length > 0 ? data.roster : undefined,
        papers: cachedPapers,
      } as Exam);
    } else {
      docsToFetchPapers.push(d);
    }
  }

  const examsByNormId = new Map<string, Exam>(reusedExams);
  for (let i = 0; i < docsToFetchPapers.length; i += FETCH_PAPERS_CONCURRENCY) {
    const chunk = docsToFetchPapers.slice(i, i + FETCH_PAPERS_CONCURRENCY);
    const chunkExams = await Promise.all(
      chunk.map(async (d) => {
        const data = d.data();
        const normExId = sanitizeId(d.id);
        fetchedExamPaperIds.add(normExId);
        const papersPath = `users/${ownerId}/exams/${d.id}/papers`;
        let paperSnaps;
        try {
          const pq = query(
            collection(db, 'users', ownerId, 'exams', d.id, 'papers'),
            where('ownerId', '==', ownerId)
          );
          paperSnaps = await getDocs(pq);
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, papersPath);
        }

        const papers: GradedPaper[] = paperSnaps.docs
          .map((pd) => {
            const pData = pd.data();
            const rawDetected = (pData.detected ?? {}) as Record<string, unknown>;
            const cloudThumb =
              typeof rawDetected.cloudThumb === 'string' &&
              rawDetected.cloudThumb.startsWith('data:image/')
                ? rawDetected.cloudThumb
                : undefined;
            const { cloudThumb: _omitCloudThumb, ...cleanDetected } = rawDetected;
            return {
              id: pd.id,
              examId: d.id,
              sbd: String(pData.sbd ?? ''),
              studentName: pData.studentName ? String(pData.studentName) : undefined,
              studentNameSource: pData.studentNameSource ?? 'none',
              examCode: String(pData.examCode ?? ''),
              templateIdUsed: pData.templateIdUsed
                ? String(pData.templateIdUsed)
                : BUILT_IN_CV1239_TEMPLATE_ID,
              scannedAt: String(pData.scannedAt ?? new Date().toISOString()),
              part4Score: Number(pData.part4Score ?? 0),
              detected: cleanDetected as unknown as GradedPaper['detected'],
              breakdown: pData.breakdown,
              ...(cloudThumb ? { thumbnailDataUrl: cloudThumb } : {}),
            } as GradedPaper;
          })
          .sort((a, b) => new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime());

        return {
          id: d.id,
          name: String(data.name ?? ''),
          subject: String(data.subject ?? ''),
          date: String(data.date ?? ''),
          presetId: String(data.presetId ?? 'custom'),
          templateId: String(data.templateId ?? 'auto'),
          config: data.config,
          answerKeys: Array.isArray(data.answerKeys) ? data.answerKeys : [],
          roster: data.roster && Object.keys(data.roster).length > 0 ? data.roster : undefined,
          papers,
        } as Exam;
      })
    );
    for (const ex of chunkExams) {
      examsByNormId.set(sanitizeId(ex.id), ex);
    }
  }

  const exams: Exam[] = [];
  for (const d of examSnaps.docs) {
    const ex = examsByNormId.get(sanitizeId(d.id));
    if (ex) exams.push(ex);
  }

  const templates: SheetTemplate[] = tplSnaps.docs.map((td) => {
    const data = td.data();
    return {
      id: td.id,
      name: String(data.name ?? ''),
      description: String(data.description ?? ''),
      isBuiltIn: false,
      aspectRatio: Number(data.aspectRatio ?? 1.414),
      fiducialStyle: data.fiducialStyle ?? 'four_corners_black',
      geometry: data.geometry,
    } as SheetTemplate;
  });

  // Hydrate session existence & updatedAt caches cleanly (preserving known papers for skipped exams)
  cachedOwnerId = ownerId;
  knownCloudExamIds.clear();
  knownCloudTemplateIds.clear();
  knownCloudExamUpdatedAt.clear();
  for (const [k, v] of nextExamUpdatedAt.entries()) {
    knownCloudExamUpdatedAt.set(k, v);
  }

  const fetchedSet = new Set(fetchedExamPaperIds);
  for (const pk of Array.from(knownCloudPaperIds)) {
    const parts = pk.split('::');
    const pkOwner = parts[0];
    const pkExamId = parts[1];
    if (pkOwner !== ownerId || fetchedSet.has(pkExamId) || !examsByNormId.has(pkExamId)) {
      knownCloudPaperIds.delete(pk);
    }
  }

  for (const ex of exams) {
    const exId = sanitizeId(ex.id);
    knownCloudExamIds.add(examKey(ownerId, exId));
    if (fetchedSet.has(exId)) {
      for (const p of ex.papers) {
        knownCloudPaperIds.add(paperKey(ownerId, exId, sanitizeId(p.id)));
      }
    }
  }
  for (const tpl of templates) {
    knownCloudTemplateIds.add(templateKey(ownerId, sanitizeId(tpl.id)));
  }
  hasCloudMetaBaseline = true;
  persistCloudMetaSnapshot(ownerId);

  return { exams, templates, fetchedExamPaperIds, skippedExamCount };
}

/**
 * Subscribes to live Firestore changes on the user's exams & templates collections.
 * Only invoke when auth.currentUser is authenticated and emailVerified.
 */
export function subscribeUserCloudChanges(
  ownerIdRaw: string,
  onChange: () => void,
  onError: (err: Error) => void
): () => void {
  const ownerId = sanitizeId(ownerIdRaw);
  const examsQ = query(
    collection(db, 'users', ownerId, 'exams'),
    where('ownerId', '==', ownerId)
  );
  const tplQ = query(
    collection(db, 'users', ownerId, 'templates'),
    where('ownerId', '==', ownerId)
  );

  let initializedExams = false;
  let initializedTpls = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleOnChange = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      onChange();
    }, 350);
  };

  const unsubExams = onSnapshot(
    examsQ,
    (snap) => {
      if (!initializedExams) {
        initializedExams = true;
        return;
      }
      if (snap.metadata.hasPendingWrites) return;
      scheduleOnChange();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `users/${ownerId}/exams`);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  const unsubTpls = onSnapshot(
    tplQ,
    (snap) => {
      if (!initializedTpls) {
        initializedTpls = true;
        return;
      }
      if (snap.metadata.hasPendingWrites) return;
      scheduleOnChange();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `users/${ownerId}/templates`);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    unsubExams();
    unsubTpls();
  };
}
