import type {
  AnswerKey,
  DetectedSheetData,
  Exam,
  GradeBreakdown,
  GradedPaper,
  Part1Choice,
  Part2Choice,
  Part2SubKey,
} from '../types/exam';
import { BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID } from './standardTemplates';
import type { CornerDetectionResult } from './detector';
import type { SampleSheetSpec } from './sampleSheet';
import { roundScore } from './scoring';

export type BatchItemStatus = 'ok' | 'warning' | 'missing_key' | 'error';

export interface BatchItem {
  id: string;
  order: number;
  fileName: string;
  sbd: string;
  studentName: string;
  examCode: string;
  status: BatchItemStatus;
  errorMessage?: string;
  detected: DetectedSheetData | null;
  breakdown: GradeBreakdown | null;
  cornerInfo: CornerDetectionResult | null;
  overlayDataUrl?: string;
  scannedAt: string;
}

export interface BatchCodeStat {
  code: string;
  count: number;
  average: number;
  hasAnswerKey: boolean;
}

export interface BatchSummary {
  total: number;
  gradedCount: number;
  okCount: number;
  needsReviewCount: number;
  missingKeyCount: number;
  errorCount: number;
  duplicateSbdSet: Set<string>;
  duplicateCount: number;
  average: number;
  highest: number;
  lowest: number;
  passRate: number;
  codeStats: BatchCodeStat[];
}

export type BatchDuplicatePolicy = 'overwrite' | 'keepBoth' | 'skip';

/**
 * Classifies a graded batch item's review status based on alignment, answer key match, and warnings.
 */
export function classifyBatchItemStatus(
  detected: DetectedSheetData | null,
  matchedKey: AnswerKey | null,
  cornerInfo: CornerDetectionResult | null,
  errorMessage?: string
): BatchItemStatus {
  if (errorMessage || !detected) return 'error';
  if (!matchedKey) return 'missing_key';
  const hasBadAlignment = cornerInfo ? !cornerInfo.autoDetected : false;
  const hasIncompleteId = detected.sbd.includes('?') || detected.examCode.includes('?');
  if (hasBadAlignment || hasIncompleteId || detected.warnings.length > 0) {
    return 'warning';
  }
  return 'ok';
}

function isPhachDetected(
  detected: DetectedSheetData | null | undefined,
  templateIdUsed?: string
): boolean {
  return (
    templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
    detected?.templateIdUsed === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID ||
    Boolean(detected?.soPhach)
  );
}

/**
 * Returns the deduplication key for merging graded papers.
 * - Normal sheets: clean numeric SBD.
 * - Rọc phách sheets: Số phách is shared across the entire room/bundle, so we NEVER deduplicate
 *   by Số phách alone; instead we key by (soPhach + soThuTu/STT) when STT is present, otherwise null.
 */
function getPaperMergeKey(paper: GradedPaper): string | null {
  const cleanSbd = paper.sbd.trim();
  if (isPhachDetected(paper.detected, paper.templateIdUsed)) {
    const rawStt = (
      paper.detected?.soThuTu ||
      (paper.studentName ?? '').replace(/^STT\s*/i, '')
    )
      .trim()
      .toUpperCase();
    if (!cleanSbd || cleanSbd.includes('?') || !rawStt) return null;
    return `phach:${cleanSbd.toUpperCase()}|stt:${rawStt}`;
  }
  if (!cleanSbd || cleanSbd.includes('?')) return null;
  return cleanSbd;
}

/**
 * Computes live summary metrics, duplicate SBD detection, and per-exam-code statistics
 * across all items in a batch grading session.
 */
