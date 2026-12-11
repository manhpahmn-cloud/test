import type { Exam, SavedClassRoster, SheetTemplate } from '../types/exam';

export type BackupRestoreMode = 'merge' | 'replace';

export interface WorkspaceBackupPayload {
  schemaVersion: 2;
  exportedAt: string;
  app: 'ChamThi2025';
  exams: Exam[];
  customTemplates: SheetTemplate[];
  savedClassRosters?: SavedClassRoster[];
}

export function buildWorkspaceBackupPayload(
  exams: Exam[],
  customTemplates: SheetTemplate[],
  savedClassRosters: SavedClassRoster[] = []
): WorkspaceBackupPayload {
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    app: 'ChamThi2025',
    exams,
    customTemplates: customTemplates.filter((t) => !t.isBuiltIn),
    savedClassRosters,
  };
}

function isSafeId(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0 && val.length <= 128;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeRoster(raw: unknown): Record<string, string> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const clean: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 500) break;
    const key = k.trim().slice(0, 32);
    if (!key || FORBIDDEN_RECORD_KEYS.has(key) || typeof v !== 'string') continue;
    clean[key] = v.trim().slice(0, 160);
    count += 1;
  }
  return count > 0 ? clean : undefined;
}

function sanitizeAnswerKeys(rawList: unknown[]): Exam['answerKeys'] {
  const clean: Exam['answerKeys'] = [];
  for (const item of rawList.slice(0, 50)) {
    if (!isPlainObject(item) || typeof item.code !== 'string') continue;
    const code = item.code.trim().slice(0, 32);
    if (!code) continue;
    clean.push({
      code,
      part1: isPlainObject(item.part1)
        ? (item.part1 as Exam['answerKeys'][number]['part1'])
        : {},
      part2: isPlainObject(item.part2)
        ? (item.part2 as Exam['answerKeys'][number]['part2'])
        : {},
      part3: isPlainObject(item.part3)
        ? (item.part3 as Exam['answerKeys'][number]['part3'])
        : {},
    });
  }
  return clean;
}

function sanitizePapers(rawList: unknown[], examId: string): Exam['papers'] {
  const clean: Exam['papers'] = [];
  for (const item of rawList.slice(0, 1000)) {
    if (!isPlainObject(item) || !isSafeId(item.id)) continue;
    if (!isPlainObject(item.detected) || !isPlainObject(item.breakdown)) continue;
    const rawPart4 = Number(item.part4Score);
    const part4Score = Number.isFinite(rawPart4) ? Math.max(0, Math.min(10, rawPart4)) : 0;
    const source =
      item.studentNameSource === 'roster' ||
      item.studentNameSource === 'ai' ||
      item.studentNameSource === 'manual' ||
      item.studentNameSource === 'none'
        ? item.studentNameSource
        : 'none';

    clean.push({
      id: item.id.trim().replace(/[^a-zA-Z0-9_\-]/g, '_'),
      examId,
      sbd: typeof item.sbd === 'string' ? item.sbd.slice(0, 32) : '',
      studentName:
        typeof item.studentName === 'string' && item.studentName.trim()
          ? item.studentName.trim().slice(0, 160)
          : undefined,
      studentNameSource: source,
      examCode: typeof item.examCode === 'string' ? item.examCode.slice(0, 32) : '',
      templateIdUsed:
        typeof item.templateIdUsed === 'string' && /^[a-zA-Z0-9_\-]+$/.test(item.templateIdUsed)
          ? item.templateIdUsed
          : undefined,
      scannedAt:
        typeof item.scannedAt === 'string' && item.scannedAt.trim()
          ? item.scannedAt.slice(0, 64)
          : new Date().toISOString(),
      part4Score,
      detected: item.detected as unknown as Exam['papers'][number]['detected'],
      breakdown: item.breakdown as unknown as Exam['papers'][number]['breakdown'],
      thumbnailDataUrl:
        typeof item.thumbnailDataUrl === 'string' && item.thumbnailDataUrl.startsWith('data:image/')
          ? item.thumbnailDataUrl
          : undefined,
    });
  }
  return clean;
}

/**
 * Strictly validates an untrusted JSON backup file before merging/restoring into app state.
 */
