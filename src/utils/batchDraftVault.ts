import type {
  CornerQuad,
  DetectedSheetData,
  GradeBreakdown,
  StudentNameSource,
} from '../types/exam';
import type { BatchDuplicatePolicy, BatchItemStatus } from '../omr/batch';
import type { CornerDetectionResult } from '../omr/detector';

const DB_NAME = 'chamthi2025_batch_draft_v1';
const DB_VERSION = 1;
const STORE_BLOBS = 'batch_source_blobs';
const STORE_DRAFTS = 'batch_session_drafts';

export interface BatchDraftRecord {
  id: string;
  order: number;
  sourceLabel: string;
  sbd: string;
  studentName: string;
  studentNameSource: StudentNameSource;
  examCode: string;
  status: BatchItemStatus;
  errorMessage?: string;
  detected: DetectedSheetData | null;
  breakdown: GradeBreakdown | null;
  cornerInfo: CornerDetectionResult | null;
  quad?: CornerQuad;
  sensitivity: number;
  part4Score: number;
  thumbnailDataUrl?: string;
  hasSourceBlob?: boolean;
  scannedAt: string;
}

export interface BatchSessionDraft {
  sessionId: string;
  examId: string;
  updatedAt: string;
  duplicatePolicy: BatchDuplicatePolicy;
  records: BatchDraftRecord[];
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          db.createObjectStore(STORE_DRAFTS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

function makeBlobKey(sessionId: string, recordId: string): string {
  return `${sessionId}:${recordId}`;
}

export async function canvasToJpegBlob(
  canvas: HTMLCanvasElement,
  quality = 0.8
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
    } catch {
      resolve(null);
    }
  });
}

export async function saveBatchSourceBlob(
  sessionId: string,
  recordId: string,
  blob: Blob
): Promise<void> {
  if (!sessionId || !recordId || !blob) return;
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, 'readwrite');
      tx.objectStore(STORE_BLOBS).put(blob, makeBlobKey(sessionId, recordId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadBatchSourceBlob(
  sessionId: string,
  recordId: string
): Promise<Blob | null> {
  if (!sessionId || !recordId) return null;
  const db = await openDraftDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_BLOBS).get(makeBlobKey(sessionId, recordId));
      req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteBatchSourceBlob(
  sessionId: string,
  recordId: string
): Promise<void> {
  if (!sessionId || !recordId) return;
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, 'readwrite');
      tx.objectStore(STORE_BLOBS).delete(makeBlobKey(sessionId, recordId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearBatchSessionBlobs(sessionId: string): Promise<void> {
  if (!sessionId) return;
  const db = await openDraftDb();
  if (!db) return;
  const prefix = `${sessionId}:`;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, 'readwrite');
      const store = tx.objectStore(STORE_BLOBS);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
            cursor.delete();
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveBatchSessionDraft(draft: BatchSessionDraft): Promise<void> {
  if (!draft.examId) return;
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_DRAFTS, 'readwrite');
      tx.objectStore(STORE_DRAFTS).put(draft, draft.examId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadBatchSessionDraft(
  examId: string
): Promise<BatchSessionDraft | null> {
  if (!examId) return null;
  const db = await openDraftDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_DRAFTS, 'readonly');
      const req = tx.objectStore(STORE_DRAFTS).get(examId);
      req.onsuccess = () => {
        const val = req.result as BatchSessionDraft | undefined;
        resolve(val && Array.isArray(val.records) ? val : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function clearBatchSessionDraft(examId: string): Promise<void> {
  if (!examId) return;
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_DRAFTS, 'readwrite');
      tx.objectStore(STORE_DRAFTS).delete(examId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
