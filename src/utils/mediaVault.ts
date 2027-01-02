/**
 * Durable offline IndexedDB media vault for graded sheet thumbnails & custom template previews.
 * Eliminates the ~5MB localStorage quota limit on iPhone Safari so graded proof photos are never lost.
 */

import type { CornerQuad } from '../types/exam';

const DB_NAME = 'chamthi2025_media_vault_v1';
const DB_VERSION = 1;
const STORE_PAPERS = 'paper_images';
const STORE_TEMPLATES = 'template_previews';
const PAPER_SOURCE_PREFIX = 'src::';
const PAPER_META_PREFIX = 'meta::';

export interface PaperSourceMeta {
  width: number;
  height: number;
  quad: CornerQuad;
  verifiedInnerMarkers: number;
  isAlreadyWarped: boolean;
  templateIdUsed?: string;
  sensitivity?: number;
  autoCalibrated?: boolean;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_PAPERS)) {
          db.createObjectStore(STORE_PAPERS);
        }
        if (!db.objectStoreNames.contains(STORE_TEMPLATES)) {
          db.createObjectStore(STORE_TEMPLATES);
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

async function putInStore(storeName: string, key: string, value: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function deleteFromStore(storeName: string, key: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function getFromStore(storeName: string, key: string): Promise<string | null> {
  const db = await openVaultDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readAllFromStore(storeName: string): Promise<Record<string, string>> {
  const db = await openVaultDb();
  if (!db) return {};
  return new Promise((resolve) => {
    try {
      const result: Record<string, string> = {};
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (typeof cursor.key === 'string' && typeof cursor.value === 'string') {
            result[cursor.key] = cursor.value;
          }
          cursor.continue();
        } else {
          resolve(result);
        }
      };
      req.onerror = () => resolve(result);
    } catch {
      resolve({});
    }
  });
}

export async function savePaperThumbnailToVault(paperId: string, dataUrl: string): Promise<void> {
  if (!paperId || !dataUrl) return;
  await putInStore(STORE_PAPERS, paperId, dataUrl);
}

export async function savePaperSourceToVault(paperId: string, dataUrl: string): Promise<void> {
  if (!paperId || !dataUrl) return;
  await putInStore(STORE_PAPERS, `${PAPER_SOURCE_PREFIX}${paperId}`, dataUrl);
}

export async function savePaperSourceBundleToVault(
  paperId: string,
  dataUrl: string,
  meta: PaperSourceMeta
): Promise<void> {
  if (!paperId || !dataUrl) return;
  await Promise.all([
    putInStore(STORE_PAPERS, `${PAPER_SOURCE_PREFIX}${paperId}`, dataUrl),
    putInStore(STORE_PAPERS, `${PAPER_META_PREFIX}${paperId}`, JSON.stringify(meta)),
  ]);
}

export async function savePaperSourceMetaToVault(
  paperId: string,
  meta: PaperSourceMeta
): Promise<void> {
  if (!paperId) return;
  await putInStore(STORE_PAPERS, `${PAPER_META_PREFIX}${paperId}`, JSON.stringify(meta));
}

export async function loadPaperSourceFromVault(paperId: string): Promise<string | null> {
  if (!paperId) return null;
  return getFromStore(STORE_PAPERS, `${PAPER_SOURCE_PREFIX}${paperId}`);
}

export async function loadPaperSourceBundleFromVault(
  paperId: string
): Promise<{ dataUrl: string; meta: PaperSourceMeta | null } | null> {
  if (!paperId) return null;
  const [dataUrl, rawMeta] = await Promise.all([
    getFromStore(STORE_PAPERS, `${PAPER_SOURCE_PREFIX}${paperId}`),
    getFromStore(STORE_PAPERS, `${PAPER_META_PREFIX}${paperId}`),
  ]);
  if (!dataUrl) return null;
  let meta: PaperSourceMeta | null = null;
  if (rawMeta) {
    try {
      const parsed = JSON.parse(rawMeta) as Partial<PaperSourceMeta>;
      if (
        parsed &&
        typeof parsed.width === 'number' &&
        typeof parsed.height === 'number' &&
        parsed.quad &&
        parsed.quad.tl &&
        parsed.quad.tr &&
        parsed.quad.br &&
        parsed.quad.bl
      ) {
        meta = {
          width: parsed.width,
          height: parsed.height,
          quad: parsed.quad,
          verifiedInnerMarkers: Number(parsed.verifiedInnerMarkers) || 0,
          isAlreadyWarped: Boolean(parsed.isAlreadyWarped),
          templateIdUsed: parsed.templateIdUsed,
          sensitivity: typeof parsed.sensitivity === 'number' ? parsed.sensitivity : undefined,
          autoCalibrated:
            typeof parsed.autoCalibrated === 'boolean' ? parsed.autoCalibrated : undefined,
        };
      }
    } catch {
      meta = null;
    }
  }
  return { dataUrl, meta };
}

export async function deletePaperThumbnailFromVault(paperId: string): Promise<void> {
  if (!paperId) return;
  await Promise.all([
    deleteFromStore(STORE_PAPERS, paperId),
    deleteFromStore(STORE_PAPERS, `${PAPER_SOURCE_PREFIX}${paperId}`),
    deleteFromStore(STORE_PAPERS, `${PAPER_META_PREFIX}${paperId}`),
  ]);
}

export async function loadPaperThumbnailFromVault(paperId: string): Promise<string | null> {
  if (!paperId) return null;
  return getFromStore(STORE_PAPERS, paperId);
}

export async function loadPaperThumbnailsByIds(
  paperIds: string[]
): Promise<Record<string, string>> {
  const uniqueIds = Array.from(new Set(paperIds.filter(Boolean)));
  if (uniqueIds.length === 0) return {};
  const entries = await Promise.all(
    uniqueIds.map(async (id) => [id, await getFromStore(STORE_PAPERS, id)] as const)
  );
  const out: Record<string, string> = {};
  for (const [id, val] of entries) {
    if (val) out[id] = val;
  }
  return out;
}

export async function loadAllPaperThumbnailsFromVault(): Promise<Record<string, string>> {
  return readAllFromStore(STORE_PAPERS);
}

export async function saveTemplatePreviewToVault(templateId: string, dataUrl: string): Promise<void> {
  if (!templateId || !dataUrl) return;
  await putInStore(STORE_TEMPLATES, templateId, dataUrl);
}

export async function loadTemplatePreviewFromVault(templateId: string): Promise<string | null> {
  if (!templateId) return null;
  return getFromStore(STORE_TEMPLATES, templateId);
}

export async function deleteTemplatePreviewFromVault(templateId: string): Promise<void> {
  if (!templateId) return;
  await deleteFromStore(STORE_TEMPLATES, templateId);
}

export async function loadAllTemplatePreviewsFromVault(): Promise<Record<string, string>> {
  return readAllFromStore(STORE_TEMPLATES);
}

/**
 * Releases GPU/backing memory held by a temporary offscreen HTMLCanvasElement.
 */
export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

async function measurePaperStoreBreakdown(): Promise<{
  thumbCount: number;
  sourceCount: number;
  totalBytes: number;
  sourceBytes: number;
}> {
  const db = await openVaultDb();
  if (!db) return { thumbCount: 0, sourceCount: 0, totalBytes: 0, sourceBytes: 0 };
  return new Promise((resolve) => {
    try {
      let thumbCount = 0;
      let sourceCount = 0;
      let totalBytes = 0;
      let sourceBytes = 0;
      const tx = db.transaction(STORE_PAPERS, 'readonly');
      const store = tx.objectStore(STORE_PAPERS);
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const key = typeof cursor.key === 'string' ? cursor.key : '';
          const len = typeof cursor.value === 'string' ? cursor.value.length : 0;
          totalBytes += len;
          if (key.startsWith(PAPER_SOURCE_PREFIX)) {
            sourceCount += 1;
            sourceBytes += len;
          } else if (key.startsWith(PAPER_META_PREFIX)) {
            sourceBytes += len;
          } else if (key) {
            thumbCount += 1;
          }
          cursor.continue();
        } else {
          resolve({ thumbCount, sourceCount, totalBytes, sourceBytes });
        }
      };
      cursorReq.onerror = () => resolve({ thumbCount, sourceCount, totalBytes, sourceBytes });
    } catch {
      resolve({ thumbCount: 0, sourceCount: 0, totalBytes: 0, sourceBytes: 0 });
    }
  });
}