export function summarizeBatchResults(items: BatchItem[], answerKeys: AnswerKey[]): BatchSummary {
  const keyCodes = new Set(answerKeys.map((k) => k.code));
  const sbdCounts = new Map<string, number>();

  let gradedCount = 0;
  let okCount = 0;
  let needsReviewCount = 0;
  let missingKeyCount = 0;
  let errorCount = 0;

  let scoreSum = 0;
  let highest = -Infinity;
  let lowest = Infinity;
  let passCount = 0;

  const codeBuckets = new Map<string, { count: number; sum: number }>();

  for (const item of items) {
    const cleanSbd = item.sbd.trim();
    if (cleanSbd && !cleanSbd.includes('?') && !isPhachDetected(item.detected)) {
      sbdCounts.set(cleanSbd, (sbdCounts.get(cleanSbd) ?? 0) + 1);
    }

    if (item.status === 'ok') okCount++;
    else if (item.status === 'warning') needsReviewCount++;
    else if (item.status === 'missing_key') {
      missingKeyCount++;
      needsReviewCount++;
    } else if (item.status === 'error') {
      errorCount++;
      needsReviewCount++;
    }

    if (item.breakdown) {
      gradedCount++;
      const score = item.breakdown.totalScore;
      const max = item.breakdown.totalMax || 10;
      scoreSum += score;
      if (score > highest) highest = score;
      if (score < lowest) lowest = score;
      if ((score / max) * 10 >= 5) passCount++;

      const codeLabel = item.examCode.trim() || '????';
      const bucket = codeBuckets.get(codeLabel) ?? { count: 0, sum: 0 };
      bucket.count++;
      bucket.sum += score;
      codeBuckets.set(codeLabel, bucket);
    }
  }

  const duplicateSbdSet = new Set<string>();
  let duplicateCount = 0;
  for (const [sbd, cnt] of sbdCounts.entries()) {
    if (cnt > 1) {
      duplicateSbdSet.add(sbd);
      duplicateCount += cnt;
    }
  }

  const codeStats: BatchCodeStat[] = [...codeBuckets.entries()]
    .map(([code, data]) => ({
      code,
      count: data.count,
      average: roundScore(data.sum / Math.max(1, data.count)),
      hasAnswerKey: keyCodes.has(code),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));

  return {
    total: items.length,
    gradedCount,
    okCount,
    needsReviewCount,
    missingKeyCount,
    errorCount,
    duplicateSbdSet,
    duplicateCount,
    average: gradedCount > 0 ? roundScore(scoreSum / gradedCount) : 0,
    highest: gradedCount > 0 ? roundScore(highest) : 0,
    lowest: gradedCount > 0 ? roundScore(lowest) : 0,
    passRate: gradedCount > 0 ? Math.round((passCount / gradedCount) * 100) : 0,
    codeStats,
  };
}

/**
 * Merges a batch of newly graded papers into an exam's existing paper list atomically.
 * - 'overwrite': replaces any existing paper sharing the same valid SBD (and keeps last if duplicate within batch).
 * - 'skip': skips incoming papers whose valid SBD already exists in `existingPapers` (and keeps first within batch).
 * - 'keepBoth': appends all batch papers as distinct entries.
 */
export function mergeBatchIntoPapers(
  existingPapers: GradedPaper[],
  batchPapers: GradedPaper[],
  policy: BatchDuplicatePolicy = 'overwrite'
): GradedPaper[] {
  if (batchPapers.length === 0) return existingPapers;

  if (policy === 'keepBoth') {
    return [...batchPapers, ...existingPapers];
  }

  if (policy === 'skip') {
    const existingKeys = new Set<string>();
    for (const p of existingPapers) {
      const key = getPaperMergeKey(p);
      if (key) {
        existingKeys.add(key);
      }
    }

    const acceptedIncoming: GradedPaper[] = [];
    for (const paper of batchPapers) {
      const key = getPaperMergeKey(paper);
      if (!key) {
        acceptedIncoming.push(paper);
      } else if (!existingKeys.has(key)) {
        existingKeys.add(key);
        acceptedIncoming.push(paper);
      }
    }

    return [...acceptedIncoming, ...existingPapers];
  }

  // 'overwrite': Deduplicate within the incoming batch (later entries win for identical key)
  const incomingByKey = new Map<string, GradedPaper>();
  const incomingNoKey: GradedPaper[] = [];

  for (const paper of batchPapers) {
    const key = getPaperMergeKey(paper);
    if (!key) {
      incomingNoKey.push(paper);
    } else {
      incomingByKey.set(key, paper);
    }
  }

  const keptExisting = existingPapers.filter((p) => {
    const key = getPaperMergeKey(p);
    return !key || !incomingByKey.has(key);
  });

  return [...incomingByKey.values(), ...incomingNoKey, ...keptExisting];
}

/**
 * Deterministic pseudo-random generator (Mulberry32) so 30-paper demo batches are reproducible and fast.
 */
function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const P1_CHOICES: Part1Choice[] = ['A', 'B', 'C', 'D'];
const P2_SUBS: Part2SubKey[] = ['a', 'b', 'c', 'd'];
const SAMPLE_WRONG_PART3 = ['0', '1', '-1', '2,5', '3,2', '12', '-0,5', '4,5'];

export interface GeneratedBatchSpec {
  fileName: string;
  spec: SampleSheetSpec;
}

/**
 * Generates `count` (e.g. 30) realistic CV 1239 student sheets mixing all answer keys in the exam,
 * distinct 8-digit SBDs, realistic score distributions, and natural camera variations
 * (slight tilt, off-center shifts, shadows, and occasional 180-degree rotated papers).
 */
export function generateRealisticBatchSpecs(
  exam: Exam,
  count = 30,
  seed = 202505
): GeneratedBatchSpec[] {
  const rng = createSeededRng(seed + exam.answerKeys.length * 37);
  const keys = exam.answerKeys;
  const results: GeneratedBatchSpec[] = [];

  for (let i = 0; i < count; i++) {
    const key = keys.length > 0 ? keys[i % keys.length] : null;
    const examCode = key ? key.code : '0101';
    const sbd = `2401${String(1001 + i).padStart(4, '0')}`;

    // Varied realistic student proficiency (from ~0.48 to 1.00)
    const tierRoll = rng();
    const mastery =
      tierRoll > 0.8
        ? 0.96
        : tierRoll > 0.45
          ? 0.82
          : tierRoll > 0.18
            ? 0.67
            : 0.52;

    const part1: Record<number, Part1Choice | null> = {};
    for (let q = 1; q <= exam.config.part1Count; q++) {
      const correct = key?.part1[q] ?? P1_CHOICES[q % 4];
      const r = rng();
      if (r <= mastery) {
        part1[q] = correct;
      } else if (r <= mastery + 0.03) {
        part1[q] = null; // occasional blank
      } else {
        const wrongOpts = P1_CHOICES.filter((c) => c !== correct);
        part1[q] = wrongOpts[Math.floor(rng() * wrongOpts.length)];
      }
    }

    const part2: Record<number, Record<Part2SubKey, Part2Choice | null>> = {};
    for (let q = 1; q <= exam.config.part2Count; q++) {
      const keyRow = key?.part2[q];
      const row: Record<Part2SubKey, Part2Choice | null> = {
        a: null,
        b: null,
        c: null,
        d: null,
      };
      for (const sk of P2_SUBS) {
        const correct: Part2Choice = keyRow?.[sk] ?? 'D';
        if (rng() <= Math.min(0.98, mastery + 0.06)) {
          row[sk] = correct;
        } else {
          row[sk] = correct === 'D' ? 'S' : 'D';
        }
      }
      part2[q] = row;
    }

    const part3: Record<number, string> = {};
    for (let q = 1; q <= exam.config.part3Count; q++) {
      const correct = key?.part3[q] ?? '1';
      if (rng() <= mastery) {
        part3[q] = correct;
      } else {
        const wrong = SAMPLE_WRONG_PART3[Math.floor(rng() * SAMPLE_WRONG_PART3.length)];
        part3[q] = wrong === correct ? '9' : wrong;
      }
    }

    // Add realistic handheld camera variation on a subset of papers (tilt, off-frame, shadow, and 180° flip)
    const isUpsideDown = i === 7 || i === 19;
    const isTiltedOffFrame = i % 4 === 2 && !isUpsideDown;

    const spec: SampleSheetSpec = {
      sbd,
      examCode,
      part1,
      part2,
      part3,
      ...(isUpsideDown
        ? {
            tiltDeg: 180,
            scale: 0.88,
            offsetXFrac: 0.03,
            offsetYFrac: -0.02,
            unevenShadow: true,
          }
        : isTiltedOffFrame
          ? {
              tiltDeg: i % 8 === 2 ? 7.5 : -6.5,
              scale: 0.86,
              offsetXFrac: i % 8 === 2 ? 0.05 : -0.05,
              offsetYFrac: 0.03,
              unevenShadow: true,
            }
          : {}),
    };

    results.push({
      fileName: `phieu_${String(i + 1).padStart(2, '0')}_SBD${sbd}_De${examCode}.jpg`,
      spec,
    });
  }

  return results;
}

/**
 * Generates an Excel-compatible UTF-8 BOM CSV directly from a batch grading session.
 */
export function buildBatchCsv(exam: Exam, items: BatchItem[]): string {
  void exam;
  const neutralize = (val: string) => {
    const clean = val.replace(/[\r\n]+/g, ' ').trim();
    return /^[=+\-@\t]/.test(clean) ? `'${clean}` : clean;
  };
  const escape = (val: string | number) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const statusText = (s: BatchItemStatus) => {
    switch (s) {
      case 'ok':
        return 'Chuẩn';
      case 'warning':
        return 'Cần kiểm tra';
      case 'missing_key':
        return 'Chưa có mã đề';
      case 'error':
        return 'Lỗi đọc ảnh';
    }
  };

  const headers = [
    'STT',
    'Tên tệp',
    'Số báo danh',
    'Họ tên',
    'Mã đề',
    'Điểm Phần I',
    'Điểm Phần II',
    'Điểm Phần III',
    'Tổng điểm',
    'Thang điểm',
    'Trạng thái',
  ];

  const rows = items.map((item, idx) => [
    idx + 1,
    neutralize(item.fileName),
    `="${item.sbd.replace(/[^a-zA-Z0-9?\-_/.]/g, '')}"`,
    neutralize(item.studentName || ''),
    `="${item.examCode.replace(/[^0-9?]/g, '')}"`,
    item.breakdown ? item.breakdown.part1Score.toFixed(2) : '',
    item.breakdown ? item.breakdown.part2Score.toFixed(2) : '',
    item.breakdown ? item.breakdown.part3Score.toFixed(2) : '',
    item.breakdown ? item.breakdown.totalScore.toFixed(2) : '',
    item.breakdown ? item.breakdown.totalMax.toFixed(2) : '',
    statusText(item.status),
  ]);

  const body = [headers, ...rows].map((r) => r.map(escape).join(',')).join('\r\n');
  return '\uFEFF' + body;
}
