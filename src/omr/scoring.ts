import type {
  AnswerKey,
  AnswerKeyAnomaly,
  DetectedSheetData,
  Exam,
  ExamConfig,
  GradeBreakdown,
  GradedPaper,
  Part1Choice,
  Part1ItemResult,
  Part2Choice,
  Part2ItemResult,
  Part2SubKey,
  Part3ItemResult,
} from '../types/exam';

/**
 * Official Bộ GD 2025 progressive scoring ratio for Phần II (Đúng / Sai):
 *  - 0 correct sub-items -> 0.00
 *  - 1 correct sub-item  -> 0.10
 *  - 2 correct sub-items -> 0.25
 *  - 3 correct sub-items -> 0.50
 *  - 4 correct sub-items -> 1.00
 */
export function getPart2ProgressiveRatio(correctSubCount: number): number {
  switch (correctSubCount) {
    case 1:
      return 0.1;
    case 2:
      return 0.25;
    case 3:
      return 0.5;
    case 4:
      return 1.0;
    default:
      return 0;
  }
}

/**
 * Normalizes a Phần III short answer string for comparison:
 *  - Replaces '.' with ',' and strips spaces
 *  - Parses as finite decimal number when valid so "2,5" === "2,50" === "2.5" and "-0,5" === "-0.50"
 */
export function normalizePart3Answer(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, '').replace(/\./g, ',');
  if (!cleaned) return '';
  // Reject malformed strings with '?' (ambiguous column) from numeric coercion
  if (cleaned.includes('?')) return cleaned;
  const numericStr = cleaned.replace(',', '.');
  if (/^-?\d+(\.\d+)?$/.test(numericStr)) {
    const val = Number(numericStr);
    if (Number.isFinite(val)) {
      // Avoid -0
      const canonical = Object.is(val, -0) ? 0 : val;
      return String(canonical);
    }
  }
  return cleaned;
}

export function isPart3Equal(detected: string, expected: string): boolean {
  const normExpected = normalizePart3Answer(expected);
  const normDetected = normalizePart3Answer(detected);
  if (!normExpected || !normDetected) return false;
  return normDetected === normExpected;
}

/**
 * Formats a 4-column detected symbol array into a compact Vietnamese short-answer string.
 */
export function joinPart3Columns(cols: (string | null)[]): string {
  return cols.map((c) => (c ?? '')).join('');
}

/**
 * Splits a Phần III answer string (up to 4 chars, e.g. "-1,5" or "250") into 4 column slots
 * respecting CV 1239 rules (left-aligned across columns 0..3).
 */
export function splitPart3ToColumns(raw: string): (string | null)[] {
  const cleaned = raw
    .trim()
    .replace(/\./g, ',')
    .replace(/[^0-9,\-]/g, '')
    .slice(0, 4);

  const cols: (string | null)[] = [null, null, null, null];
  for (let i = 0; i < cleaned.length && i < 4; i++) {
    const ch = cleaned[i];
    if (ch === '-' && i !== 0) continue;
    if (ch === ',' && i !== 1 && i !== 2) continue;
    cols[i] = ch;
  }
  return cols;
}

