import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import type {
  AnswerKey,
  AnswerKeyAnomaly,
  CloudSyncStatus,
  Exam,
  ExamConfig,
  GradedPaper,
  SheetTemplate,
} from '../types/exam';
import { createInitialSeedExams } from '../data/presets';
import { applyAnswerKeyAnomalyFix, gradeSheet } from '../omr/scoring';
import { type BatchDuplicatePolicy, mergeBatchIntoPapers } from '../omr/batch';
import { CV1239_BUILT_IN_TEMPLATE } from '../omr/customTemplates';
import { auth, googleProvider } from '../firebase';
import {
  deleteExamFromCloud,
  deletePaperFromCloud,
  deleteTemplateFromCloud,
  fetchUserCloudWorkspace,
  pushExamToCloud,
  pushPaperToCloud,
  pushTemplateToCloud,
  subscribeUserCloudChanges,
} from '../utils/cloudSync';
import {
  mergeExamsLocalAndCloud,
  mergeTemplatesLocalAndCloud,
  sanitizeId,
} from '../utils/cloudMerge';
import {
  deletePaperThumbnailFromVault,
  deleteTemplatePreviewFromVault,
  estimateVaultUsageInfo,
  loadAllPaperThumbnailsFromVault,
  loadAllTemplatePreviewsFromVault,
  savePaperThumbnailToVault,
  saveTemplatePreviewToVault,
} from '../utils/mediaVault';
import { triggerBackupJsonDownload, validateWorkspaceBackupPayload } from '../utils/backupRestore';
import { lookupRosterName } from '../utils/excelExport';
import { buildUpdatedPaperWithRegrade, type PaperQuickEditPatch } from '../utils/rosterUtils';

const STORAGE_KEY_EXAMS = 'chamthi2025_exams_v1';
const STORAGE_KEY_TEMPLATES = 'chamthi2025_custom_templates_v1';
const STORAGE_KEY_DIRTY = 'chamthi2025_dirty_sync_v1';

