import type { AnswerKey, Exam, ExamConfig, GradedPaper, Part1Choice } from '../types/exam';
import { gradeSheet } from '../omr/scoring';

export interface SubjectPreset {
  id: string;
  label: string;
  description: string;
  config: ExamConfig;
}

export const SUBJECT_PRESETS: SubjectPreset[] = [
  {
    id: 'toan-2025',
    label: 'Toán học (Chuẩn 2025)',
    description: '12 câu Phần I (3đ) · 4 câu Đ/S (4đ) · 6 câu TLN (3đ)',
    config: {
      part1Count: 12,
      part1PointsPerQ: 0.25,
      part2Count: 4,
      part2MaxPointsPerQ: 1.0,
      part3Count: 6,
      part3PointsPerQ: 0.5,
      includePart4Essay: false,
      part4MaxPoints: 0,
    },
  },
  {
    id: 'khtn-2025',
    label: 'Lý / Hóa / Sinh / Địa (2025)',
    description: '18 câu Phần I (4.5đ) · 4 câu Đ/S (4đ) · 6 câu TLN (1.5đ)',
    config: {
      part1Count: 18,
      part1PointsPerQ: 0.25,
      part2Count: 4,
      part2MaxPointsPerQ: 1.0,
      part3Count: 6,
      part3PointsPerQ: 0.25,
      includePart4Essay: false,
      part4MaxPoints: 0,
    },
  },
  {
    id: 'khxh-2025',
    label: 'Sử / Tin học / GDKTPL (2025)',
    description: '24 câu Phần I (6đ) · 4 câu Đ/S (4đ) · 0 câu TLN',
    config: {
      part1Count: 24,
      part1PointsPerQ: 0.25,
      part2Count: 4,
      part2MaxPointsPerQ: 1.0,
      part3Count: 0,
      part3PointsPerQ: 0,
      includePart4Essay: false,
      part4MaxPoints: 0,
    },
  },
  {
    id: 'anh-2025',
    label: 'Tiếng Anh / Ngoại ngữ (2025)',
    description: '40 câu Phần I (10đ) · Trắc nghiệm 4 phương án',
    config: {
      part1Count: 40,
      part1PointsPerQ: 0.25,
      part2Count: 0,
      part2MaxPointsPerQ: 1.0,
      part3Count: 0,
      part3PointsPerQ: 0,
      includePart4Essay: false,
      part4MaxPoints: 0,
    },
  },
  {
    id: 'custom-cv1239',
    label: 'Đầy đủ mẫu CV 1239 + Tự luận',
    description: 'Tùy chỉnh 0–120 câu P.I · 0–8 câu P.II · 0–6 câu P.III · P.IV',
    config: {
      part1Count: 20,
      part1PointsPerQ: 0.2,
      part2Count: 4,
      part2MaxPointsPerQ: 1.0,
      part3Count: 4,
      part3PointsPerQ: 0.25,
      includePart4Essay: true,
      part4MaxPoints: 1.0,
    },
  },
];

export function createEmptyAnswerKey(code: string, config?: Partial<ExamConfig>): AnswerKey {
  const p1Count = Math.max(0, Math.min(120, Math.round(config?.part1Count ?? 40)));
  const p2Count = Math.max(0, Math.min(20, Math.round(config?.part2Count ?? 8)));
  const p3Count = Math.max(0, Math.min(20, Math.round(config?.part3Count ?? 6)));

  const part1: AnswerKey['part1'] = {};
  for (let q = 1; q <= p1Count; q++) part1[q] = null;

  const part2: AnswerKey['part2'] = {};
  for (let q = 1; q <= p2Count; q++) {
    part2[q] = { a: null, b: null, c: null, d: null };
  }

  const part3: AnswerKey['part3'] = {};
  for (let q = 1; q <= p3Count; q++) part3[q] = '';

  return { code, part1, part2, part3 };
}

function buildPart1Map(seq: string, maxCount = 40): Record<number, Part1Choice | null> {
  const map: Record<number, Part1Choice | null> = {};
  const letters = seq.replace(/\s+/g, '').toUpperCase();
  const limit = Math.min(120, Math.max(maxCount, letters.length));
  for (let q = 1; q <= limit; q++) {
    const ch = letters[q - 1];
    map[q] = ch === 'A' || ch === 'B' || ch === 'C' || ch === 'D' ? ch : null;
  }
  return map;
}

