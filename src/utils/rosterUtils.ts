import type {
  DetectedSheetData,
  Exam,
  ExamConfig,
  GradedPaper,
  Part1Choice,
  Part2Choice,
  Part2SubKey,
  SavedClassRoster,
  StudentNameSource,
} from '../types/exam';
import { BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID } from '../omr/standardTemplates';
import { computeExamStats, gradeSheet, splitPart3ToColumns } from '../omr/scoring';

/**
 * Normalizes a Vietnamese exam registration number (SBD) while preserving leading zeros.
 */
export function normalizeSbd(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .trim()
    .replace(/[\s.\-_]/g, '')
    .replace(/[^0-9?]/g, '');
}

/**
 * Matches a detected SBD against a class roster (exact match first, then numeric-value match ignoring leading zeros).
 */
export function lookupRosterName(roster: Record<string, string> | undefined, sbd: string): string | null {
  if (!roster) return null;
  const clean = normalizeSbd(sbd);
  if (!clean || clean.includes('?')) return null;

  if (roster[clean]) return roster[clean];

  const stripped = clean.replace(/^0+/, '');
  if (!stripped) return null;
  for (const [key, name] of Object.entries(roster)) {
    if (key.replace(/^0+/, '') === stripped) {
      return name;
    }
  }
  return null;
}

export interface MissingStudent {
  sbd: string;
  name: string;
}

export interface RosterProgressSummary {
  totalStudents: number;
  gradedFromRosterCount: number;
  missingStudents: MissingStudent[];
  unlistedPapers: GradedPaper[];
}

export type PaperIssueCode =
  | 'duplicate_sbd'
  | 'missing_key'
  | 'invalid_sbd'
  | 'unlisted_sbd'
  | 'scan_warning';

export interface PaperIssue {
  code: PaperIssueCode;
  label: string;
  severity: 'error' | 'warning';
}

export interface PaperAuditRecord {
  paper: GradedPaper;
  issues: PaperIssue[];
  canonicalSbd: string;
  duplicateGroupSize: number;
  hasCriticalIssue: boolean;
}

export interface ExamReviewSummary {
  totalFlagged: number;
  recordsByPaperId: Record<string, PaperAuditRecord>;
  flaggedRecords: PaperAuditRecord[];
  countsByType: Record<PaperIssueCode, number>;
}

function canonicalSbdKey(raw: string): string {
  if (!raw || raw.includes('?')) return '';
  const clean = normalizeSbd(raw);
  if (!clean) return '';
  const stripped = clean.replace(/^0+/, '');
  return stripped || '0';
}

/**
 * Parses quick-pasted Vietnamese class roster text (copied from Excel, Word, or Zalo).
 * Supports lines such as:
 *   - "24010589\tNguyễn Văn An"
 *   - "24010589 - Nguyễn Văn An"
 *   - "1\t24010589\tNguyễn Văn An"
 *   - "24010589, Nguyễn Văn An"
 */
export function parseRosterText(rawText: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = rawText.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1. Tab-separated (pasted directly from Excel/Google Sheets)
    if (line.includes('\t')) {
      const cells = line.split('\t').map((c) => c.trim()).filter(Boolean);
      if (cells.length >= 2) {
        // Handle "STT | SBD | Họ tên" vs "SBD | Họ tên" vs "SBD | Họ đệm | Tên"
        let sbdIdx = 0;
        if (cells.length >= 3 && /^\d{1,3}$/.test(cells[0]) && /^\d{4,}$/.test(normalizeSbd(cells[1]))) {
          sbdIdx = 1;
        }
        const sbd = normalizeSbd(cells[sbdIdx]);
        const name = cells.slice(sbdIdx + 1).join(' ').replace(/\s+/g, ' ').trim();
        if (sbd.length >= 2 && name && !/^họ\s*(và\s*)?tên$/i.test(name)) {
          result[sbd] = name;
          continue;
        }
      }
    }

    // 2. Delimiter-separated: "SBD - Name", "SBD : Name", "SBD, Name", "SBD; Name"
    const delimMatch = line.match(/^(?:\d{1,3}[.)]\s+)?([0-9.\-_]{2,14})\s*[-–—:,;|]\s*(.+)$/);
    if (delimMatch) {
      const sbd = normalizeSbd(delimMatch[1]);
      const name = delimMatch[2].replace(/\s+/g, ' ').trim();
      if (sbd.length >= 2 && name) {
        result[sbd] = name;
        continue;
      }
    }

    // 3. Space-separated: "24010589 Nguyễn Văn An"
    const spaceMatch = line.match(/^([0-9]{3,14})\s+([\p{L}].+)$/u);
    if (spaceMatch) {
      const sbd = normalizeSbd(spaceMatch[1]);
      const name = spaceMatch[2].replace(/\s+/g, ' ').trim();
      if (sbd.length >= 3 && name) {
        result[sbd] = name;
      }
    }
  }

  return result;
}

