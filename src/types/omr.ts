export type Part1Option = 'A' | 'B' | 'C' | 'D';
export type Part2Value = 'D' | 'S';
export type Part2SubKey = 'a' | 'b' | 'c' | 'd';

export interface Part2QuestionAnswer {
  a: Part2Value | null;
  b: Part2Value | null;
  c: Part2Value | null;
  d: Part2Value | null;
}

export type ExamPresetId =
  | 'toan_2025'
  | 'khtn_2025'
  | 'khxh_2025'
  | 'ngoaingu_2025'
  | 'custom_cv1239';

export interface ExamConfig {
  presetId: ExamPresetId;
  part1Count: number; // 0..40
  part1Points: number; // points per correct question (e.g. 0.25)
  part2Count: number; // 0..8
  part2Points: number; // max points per question (default 1.0, official 2025 ladder: 0.1/0.25/0.5/1.0)
  part3Count: number; // 0..6
  part3Points: number; // points per correct question (e.g. 0.5 or 0.25)
  includeEssay: boolean; // optional Phần IV (Tự luận) manual entry
  essayMaxPoints: number;
}

export interface AnswerKey {
  id: string;
  examCode: string; // 4-digit code (e.g. "0101")
  part1: Record<number, Part1Option>; // 1..40
  part2: Record<number, Part2QuestionAnswer>; // 1..8
  part3: Record<number, string>; // 1..6 (max 4 chars from '-', ',', '0'-'9')
}

export interface Exam {
  id: string;
  name: string;
  subject: string;
  date: string; // YYYY-MM-DD
  config: ExamConfig;
  answerKeys: AnswerKey[];
  createdAt: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface QuadCorners {
  tl: Point2D;
  tr: Point2D;
  br: Point2D;
  bl: Point2D;
}

export interface DetectedDigitColumn {
  digit: string | null;
  ambiguous: boolean;
  fillRatio: number;
}

export interface DetectedPart1Item {
  selected: Part1Option | null;
  ambiguous: boolean;
  fillRatios: Record<Part1Option, number>;
}

export interface DetectedPart2SubItem {
  selected: Part2Value | null;
  ambiguous: boolean;
  fillRatios: Record<Part2Value, number>;
}

export type DetectedPart2Question = Record<Part2SubKey, DetectedPart2SubItem>;

export interface DetectedPart3Column {
  char: string | null;
  ambiguous: boolean;
  fillRatio: number;
}

export interface DetectedPart3Item {
  value: string;
  columns: DetectedPart3Column[];
}

export interface DetectedSheet {
  sbd: string; // 8 chars, '?' for blank/ambiguous
  sbdColumns: DetectedDigitColumn[];
  examCode: string; // 4 chars, '?' for blank/ambiguous
  examCodeColumns: DetectedDigitColumn[];
  part1: Record<number, DetectedPart1Item>;
  part2: Record<number, DetectedPart2Question>;
  part3: Record<number, DetectedPart3Item>;
  warnings: string[];
}

export interface Part1GradeDetail {
  question: number;
  student: Part1Option | null;
  correct: Part1Option | null;
  isCorrect: boolean;
  ambiguous: boolean;
  points: number;
}

export interface Part2SubDetail {
  sub: Part2SubKey;
  student: Part2Value | null;
  correct: Part2Value | null;
  isCorrect: boolean;
  ambiguous: boolean;
}

export interface Part2GradeDetail {
  question: number;
  subDetails: Part2SubDetail[];
  correctCount: number;
  points: number;
  maxPoints: number;
}

export interface Part3GradeDetail {
  question: number;
  student: string;
  correct: string;
  isCorrect: boolean;
  ambiguous: boolean;
  points: number;
}

export interface GradingResult {
  part1Score: number;
  part1Correct: number;
  part1Total: number;
  part1Details: Part1GradeDetail[];
  part2Score: number;
  part2FullCorrect: number;
  part2SubCorrect: number;
  part2Total: number;
  part2Details: Part2GradeDetail[];
  part3Score: number;
  part3Correct: number;
  part3Total: number;
  part3Details: Part3GradeDetail[];
  essayScore: number;
  totalScore: number;
  maxScore: number;
  hasAnswerKey: boolean;
}

export interface GradedSubmission {
  id: string;
  examId: string;
  gradedAt: string;
  sbd: string;
  studentName: string;
  examCode: string;
  matchedKeyId: string | null;
  detected: DetectedSheet;
  grading: GradingResult;
  essayScore: number;
  annotatedImageDataUrl?: string;
}

export type AppTab = 'exams' | 'keys' | 'scan' | 'results';