export function createInitialSeedExams(): Exam[] {
  const mathConfig = SUBJECT_PRESETS[0].config;
  const key0101: AnswerKey = {
    code: '0101',
    part1: buildPart1Map('ACBDABCDDABC'),
    part2: {
      1: { a: 'D', b: 'S', c: 'D', d: 'S' },
      2: { a: 'S', b: 'D', c: 'D', d: 'S' },
      3: { a: 'D', b: 'D', c: 'S', d: 'D' },
      4: { a: 'S', b: 'S', c: 'D', d: 'D' },
      5: { a: null, b: null, c: null, d: null },
      6: { a: null, b: null, c: null, d: null },
      7: { a: null, b: null, c: null, d: null },
      8: { a: null, b: null, c: null, d: null },
    },
    part3: {
      1: '-1,5',
      2: '24,5',
      3: '108',
      4: '0,25',
      5: '-7',
      6: '3,14',
    },
  };

  const key0102: AnswerKey = {
    code: '0102',
    part1: buildPart1Map('BDACDCBABACD'),
    part2: {
      1: { a: 'S', b: 'D', c: 'S', d: 'D' },
      2: { a: 'D', b: 'D', c: 'S', d: 'S' },
      3: { a: 'S', b: 'D', c: 'D', d: 'D' },
      4: { a: 'D', b: 'S', c: 'S', d: 'D' },
      5: { a: null, b: null, c: null, d: null },
      6: { a: null, b: null, c: null, d: null },
      7: { a: null, b: null, c: null, d: null },
      8: { a: null, b: null, c: null, d: null },
    },
    part3: {
      1: '12,5',
      2: '-3,2',
      3: '45',
      4: '0,75',
      5: '16',
      6: '-0,5',
    },
  };

  const makeSeedPaper = (
    id: string,
    sbd: string,
    studentName: string,
    key: AnswerKey,
    p1Seq: string,
    p2: AnswerKey['part2'],
    p3: Record<number, string>,
    minutesAgo: number
  ): GradedPaper => {
    const detected = {
      sbd,
      sbdDigits: sbd.split(''),
      examCode: key.code,
      examCodeDigits: key.code.split(''),
      part1: buildPart1Map(p1Seq),
      part2: p2,
      part3: p3,
      part3Columns: {},
      warnings: [],
      averageConfidence: 0.96,
    };
    const breakdown = gradeSheet(detected, key, mathConfig, 0);
    return {
      id,
      examId: 'exam-toan-hk2',
      sbd,
      studentName,
      examCode: key.code,
      scannedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      detected,
      part4Score: 0,
      breakdown,
    };
  };

  const seedPapers: GradedPaper[] = [
    makeSeedPaper(
      'paper-seed-1',
      '24010112',
      'Nguyễn Minh Khôi',
      key0101,
      'ACBDABCDDABC',
      key0101.part2,
      { 1: '-1,5', 2: '24,5', 3: '108', 4: '0,25', 5: '-7', 6: '3,14' },
      38
    ),
    makeSeedPaper(
      'paper-seed-2',
      '24010145',
      'Trần Thảo Vy',
      key0101,
      'ACBDABCDDABB',
      {
        ...key0101.part2,
        2: { a: 'S', b: 'D', c: 'S', d: 'S' }, // 3/4 -> 0.5
        4: { a: 'S', b: 'D', c: 'D', d: 'D' }, // 3/4 -> 0.5
      },
      { 1: '-1,5', 2: '24,5', 3: '108', 4: '0,25', 5: '-6', 6: '3,14' },
      24
    ),
    makeSeedPaper(
      'paper-seed-3',
      '24010208',
      'Lê Hoàng Nam',
      key0102,
      'BDACDCBABACA',
      {
        ...key0102.part2,
        1: { a: 'S', b: 'D', c: 'D', d: 'S' }, // 2/4 -> 0.25
        3: { a: 'D', b: 'D', c: 'S', d: 'D' }, // 2/4 -> 0.25
      },
      { 1: '12,5', 2: '-3,2', 3: '45', 4: '0,75', 5: '15', 6: '' },
      12
    ),
  ];

  const engConfig = SUBJECT_PRESETS[3].config;
  const engKey0201: AnswerKey = {
    code: '0201',
    part1: buildPart1Map('ABCDDCBAABCDDCBAABCDDCBAABCDDCBAABCDDCBA'),
    part2: createEmptyAnswerKey('0201').part2,
    part3: createEmptyAnswerKey('0201').part3,
  };

  return [
    {
      id: 'exam-toan-hk2',
      name: 'Kiểm tra Học kỳ II — Toán 12',
      subject: 'Toán học',
      date: '2026-05-18',
      presetId: 'toan-2025',
      config: mathConfig,
      answerKeys: [key0101, key0102],
      papers: seedPapers,
    },
    {
      id: 'exam-anh-2025',
      name: 'Thi thử THPT 2025 — Tiếng Anh',
      subject: 'Tiếng Anh',
      date: '2026-05-22',
      presetId: 'anh-2025',
      config: engConfig,
      answerKeys: [engKey0201],
      papers: [],
    },
  ];
}