/**
 * Compares the exam's class roster against graded papers to track attendance / missing papers.
 */
export function computeRosterProgress(
  roster: Record<string, string> | undefined,
  papers: GradedPaper[]
): RosterProgressSummary {
  if (!roster || Object.keys(roster).length === 0) {
    return {
      totalStudents: 0,
      gradedFromRosterCount: 0,
      missingStudents: [],
      unlistedPapers: [],
    };
  }

  const gradedKeys = new Set<string>();
  for (const p of papers) {
    const key = canonicalSbdKey(p.sbd);
    if (key) gradedKeys.add(key);
  }

  const rosterKeys = new Set<string>();
  const missingStudents: MissingStudent[] = [];
  let gradedFromRosterCount = 0;

  const sortedEntries = Object.entries(roster).sort(([a], [b]) =>
    a.localeCompare(b, undefined, { numeric: true })
  );

  for (const [sbd, name] of sortedEntries) {
    const key = canonicalSbdKey(sbd);
    if (key) rosterKeys.add(key);
    if (key && gradedKeys.has(key)) {
      gradedFromRosterCount += 1;
    } else {
      missingStudents.push({ sbd, name });
    }
  }

  const unlistedPapers = papers.filter((p) => {
    const key = canonicalSbdKey(p.sbd);
    return !key || !rosterKeys.has(key);
  });

  return {
    totalStudents: sortedEntries.length,
    gradedFromRosterCount,
    missingStudents,
    unlistedPapers,
  };
}

export function isPhachSheetPaper(
  paper: Pick<GradedPaper, 'templateIdUsed' | 'detected'>
): boolean {
  return (
    paper.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
    paper.detected?.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
    Boolean(paper.detected?.soPhach)
  );
}

/**
 * Audits every graded paper in an exam to flag duplicate SBDs, missing/invalid exam codes,
 * unclear/unlisted SBDs, and OMR scan warnings (faint or double-filled bubbles).
 * NOTE: On cut-off (rọc phách) sheets, Số phách is shared across all papers in the same
 * exam room/bundle, so it is NEVER flagged as a duplicate SBD.
 */