export function roundScore(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Grades a detected student sheet against an AnswerKey and ExamConfig following Bộ GD 2025 rules.
 */
export function gradeSheet(
  detected: DetectedSheetData,
  answerKey: AnswerKey | null,
  config: ExamConfig,
  part4Score = 0
): GradeBreakdown {
  const part1Items: Part1ItemResult[] = [];
  let part1Score = 0;
  let part1CorrectCount = 0;

  for (let q = 1; q <= config.part1Count; q++) {
    const selected = detected.part1[q] ?? null;
    const correct = answerKey?.part1[q] ?? null;
    const isCorrect = Boolean(correct && selected && selected !== 'MULTI' && selected === correct);
    const pts = isCorrect ? config.part1PointsPerQ : 0;
    if (isCorrect) part1CorrectCount++;
    part1Score += pts;
    part1Items.push({
      question: q,
      selected,
      correct,
      isCorrect,
      points: roundScore(pts),
      maxPoints: config.part1PointsPerQ,
    });
  }

  const part2Items: Part2ItemResult[] = [];
  let part2Score = 0;
  let part2FullCorrectCount = 0;
  const subKeys: Part2SubKey[] = ['a', 'b', 'c', 'd'];

  for (let q = 1; q <= config.part2Count; q++) {
    const detQ = detected.part2[q] ?? { a: null, b: null, c: null, d: null };
    const keyQ = answerKey?.part2[q] ?? { a: null, b: null, c: null, d: null };
    let correctSubCount = 0;

    const subResults = {} as Part2ItemResult['subResults'];
    for (const sk of subKeys) {
      const sel = detQ[sk] ?? null;
      const cor = keyQ[sk] ?? null;
      const ok = Boolean(cor && sel && sel !== 'MULTI' && sel === cor);
      if (ok) correctSubCount++;
      subResults[sk] = {
        selected: sel,
        correct: cor,
        isCorrect: ok,
      };
    }

    const ratio = getPart2ProgressiveRatio(correctSubCount);
    const pts = roundScore(ratio * config.part2MaxPointsPerQ);
    if (correctSubCount === 4) part2FullCorrectCount++;
    part2Score += pts;

    part2Items.push({
      question: q,
      subResults,
      correctSubCount,
      points: pts,
      maxPoints: config.part2MaxPointsPerQ,
    });
  }

  const part3Items: Part3ItemResult[] = [];
  let part3Score = 0;
  let part3CorrectCount = 0;

  for (let q = 1; q <= config.part3Count; q++) {
    const detStr = detected.part3[q] ?? '';
    const keyStr = answerKey?.part3[q] ?? '';
    const ok = isPart3Equal(detStr, keyStr);
    const pts = ok ? config.part3PointsPerQ : 0;
    if (ok) part3CorrectCount++;
    part3Score += pts;

    part3Items.push({
      question: q,
      detected: detStr,
      correct: keyStr,
      isCorrect: ok,
      points: roundScore(pts),
      maxPoints: config.part3PointsPerQ,
    });
  }

  const part1Max = roundScore(config.part1Count * config.part1PointsPerQ);
  const part2Max = roundScore(config.part2Count * config.part2MaxPointsPerQ);
  const part3Max = roundScore(config.part3Count * config.part3PointsPerQ);
  const clampedPart4 = config.includePart4Essay
    ? roundScore(Math.max(0, Math.min(config.part4MaxPoints, part4Score)))
    : 0;
  const part4Max = config.includePart4Essay ? roundScore(config.part4MaxPoints) : 0;

  const roundedP1 = roundScore(part1Score);
  const roundedP2 = roundScore(part2Score);
  const roundedP3 = roundScore(part3Score);

  return {
    part1Score: roundedP1,
    part1Max,
    part1CorrectCount,
    part2Score: roundedP2,
    part2Max,
    part2FullCorrectCount,
    part3Score: roundedP3,
    part3Max,
    part3CorrectCount,
    part4Score: clampedPart4,
    part4Max,
    totalScore: roundScore(roundedP1 + roundedP2 + roundedP3 + clampedPart4),
    totalMax: roundScore(part1Max + part2Max + part3Max + part4Max),
    part1Items,
    part2Items,
    part3Items,
  };
}

/**
 * Parses quick text input for Phần I answers, accepting formats like:
 *  - "ABCD A B C D"
 *  - "1A 2C 3D 4B"
 *  - "1.A, 2.C, 3.D"
 */
export function parsePart1QuickInput(
  text: string,
  maxQuestions: number
): Record<number, Part1Choice> {
  const result: Record<number, Part1Choice> = {};
  const upper = text.toUpperCase();

  // Check if numbered pairs like "1A" / "1. A" / "1:A" exist
  const numberedMatches = [...upper.matchAll(/(\d{1,2})\s*[.:\-)]?\s*([ABCD])(?![A-Z])/g)];
  if (numberedMatches.length >= 2) {
    for (const m of numberedMatches) {
      const q = parseInt(m[1], 10);
      const choice = m[2] as Part1Choice;
      if (q >= 1 && q <= maxQuestions) {
        result[q] = choice;
      }
    }
    return result;
  }

  // Otherwise extract sequential A/B/C/D letters
  const letters = upper.match(/[ABCD]/g) ?? [];
  for (let i = 0; i < Math.min(letters.length, maxQuestions); i++) {
    result[i + 1] = letters[i] as Part1Choice;
  }
  return result;
}