async function measureStoreStats(storeName: string): Promise<{ count: number; bytes: number }> {
  const db = await openVaultDb();
  if (!db) return { count: 0, bytes: 0 };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const countReq = store.count();
      let count = 0;
      let bytes = 0;
      countReq.onsuccess = () => {
        count = countReq.result;
        if (count === 0) {
          resolve({ count: 0, bytes: 0 });
          return;
        }
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            if (typeof cursor.value === 'string') {
              bytes += cursor.value.length;
            }
            cursor.continue();
          } else {
            resolve({ count, bytes });
          }
        };
        cursorReq.onerror = () => resolve({ count, bytes });
      };
      countReq.onerror = () => resolve({ count: 0, bytes: 0 });
    } catch {
      resolve({ count: 0, bytes: 0 });
    }
  });
}

async function cleanupOrphansInStore(
  storeName: string,
  activeIds: ReadonlySet<string>
): Promise<{ deletedCount: number; freedBytes: number }> {
  const db = await openVaultDb();
  if (!db) return { deletedCount: 0, freedBytes: 0 };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      let deletedCount = 0;
      let freedBytes = 0;
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const key = typeof cursor.key === 'string' ? cursor.key : '';
          if (key && !activeIds.has(key)) {
            if (typeof cursor.value === 'string') {
              freedBytes += cursor.value.length;
            }
            cursor.delete();
            deletedCount += 1;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve({ deletedCount, freedBytes });
      tx.onerror = () => resolve({ deletedCount, freedBytes });
    } catch {
      resolve({ deletedCount: 0, freedBytes: 0 });
    }
  });
}