export function auditExamPapers(exam: Exam): ExamReviewSummary {
  const countsByType: Record<PaperIssueCode, number> = {
    duplicate_sbd: 0,
    missing_key: 0,
    invalid_sbd: 0,
    unlisted_sbd: 0,
    scan_warning: 0,
  };

  const sbdCounts = new Map<string, number>();
  for (const paper of exam.papers) {
    if (isPhachSheetPaper(paper)) continue;
    const key = canonicalSbdKey(paper.sbd);
    if (key) {
      sbdCounts.set(key, (sbdCounts.get(key) ?? 0) + 1);
    }
  }

  const validKeyCodes = new Set(exam.answerKeys.map((k) => k.code));
  const hasRoster = Boolean(exam.roster && Object.keys(exam.roster).length > 0);
  const rosterKeys = new Set<string>();
  if (exam.roster) {
    for (const sbd of Object.keys(exam.roster)) {
      const key = canonicalSbdKey(sbd);
      if (key) rosterKeys.add(key);
    }
  }

  const recordsByPaperId: Record<string, PaperAuditRecord> = {};
  const flaggedRecords: PaperAuditRecord[] = [];

  for (const paper of exam.papers) {
    const issues: PaperIssue[] = [];
    const isPhachPaper = isPhachSheetPaper(paper);
    const canonicalSbd = isPhachPaper ? '' : canonicalSbdKey(paper.sbd);
    const duplicateGroupSize =
      !isPhachPaper && canonicalSbd ? sbdCounts.get(canonicalSbd) ?? 0 : 0;

    if (duplicateGroupSize >= 2) {
      issues.push({
        code: 'duplicate_sbd',
        label: `Trùng SBD (${duplicateGroupSize} bài)`,
        severity: 'error',
      });
      countsByType.duplicate_sbd += 1;
    }

    const codeClean = (paper.examCode ?? '').trim();
    if (!codeClean || codeClean.includes('?') || !validKeyCodes.has(codeClean)) {
      issues.push({
        code: 'missing_key',
        label:
          codeClean && !codeClean.includes('?')
            ? `Thiếu đáp án mã ${codeClean}`
            : 'Thiếu hoặc mờ mã đề',
        severity: 'error',
      });
      countsByType.missing_key += 1;
    }

    const trimmedSbd = (paper.sbd ?? '').trim();
    const rawDigits = normalizeSbd(trimmedSbd);
    const isInvalidSbd = isPhachPaper
      ? !trimmedSbd || trimmedSbd.includes('?')
      : !trimmedSbd || trimmedSbd.includes('?') || rawDigits.length < 2;
    if (isInvalidSbd) {
      issues.push({
        code: 'invalid_sbd',
        label: isPhachPaper ? 'Chưa có Số phách' : 'SBD chưa rõ',
        severity: 'warning',
      });
      countsByType.invalid_sbd += 1;
    } else if (!isPhachPaper && hasRoster && (!canonicalSbd || !rosterKeys.has(canonicalSbd))) {
      issues.push({
        code: 'unlisted_sbd',
        label: 'Ngoài danh sách lớp',
        severity: 'warning',
      });
      countsByType.unlisted_sbd += 1;
    }

    const warningCount = paper.detected?.warnings?.length ?? 0;
    if (warningCount > 0) {
      issues.push({
        code: 'scan_warning',
        label: `${warningCount} cảnh báo tô mờ/đúp`,
        severity: 'warning',
      });
      countsByType.scan_warning += 1;
    }

    const hasCriticalIssue = issues.some((i) => i.severity === 'error');
    const record: PaperAuditRecord = {
      paper,
      issues,
      canonicalSbd,
      duplicateGroupSize,
      hasCriticalIssue,
    };
    recordsByPaperId[paper.id] = record;
    if (issues.length > 0) {
      flaggedRecords.push(record);
    }
  }

  // Sort flagged records: critical issues (duplicate SBD, missing key) first, grouped cleanly by SBD for duplicates
  flaggedRecords.sort((a, b) => {
    const aDup = a.duplicateGroupSize >= 2 ? 1 : 0;
    const bDup = b.duplicateGroupSize >= 2 ? 1 : 0;
    if (aDup !== bDup) return bDup - aDup;
    if (aDup === 1 && a.canonicalSbd !== b.canonicalSbd) {
      return a.canonicalSbd.localeCompare(b.canonicalSbd, undefined, { numeric: true });
    }
    if (a.hasCriticalIssue !== b.hasCriticalIssue) {
      return a.hasCriticalIssue ? -1 : 1;
    }
    return new Date(b.paper.scannedAt).getTime() - new Date(a.paper.scannedAt).getTime();
  });

  return {
    totalFlagged: flaggedRecords.length,
    recordsByPaperId,
    flaggedRecords,
    countsByType,
  };
}

export interface PaperQuickEditPatch {
  sbd?: string;
  studentName?: string;
  examCode?: string;
  part4Score?: number;
  part1Overrides?: Record<number, Part1Choice | 'MULTI' | null>;
  part2Overrides?: Record<number, Partial<Record<Part2SubKey, Part2Choice | 'MULTI' | null>>>;
  part3Overrides?: Record<number, string>;
  clearScanWarnings?: boolean;
}

const P2_SUB_KEYS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

/**
 * Counts how many individual questions (Part I, Part II, Part III) differ between two DetectedSheetData objects.
 */
export function countAnswerDiffs(
  original: DetectedSheetData,
  updated: DetectedSheetData,
  config: ExamConfig
): number {
  let diffs = 0;

  for (let q = 1; q <= config.part1Count; q++) {
    const a = original.part1?.[q] ?? null;
    const b = updated.part1?.[q] ?? null;
    if (a !== b) diffs += 1;
  }

  for (let q = 1; q <= config.part2Count; q++) {
    const origQ = original.part2?.[q] ?? {};
    const nextQ = updated.part2?.[q] ?? {};
    const changed = P2_SUB_KEYS.some((sub) => (origQ[sub] ?? null) !== (nextQ[sub] ?? null));
    if (changed) diffs += 1;
  }

  for (let q = 1; q <= config.part3Count; q++) {
    const a = (original.part3?.[q] ?? '').trim();
    const b = (updated.part3?.[q] ?? '').trim();
    if (a !== b) diffs += 1;
  }

  return diffs;
}