export function validateWorkspaceBackupPayload(
  raw: unknown
):
  | {
      ok: true;
      exams: Exam[];
      customTemplates: SheetTemplate[];
      savedClassRosters: SavedClassRoster[];
    }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Tệp sao lưu không đúng định dạng JSON hợp lệ.' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.app !== undefined && obj.app !== 'ChamThi2025') {
    return { ok: false, error: 'Tệp sao lưu không thuộc ứng dụng Chấm Thi 2025.' };
  }
  if (!Array.isArray(obj.exams)) {
    return { ok: false, error: 'Tệp sao lưu thiếu danh sách kỳ thi (exams).' };
  }
  if (obj.exams.length > 200) {
    return { ok: false, error: 'Tệp sao lưu vượt quá giới hạn tối đa 200 kỳ thi.' };
  }

  const cleanExams: Exam[] = [];
  for (let i = 0; i < obj.exams.length; i++) {
    const ex = obj.exams[i] as Record<string, unknown>;
    if (!ex || typeof ex !== 'object') {
      return { ok: false, error: `Kỳ thi thứ ${i + 1} trong tệp sao lưu bị lỗi cấu trúc.` };
    }
    if (!isSafeId(ex.id) || typeof ex.name !== 'string' || !ex.name.trim()) {
      return { ok: false, error: `Kỳ thi thứ ${i + 1} thiếu mã hoặc tên hợp lệ.` };
    }
    if (!ex.config || typeof ex.config !== 'object') {
      return { ok: false, error: `Kỳ thi "${ex.name}" thiếu cấu hình thang điểm.` };
    }
    if (!Array.isArray(ex.answerKeys) || !Array.isArray(ex.papers)) {
      return { ok: false, error: `Kỳ thi "${ex.name}" thiếu dữ liệu đáp án hoặc bài chấm.` };
    }

    const cfg = ex.config as Record<string, unknown>;
    const normalizedExamId = ex.id.trim().replace(/[^a-zA-Z0-9_\-]/g, '_');
    cleanExams.push({
      id: normalizedExamId,
      name: ex.name.trim().slice(0, 200),
      subject: typeof ex.subject === 'string' && ex.subject.trim() ? ex.subject.trim().slice(0, 120) : 'Tổng hợp',
      date:
        typeof ex.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ex.date)
          ? ex.date
          : new Date().toISOString().slice(0, 10),
      presetId: typeof ex.presetId === 'string' && ex.presetId.trim() ? ex.presetId.slice(0, 64) : 'custom',
      templateId:
        typeof ex.templateId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(ex.templateId)
          ? ex.templateId
          : 'auto',
      config: {
        part1Count: Math.max(0, Math.min(120, Math.round(Number(cfg.part1Count) || 0))),
        part1PointsPerQ: Math.max(0, Math.min(10, Number(cfg.part1PointsPerQ) || 0.25)),
        part2Count: Math.max(0, Math.min(20, Math.round(Number(cfg.part2Count) || 0))),
        part2MaxPointsPerQ: Math.max(0, Math.min(10, Number(cfg.part2MaxPointsPerQ) || 1)),
        part3Count: Math.max(0, Math.min(20, Math.round(Number(cfg.part3Count) || 0))),
        part3PointsPerQ: Math.max(0, Math.min(10, Number(cfg.part3PointsPerQ) || 0.5)),
        includePart4Essay: Boolean(cfg.includePart4Essay),
        part4MaxPoints: Math.max(0, Math.min(10, Number(cfg.part4MaxPoints) || 0)),
      },
      answerKeys: sanitizeAnswerKeys(ex.answerKeys),
      papers: sanitizePapers(ex.papers, normalizedExamId),
      roster: sanitizeRoster(ex.roster),
    });
  }

  const cleanTemplates: SheetTemplate[] = [];
  if (Array.isArray(obj.customTemplates)) {
    for (const rawTpl of obj.customTemplates.slice(0, 30)) {
      const t = rawTpl as Record<string, unknown>;
      if (
        t &&
        typeof t === 'object' &&
        isSafeId(t.id) &&
        typeof t.name === 'string' &&
        t.name.trim() &&
        t.geometry &&
        typeof t.geometry === 'object'
      ) {
        const geom = t.geometry as SheetTemplate['geometry'];
        if (Array.isArray(geom.part1Blocks)) {
          cleanTemplates.push({
            id: t.id.trim().replace(/[^a-zA-Z0-9_\-]/g, '_'),
            name: t.name.trim().slice(0, 160),
            description: typeof t.description === 'string' ? t.description.slice(0, 400) : '',
            isBuiltIn: false,
            aspectRatio:
              typeof t.aspectRatio === 'number' && Number.isFinite(t.aspectRatio)
                ? Math.max(0.5, Math.min(2.5, t.aspectRatio))
                : 1.414,
            fiducialStyle:
              t.fiducialStyle === 'cv1239_ten_squares' ||
              t.fiducialStyle === 'four_corners_black' ||
              t.fiducialStyle === 'page_frame'
                ? t.fiducialStyle
                : 'four_corners_black',
            geometry: geom,
            previewDataUrl:
              typeof t.previewDataUrl === 'string' && t.previewDataUrl.startsWith('data:image/')
                ? t.previewDataUrl
                : undefined,
            createdAt: typeof t.createdAt === 'string' ? t.createdAt : new Date().toISOString(),
          });
        }
      }
    }
  }

  const cleanClassRosters: SavedClassRoster[] = [];
  if (Array.isArray(obj.savedClassRosters)) {
    for (const rawCls of obj.savedClassRosters.slice(0, 100)) {
      if (!isPlainObject(rawCls) || !isSafeId(rawCls.id)) continue;
      if (typeof rawCls.name !== 'string' || !rawCls.name.trim()) continue;
      const students = sanitizeRoster(rawCls.students) ?? {};
      cleanClassRosters.push({
        id: rawCls.id.trim().replace(/[^a-zA-Z0-9_\-]/g, '_'),
        name: rawCls.name.trim().slice(0, 120),
        students,
        updatedAt:
          typeof rawCls.updatedAt === 'string' && rawCls.updatedAt.trim()
            ? rawCls.updatedAt.slice(0, 64)
            : new Date().toISOString(),
      });
    }
  }

  return {
    ok: true,
    exams: cleanExams,
    customTemplates: cleanTemplates,
    savedClassRosters: cleanClassRosters,
  };
}

export function triggerBackupJsonDownload(
  exams: Exam[],
  customTemplates: SheetTemplate[],
  savedClassRosters: SavedClassRoster[] = []
): string {
  const payload = buildWorkspaceBackupPayload(exams, customTemplates, savedClassRosters);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const datePart = new Date().toISOString().slice(0, 10);
  const filename = `ChamThi2025_Backup_${datePart}.json`;
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return filename;
}