/**
 * Deletes orphaned paper thumbnails and custom template previews in IndexedDB
 * that are no longer referenced by any active exam or custom template.
 */
export async function cleanupOrphanedVaultMedia(
  activePaperIds: Iterable<string>,
  activeTemplateIds?: Iterable<string>
): Promise<{ deletedCount: number; freedApproxMb: number }> {
  const paperSet = new Set<string>();
  for (const id of activePaperIds) {
    paperSet.add(id);
    paperSet.add(`${PAPER_SOURCE_PREFIX}${id}`);
    paperSet.add(`${PAPER_META_PREFIX}${id}`);
  }
  const paperRes = await cleanupOrphansInStore(STORE_PAPERS, paperSet);

  let tplRes = { deletedCount: 0, freedBytes: 0 };
  if (activeTemplateIds !== undefined) {
    const tplSet = new Set(activeTemplateIds);
    tplRes = await cleanupOrphansInStore(STORE_TEMPLATES, tplSet);
  }

  const deletedCount = paperRes.deletedCount + tplRes.deletedCount;
  const freedBytes = paperRes.freedBytes + tplRes.freedBytes;
  return {
    deletedCount,
    freedApproxMb: Math.round((freedBytes / (1024 * 1024)) * 100) / 100,
  };
}

/**
 * Removes high-resolution re-grade source photos (`src::` & `meta::`) from IndexedDB while
 * preserving lightweight viewing thumbnails. Optionally keeps sources for `keepPaperIds`.
 */
export async function cleanupPaperHighResSources(
  keepPaperIds?: Iterable<string>
): Promise<{ deletedCount: number; freedApproxMb: number }> {
  const db = await openVaultDb();
  if (!db) return { deletedCount: 0, freedApproxMb: 0 };

  const keepSet = new Set<string>();
  if (keepPaperIds) {
    for (const id of keepPaperIds) {
      keepSet.add(`${PAPER_SOURCE_PREFIX}${id}`);
      keepSet.add(`${PAPER_META_PREFIX}${id}`);
    }
  }

  return new Promise((resolve) => {
    try {
      let deletedSources = 0;
      let freedBytes = 0;
      const tx = db.transaction(STORE_PAPERS, 'readwrite');
      const store = tx.objectStore(STORE_PAPERS);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const key = typeof cursor.key === 'string' ? cursor.key : '';
          const isSrc = key.startsWith(PAPER_SOURCE_PREFIX);
          const isMeta = key.startsWith(PAPER_META_PREFIX);
          if ((isSrc || isMeta) && !keepSet.has(key)) {
            if (typeof cursor.value === 'string') {
              freedBytes += cursor.value.length;
            }
            if (isSrc) deletedSources += 1;
            cursor.delete();
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () =>
        resolve({
          deletedCount: deletedSources,
          freedApproxMb: Math.round((freedBytes / (1024 * 1024)) * 100) / 100,
        });
      tx.onerror = () => resolve({ deletedCount: 0, freedApproxMb: 0 });
    } catch {
      resolve({ deletedCount: 0, freedApproxMb: 0 });
    }
  });
}

/**
 * Estimates total IndexedDB vault footprint in human-readable MB without retaining image strings in JS memory.
 * Counts real graded-paper thumbnails & template previews (excluding internal `src::`/`meta::` multiplier).
 */
export async function estimateVaultUsageInfo(): Promise<{
  imageCount: number;
  sourceCount: number;
  approxMb: number;
  sourceApproxMb: number;
}> {
  const [papers, templates] = await Promise.all([
    measurePaperStoreBreakdown(),
    measureStoreStats(STORE_TEMPLATES),
  ]);
  const totalBytes = papers.totalBytes + templates.bytes;
  return {
    imageCount: papers.thumbCount + templates.count,
    sourceCount: papers.sourceCount,
    approxMb: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
    sourceApproxMb: Math.round((papers.sourceBytes / (1024 * 1024)) * 100) / 100,
  };
}