interface DirtySyncPayload {
  exams: string[];
  templates: string[];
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

export function useExamStore() {
  const [exams, setExams] = useState<Exam[]>(() => loadExams());
  const [customTemplates, setCustomTemplates] = useState<SheetTemplate[]>(() =>
    loadCustomTemplates()
  );
  const [activeExamId, setActiveExamId] = useState<string>(() => {
    const initial = loadExams();
    return initial[0]?.id ?? '';
  });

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

  // 1. Hydrate durable thumbnails & template previews from IndexedDB on boot
  useEffect(() => {
    let active = true;
    void (async () => {
      const [paperThumbs, tplPreviews] = await Promise.all([
        loadAllPaperThumbnailsFromVault(),
        loadAllTemplatePreviewsFromVault(),
      ]);
      if (!active) return;

      // Migrate any legacy thumbnails that may still sit in localStorage into IndexedDB
      const currentExams = examsRef.current;
      for (const ex of currentExams) {
        for (const p of ex.papers) {
          if (p.thumbnailDataUrl && !paperThumbs[p.id]) {
            paperThumbs[p.id] = p.thumbnailDataUrl;
            void savePaperThumbnailToVault(p.id, p.thumbnailDataUrl);
          }
        }
      }
      vaultThumbsRef.current = paperThumbs;

      if (Object.keys(paperThumbs).length > 0) {
        setExams((prev) =>
          prev.map((ex) => ({
            ...ex,
            papers: ex.papers.map((p) =>
              !p.thumbnailDataUrl && paperThumbs[p.id]
                ? { ...p, thumbnailDataUrl: paperThumbs[p.id] }
                : p
            ),
          }))
        );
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

  // 2. Persist lightweight metadata to localStorage (thumbnails stay strictly in IndexedDB!)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_EXAMS, JSON.stringify(stripThumbnailsForLocalStorage(exams)));
    } catch {
      // ignore
    }
  }, [exams]);

  useEffect(() => {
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

  // Pull latest cloud workspace & merge with local, pushing dirty & missing local items first when requested
  const pullAndMergeCloud = useCallback(
    async (uid: string, pushLocalChangesToCloud = false) => {
      await enqueueCloudOp(async () => {
        setSyncStatus('syncing');
        setSyncError('');
        try {
          const cloud = await fetchUserCloudWorkspace(uid);
          const cloudExamById = new Map(cloud.exams.map((e) => [sanitizeId(e.id), e]));
          const cloudTplIds = new Set(cloud.templates.map((t) => sanitizeId(t.id)));

          let pushedAnything = false;
          if (pushLocalChangesToCloud) {
            for (const localEx of examsRef.current) {
              const normExId = sanitizeId(localEx.id);
              const existingCloudExam = cloudExamById.get(normExId);
              const isExamDirty = dirtyExamIdsRef.current.has(normExId);

              if (!existingCloudExam || isExamDirty) {
                await pushExamToCloud(localEx, uid);
                pushedAnything = true;
                const cloudPaperIds = new Set(
                  (existingCloudExam?.papers ?? []).map((p) => sanitizeId(p.id))
                );
                for (const p of localEx.papers) {
                  if (isExamDirty || !cloudPaperIds.has(sanitizeId(p.id))) {
                    await pushPaperToCloud(localEx, p, uid);
                  }
                }
                dirtyExamIdsRef.current.delete(normExId);
              } else {
                const cloudPaperIds = new Set(
                  existingCloudExam.papers.map((p) => sanitizeId(p.id))
                );
                for (const p of localEx.papers) {
                  if (!cloudPaperIds.has(sanitizeId(p.id))) {
                    await pushPaperToCloud(localEx, p, uid);
                    pushedAnything = true;
                  }
                }
              }
            }

            for (const localTpl of templatesRef.current) {
              if (localTpl.isBuiltIn) continue;
              const normTplId = sanitizeId(localTpl.id);
              if (!cloudTplIds.has(normTplId) || dirtyTplIdsRef.current.has(normTplId)) {
                await pushTemplateToCloud(localTpl, uid);
                dirtyTplIdsRef.current.delete(normTplId);
                pushedAnything = true;
              }
            }

            persistDirtySyncIds(dirtyExamIdsRef.current, dirtyTplIdsRef.current);
          }

          const refreshed = pushedAnything ? await fetchUserCloudWorkspace(uid) : cloud;

          const nextExams = mergeExamsLocalAndCloud(
            examsRef.current,
            refreshed.exams,
            vaultThumbsRef.current,
            dirtyExamIdsRef.current
          );
          examsRef.current = nextExams;
          setExams(nextExams);

          const nextTpls = mergeTemplatesLocalAndCloud(
            templatesRef.current,
            refreshed.templates,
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
    cloudUserRef.current = null;
    setCloudUser(null);
    setSyncStatus('offline');
    setSyncError('');
  }, []);

  const allTemplates = useMemo<SheetTemplate[]>(
    () => [CV1239_BUILT_IN_TEMPLATE, ...customTemplates],
    [customTemplates]
  );

  const activeExam = exams.find((e) => e.id === activeExamId) ?? exams[0] ?? null;

  const createExam = useCallback(
    (payload: {
      name: string;
      subject: string;
      date: string;
      presetId: string;
      templateId?: string;
      config: ExamConfig;
      initialKey: AnswerKey;
    }) => {
      const id = `exam-${Date.now()}`;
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
      };
      const nextExams = [newExam, ...examsRef.current];
      examsRef.current = nextExams;
      setExams(nextExams);
      setActiveExamId(id);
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
      const target = examsRef.current.find((e) => e.id === examId);
      if (target) {
        for (const p of target.papers) {
          delete vaultThumbsRef.current[p.id];
          void deletePaperThumbnailFromVault(p.id);
        }
        refreshVaultStats();
      }
      const nextExams = examsRef.current.filter((e) => e.id !== examId);
      examsRef.current = nextExams;
      setExams(nextExams);
      setActiveExamId((cur) => (cur === examId ? (nextExams[0]?.id ?? '') : cur));
      clearExamDirty(examId);
      void runCloudTask((uid) => deleteExamFromCloud(examId, uid));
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
          for (const p of snapshotExam.papers) {
            await pushPaperToCloud(snapshotExam, p, uid);
          }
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
          for (const p of regradedPapers) {
            await pushPaperToCloud(snapshotExam, p, uid);
          }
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
          for (const p of snapshotExam.papers) {
            await pushPaperToCloud(snapshotExam, p, uid);
          }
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
      const finalPaper: GradedPaper = { ...paper, id: targetId };

      if (finalPaper.thumbnailDataUrl) {
        vaultThumbsRef.current[targetId] = finalPaper.thumbnailDataUrl;
        void savePaperThumbnailToVault(targetId, finalPaper.thumbnailDataUrl).then(refreshVaultStats);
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
      markExamDirty(examId);
      void runCloudTask(
        (uid) => pushPaperToCloud(snapshotExam, finalPaper, uid),
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, refreshVaultStats, runCloudTask]
  );

  const saveGradedPapersBatch = useCallback(
    (examId: string, batchPapers: GradedPaper[], policy: BatchDuplicatePolicy = 'overwrite') => {
      if (batchPapers.length === 0) return;

      for (const p of batchPapers) {
        if (p.thumbnailDataUrl) {
          vaultThumbsRef.current[p.id] = p.thumbnailDataUrl;
          void savePaperThumbnailToVault(p.id, p.thumbnailDataUrl);
        }
      }
      setTimeout(refreshVaultStats, 300);

      let parentExam: Exam | null = null;
      let mergedPapers: GradedPaper[] = [];
      const nextExams = examsRef.current.map((ex) => {
        if (ex.id !== examId) return ex;
        mergedPapers = mergeBatchIntoPapers(ex.papers, batchPapers, policy);
        parentExam = { ...ex, papers: mergedPapers };
        return parentExam;
      });

      examsRef.current = nextExams;
      setExams(nextExams);
      if (!parentExam) return;

      const snapshotExam: Exam = parentExam;
      markExamDirty(examId);
      void runCloudTask(
        async (uid) => {
          await pushExamToCloud(snapshotExam, uid);
          for (const p of batchPapers) {
            const finalDoc =
              mergedPapers.find(
                (m) => m.id === p.id || (m.sbd === p.sbd && m.examCode === p.examCode)
              ) ?? p;
            await pushPaperToCloud(snapshotExam, finalDoc, uid);
          }
        },
        () => clearExamDirty(examId)
      );
    },
    [clearExamDirty, markExamDirty, refreshVaultStats, runCloudTask]
  );

  const deleteGradedPaper = useCallback(
    (examId: string, paperId: string) => {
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
      void runCloudTask((uid) => deletePaperFromCloud(examId, paperId, uid));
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
          for (const p of updatedPapers) {
            await pushPaperToCloud(snapshotExam, p, uid);
          }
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

  const exportBackupJson = useCallback(() => {
    return triggerBackupJsonDownload(examsRef.current, templatesRef.current);
  }, []);

  const importBackupJson = useCallback(
    async (
      rawJsonText: string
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
      refreshVaultStats();

      const examMap = new Map(examsRef.current.map((e) => [e.id, e]));
      for (const ex of validated.exams) {
        examMap.set(ex.id, ex);
        markExamDirty(ex.id);
      }
      const nextExams = Array.from(examMap.values());
      examsRef.current = nextExams;
      setExams(nextExams);
      if (validated.exams[0]) {
        setActiveExamId(validated.exams[0].id);
      }

      const tplMap = new Map(templatesRef.current.map((t) => [t.id, t]));
      for (const t of validated.customTemplates) {
        tplMap.set(t.id, t);
        markTemplateDirty(t.id);
      }
      const nextTpls = Array.from(tplMap.values());
      templatesRef.current = nextTpls;
      setCustomTemplates(nextTpls);

      // Push restored items to cloud if signed in
      void runCloudTask(async (uid) => {
        for (const ex of validated.exams) {
          await pushExamToCloud(ex, uid);
          for (const p of ex.papers) {
            await pushPaperToCloud(ex, p, uid);
          }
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

  return {
    exams,
    activeExam,
    activeExamId: activeExam?.id ?? '',
    setActiveExamId,
    customTemplates,
    allTemplates,
    vaultInfo,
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
  };
}
