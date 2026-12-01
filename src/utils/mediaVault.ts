/**
 * Durable offline IndexedDB media vault for graded sheet thumbnails & custom template previews.
 * Eliminates the ~5MB localStorage quota limit on iPhone Safari so graded proof photos are never lost.
 */

const DB_NAME = 'chamthi2025_media_vault_v1';
const DB_VERSION = 1;
const STORE_PAPERS = 'paper_images';
const STORE_TEMPLATES = 'template_previews';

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

export async function deletePaperThumbnailFromVault(paperId: string): Promise<void> {
  if (!paperId) return;
  await deleteFromStore(STORE_PAPERS, paperId);
}

export async function loadAllPaperThumbnailsFromVault(): Promise<Record<string, string>> {
  return readAllFromStore(STORE_PAPERS);
}

export async function saveTemplatePreviewToVault(templateId: string, dataUrl: string): Promise<void> {
  if (!templateId || !dataUrl) return;
  await putInStore(STORE_TEMPLATES, templateId, dataUrl);
}

export async function deleteTemplatePreviewFromVault(templateId: string): Promise<void> {
  if (!templateId) return;
  await deleteFromStore(STORE_TEMPLATES, templateId);
}

export async function loadAllTemplatePreviewsFromVault(): Promise<Record<string, string>> {
  return readAllFromStore(STORE_TEMPLATES);
}

/**
 * Estimates total IndexedDB vault footprint in human-readable MB (for storage transparency).
 */
export async function estimateVaultUsageInfo(): Promise<{
  imageCount: number;
  approxMb: number;
}> {
  const papers = await readAllFromStore(STORE_PAPERS);
  const templates = await readAllFromStore(STORE_TEMPLATES);
  let totalBytes = 0;
  for (const val of Object.values(papers)) totalBytes += val.length;
  for (const val of Object.values(templates)) totalBytes += val.length;
  return {
    imageCount: Object.keys(papers).length + Object.keys(templates).length,
    approxMb: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
  };
}