/**
 * Computes summary statistics for an exam's graded papers.
 */
export function computeExamStats(papers: GradedPaper[]) {
  if (papers.length === 0) {
    return {
      count: 0,
      average: 0,
      highest: 0,
      lowest: 0,
      passRate: 0,
      distribution: [0, 0, 0, 0, 0], // [0-2, 2-4, 4-6, 6-8, 8-10]
    };
  }

  let sum = 0;
  let highest = -Infinity;
  let lowest = Infinity;
  let passCount = 0;
  const distribution = [0, 0, 0, 0, 0];

  for (const p of papers) {
    const score = p.breakdown.totalScore;
    const max = p.breakdown.totalMax || 10;
    const normalized10 = (score / max) * 10;

    sum += score;
    if (score > highest) highest = score;
    if (score < lowest) lowest = score;
    if (normalized10 >= 5) passCount++;

    const bucket = Math.min(4, Math.max(0, Math.floor(normalized10 / 2)));
    distribution[bucket]++;
  }

  return {
    count: papers.length,
    average: roundScore(sum / papers.length),
    highest: roundScore(highest),
    lowest: roundScore(lowest),
    passRate: Math.round((passCount / papers.length) * 100),
    distribution,
  };
}

/**
 * Generates a UTF-8 CSV (with BOM for Excel Vietnamese compatibility) of graded papers.
 */
export function buildGradesCsv(exam: Exam): string {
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

  const headers = [
    'STT',
    'Số báo danh',
    'Họ tên',
    'Mã đề',
    'Điểm Phần I',
    'Điểm Phần II',
    'Điểm Phần III',
    ...(exam.config.includePart4Essay ? ['Điểm Phần IV (Tự luận)'] : []),
    'Tổng điểm',
    'Thang điểm',
    'Thời gian chấm',
  ];

  const rows = exam.papers.map((p, idx) => [
    idx + 1,
    `="${p.sbd.replace(/[^0-9?]/g, '')}"`,
    neutralize(p.studentName || ''),
    `="${p.examCode.replace(/[^0-9?]/g, '')}"`,
    p.breakdown.part1Score.toFixed(2),
    p.breakdown.part2Score.toFixed(2),
    p.breakdown.part3Score.toFixed(2),
    ...(exam.config.includePart4Essay ? [p.breakdown.part4Score.toFixed(2)] : []),
    p.breakdown.totalScore.toFixed(2),
    p.breakdown.totalMax.toFixed(2),
    new Date(p.scannedAt).toLocaleString('vi-VN'),
  ]);

  const csvBody = [headers, ...rows].map((r) => r.map(escape).join(',')).join('\r\n');
  return '\uFEFF' + csvBody;
}

export interface QuestionAnalytic {
  id: string;
  label: string;
  section: 'P1' | 'P2' | 'P3';
  correctCount: number;
  totalCount: number;
  accuracyPercent: number;
}

/**
 * Computes per-question accuracy across all graded papers so teachers immediately see
 * which questions students struggled with most.
 */
