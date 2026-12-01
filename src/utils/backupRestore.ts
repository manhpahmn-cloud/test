import type { Exam, SheetTemplate } from '../types/exam';

export interface WorkspaceBackupPayload {
  schemaVersion: 2;
  exportedAt: string;
  app: 'ChamThi2025';
  exams: Exam[];
  customTemplates: SheetTemplate[];
}

export function buildWorkspaceBackupPayload(
  exams: Exam[],
  customTemplates: SheetTemplate[]
): WorkspaceBackupPayload {
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    app: 'ChamThi2025',
    exams,
    customTemplates: customTemplates.filter((t) => !t.isBuiltIn),
  };
}

function isSafeId(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0 && val.length <= 128;
}

/**
 * Strictly validates an untrusted JSON backup file before merging/restoring into app state.
 */
export function validateWorkspaceBackupPayload(
  raw: unknown
): { ok: true; exams: Exam[]; customTemplates: SheetTemplate[] } | { ok: false; error: string } {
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
    cleanExams.push({
      id: ex.id.trim().replace(/[^a-zA-Z0-9_\-]/g, '_'),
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
      answerKeys: (ex.answerKeys as Exam['answerKeys']).slice(0, 50),
      papers: (ex.papers as Exam['papers']).slice(0, 1000),
      roster:
        ex.roster && typeof ex.roster === 'object' && !Array.isArray(ex.roster)
          ? (ex.roster as Record<string, string>)
          : undefined,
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

  return { ok: true, exams: cleanExams, customTemplates: cleanTemplates };
}

export function triggerBackupJsonDownload(exams: Exam[], customTemplates: SheetTemplate[]): string {
  const payload = buildWorkspaceBackupPayload(exams, customTemplates);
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
