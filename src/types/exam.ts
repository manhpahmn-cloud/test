export type Part1Choice = 'A' | 'B' | 'C' | 'D';
export type Part2Choice = 'D' | 'S'; // Đúng / Sai
export type Part2SubKey = 'a' | 'b' | 'c' | 'd';

export interface Part2Answer {
  a: Part2Choice | null;
  b: Part2Choice | null;
  c: Part2Choice | null;
  d: Part2Choice | null;
}

export interface ExamConfig {
  part1Count: number; // 0..120 (up to 40 on CV 1239, up to 120 on custom templates)
  part1PointsPerQ: number; // e.g. 0.25
  part2Count: number; // 0..8
  part2MaxPointsPerQ: number; // default 1.0 (0.1 / 0.25 / 0.5 / 1.0)
  part3Count: number; // 0..6
  part3PointsPerQ: number; // e.g. 0.5 or 0.25
  includePart4Essay: boolean;
  part4MaxPoints: number;
}

export interface AnswerKey {
  code: string; // 4-digit Mã đề thi, e.g. "0101"
  part1: Record<number, Part1Choice | null>; // 1..120
  part2: Record<number, Part2Answer>; // 1..8
  part3: Record<number, string>; // 1..6, up to 4 chars from [- , 0-9]
}

export interface DetectedSheetData {
  sbd: string; // 6-8 chars, '?' if missing/ambiguous
  sbdDigits: (string | null)[];
  examCode: string; // 3-4 chars, '?' if missing/ambiguous
  examCodeDigits: (string | null)[];
  part1: Record<number, Part1Choice | 'MULTI' | null>;
  part2: Record<number, Record<Part2SubKey, Part2Choice | 'MULTI' | null>>;
  part3: Record<number, string>;
  part3Columns: Record<number, (string | null)[]>; // 4 columns per question
  warnings: string[];
  averageConfidence: number; // 0..1
  templateIdUsed?: string;
  templateNameUsed?: string;
  /** Effective sensitivity used after optional auto-threshold calibration */
  calibratedSensitivity?: number;
  autoCalibrated?: boolean;
  calibrationReason?: string;
  /** Optional AI-detected handwritten "Số phách" & "Số thứ tự" for cut-off ("rọc phách") sheets */
  soPhach?: string;
  soThuTu?: string;
  /** Compact cross-device JPEG thumbnail stored inside Firestore detected map (stripped from localStorage) */
  cloudThumb?: string;
}

export interface Part1ItemResult {
  question: number;
  selected: Part1Choice | 'MULTI' | null;
  correct: Part1Choice | null;
  isCorrect: boolean;
  points: number;
  maxPoints: number;
}

export interface Part2ItemResult {
  question: number;
  subResults: Record<
    Part2SubKey,
    {
      selected: Part2Choice | 'MULTI' | null;
      correct: Part2Choice | null;
      isCorrect: boolean;
    }
  >;
  correctSubCount: number; // 0..4
  points: number;
  maxPoints: number;
}

export interface Part3ItemResult {
  question: number;
  detected: string;
  correct: string;
  isCorrect: boolean;
  points: number;
  maxPoints: number;
}

export interface GradeBreakdown {
  part1Score: number;
  part1Max: number;
  part1CorrectCount: number;
  part2Score: number;
  part2Max: number;
  part2FullCorrectCount: number;
  part3Score: number;
  part3Max: number;
  part3CorrectCount: number;
  part4Score: number;
  part4Max: number;
  totalScore: number;
  totalMax: number;
  part1Items: Part1ItemResult[];
  part2Items: Part2ItemResult[];
  part3Items: Part3ItemResult[];
}

export type StudentNameSource = 'roster' | 'ai' | 'manual' | 'none';

export interface GradedPaper {
  id: string;
  examId: string;
  sbd: string;
  studentName?: string;
  studentNameSource?: StudentNameSource;
  examCode: string;
  templateIdUsed?: string;
  scannedAt: string;
  detected: DetectedSheetData;
  part4Score: number;
  breakdown: GradeBreakdown;
  thumbnailDataUrl?: string;
}