/**
 * Applies quick inline edits (SBD, Name, Exam Code, Part IV essay score, and individual Part I/II/III
 * answer overrides for post-grading re-evaluation) and immediately re-grades against the active AnswerKey.
 */
export function buildUpdatedPaperWithRegrade(
  paper: GradedPaper,
  exam: Exam,
  patch: PaperQuickEditPatch
): GradedPaper {
  const nextSbd =
    patch.sbd !== undefined ? patch.sbd.trim() || paper.sbd : paper.sbd;
  const nextExamCode =
    patch.examCode !== undefined
      ? patch.examCode.replace(/\D/g, '').slice(0, 4) || paper.examCode
      : paper.examCode;

  const maxPart4 = exam.config.includePart4Essay ? Math.max(0, exam.config.part4MaxPoints) : 10;
  const rawPart4 = patch.part4Score !== undefined ? patch.part4Score : paper.part4Score;
  const safePart4 = Number.isFinite(rawPart4)
    ? Math.max(0, Math.min(maxPart4, Math.round(rawPart4 * 100) / 100))
    : 0;

  let nextName = paper.studentName;
  let nextSource: StudentNameSource = paper.studentNameSource ?? 'none';

  const sbdChanged = nextSbd !== paper.sbd;
  if (patch.studentName !== undefined) {
    const trimmed = patch.studentName.trim();
    nextName = trimmed || undefined;
    nextSource = trimmed ? 'manual' : 'none';
  } else if (sbdChanged) {
    const matchedRoster = lookupRosterName(exam.roster, nextSbd);
    if (matchedRoster && (!nextName || nextSource === 'roster' || nextSource === 'none')) {
      nextName = matchedRoster;
      nextSource = 'roster';
    }
  }

  // If teacher explicitly provided a blank name when changing SBD, try matching roster automatically
  if (sbdChanged && !nextName) {
    const matchedRoster = lookupRosterName(exam.roster, nextSbd);
    if (matchedRoster) {
      nextName = matchedRoster;
      nextSource = 'roster';
    }
  }

  const nextPart1: Record<number, Part1Choice | 'MULTI' | null> = {
    ...(paper.detected.part1 ?? {}),
  };
  if (patch.part1Overrides) {
    for (const [qStr, choice] of Object.entries(patch.part1Overrides)) {
      const q = Number(qStr);
      if (Number.isFinite(q) && q >= 1) {
        nextPart1[q] = choice ?? null;
      }
    }
  }

  const nextPart2: Record<number, Record<Part2SubKey, Part2Choice | 'MULTI' | null>> = {};
  for (const [qStr, subs] of Object.entries(paper.detected.part2 ?? {})) {
    nextPart2[Number(qStr)] = {
      a: subs?.a ?? null,
      b: subs?.b ?? null,
      c: subs?.c ?? null,
      d: subs?.d ?? null,
    };
  }
  if (patch.part2Overrides) {
    for (const [qStr, subs] of Object.entries(patch.part2Overrides)) {
      const q = Number(qStr);
      if (Number.isFinite(q) && q >= 1 && subs) {
        const cur = nextPart2[q] ?? { a: null, b: null, c: null, d: null };
        nextPart2[q] = {
          a: subs.a !== undefined ? subs.a : cur.a,
          b: subs.b !== undefined ? subs.b : cur.b,
          c: subs.c !== undefined ? subs.c : cur.c,
          d: subs.d !== undefined ? subs.d : cur.d,
        };
      }
    }
  }

  const nextPart3: Record<number, string> = {
    ...(paper.detected.part3 ?? {}),
  };
  const nextPart3Columns: Record<number, Array<string | null>> = {
    ...(paper.detected.part3Columns ?? {}),
  };
  if (patch.part3Overrides) {
    for (const [qStr, val] of Object.entries(patch.part3Overrides)) {
      const q = Number(qStr);
      if (Number.isFinite(q) && q >= 1) {
        const cleaned = (val ?? '').trim();
        nextPart3[q] = cleaned;
        nextPart3Columns[q] = splitPart3ToColumns(cleaned);
      }
    }
  }

  const nextDetected: DetectedSheetData = {
    ...paper.detected,
    sbd: nextSbd,
    examCode: nextExamCode,
    part1: nextPart1,
    part2: nextPart2,
    part3: nextPart3,
    part3Columns: nextPart3Columns,
    warnings: patch.clearScanWarnings ? [] : paper.detected.warnings ?? [],
  };

  const matchedKey = exam.answerKeys.find((k) => k.code === nextExamCode) ?? null;
  const nextBreakdown = gradeSheet(nextDetected, matchedKey, exam.config, safePart4);

  return {
    ...paper,
    sbd: nextSbd,
    examCode: nextExamCode,
    studentName: nextName,
    studentNameSource: nextSource,
    part4Score: safePart4,
    detected: nextDetected,
    breakdown: nextBreakdown,
  };
}

