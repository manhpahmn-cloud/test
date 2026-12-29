import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import type {
  AnswerKey,
  AnswerKeyAnomaly,
  CloudSyncStatus,
  Exam,
  ExamConfig,
  GradedPaper,
  SavedClassRoster,
  SheetTemplate,
} from '../types/exam';
import { createInitialSeedExams } from '../data/presets';
import { applyAnswerKeyAnomalyFix, gradeSheet } from '../omr/scoring';
import { type BatchDuplicatePolicy, mergeBatchIntoPapers } from '../omr/batch';
import { ALL_BUILT_IN_TEMPLATES } from '../omr/customTemplates';
import { auth, googleProvider } from '../firebase';
import {
  deleteExamFromCloud,
  deletePaperFromCloud,
  deleteTemplateFromCloud,
  fetchUserCloudWorkspace,
  pushExamToCloud,
  pushPapersBatchToCloud,
  pushPaperToCloud,
  pushTemplateToCloud,
  resetCloudSyncSessionCache,
  subscribeUserCloudChanges,
} from '../utils/cloudSync';
import {
  mergeExamsLocalAndCloud,
  mergeTemplatesLocalAndCloud,
  sanitizeId,
} from '../utils/cloudMerge';
import {
  cleanupOrphanedVaultMedia,
  deletePaperThumbnailFromVault,
  deleteTemplatePreviewFromVault,
  estimateVaultUsageInfo,
  loadAllTemplatePreviewsFromVault,
  loadPaperThumbnailFromVault,
  savePaperThumbnailToVault,
  saveTemplatePreviewToVault,
} from '../utils/mediaVault';
import {
  type BackupRestoreMode,
  triggerBackupJsonDownload,
  validateWorkspaceBackupPayload,
} from '../utils/backupRestore';
import {
  buildUpdatedPaperWithRegrade,
  lookupRosterName,
  mergeSavedClassRosters,
  type PaperQuickEditPatch,
} from '../utils/rosterUtils';

const STORAGE_KEY_EXAMS = 'chamthi2025_exams_v1';
const STORAGE_KEY_TEMPLATES = 'chamthi2025_custom_templates_v1';
const STORAGE_KEY_DIRTY = 'chamthi2025_dirty_sync_v1';
const STORAGE_KEY_ACTIVE_EXAM = 'chamthi2025_active_exam_v1';
const STORAGE_KEY_TOMBSTONES = 'chamthi2025_deleted_tombstones_v1';
const STORAGE_KEY_DISMISSED_ANOMALIES = 'chamthi2025_dismissed_anomalies_v1';
const STORAGE_KEY_CLASS_ROSTERS = 'chamthi2025_class_rosters_v1';
const STORAGE_KEY_EXAM_CLASS_IDS = 'chamthi2025_exam_classes_v1';

interface DirtySyncPayload {
  exams: string[];
  templates: string[];
}

interface DeletedPaperTombstone {
  examId: string;
  paperId: string;
  deletedAt: number;
}

interface TombstoneState {
  exams: Record<string, number>;
  papers: Record<string, DeletedPaperTombstone>;
}

function loadDeletedTombstones(): TombstoneState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_TOMBSTONES);
    if (!raw) return { exams: {}, papers: {} };
    const parsed = JSON.parse(raw) as Partial<TombstoneState>;
    const exams: Record<string, number> = {};
    const papers: Record<string, DeletedPaperTombstone> = {};
    if (parsed.exams && typeof parsed.exams === 'object') {
      for (const [k, v] of Object.entries(parsed.exams)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          exams[sanitizeId(k)] = v;
        }
      }
    }
    if (parsed.papers && typeof parsed.papers === 'object') {
      for (const [k, v] of Object.entries(parsed.papers)) {
        if (v && typeof v === 'object' && typeof v.examId === 'string' && typeof v.paperId === 'string') {
          const normPaperId = sanitizeId(v.paperId || k);
          papers[normPaperId] = {
            examId: sanitizeId(v.examId),
            paperId: normPaperId,
            deletedAt: typeof v.deletedAt === 'number' && Number.isFinite(v.deletedAt) ? v.deletedAt : Date.now(),
          };
        }
      }
    }
    return { exams, papers };
  } catch {
    return { exams: {}, papers: {} };
  }
}

function persistDeletedTombstones(state: TombstoneState): void {
  try {
    localStorage.setItem(STORAGE_KEY_TOMBSTONES, JSON.stringify(state));
  } catch {
    // ignore
  }
}

function loadDismissedAnomalies(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DISMISSED_ANOMALIES);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, string[]> = {};
    for (const [examId, keys] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(keys)) {
        const filtered = keys.filter((k): k is string => typeof k === 'string' && k.length > 0);
        if (filtered.length > 0) clean[examId] = filtered;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function persistDismissedAnomalies(map: Record<string, string[]>): void {
  try {
    localStorage.setItem(STORAGE_KEY_DISMISSED_ANOMALIES, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function loadDirtySyncIds(): { exams: Set<string>; templates: Set<string> } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DIRTY);
    if (!raw) return { exams: new Set(), templates: new Set() };
    const parsed = JSON.parse(raw) as Partial<DirtySyncPayload>;
    return {
      exams: new Set(Array.isArray(parsed.exams) ? parsed.exams.map((id) => sanitizeId(String(id))) : []),
      templates: new Set(
        Array.isArray(parsed.templates) ? parsed.templates.map((id) => sanitizeId(String(id))) : []
      ),
    };
  } catch {
    return { exams: new Set(), templates: new Set() };
  }
}

function persistDirtySyncIds(exams: ReadonlySet<string>, templates: ReadonlySet<string>): void {
  try {
    localStorage.setItem(
      STORAGE_KEY_DIRTY,
      JSON.stringify({
        exams: Array.from(exams),
        templates: Array.from(templates),
      })
    );
  } catch {
    // ignore
  }
}

function stripThumbnailsForLocalStorage(exams: Exam[]): Exam[] {
  return exams.map((ex) => ({
    ...ex,
    papers: ex.papers.map((p) => {
      const { thumbnailDataUrl: _omit, ...rest } = p;
      return rest;
    }),
  }));
}

function stripPreviewsForLocalStorage(templates: SheetTemplate[]): SheetTemplate[] {
  return templates
    .filter((t) => !t.isBuiltIn)
    .map((t) => {
      const { previewDataUrl: _omit, ...rest } = t;
      return rest;
    });
}

function loadExams(): Exam[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_EXAMS);
    if (!raw) return createInitialSeedExams();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as Exam[];
    }
  } catch {
    // fallback to seed
  }
  return createInitialSeedExams();
}

function loadCustomTemplates(): SheetTemplate[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_TEMPLATES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return (parsed as SheetTemplate[]).filter((t) => t && !t.isBuiltIn);
    }
  } catch {
    // ignore
  }
  return [];
}

function extractFirebaseErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/\b(auth\/[a-z0-9-]+|permission-denied|unavailable|resource-exhausted)\b/i);
  return match ? match[1] : '';
}