export interface Exam {
  id: string;
  name: string;
  subject: string;
  date: string;
  presetId: string;
  /** 'auto' (default) or a specific SheetTemplate id */
  templateId?: string;
  config: ExamConfig;
  answerKeys: AnswerKey[];
  papers: GradedPaper[];
  /** Optional class roster mapping normalized SBD -> full Vietnamese student name */
  roster?: Record<string, string>;
}

/** Reusable class roster saved across exams (stored locally, synced via JSON backup) */
export interface SavedClassRoster {
  id: string;
  name: string;
  students: Record<string, string>;
  updatedAt: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface CornerQuad {
  tl: Point2D;
  tr: Point2D;
  br: Point2D;
  bl: Point2D;
}

export type FiducialStyle = 'cv1239_ten_squares' | 'four_corners_black' | 'page_frame';

export interface NormalizedRect {
  u0: number; // left center or box edge (0..1)
  v0: number; // top center or box edge (0..1)
  u1: number; // right (0..1)
  v1: number; // bottom (0..1)
}

export interface TemplateDigitGrid extends NormalizedRect {
  columns: number; // e.g. 6 or 8 for SBD, 3 or 4 for exam code
  rows: number; // usually 10 (digits 0..9)
  radiusU: number;
  radiusV: number;
  colCoordsU?: number[];
  rowCoordsV?: number[];
}

export interface TemplatePart1Block extends NormalizedRect {
  startQuestion: number; // e.g. 1, 11, 21...
  questionCount: number; // rows in this column block
  optionsCount: number; // 4 (A, B, C, D)
  radiusU: number;
  radiusV: number;
  colCoordsU?: number[];
  rowCoordsV?: number[];
}

export interface TemplatePart2Block extends NormalizedRect {
  startQuestion: number; // e.g. 1
  questionCount: number; // e.g. 2 or 4 side-by-side
  subItems: number; // 4 (a, b, c, d)
  radiusU: number;
  radiusV: number;
  colCoordsU?: number[];
  rowCoordsV?: number[];
}

export interface TemplatePart3Block extends NormalizedRect {
  startQuestion: number;
  questionCount: number;
  columnsPerQuestion: number; // 4
  radiusU: number;
  radiusV: number;
  colCoordsU?: number[];
  rowCoordsV?: number[];
}

export interface TemplateGeometry {
  sbdRegion?: TemplateDigitGrid;
  examCodeRegion?: TemplateDigitGrid;
  part1Blocks: TemplatePart1Block[];
  part2Blocks?: TemplatePart2Block[];
  part3Blocks?: TemplatePart3Block[];
  nameStripRegion?: NormalizedRect;
  /** Optional header box containing handwritten "Số phách" & "Số thứ tự" on cut-off ("rọc phách") sheets */
  phachRegion?: NormalizedRect;
}

export interface SheetTemplate {
  id: string;
  name: string;
  description: string;
  isBuiltIn?: boolean;
  aspectRatio: number; // canonical height / width
  fiducialStyle: FiducialStyle;
  geometry: TemplateGeometry;
  previewDataUrl?: string;
  createdAt?: string;
}

export const BUILT_IN_CV1239_TEMPLATE_ID = 'cv1239_2025';

export interface AnswerKeyAnomaly {
  id: string;
  examCode: string;
  section: 'P1' | 'P2' | 'P3';
  question: number;
  subKey?: Part2SubKey;
  label: string;
  currentAnswer: string;
  suggestedAnswer: string;
  sampleSize: number;
  correctCount: number;
  suggestedCount: number;
  accuracyPercent: number;
  suggestedPercent: number;
}

export type CloudSyncStatus = 'offline' | 'idle' | 'syncing' | 'synced' | 'error';

export interface SyncProgressState {
  phase: 'idle' | 'checking' | 'pulling' | 'pushing' | 'done' | 'error';
  label: string;
  current: number;
  total: number;
  skipped?: number;
  downloaded?: number;
}

export type AppTab = 'exams' | 'keys' | 'scan' | 'results';
export type ScanMode = 'grade' | 'batch' | 'masterKey';