export interface ClassComparisonRow {
  classId: string;
  className: string;
  totalStudents: number;
  gradedCount: number;
  averageScore: number;
  passRate: number;
  highestScore: number;
  lowestScore: number;
  distribution: [number, number, number, number, number];
}

/**
 * Merges multiple SavedClassRoster entries into a single SBD -> student name map.
 */
export function mergeSavedClassRosters(
  classes: readonly SavedClassRoster[]
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const cls of classes) {
    for (const [rawSbd, rawName] of Object.entries(cls.students ?? {})) {
      const cleanSbd = normalizeSbd(rawSbd);
      const cleanName = typeof rawName === 'string' ? rawName.trim() : '';
      if (cleanSbd && cleanName) {
        merged[cleanSbd] = cleanName;
      }
    }
  }
  return merged;
}

/**
 * Computes per-class average score, pass rate, and 5-bucket score distribution
 * for graded papers matched against a set of SavedClassRoster entries.
 */
export function computeMultiClassComparison(
  papers: readonly GradedPaper[],
  classes: readonly SavedClassRoster[]
): ClassComparisonRow[] {
  if (classes.length === 0) return [];

  // Map canonical SBD -> matching class index (first match wins if duplicate across classes)
  const sbdToClassIndex = new Map<string, number>();
  const classPapers: GradedPaper[][] = classes.map(() => []);

  classes.forEach((cls, idx) => {
    for (const rawSbd of Object.keys(cls.students ?? {})) {
      const key = canonicalSbdKey(rawSbd);
      if (key && !sbdToClassIndex.has(key)) {
        sbdToClassIndex.set(key, idx);
      }
    }
  });

  const unmatched: GradedPaper[] = [];
  for (const p of papers) {
    const key = canonicalSbdKey(p.sbd);
    const idx = key ? sbdToClassIndex.get(key) : undefined;
    if (idx !== undefined) {
      classPapers[idx].push(p);
    } else {
      unmatched.push(p);
    }
  }

  const rows: ClassComparisonRow[] = classes.map((cls, idx) => {
    const subset = classPapers[idx];
    const stats = computeExamStats(subset);
    return {
      classId: cls.id,
      className: cls.name,
      totalStudents: Object.keys(cls.students ?? {}).length,
      gradedCount: subset.length,
      averageScore: stats.average,
      passRate: stats.passRate,
      highestScore: stats.highest,
      lowestScore: stats.lowest,
      distribution: stats.distribution as [number, number, number, number, number],
    };
  });

  const matchedAny = rows.some((r) => r.gradedCount > 0);
  if (matchedAny && unmatched.length > 0) {
    const stats = computeExamStats(unmatched);
    rows.push({
      classId: '__unassigned__',
      className: 'Chưa xếp lớp',
      totalStudents: unmatched.length,
      gradedCount: unmatched.length,
      averageScore: stats.average,
      passRate: stats.passRate,
      highestScore: stats.highest,
      lowestScore: stats.lowest,
      distribution: stats.distribution as [number, number, number, number, number],
    });
  }

  return rows;
}

/**
 * Compares graded exams (e.g., separate exam entries per class sharing the same subject/test).
 */
export function computeCrossExamComparison(exams: readonly Exam[]): ClassComparisonRow[] {
  return exams
    .filter((ex) => ex.papers.length > 0)
    .map((ex) => {
      const stats = computeExamStats(ex.papers);
      const rosterCount = ex.roster ? Object.keys(ex.roster).length : 0;
      return {
        classId: ex.id,
        className: ex.name,
        totalStudents: rosterCount,
        gradedCount: ex.papers.length,
        averageScore: stats.average,
        passRate: stats.passRate,
        highestScore: stats.highest,
        lowestScore: stats.lowest,
        distribution: stats.distribution as [number, number, number, number, number],
      };
    });
}

