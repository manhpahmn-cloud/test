import type { Exam, GradedPaper, SheetTemplate } from '../types/exam';

export function sanitizeId(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  return clean.length > 0 ? clean : `id_${Date.now()}`;
}

/**
 * Pure bidirectional merge between local workspace exams and cloud Firestore exams.
 * Preserves IndexedDB thumbnails (`vaultThumbs`) and prevents stale cloud documents
 * from overwriting local exams/papers that are still marked dirty (`dirtyExamIds`).
 */
export function mergeExamsLocalAndCloud(
  localExams: Exam[],
  cloudExams: Exam[],
  vaultThumbs: Record<string, string>,
  dirtyExamIds?: ReadonlySet<string>
): Exam[] {
  const byNormId = new Map<string, Exam>();
  for (const ex of localExams) {
    byNormId.set(sanitizeId(ex.id), ex);
  }

  for (const cex of cloudExams) {
    const normId = sanitizeId(cex.id);
    const existingLocal = byNormId.get(normId);
    const isDirty = Boolean(dirtyExamIds?.has(normId) || dirtyExamIds?.has(cex.id));

    const paperMap = new Map<string, GradedPaper>();
    if (existingLocal) {
      for (const lp of existingLocal.papers) {
        paperMap.set(sanitizeId(lp.id), lp);
      }
    }

    for (const cp of cex.papers) {
      const pNormId = sanitizeId(cp.id);
      const localPaper = paperMap.get(pNormId);
      const localThumb =
        vaultThumbs[cp.id] ??
        vaultThumbs[pNormId] ??
        localPaper?.thumbnailDataUrl;

      if (isDirty && localPaper) {
        // Keep un-synced local paper edits while ensuring thumbnail is preserved
        paperMap.set(pNormId, {
          ...localPaper,
          thumbnailDataUrl: localThumb,
        });
      } else {
        paperMap.set(pNormId, {
          ...cp,
          thumbnailDataUrl: localThumb,
        });
      }
    }

    const baseExam = isDirty && existingLocal ? existingLocal : cex;
    byNormId.set(normId, {
      ...baseExam,
      id: existingLocal?.id ?? cex.id,
      papers: Array.from(paperMap.values()).sort(
        (a, b) => new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime()
      ),
    });
  }

  return Array.from(byNormId.values());
}

/**
 * Pure bidirectional merge between local custom templates and cloud templates.
 */
export function mergeTemplatesLocalAndCloud(
  localTemplates: SheetTemplate[],
  cloudTemplates: SheetTemplate[],
  dirtyTemplateIds?: ReadonlySet<string>
): SheetTemplate[] {
  const byNormId = new Map<string, SheetTemplate>();
  for (const t of localTemplates) {
    if (!t.isBuiltIn) {
      byNormId.set(sanitizeId(t.id), t);
    }
  }

  for (const ct of cloudTemplates) {
    if (ct.isBuiltIn) continue;
    const normId = sanitizeId(ct.id);
    const existingLocal = byNormId.get(normId);
    const isDirty = Boolean(dirtyTemplateIds?.has(normId) || dirtyTemplateIds?.has(ct.id));
    if (isDirty && existingLocal) {
      continue;
    }
    byNormId.set(normId, {
      ...ct,
      id: existingLocal?.id ?? ct.id,
      previewDataUrl: existingLocal?.previewDataUrl,
    });
  }

  return Array.from(byNormId.values()).filter((t) => !t.isBuiltIn);
}