export function computeQuestionAnalytics(exam: Exam): QuestionAnalytic[] {
  const total = exam.papers.length;
  if (total === 0) return [];
  const items: QuestionAnalytic[] = [];

  for (let q = 1; q <= exam.config.part1Count; q++) {
    let correct = 0;
    for (const p of exam.papers) {
      if (p.breakdown.part1Items[q - 1]?.isCorrect) correct++;
    }
    items.push({
      id: `P1-${q}`,
      label: `Phần I · Câu ${q}`,
      section: 'P1',
      correctCount: correct,
      totalCount: total,
      accuracyPercent: Math.round((correct / total) * 100),
    });
  }

  for (let q = 1; q <= exam.config.part2Count; q++) {
    let fullScore = 0;
    for (const p of exam.papers) {
      if ((p.breakdown.part2Items[q - 1]?.correctSubCount ?? 0) === 4) fullScore++;
    }
    items.push({
      id: `P2-${q}`,
      label: `Phần II · Câu ${q} (4/4 ý)`,
      section: 'P2',
      correctCount: fullScore,
      totalCount: total,
      accuracyPercent: Math.round((fullScore / total) * 100),
    });
  }

  for (let q = 1; q <= exam.config.part3Count; q++) {
    let correct = 0;
    for (const p of exam.papers) {
      if (p.breakdown.part3Items[q - 1]?.isCorrect) correct++;
    }
    items.push({
      id: `P3-${q}`,
      label: `Phần III · Câu ${q}`,
      section: 'P3',
      correctCount: correct,
      totalCount: total,
      accuracyPercent: Math.round((correct / total) * 100),
    });
  }

  return items.sort((a, b) => a.accuracyPercent - b.accuracyPercent);
}

/**
 * Automatically detects probable answer-key typos by grouping graded papers by Exam Code
 * and checking whether an overwhelming majority of students selected a different answer
 * than the official key (e.g. >= 65% consensus on a different option AND < 25% accuracy,
 * with sampleSize >= 3).
 */