function loadSavedClassRosters(): SavedClassRoster[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CLASS_ROSTERS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as SavedClassRoster[]).filter(
      (c) => c && typeof c.id === 'string' && typeof c.name === 'string' && c.students && typeof c.students === 'object'
    );
  } catch {
    return [];
  }
}

function persistSavedClassRosters(rosters: SavedClassRoster[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_CLASS_ROSTERS, JSON.stringify(rosters));
  } catch {
    // ignore
  }
}

function loadExamClassIdsMap(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_EXAM_CLASS_IDS);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string[]> = {};
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (Array.isArray(v)) {
          out[k] = v.filter((x): x is string => typeof x === 'string' && x.length > 0);
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

function persistExamClassIdsMap(map: Record<string, string[]>): void {
  try {
    localStorage.setItem(STORAGE_KEY_EXAM_CLASS_IDS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function loadInitialActiveExamId(initialExams: Exam[]): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_ACTIVE_EXAM);
    if (saved && initialExams.some((e) => e.id === saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return initialExams[0]?.id ?? '';
}

export function useExamStore() {
  const [exams, setExams] = useState<Exam[]>(() => loadExams());
  const [customTemplates, setCustomTemplates] = useState<SheetTemplate[]>(() =>
    loadCustomTemplates()
  );
  const [activeExamId, setActiveExamId] = useState<string>(() =>
    loadInitialActiveExamId(exams)
  );
  const [savedClassRosters, setSavedClassRosters] = useState<SavedClassRoster[]>(() =>
    loadSavedClassRosters()
  );
  const [examClassIdsMap, setExamClassIdsMap] = useState<Record<string, string[]>>(() =>
    loadExamClassIdsMap()
  );
  const classRostersRef = useRef(savedClassRosters);
  classRostersRef.current = savedClassRosters;

  // IndexedDB vault stats
  const [vaultInfo, setVaultInfo] = useState<{ imageCount: number; approxMb: number }>({
    imageCount: 0,
    approxMb: 0,
  });
  const vaultThumbsRef = useRef<Record<string, string>>({});

  // Firebase Auth + Firestore cloud sync state
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>('offline');
  const [syncError, setSyncError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const examsRef = useRef(exams);
  examsRef.current = exams;
  const templatesRef = useRef(customTemplates);
  templatesRef.current = customTemplates;
  const cloudUserRef = useRef(cloudUser);
  cloudUserRef.current = cloudUser;

  const initialDirty = useMemo(() => loadDirtySyncIds(), []);
  const dirtyExamIdsRef = useRef<Set<string>>(initialDirty.exams);
  const dirtyTplIdsRef = useRef<Set<string>>(initialDirty.templates);
  const tombstonesRef = useRef<TombstoneState>(loadDeletedTombstones());

  const [dismissedAnomalies, setDismissedAnomalies] = useState<Record<string, string[]>>(() =>
    loadDismissedAnomalies()
  );

  // Single-flight sequential queue so cloud writes & pulls never interleave or echo-race
  const cloudQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activeCloudOpsRef = useRef(0);
  const lastCloudWriteAtRef = useRef(0);

  const markExamDirty = useCallback((examId: string) => {
    dirtyExamIdsRef.current.add(sanitizeId(examId));
    persistDirtySyncIds(dirtyExamIdsRef.current, dirtyTplIdsRef.current);
  }, []);

  const clearExamDirty = useCallback((examId: string) => {
    dirtyExamIdsRef.current.delete(sanitizeId(examId));
    persistDirtySyncIds(dirtyExamIdsRef.current, dirtyTplIdsRef.current);
  }, []);

  const markTemplateDirty = useCallback((tplId: string) => {
    dirtyTplIdsRef.current.add(sanitizeId(tplId));
    persistDirtySyncIds(dirtyExamIdsRef.current, dirtyTplIdsRef.current);
  }, []);

  const clearTemplateDirty = useCallback((tplId: string) => {
    dirtyTplIdsRef.current.delete(sanitizeId(tplId));
    persistDirtySyncIds(dirtyExamIdsRef.current, dirtyTplIdsRef.current);
  }, []);

  const enqueueCloudOp = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = cloudQueueRef.current.then(async () => {
      activeCloudOpsRef.current += 1;
      try {
        return await fn();
      } finally {
        activeCloudOpsRef.current = Math.max(0, activeCloudOpsRef.current - 1);
        lastCloudWriteAtRef.current = Date.now();
      }
    });
    cloudQueueRef.current = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }, []);

  const refreshVaultStats = useCallback(() => {
    void estimateVaultUsageInfo().then(setVaultInfo);
  }, []);

  const loadPaperThumbnail = useCallback(async (paperId: string): Promise<string | null> => {
    if (!paperId) return null;
    if (vaultThumbsRef.current[paperId]) {
      return vaultThumbsRef.current[paperId];
    }
    return loadPaperThumbnailFromVault(paperId);
  }, []);

  // 1. Hydrate custom template previews from IndexedDB on boot (paper thumbnails load lazily on demand!)
  useEffect(() => {
    let active = true;
    void (async () => {
      const tplPreviews = await loadAllTemplatePreviewsFromVault();
      if (!active) return;

      // Migrate any legacy thumbnails that may still sit in localStorage into IndexedDB and keep React state lean
      const currentExams = examsRef.current;
      let hadLegacyInlineThumb = false;
      for (const ex of currentExams) {
        for (const p of ex.papers) {
          if (p.thumbnailDataUrl) {
            hadLegacyInlineThumb = true;
            vaultThumbsRef.current[p.id] = p.thumbnailDataUrl;
            void savePaperThumbnailToVault(p.id, p.thumbnailDataUrl);
          }
        }
      }

      if (hadLegacyInlineThumb) {
        setExams((prev) => stripThumbnailsForLocalStorage(prev));
      }

      if (Object.keys(tplPreviews).length > 0) {
        setCustomTemplates((prev) =>
          prev.map((t) =>
            !t.previewDataUrl && tplPreviews[t.id]
              ? { ...t, previewDataUrl: tplPreviews[t.id] }
              : t
          )
        );
      }
      refreshVaultStats();
    })();
    return () => {
      active = false;
    };
  }, [refreshVaultStats]);

  // 2. Debounced persistence of lightweight metadata to localStorage (350ms, skipping initial mount)
  const isInitialExamsMountRef = useRef(true);
  const examsPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isInitialExamsMountRef.current) {
      isInitialExamsMountRef.current = false;
      return;
    }

    if (examsPersistTimerRef.current !== null) {
      clearTimeout(examsPersistTimerRef.current);
    }
    examsPersistTimerRef.current = setTimeout(() => {
      examsPersistTimerRef.current = null;
      try {
        localStorage.setItem(
          STORAGE_KEY_EXAMS,
          JSON.stringify(stripThumbnailsForLocalStorage(examsRef.current))
        );
      } catch {
        // ignore
      }
    }, 350);

    return () => {
      if (examsPersistTimerRef.current !== null) {
        clearTimeout(examsPersistTimerRef.current);
      }
    };
  }, [exams]);

  // Flush any pending debounced exams write before tab unload / backgrounding on Safari
  useEffect(() => {
    const flushNow = () => {
      if (examsPersistTimerRef.current !== null) {
        clearTimeout(examsPersistTimerRef.current);
        examsPersistTimerRef.current = null;
        try {
          localStorage.setItem(
            STORAGE_KEY_EXAMS,
            JSON.stringify(stripThumbnailsForLocalStorage(examsRef.current))
          );
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    return () => {
      flushNow();
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
    };
  }, []);

  const isInitialTemplatesMountRef = useRef(true);
  useEffect(() => {
    if (isInitialTemplatesMountRef.current) {
      isInitialTemplatesMountRef.current = false;
      return;
    }
    try {
      localStorage.setItem(
        STORAGE_KEY_TEMPLATES,
        JSON.stringify(stripPreviewsForLocalStorage(customTemplates))
      );
    } catch {
      // ignore
    }
  }, [customTemplates]);

  const describeCloudError = useCallback((err: unknown): string => {
    const msg = err instanceof Error ? err.message : String(err);
    const code = extractFirebaseErrorCode(err);
    if (msg.includes('Quota exceeded') || code === 'resource-exhausted') {
      return 'Đã tạm chạm hạn mức Firestore miễn phí trong ngày. Dữ liệu vẫn lưu an toàn trên máy.';
    }
    if (msg.includes('Missing or insufficient permissions') || msg.includes('permission-denied')) {
      return 'Quyền truy cập đồng bộ đám mây từ chối yêu cầu — hãy bấm "Đồng bộ ngay" lại hoặc đăng xuất rồi đăng nhập Google.';
    }
    if (msg.includes('unavailable') || msg.includes('network') || msg.includes('offline')) {
      return 'Không có kết nối mạng tới máy chủ đồng bộ — dữ liệu vẫn lưu an toàn trên máy.';
    }
    return code
      ? `Không thể đồng bộ lên đám mây lúc này (${code}) — dữ liệu vẫn đã lưu an toàn trên máy.`
      : 'Không thể đồng bộ lên đám mây lúc này — dữ liệu vẫn đã lưu an toàn trên máy.';
  }, []);

  // Helper to run background cloud write safely inside the sequential queue
  const runCloudTask = useCallback(
    async (task: (uid: string) => Promise<void>, onSuccess?: () => void) => {
      const u = auth.currentUser ?? cloudUserRef.current;
      if (!u || !u.emailVerified) return;
      await enqueueCloudOp(async () => {
        const activeUser = auth.currentUser ?? cloudUserRef.current;
        if (!activeUser || !activeUser.emailVerified) return;
        setSyncStatus('syncing');
        setSyncError('');
        try {
          await task(activeUser.uid);
          onSuccess?.();
          setSyncStatus('synced');
          setLastSyncedAt(new Date().toISOString());
        } catch (err) {
          console.error('[CloudSync] Task failed:', err);
          setSyncStatus('error');
          setSyncError(describeCloudError(err));
        }
      });
    },
    [describeCloudError, enqueueCloudOp]
  );

  // Pull latest cloud workspace & merge with local, flushing tombstones & pushing dirty/missing local items without double-fetch
  const pullAndMergeCloud = useCallback(
    async (uid: string, pushLocalChangesToCloud = false) => {
      await enqueueCloudOp(async () => {
        setSyncStatus('syncing');
        setSyncError('');
        try {
          // 1. Flush offline deletion tombstones to cloud BEFORE pulling/merging so deleted records never resurrect
          const pendingExamTombstones = Object.keys(tombstonesRef.current.exams);
          for (const deletedExamId of pendingExamTombstones) {
            await deleteExamFromCloud(deletedExamId, uid);
            delete tombstonesRef.current.exams[deletedExamId];
            for (const [pId, entry] of Object.entries(tombstonesRef.current.papers)) {
              if (entry.examId === deletedExamId) {
                delete tombstonesRef.current.papers[pId];
              }
            }
          }

          const pendingPaperTombstones = Object.entries(tombstonesRef.current.papers);
          for (const [normPaperId, entry] of pendingPaperTombstones) {
            if (tombstonesRef.current.exams[entry.examId]) {
              delete tombstonesRef.current.papers[normPaperId];
              continue;
            }
            await deletePaperFromCloud(entry.examId, entry.paperId, uid);
            delete tombstonesRef.current.papers[normPaperId];
          }
          persistDeletedTombstones(tombstonesRef.current);

          const cloud = await fetchUserCloudWorkspace(uid);
          // Cache any cross-device cloud thumbnails into local memory & IndexedDB so Laptop displays phone-scanned photos immediately
          const incomingThumbSaves: Promise<void>[] = [];
          for (const cEx of cloud.exams) {
            for (const cPaper of cEx.papers) {
              if (cPaper.thumbnailDataUrl) {
                vaultThumbsRef.current[cPaper.id] = cPaper.thumbnailDataUrl;
                incomingThumbSaves.push(savePaperThumbnailToVault(cPaper.id, cPaper.thumbnailDataUrl));
              }
            }
          }
          if (incomingThumbSaves.length > 0) {
            void Promise.allSettled(incomingThumbSaves).then(refreshVaultStats);
          }

          const cloudExamById = new Map(cloud.exams.map((e) => [sanitizeId(e.id), e]));
          const cloudTplIds = new Set(cloud.templates.map((t) => sanitizeId(t.id)));

          const attachLocalThumb = async (paper: GradedPaper): Promise<GradedPaper> => {
            const cached =
              paper.thumbnailDataUrl ||
              vaultThumbsRef.current[paper.id] ||
              (await loadPaperThumbnailFromVault(paper.id));
            if (cached) {
              vaultThumbsRef.current[paper.id] = cached;
              return { ...paper, thumbnailDataUrl: cached };
            }
            return paper;
          };

          if (pushLocalChangesToCloud) {
            for (const localEx of examsRef.current) {
              const normExId = sanitizeId(localEx.id);
              if (tombstonesRef.current.exams[normExId]) continue;
              const existingCloudExam = cloudExamById.get(normExId);
              const isExamDirty = dirtyExamIdsRef.current.has(normExId);
              const cloudPaperById = new Map(
                (existingCloudExam?.papers ?? []).map((p) => [sanitizeId(p.id), p])
              );

              if (!existingCloudExam || isExamDirty) {
                await pushExamToCloud(localEx, uid);
                const rawToPush = localEx.papers.filter((p) => {
                  const pNorm = sanitizeId(p.id);
                  if (tombstonesRef.current.papers[pNorm]) return false;
                  return isExamDirty || !cloudPaperById.has(pNorm);
                });
                const papersToPush = await Promise.all(rawToPush.map(attachLocalThumb));
                if (papersToPush.length > 0) {
                  await pushPapersBatchToCloud(localEx, papersToPush, uid, { skipParentEnsure: true });
                }
                dirtyExamIdsRef.current.delete(normExId);
              } else {
                // Also backfill thumbnails for existing cloud papers whose photo is only on this device
                const papersToPush: GradedPaper[] = [];
                for (const p of localEx.papers) {
                  const pNorm = sanitizeId(p.id);
                  if (tombstonesRef.current.papers[pNorm]) continue;
                  const cloudMatch = cloudPaperById.get(pNorm);
                  if (!cloudMatch) {
                    papersToPush.push(await attachLocalThumb(p));
                  } else if (!cloudMatch.thumbnailDataUrl) {
                    const withThumb = await attachLocalThumb(p);
                    if (withThumb.thumbnailDataUrl) {
                      papersToPush.push(withThumb);
                    }
                  }
                }
                if (papersToPush.length > 0) {
                  await pushPapersBatchToCloud(localEx, papersToPush, uid, { skipParentEnsure: true });
                }
              }
            }

            for (const localTpl of templatesRef.current) {
              if (localTpl.isBuiltIn) continue;
              const normTplId = sanitizeId(localTpl.id);
              if (!cloudTplIds.has(normTplId) || dirtyTplIdsRef.current.has(normTplId)) {
                await pushTemplateToCloud(localTpl, uid);
                dirtyTplIdsRef.current.delete(normTplId);
              }
            }

            persistDirtySyncIds(dirtyExamIdsRef.current, dirtyTplIdsRef.current);
          }

          const deletedExamSet = new Set(Object.keys(tombstonesRef.current.exams));
          const deletedPaperSet = new Set(Object.keys(tombstonesRef.current.papers));

          const mergedExams = mergeExamsLocalAndCloud(
            examsRef.current,
            cloud.exams,
            {},
            dirtyExamIdsRef.current,
            deletedExamSet,
            deletedPaperSet
          );
          const nextExams = stripThumbnailsForLocalStorage(mergedExams);
          examsRef.current = nextExams;
          setExams(nextExams);

          const nextTpls = mergeTemplatesLocalAndCloud(
            templatesRef.current,
            cloud.templates,
            dirtyTplIdsRef.current
          );
          templatesRef.current = nextTpls;
          setCustomTemplates(nextTpls);

          setSyncStatus('synced');
          setLastSyncedAt(new Date().toISOString());
        } catch (err) {
          console.error('[CloudSync] Pull/merge failed:', err);
          setSyncStatus('error');
          setSyncError(describeCloudError(err));
        }
      });
    },
    [describeCloudError, enqueueCloudOp]
  );

  // 3. Firebase Auth listener + live Firestore subscription
  useEffect(() => {
    let unsubCloud: (() => void) | null = null;
    const unsubAuth = onAuthStateChanged(auth, (u) => {
      cloudUserRef.current = u;
      setCloudUser(u);
      setAuthReady(true);
      if (unsubCloud) {
        unsubCloud();
        unsubCloud = null;
      }

      if (u && u.emailVerified) {
        void pullAndMergeCloud(u.uid, true);
        unsubCloud = subscribeUserCloudChanges(
          u.uid,
          () => {
            // Skip self-echo triggered immediately after local writes
            if (activeCloudOpsRef.current > 0) return;
            if (Date.now() - lastCloudWriteAtRef.current < 1000) return;
            void pullAndMergeCloud(u.uid, false);
          },
          (err) => {
            console.error('[CloudSync] Live listener error:', err);
            setSyncStatus('error');
            setSyncError(describeCloudError(err));
          }
        );
      } else {
        setSyncStatus('offline');
      }
    });

    return () => {
      unsubAuth();
      if (unsubCloud) unsubCloud();
    };
  }, [describeCloudError, pullAndMergeCloud]);

  const syncNow = useCallback(async () => {
    const u = auth.currentUser ?? cloudUserRef.current;
    if (!u) {
      setSyncError('Vui lòng đăng nhập tài khoản Google trước khi đồng bộ.');
      return;
    }
    if (!u.emailVerified) {
      setSyncError('Tài khoản Google chưa xác minh email nên không thể đồng bộ.');
      return;
    }
    await pullAndMergeCloud(u.uid, true);
  }, [pullAndMergeCloud]);

  const signInWithGoogle = useCallback(async () => {
    if (signingIn) return;
    setSyncError('');

    // If session already active, immediately run sync instead of opening another popup
    if (auth.currentUser) {
      cloudUserRef.current = auth.currentUser;
      setCloudUser(auth.currentUser);
      if (!auth.currentUser.emailVerified) {
        setSyncStatus('error');
        setSyncError('Tài khoản Google này chưa xác minh email nên không thể bật đồng bộ đám mây.');
        return;
      }
      await syncNow();
      return;
    }

    setSigningIn(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      cloudUserRef.current = cred.user;
      setCloudUser(cred.user);
      if (cred.user && !cred.user.emailVerified) {
        setSyncStatus('error');
        setSyncError('Tài khoản Google này chưa xác minh email nên không thể bật đồng bộ đám mây.');
      } else if (cred.user) {
        await pullAndMergeCloud(cred.user.uid, true);
      }
    } catch (err) {
      const code = extractFirebaseErrorCode(err);
      const msg = err instanceof Error ? err.message : String(err);
      if (
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        msg.includes('popup-closed-by-user') ||
        msg.includes('cancelled-popup-request')
      ) {
        return;
      }
      setSyncStatus('error');
      if (code === 'auth/popup-blocked' || msg.includes('popup-blocked')) {
        setSyncError(
          'Trình duyệt đã chặn cửa sổ đăng nhập Google. Vui lòng bật cho phép popup trên trình duyệt rồi bấm lại.'
        );
      } else if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname : '';
        setSyncError(
          `Tên miền hiện tại (${host || 'localhost'}) chưa được cấp phép đăng nhập Google trong Firebase Auth. Hãy mở ứng dụng qua đường dẫn chính thức hoặc thêm tên miền vào Authorized domains.`
        );
      } else {
        setSyncError(
          `Không thể đăng nhập Google lúc này${code ? ` (${code})` : ''}. Vui lòng kiểm tra kết nối mạng và cho phép cửa sổ popup.`
        );
      }
    } finally {
      setSigningIn(false);
    }
  }, [pullAndMergeCloud, signingIn, syncNow]);

  const signOutCloud = useCallback(async () => {
    await signOut(auth);
    resetCloudSyncSessionCache();
    cloudUserRef.current = null;
    setCloudUser(null);
    setSyncStatus('offline');
    setSyncError('');
  }, []);

  const allTemplates = useMemo<SheetTemplate[]>(
    () => [...ALL_BUILT_IN_TEMPLATES, ...customTemplates],
    [customTemplates]
  );

  const activeExam = exams.find((e) => e.id === activeExamId) ?? exams[0] ?? null;
  const resolvedActiveExamId = activeExam?.id ?? '';

  useEffect(() => {
    try {
      if (resolvedActiveExamId) {
        localStorage.setItem(STORAGE_KEY_ACTIVE_EXAM, resolvedActiveExamId);
      } else {
        localStorage.removeItem(STORAGE_KEY_ACTIVE_EXAM);
      }
    } catch {
      // ignore
    }
  }, [resolvedActiveExamId]);

  const createExam = useCallback(
    (payload: {
      name: string;
      subject: string;
      date: string;
      presetId: string;
      templateId?: string;
      config: ExamConfig;
      initialKey: AnswerKey;
      roster?: Record<string, string>;
      classRosterIds?: string[];
    }) => {
      const id = `exam-${Date.now()}`;
      const cleanRoster =
        payload.roster && Object.keys(payload.roster).length > 0 ? payload.roster : undefined;
      const newExam: Exam = {
        id,
        name: payload.name.trim(),
        subject: payload.subject.trim(),
        date: payload.date,
        presetId: payload.presetId,
        templateId: payload.templateId || 'auto',
        config: payload.config,
        answerKeys: [payload.initialKey],
        papers: [],
        roster: cleanRoster,
      };
      const nextExams = [newExam, ...examsRef.current];
      examsRef.current = nextExams;
      setExams(nextExams);
      setActiveExamId(id);
      if (payload.classRosterIds && payload.classRosterIds.length > 0) {
        const linkedIds = [...payload.classRosterIds];
        setExamClassIdsMap((prev) => {
          const next = { ...prev, [id]: linkedIds };
          persistExamClassIdsMap(next);
          return next;
        });
      }
      markExamDirty(id);
      void runCloudTask(
        (uid) => pushExamToCloud(newExam, uid),
        () => clearExamDirty(id)
      );
      return newExam;
    },
    [clearExamDirty, markExamDirty, runCloudTask]
  );

  const deleteExam = useCallback(
    (examId: string) => {
      const normExamId = sanitizeId(examId);
      const target = examsRef.current.find((e) => e.id === examId);
      if (target) {
        for (const p of target.papers) {
          delete vaultThumbsRef.current[p.id];
          void deletePaperThumbnailFromVault(p.id);
        }
        refreshVaultStats();
      }
      tombstonesRef.current.exams[normExamId] = Date.now();
      for (const [pId, entry] of Object.entries(tombstonesRef.current.papers)) {
        if (entry.examId === normExamId) {
          delete tombstonesRef.current.papers[pId];
        }
      }
      persistDeletedTombstones(tombstonesRef.current);

      setDismissedAnomalies((prev) => {
        if (!prev[examId]) return prev;
        const next = { ...prev };
        delete next[examId];
        persistDismissedAnomalies(next);
        return next;
      });
      setExamClassIdsMap((prev) => {
        if (!prev[examId]) return prev;
        const next = { ...prev };
        delete next[examId];
        persistExamClassIdsMap(next);
        return next;
      });

      const nextExams = examsRef.current.filter((e) => e.id !== examId);
      examsRef.current = nextExams;
      setExams(nextExams);
      setActiveExamId((cur) => (cur === examId ? (nextExams[0]?.id ?? '') : cur));
      clearExamDirty(examId);
      void runCloudTask(
        (uid) => deleteExamFromCloud(examId, uid),
        () => {
          delete tombstonesRef.current.exams[normExamId];
          persistDeletedTombstones(tombstonesRef.current);
        }
      );
    },
    [clearExamDirty, refreshVaultStats, runCloudTask]
  );

  const updateExamConfig = useCallback(
    (examId: string, config: ExamConfig) => {
      let updatedExam: Exam | null = null;
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        const regraded = ex.papers.map((p) => {
          const matchedKey = ex.answerKeys.find((k) => k.code === p.examCode) ?? null;
          return {
            ...p,
            breakdown: gradeSheet(p.detected, matchedKey, config, p.part4Score),
          };
        });
        updatedExam = { ...ex, config, papers: regraded };
        return updatedExam;
      });
      examsRef.current = nextExams;
      setExams(nextExams);
      if (!updatedExam) return;

      const snapshotExam: Exam = updatedExam;
      markExamDirty(examId);
      void runCloudTask(
        async (uid) => {
          await pushExamToCloud(snapshotExam, uid);
          await pushPapersBatchToCloud(snapshotExam, snapshotExam.papers, uid, {
            skipParentEnsure: true,
          });
        },
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, runCloudTask]
  );

  const updateExamTemplate = useCallback(
    (examId: string, templateId: string) => {
      let updatedExam: Exam | null = null;
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        updatedExam = { ...ex, templateId };
        return updatedExam;
      });
      examsRef.current = nextExams;
      setExams(nextExams);
      if (!updatedExam) return;

      const snapshotExam: Exam = updatedExam;
      markExamDirty(examId);
      void runCloudTask(
        (uid) => pushExamToCloud(snapshotExam, uid),
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, runCloudTask]
  );

  const upsertAnswerKey = useCallback(
    (examId: string, key: AnswerKey) => {
      let updatedExam: Exam | null = null;
      const regradedPapers: GradedPaper[] = [];
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        const exists = ex.answerKeys.some((k) => k.code === key.code);
        const answerKeys = exists
          ? ex.answerKeys.map((k) => (k.code === key.code ? key : k))
          : [...ex.answerKeys, key];

        const papers = ex.papers.map((p) => {
          if (p.examCode !== key.code) return p;
          const nextP = {
            ...p,
            breakdown: gradeSheet(p.detected, key, ex.config, p.part4Score),
          };
          regradedPapers.push(nextP);
          return nextP;
        });

        updatedExam = { ...ex, answerKeys, papers };
        return updatedExam;
      });

      examsRef.current = nextExams;
      setExams(nextExams);
      if (!updatedExam) return;

      const snapshotExam: Exam = updatedExam;
      markExamDirty(examId);
      void runCloudTask(
        async (uid) => {
          await pushExamToCloud(snapshotExam, uid);
          await pushPapersBatchToCloud(snapshotExam, regradedPapers, uid, {
            skipParentEnsure: true,
          });
        },
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, runCloudTask]
  );

  const upsertAnswerKeysBatch = useCallback(
    (examId: string, incomingKeys: AnswerKey[], updatedConfig?: ExamConfig) => {
      if (incomingKeys.length === 0) return;
      let updatedExam: Exam | null = null;
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        const nextConfig = updatedConfig ?? ex.config;
        const byCode = new Map(ex.answerKeys.map((k) => [k.code, k]));
        for (const k of incomingKeys) {
          if (k.code.trim().length > 0) {
            byCode.set(k.code, k);
          }
        }
        const answerKeys = Array.from(byCode.values()).sort((a, b) =>
          a.code.localeCompare(b.code)
        );
        const papers = ex.papers.map((p) => {
          const matchedKey = byCode.get(p.examCode) ?? null;
          return {
            ...p,
            breakdown: gradeSheet(p.detected, matchedKey, nextConfig, p.part4Score),
          };
        });
        updatedExam = { ...ex, config: nextConfig, answerKeys, papers };
        return updatedExam;
      });

      examsRef.current = nextExams;
      setExams(nextExams);
      if (!updatedExam) return;

      const snapshotExam: Exam = updatedExam;
      markExamDirty(examId);
      void runCloudTask(
        async (uid) => {
          await pushExamToCloud(snapshotExam, uid);
          await pushPapersBatchToCloud(snapshotExam, snapshotExam.papers, uid, {
            skipParentEnsure: true,
          });
        },
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, runCloudTask]
  );

  const applyAnomalyFix = useCallback(
    (examId: string, anomaly: AnswerKeyAnomaly) => {
      const targetExam = examsRef.current.find((e) => e.id === examId);
      if (!targetExam) return false;
      const patchedKey = applyAnswerKeyAnomalyFix(targetExam, anomaly);
      if (!patchedKey) return false;
      upsertAnswerKey(examId, patchedKey);
      return true;
    },
    [upsertAnswerKey]
  );

  const deleteAnswerKey = useCallback(
    (examId: string, code: string) => {
      let updatedExam: Exam | null = null;
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        updatedExam = {
          ...ex,
          answerKeys: ex.answerKeys.filter((k) => k.code !== code),
        };
        return updatedExam;
      });
      examsRef.current = nextExams;
      setExams(nextExams);
      if (!updatedExam) return;

      const snapshotExam: Exam = updatedExam;
      markExamDirty(examId);
      void runCloudTask(
        (uid) => pushExamToCloud(snapshotExam, uid),
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, runCloudTask]
  );

  const saveGradedPaper = useCallback(
    (examId: string, paper: GradedPaper, replacePaperId?: string) => {
      const targetId = replacePaperId ?? paper.id;
      const thumbToSave = paper.thumbnailDataUrl;
      const { thumbnailDataUrl: _omitThumb, ...paperWithoutThumb } = paper;
      const finalPaper: GradedPaper = { ...paperWithoutThumb, id: targetId };

      delete tombstonesRef.current.papers[sanitizeId(targetId)];
      persistDeletedTombstones(tombstonesRef.current);

      if (thumbToSave) {
        vaultThumbsRef.current[targetId] = thumbToSave;
        void savePaperThumbnailToVault(targetId, thumbToSave).then(refreshVaultStats);
      }

      let parentExam: Exam | null = null;
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        const exists = ex.papers.some((p) => p.id === targetId);
        const papers = exists
          ? ex.papers.map((p) => (p.id === targetId ? finalPaper : p))
          : [finalPaper, ...ex.papers];
        parentExam = { ...ex, papers };
        return parentExam;
      });

      examsRef.current = nextExams;
      setExams(nextExams);
      if (!parentExam) return;

      const snapshotExam: Exam = parentExam;
      const cloudPaper: GradedPaper = thumbToSave
        ? { ...finalPaper, thumbnailDataUrl: thumbToSave }
        : finalPaper;
      markExamDirty(examId);
      void runCloudTask(
        (uid) => pushPaperToCloud(snapshotExam, cloudPaper, uid),
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, refreshVaultStats, runCloudTask]
  );

  const saveGradedPapersBatch = useCallback(
    (examId: string, batchPapers: GradedPaper[], policy: BatchDuplicatePolicy = 'overwrite') => {
      if (batchPapers.length === 0) return;

      const vaultSaves: Promise<void>[] = [];
      const leanBatchPapers: GradedPaper[] = batchPapers.map((p) => {
        if (p.thumbnailDataUrl) {
          vaultThumbsRef.current[p.id] = p.thumbnailDataUrl;
          vaultSaves.push(savePaperThumbnailToVault(p.id, p.thumbnailDataUrl));
        }
        const { thumbnailDataUrl: _omitThumb, ...rest } = p;
        return rest;
      });
      if (vaultSaves.length > 0) {
        void Promise.allSettled(vaultSaves).then(refreshVaultStats);
      }

      let parentExam: Exam | null = null;
      let mergedPapers: GradedPaper[] = [];
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        mergedPapers = mergeBatchIntoPapers(ex.papers, leanBatchPapers, policy);
        parentExam = { ...ex, papers: mergedPapers };
        return parentExam;
      });

      examsRef.current = nextExams;
      setExams(nextExams);
      if (!parentExam) return;

      const batchIds = new Set(leanBatchPapers.map((p) => p.id));
      const committedPapers = mergedPapers
        .filter((m) => batchIds.has(m.id))
        .map((m) =>
          vaultThumbsRef.current[m.id]
            ? { ...m, thumbnailDataUrl: vaultThumbsRef.current[m.id] }
            : m
        );
      for (const p of committedPapers) {
        delete tombstonesRef.current.papers[sanitizeId(p.id)];
      }
      persistDeletedTombstones(tombstonesRef.current);

      const snapshotExam: Exam = parentExam;
      markExamDirty(examId);
      void runCloudTask(
        async (uid) => {
          await pushExamToCloud(snapshotExam, uid);
          await pushPapersBatchToCloud(snapshotExam, committedPapers, uid, {
            skipParentEnsure: true,
          });
        },
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, refreshVaultStats, runCloudTask]
  );

  const deleteGradedPaper = useCallback(
    (examId: string, paperId: string) => {
      const normPaperId = sanitizeId(paperId);
      const normExamId = sanitizeId(examId);
      tombstonesRef.current.papers[normPaperId] = {
        examId: normExamId,
        paperId: normPaperId,
        deletedAt: Date.now(),
      };
      persistDeletedTombstones(tombstonesRef.current);

      delete vaultThumbsRef.current[paperId];
      void deletePaperThumbnailFromVault(paperId).then(refreshVaultStats);
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        return {
          ...ex,
          papers: ex.papers.filter((p) => p.id !== paperId),
        };
      });
      examsRef.current = nextExams;
      setExams(nextExams);
      void runCloudTask(
        (uid) => deletePaperFromCloud(examId, paperId, uid),
        () => {
          delete tombstonesRef.current.papers[normPaperId];
          persistDeletedTombstones(tombstonesRef.current);
        }
      );
    },
    [refreshVaultStats, runCloudTask]
  );

  const updatePaperDetails = useCallback(
    (examId: string, paperId: string, patch: PaperQuickEditPatch): GradedPaper | null => {
      let updatedExam: Exam | null = null;
      let updatedPaper: GradedPaper | null = null;

      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        const papers = ex.papers.map((p) => {
          if (p.id !== paperId) return p;
          updatedPaper = buildUpdatedPaperWithRegrade(p, ex, patch);
          return updatedPaper;
        });
        updatedExam = { ...ex, papers };
        return updatedExam;
      });

      if (!updatedExam || !updatedPaper) return null;

      examsRef.current = nextExams;
      setExams(nextExams);

      const snapshotExam: Exam = updatedExam;
      const snapshotPaper: GradedPaper = updatedPaper;
      markExamDirty(examId);
      void runCloudTask(
        (uid) => pushPaperToCloud(snapshotExam, snapshotPaper, uid),
        () => clearExamDirty(examId)
      );
      return snapshotPaper;
    },
    [clearExamDirty, markExamDirty, runCloudTask]
  );

  const updateExamRoster = useCallback(
    (examId: string, roster: Record<string, string> | undefined) => {
      let updatedExam: Exam | null = null;
      const updatedPapers: GradedPaper[] = [];
      const cleanRoster = roster && Object.keys(roster).length > 0 ? roster : undefined;

      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        const papers = ex.papers.map((p) => {
          if (!cleanRoster) return p;
          const matched = lookupRosterName(cleanRoster, p.sbd);
          if (matched && (!p.studentName || p.studentNameSource === 'roster' || p.studentNameSource === 'none')) {
            if (p.studentName !== matched || p.studentNameSource !== 'roster') {
              const patched: GradedPaper = {
                ...p,
                studentName: matched,
                studentNameSource: 'roster',
              };
              updatedPapers.push(patched);
              return patched;
            }
          }
          return p;
        });
        updatedExam = {
          ...ex,
          roster: cleanRoster,
          papers,
        };
        return updatedExam;
      });
      examsRef.current = nextExams;
      setExams(nextExams);
      if (!updatedExam) return;

      const snapshotExam: Exam = updatedExam;
      markExamDirty(examId);
      void runCloudTask(
        async (uid) => {
          await pushExamToCloud(snapshotExam, uid);
          await pushPapersBatchToCloud(snapshotExam, updatedPapers, uid, {
            skipParentEnsure: true,
          });
        },
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, runCloudTask]
  );

  const upsertCustomTemplate = useCallback(
    (template: SheetTemplate) => {
      if (template.isBuiltIn) return;
      if (template.previewDataUrl) {
        void saveTemplatePreviewToVault(template.id, template.previewDataUrl).then(refreshVaultStats);
      }
      const prev = templatesRef.current;
      const exists = prev.some((t) => t.id === template.id);
      const nextTemplates = exists
        ? prev.map((t) => (t.id === template.id ? template : t))
        : [template, ...prev];
      templatesRef.current = nextTemplates;
      setCustomTemplates(nextTemplates);
      markTemplateDirty(template.id);
      void runCloudTask(
        (uid) => pushTemplateToCloud(template, uid),
        () => clearTemplateDirty(template.id)
      );
    },
    [clearTemplateDirty, markTemplateDirty, refreshVaultStats, runCloudTask]
  );

  const deleteCustomTemplate = useCallback(
    (templateId: string) => {
      void deleteTemplatePreviewFromVault(templateId).then(refreshVaultStats);
      const nextTemplates = templatesRef.current.filter((t) => t.id !== templateId);
      templatesRef.current = nextTemplates;
      setCustomTemplates(nextTemplates);
      clearTemplateDirty(templateId);
      void runCloudTask((uid) => deleteTemplateFromCloud(templateId, uid));
    },
    [clearTemplateDirty, refreshVaultStats, runCloudTask]
  );

  const dismissExamAnomaly = useCallback((examId: string, anomalyKey: string) => {
    if (!examId || !anomalyKey) return;
    setDismissedAnomalies((prev) => {
      const existing = prev[examId] ?? [];
      if (existing.includes(anomalyKey)) return prev;
      const next = { ...prev, [examId]: [...existing, anomalyKey] };
      persistDismissedAnomalies(next);
      return next;
    });
  }, []);

  const restoreExamAnomalies = useCallback((examId: string) => {
    if (!examId) return;
    setDismissedAnomalies((prev) => {
      if (!prev[examId]) return prev;
      const next = { ...prev };
      delete next[examId];
      persistDismissedAnomalies(next);
      return next;
    });
  }, []);

  const cleanupVaultOrphans = useCallback(async () => {
    const activePaperIds: string[] = [];
    for (const ex of examsRef.current) {
      for (const p of ex.papers) {
        activePaperIds.push(p.id);
      }
    }
    const activeTemplateIds = templatesRef.current
      .filter((t) => !t.isBuiltIn)
      .map((t) => t.id);

    const res = await cleanupOrphanedVaultMedia(activePaperIds, activeTemplateIds);
    refreshVaultStats();
    return res;
  }, [refreshVaultStats]);

  const upsertSavedClassRoster = useCallback(
    (payload: { id?: string; name: string; students: Record<string, string> }): SavedClassRoster => {
      const trimmedName = payload.name.trim().slice(0, 120) || 'Lớp mới';
      const now = new Date().toISOString();
      const targetId =
        payload.id ||
        classRostersRef.current.find(
          (c) => c.name.trim().toLowerCase() === trimmedName.toLowerCase()
        )?.id ||
        `class-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const entry: SavedClassRoster = {
        id: targetId,
        name: trimmedName,
        students: { ...payload.students },
        updatedAt: now,
      };
      const exists = classRostersRef.current.some((c) => c.id === targetId);
      const next = exists
        ? classRostersRef.current.map((c) => (c.id === targetId ? entry : c))
        : [entry, ...classRostersRef.current];
      classRostersRef.current = next;
      setSavedClassRosters(next);
      persistSavedClassRosters(next);
      return entry;
    },
    []
  );

  const deleteSavedClassRoster = useCallback((classId: string) => {
    const next = classRostersRef.current.filter((c) => c.id !== classId);
    classRostersRef.current = next;
    setSavedClassRosters(next);
    persistSavedClassRosters(next);
    setExamClassIdsMap((prev) => {
      let changed = false;
      const updated: Record<string, string[]> = {};
      for (const [exId, ids] of Object.entries(prev)) {
        const filtered = ids.filter((id) => id !== classId);
        if (filtered.length !== ids.length) changed = true;
        if (filtered.length > 0) updated[exId] = filtered;
      }
      if (!changed) return prev;
      persistExamClassIdsMap(updated);
      return updated;
    });
  }, []);

  const setExamClassRosterIds = useCallback(
    (examId: string, classIds: string[], applyMode?: 'merge' | 'replace') => {
      const uniqueIds = Array.from(new Set(classIds)).filter((id) =>
        classRostersRef.current.some((c) => c.id === id)
      );
      setExamClassIdsMap((prev) => {
        const next = { ...prev };
        if (uniqueIds.length > 0) {
          next[examId] = uniqueIds;
        } else {
          delete next[examId];
        }
        persistExamClassIdsMap(next);
        return next;
      });
      if (applyMode) {
        const selectedClasses = classRostersRef.current.filter((c) => uniqueIds.includes(c.id));
        const mergedFromClasses = mergeSavedClassRosters(selectedClasses);
        if (applyMode === 'replace') {
          updateExamRoster(examId, Object.keys(mergedFromClasses).length > 0 ? mergedFromClasses : undefined);
        } else {
          const targetExam = examsRef.current.find((e) => e.id === examId);
          const combined = { ...(targetExam?.roster ?? {}), ...mergedFromClasses };
          updateExamRoster(examId, Object.keys(combined).length > 0 ? combined : undefined);
        }
      }
    },
    [updateExamRoster]
  );

  const exportBackupJson = useCallback(() => {
    return triggerBackupJsonDownload(
      examsRef.current,
      templatesRef.current,
      classRostersRef.current
    );
  }, []);

  const importBackupJson = useCallback(
    async (
      rawJsonText: string,
      mode: BackupRestoreMode = 'merge'
    ): Promise<{ ok: true; examCount: number; templateCount: number } | { ok: false; error: string }> => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJsonText);
      } catch {
        return { ok: false, error: 'Tệp JSON không hợp lệ hoặc bị hỏng.' };
      }

      const validated = validateWorkspaceBackupPayload(parsed);
      if (!validated.ok) return validated;

      // Save any embedded thumbnails into IndexedDB durably
      for (const ex of validated.exams) {
        for (const p of ex.papers) {
          if (p.thumbnailDataUrl) {
            vaultThumbsRef.current[p.id] = p.thumbnailDataUrl;
            await savePaperThumbnailToVault(p.id, p.thumbnailDataUrl);
          }
        }
      }
      for (const tpl of validated.customTemplates) {
        if (tpl.previewDataUrl) {
          await saveTemplatePreviewToVault(tpl.id, tpl.previewDataUrl);
        }
      }

      const leanValidatedExams = stripThumbnailsForLocalStorage(validated.exams);
      const removedExamIds: string[] = [];
      const removedTemplateIds: string[] = [];

      let nextExams: Exam[];
      let nextTpls: SheetTemplate[];

      if (mode === 'replace') {
        const incomingExamIds = new Set(leanValidatedExams.map((e) => sanitizeId(e.id)));
        const incomingTplIds = new Set(validated.customTemplates.map((t) => sanitizeId(t.id)));
        for (const oldEx of examsRef.current) {
          const normOld = sanitizeId(oldEx.id);
          if (!incomingExamIds.has(normOld)) {
            removedExamIds.push(oldEx.id);
            tombstonesRef.current.exams[normOld] = Date.now();
            clearExamDirty(oldEx.id);
          }
        }
        for (const oldTpl of templatesRef.current) {
          if (!oldTpl.isBuiltIn && !incomingTplIds.has(sanitizeId(oldTpl.id))) {
            removedTemplateIds.push(oldTpl.id);
            clearTemplateDirty(oldTpl.id);
          }
        }
        nextExams = leanValidatedExams;
        nextTpls = validated.customTemplates;
      } else {
        const examMap = new Map(examsRef.current.map((e) => [e.id, e]));
        for (const ex of leanValidatedExams) {
          examMap.set(ex.id, ex);
        }
        nextExams = Array.from(examMap.values());

        const tplMap = new Map(templatesRef.current.map((t) => [t.id, t]));
        for (const t of validated.customTemplates) {
          tplMap.set(t.id, t);
        }
        nextTpls = Array.from(tplMap.values());
      }

      for (const ex of leanValidatedExams) {
        delete tombstonesRef.current.exams[sanitizeId(ex.id)];
        for (const p of ex.papers) {
          delete tombstonesRef.current.papers[sanitizeId(p.id)];
        }
        markExamDirty(ex.id);
      }
      for (const t of validated.customTemplates) {
        markTemplateDirty(t.id);
      }
      persistDeletedTombstones(tombstonesRef.current);

      examsRef.current = nextExams;
      setExams(nextExams);
      setActiveExamId(validated.exams[0]?.id ?? (mode === 'replace' ? '' : examsRef.current[0]?.id ?? ''));

      templatesRef.current = nextTpls;
      setCustomTemplates(nextTpls);
      if (validated.savedClassRosters.length > 0 || mode === 'replace') {
        let nextClassRosters: SavedClassRoster[];
        if (mode === 'replace') {
          nextClassRosters = validated.savedClassRosters;
        } else {
          const clsMap = new Map(classRostersRef.current.map((c) => [c.id, c]));
          for (const c of validated.savedClassRosters) {
            clsMap.set(c.id, c);
          }
          nextClassRosters = Array.from(clsMap.values());
        }
        classRostersRef.current = nextClassRosters;
        setSavedClassRosters(nextClassRosters);
        persistSavedClassRosters(nextClassRosters);
      }
      refreshVaultStats();

      // Push restored items to cloud if signed in
      void runCloudTask(async (uid) => {
        for (const oldExId of removedExamIds) {
          await deleteExamFromCloud(oldExId, uid);
          delete tombstonesRef.current.exams[sanitizeId(oldExId)];
        }
        for (const oldTplId of removedTemplateIds) {
          await deleteTemplateFromCloud(oldTplId, uid);
        }
        persistDeletedTombstones(tombstonesRef.current);

        for (const ex of leanValidatedExams) {
          await pushExamToCloud(ex, uid);
          await pushPapersBatchToCloud(ex, ex.papers, uid, { skipParentEnsure: true });
          clearExamDirty(ex.id);
        }
        for (const t of validated.customTemplates) {
          await pushTemplateToCloud(t, uid);
          clearTemplateDirty(t.id);
        }
      });

      return {
        ok: true,
        examCount: validated.exams.length,
        templateCount: validated.customTemplates.length,
      };
    },
    [clearExamDirty, clearTemplateDirty, markExamDirty, markTemplateDirty, refreshVaultStats, runCloudTask]
  );

  return useMemo(
    () => ({
      exams,
      activeExam,
      activeExamId: activeExam?.id ?? '',
      setActiveExamId,
      customTemplates,
      allTemplates,
      savedClassRosters,
      examClassIdsMap,
      upsertSavedClassRoster,
      deleteSavedClassRoster,
      setExamClassRosterIds,
      vaultInfo,
      loadPaperThumbnail,
      cleanupVaultOrphans,
      dismissedAnomalies,
      dismissExamAnomaly,
      restoreExamAnomalies,
      cloudUser,
      authReady,
      signingIn,
      syncStatus,
      syncError,
      lastSyncedAt,
      signInWithGoogle,
      signOutCloud,
      syncNow,
      createExam,
      deleteExam,
      updateExamConfig,
      updateExamTemplate,
      upsertAnswerKey,
      upsertAnswerKeysBatch,
      applyAnomalyFix,
      deleteAnswerKey,
      saveGradedPaper,
      saveGradedPapersBatch,
      deleteGradedPaper,
      updatePaperDetails,
      updateExamRoster,
      upsertCustomTemplate,
      deleteCustomTemplate,
      exportBackupJson,
      importBackupJson,
    }),
    [
      exams,
      activeExam,
      customTemplates,
      allTemplates,
      savedClassRosters,
      examClassIdsMap,
      upsertSavedClassRoster,
      deleteSavedClassRoster,
      setExamClassRosterIds,
      vaultInfo,
      loadPaperThumbnail,
      cleanupVaultOrphans,
      dismissedAnomalies,
      dismissExamAnomaly,
      restoreExamAnomalies,
      cloudUser,
      authReady,
      signingIn,
      syncStatus,
      syncError,
      lastSyncedAt,
      signInWithGoogle,
      signOutCloud,
      syncNow,
      createExam,
      deleteExam,
      updateExamConfig,
      updateExamTemplate,
      upsertAnswerKey,
      upsertAnswerKeysBatch,
      applyAnomalyFix,
      deleteAnswerKey,
      saveGradedPaper,
      saveGradedPapersBatch,
      deleteGradedPaper,
      updatePaperDetails,
      updateExamRoster,
      upsertCustomTemplate,
      deleteCustomTemplate,
      exportBackupJson,
      importBackupJson,
    ]
  );
}