export function detectAnswerKeyAnomalies(exam: Exam, minSampleSize = 3): AnswerKeyAnomaly[] {
  const anomalies: AnswerKeyAnomaly[] = [];
  const byCode = new Map<string, GradedPaper[]>();

  for (const p of exam.papers) {
    if (!p.examCode || p.examCode.includes('?')) continue;
    const arr = byCode.get(p.examCode) ?? [];
    arr.push(p);
    byCode.set(p.examCode, arr);
  }

  for (const [examCode, papers] of byCode.entries()) {
    if (papers.length < minSampleSize) continue;
    const key = exam.answerKeys.find((k) => k.code === examCode);
    if (!key) continue;

    // 1. Phần I anomalies
    for (let q = 1; q <= exam.config.part1Count; q++) {
      const current = key.part1[q];
      if (!current) continue;
      const counts: Record<string, number> = {};
      let correctCount = 0;
      for (const p of papers) {
        const sel = p.detected.part1[q];
        if (!sel || sel === 'MULTI') continue;
        counts[sel] = (counts[sel] ?? 0) + 1;
        if (sel === current) correctCount++;
      }
      const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      if (ranked.length === 0) continue;
      const [topChoice, topCount] = ranked[0];
      const accuracyPercent = Math.round((correctCount / papers.length) * 100);
      const suggestedPercent = Math.round((topCount / papers.length) * 100);
      if (topChoice !== current && accuracyPercent <= 25 && suggestedPercent >= 65) {
        anomalies.push({
          id: `${examCode}-P1-${q}`,
          examCode,
          section: 'P1',
          question: q,
          label: `Mã đề ${examCode} · Phần I · Câu ${q}`,
          currentAnswer: current,
          suggestedAnswer: topChoice,
          sampleSize: papers.length,
          correctCount,
          suggestedCount: topCount,
          accuracyPercent,
          suggestedPercent,
        });
      }
    }

    // 2. Phần II sub-item anomalies
    const subKeys: Part2SubKey[] = ['a', 'b', 'c', 'd'];
    for (let q = 1; q <= exam.config.part2Count; q++) {
      const keyRow = key.part2[q];
      if (!keyRow) continue;
      for (const sk of subKeys) {
        const current = keyRow[sk];
        if (!current) continue;
        let correctCount = 0;
        let oppositeCount = 0;
        const opposite: Part2Choice = current === 'D' ? 'S' : 'D';
        for (const p of papers) {
          const sel = p.detected.part2[q]?.[sk];
          if (sel === current) correctCount++;
          else if (sel === opposite) oppositeCount++;
        }
        const accuracyPercent = Math.round((correctCount / papers.length) * 100);
        const suggestedPercent = Math.round((oppositeCount / papers.length) * 100);
        if (accuracyPercent <= 20 && suggestedPercent >= 75) {
          anomalies.push({
            id: `${examCode}-P2-${q}-${sk}`,
            examCode,
            section: 'P2',
            question: q,
            subKey: sk,
            label: `Mã đề ${examCode} · Phần II · Câu ${q}${sk}`,
            currentAnswer: current === 'D' ? 'Đúng' : 'Sai',
            suggestedAnswer: opposite === 'D' ? 'Đúng' : 'Sai',
            sampleSize: papers.length,
            correctCount,
            suggestedCount: oppositeCount,
            accuracyPercent,
            suggestedPercent,
          });
        }
      }
    }

    // 3. Phần III anomalies
    for (let q = 1; q <= exam.config.part3Count; q++) {
      const current = (key.part3[q] ?? '').trim();
      if (!current) continue;
      const counts = new Map<string, { raw: string; count: number }>();
      let correctCount = 0;
      for (const p of papers) {
        const raw = (p.detected.part3[q] ?? '').trim();
        if (!raw || raw.includes('?')) continue;
        if (isPart3Equal(raw, current)) {
          correctCount++;
        } else {
          const norm = normalizePart3Answer(raw);
          const prev = counts.get(norm);
          if (prev) prev.count++;
          else counts.set(norm, { raw, count: 1 });
        }
      }
      const ranked = Array.from(counts.values()).sort((a, b) => b.count - a.count);
      if (ranked.length === 0) continue;
      const top = ranked[0];
      const accuracyPercent = Math.round((correctCount / papers.length) * 100);
      const suggestedPercent = Math.round((top.count / papers.length) * 100);
      if (accuracyPercent <= 20 && suggestedPercent >= 65) {
        anomalies.push({
          id: `${examCode}-P3-${q}`,
          examCode,
          section: 'P3',
          question: q,
          label: `Mã đề ${examCode} · Phần III · Câu ${q}`,
          currentAnswer: current,
          suggestedAnswer: top.raw,
          sampleSize: papers.length,
          correctCount,
          suggestedCount: top.count,
          accuracyPercent,
          suggestedPercent,
        });
      }
    }
  }

  return anomalies.sort((a, b) => b.suggestedPercent - a.suggestedPercent);
}

/**
 * Returns a patched AnswerKey with the suggested anomaly answer applied, ready for atomic upsert + re-grade.
 */
export function applyAnswerKeyAnomalyFix(exam: Exam, anomaly: AnswerKeyAnomaly): AnswerKey | null {
  const existing = exam.answerKeys.find((k) => k.code === anomaly.examCode);
  if (!existing) return null;

  if (anomaly.section === 'P1') {
    const choice = anomaly.suggestedAnswer as Part1Choice;
    if (!['A', 'B', 'C', 'D'].includes(choice)) return null;
    return {
      ...existing,
      part1: { ...existing.part1, [anomaly.question]: choice },
    };
  }

  if (anomaly.section === 'P2' && anomaly.subKey) {
    const choice: Part2Choice = anomaly.suggestedAnswer === 'Đúng' ? 'D' : 'S';
    const prevRow = existing.part2[anomaly.question] ?? { a: null, b: null, c: null, d: null };
    return {
      ...existing,
      part2: {
        ...existing.part2,
        [anomaly.question]: { ...prevRow, [anomaly.subKey]: choice },
      },
    };
  }

  if (anomaly.section === 'P3') {
    return {
      ...existing,
      part3: { ...existing.part3, [anomaly.question]: anomaly.suggestedAnswer },
    };
  }

  return null;
}


