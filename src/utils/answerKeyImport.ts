import type {
  AnswerKey,
  ExamConfig,
  Part1Choice,
  Part2Choice,
  Part2SubKey,
} from '../types/exam';
import { createEmptyAnswerKey } from '../data/presets';

export interface AnswerKeyStructureSummary {
  maxP1: number;
  maxP2: number;
  maxP3: number;
}

export interface ParsedExcelSheetResult {
  sheetName: string;
  keys: AnswerKey[];
  structure: AnswerKeyStructureSummary;
  warnings: string[];
}

export interface ParsedExcelWorkbookResult {
  sheets: ParsedExcelSheetResult[];
  selectedSheetName: string;
  keys: AnswerKey[];
  structure: AnswerKeyStructureSummary;
  warnings: string[];
}

export interface ParsedSingleQuickPaste {
  mode: 'single';
  part1: Record<number, Part1Choice>;
  part2: Record<number, Record<Part2SubKey, Part2Choice | null>>;
  part3: Record<number, string>;
  counts: { p1: number; p2: number; p3: number };
  structure: AnswerKeyStructureSummary;
}

export interface ParsedMultiQuickPaste {
  mode: 'multi';
  keys: AnswerKey[];
  structure: AnswerKeyStructureSummary;
  warnings: string[];
}

export type UnifiedQuickPasteResult = ParsedSingleQuickPaste | ParsedMultiQuickPaste;

type ClassifiedCell =
  | { kind: 'part1'; value: Part1Choice }
  | { kind: 'part2'; value: Record<Part2SubKey, Part2Choice | null> }
  | { kind: 'part3'; value: string };

const SUB_KEYS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

let xlsxModulePromise: Promise<typeof import('xlsx')> | null = null;

async function loadXlsx(): Promise<typeof import('xlsx')> {
  if (!xlsxModulePromise) {
    xlsxModulePromise = import('xlsx');
  }
  return xlsxModulePromise;
}

function normalizeExamCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Accept plain 3–4 digit codes ("1201", "101") or prefixed ("Mã đề 1201", "Đề 1201", "MD1201")
  const labeled = trimmed.match(
    /^(?:mã\s*đề(?:\s*thi)?|ma\s*de(?:\s*thi)?|đề(?:\s*thi)?|de(?:\s*thi)?|md|code)\s*[:#\-]?\s*(\d{2,4})$/iu
  );
  const digits = labeled ? labeled[1] : /^\d{3,4}$/.test(trimmed) ? trimmed : null;
  if (!digits) return null;
  if (digits.length === 3) return `0${digits}`;
  if (digits.length === 4) return digits;
  return digits.padStart(4, '0');
}

function normalizePart3Value(raw: string): string | null {
  const cleaned = raw.trim().replace(/\s+/g, '').replace(/\./g, ',');
  if (!/^-?\d+(?:,\d+)?$/.test(cleaned)) return null;
  const trimmed = cleaned.slice(0, 4);
  return trimmed || null;
}

function mapSingleTrueFalseChar(ch: string): Part2Choice | null {
  const upper = ch.toUpperCase();
  if (upper === 'Đ' || upper === 'D' || upper === 'T') return 'D';
  if (upper === 'S' || upper === 'F') return 'S';
  return null;
}

function parsePart2Token(raw: string): Record<Part2SubKey, Part2Choice | null> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Format 1: Labeled sub-items like "a)Đ b)S c)Đ d)S", "a-D b-S c-D d-S", "a:Đúng b:Sai..."
  const labeledMatches = [
    ...trimmed.matchAll(
      /(?:^|[\s,;|])([abcd])\s*[).:\-]?\s*(đúng|dung|sai|true|false|[đdstf])(?=$|[\s,;\-/|.)])/giu
    ),
  ];
  if (labeledMatches.length >= 2) {
    const row: Record<Part2SubKey, Part2Choice | null> = { a: null, b: null, c: null, d: null };
    for (const m of labeledMatches) {
      const sk = m[1].toLowerCase() as Part2SubKey;
      const tok = m[2].toLowerCase();
      if (tok === 'đúng' || tok === 'dung' || tok === 'true') {
        row[sk] = 'D';
      } else if (tok === 'sai' || tok === 'false') {
        row[sk] = 'S';
      } else {
        row[sk] = mapSingleTrueFalseChar(m[2]);
      }
    }
    return row;
  }

  // Format 2: Word list like "Đúng Sai Đúng Sai"
  const wordTokens = trimmed.split(/[\s,;\-/|]+/).filter(Boolean);
  if (
    wordTokens.length >= 2 &&
    wordTokens.length <= 4 &&
    wordTokens.every((w) => /^(đúng|dung|sai|true|false)$/iu.test(w))
  ) {
    const row: Record<Part2SubKey, Part2Choice | null> = { a: null, b: null, c: null, d: null };
    wordTokens.forEach((w, idx) => {
      row[SUB_KEYS[idx]] = /^(đúng|dung|true)$/iu.test(w) ? 'D' : 'S';
    });
    return row;
  }

  // Format 3: Compact 4-char sequence like "ĐSĐS", "ĐSSĐ", "DSDS", "Đ-S-Đ-S", "TFFT"
  const compact = trimmed.replace(/[\s,;\-/|]+/g, '');
  if (compact.length === 4) {
    const isViDs = /^[ĐDSđds]{4}$/u.test(compact);
    const isTf = /^[TFtf]{4}$/.test(compact);
    if (isViDs || isTf) {
      // Guard against pure "DDDD" unless it explicitly uses Vietnamese "Đ"
      if (isViDs && /^D{4}$/i.test(compact) && !/[Đđ]/u.test(compact)) {
        return null;
      }
      const row: Record<Part2SubKey, Part2Choice | null> = { a: null, b: null, c: null, d: null };
      for (let i = 0; i < 4; i++) {
        row[SUB_KEYS[i]] = mapSingleTrueFalseChar(compact[i]);
      }
      return row;
    }
  }

  return null;
}

/**
 * Classifies a single answer cell or token into Part I (A/B/C/D), Part II (Đ/S 4-item),
 * or Part III (short numeric answer).
 */
export function classifyAnswerCell(
  raw: unknown,
  hintSection?: 'part1' | 'part2' | 'part3'
): ClassifiedCell | null {
  const str = String(raw ?? '').trim();
  if (!str || str === '-' || str === '—' || str === 'null' || str === 'undefined') {
    return null;
  }

  // Check Part II first (4-char ĐSĐS / DSDS / TFFT / labeled a-Đ b-S...)
  const p2 = parsePart2Token(str);
  if (p2) {
    return { kind: 'part2', value: p2 };
  }

  // Check single Part I letter A/B/C/D (must NOT be Vietnamese 'Đ')
  if (/^[ABCDabcd]$/.test(str)) {
    return { kind: 'part1', value: str.toUpperCase() as Part1Choice };
  }

  // Check Part III numeric value ("2", "13", "6,2", "6.2", "-1,5")
  const p3 = normalizePart3Value(str);
  if (p3 !== null) {
    return { kind: 'part3', value: p3 };
  }

  // Explicit hint fallback for "DDDD" when inside a confirmed Part II section
  if (hintSection === 'part2' && /^[Dd]{4}$/.test(str.replace(/\s+/g, ''))) {
    return { kind: 'part2', value: { a: 'D', b: 'D', c: 'D', d: 'D' } };
  }

  return null;
}

function detectSectionBanner(row: unknown[]): 'part1' | 'part2' | 'part3' | null {
  const joined = row
    .map((c) => String(c ?? '').trim())
    .filter(Boolean)
    .join(' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();
  if (!joined || joined.length > 100) return null;
  if (/\bphan\s*(i|1)\b/.test(joined) && !/\bphan\s*(ii|iii|2|3)\b/.test(joined)) return 'part1';
  if (/\bphan\s*(ii|2)\b/.test(joined) || /dung\s*[/\-]\s*sai/.test(joined)) return 'part2';
  if (/\bphan\s*(iii|3)\b/.test(joined) || /tra\s*loi\s*ngan|dien\s*so/.test(joined)) return 'part3';
  return null;
}

function looksLikeQuestionHeader(raw: string): boolean {
  const norm = raw
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();
  return (
    norm === '' ||
    /^(cau|stt|question|q|bai|de|ma\s*de)/.test(norm) ||
    norm.includes('cau\\de') ||
    norm.includes('cau/de') ||
    norm.includes('cau / de')
  );
}

interface DetectedHeader {
  rowIdx: number;
  labelCol: number;
  codeCols: Array<{ colIdx: number; code: string }>;
}

function findHeaderRow(rows: unknown[][]): DetectedHeader | null {
  const limit = Math.min(rows.length, 12);
  for (let r = 0; r < limit; r++) {
    const row = rows[r] ?? [];
    const codeCols: Array<{ colIdx: number; code: string }> = [];
    const seenCodes = new Set<string>();
    let labelCol = -1;

    for (let c = 0; c < row.length; c++) {
      const cellStr = String(row[c] ?? '').trim();
      const code = normalizeExamCode(cellStr);
      if (code && !seenCodes.has(code)) {
        // Avoid treating a data row's question number in col 0 as an exam code
        if (c === 0 && rows.length > r + 1) {
          const nextCol0 = String(rows[r + 1]?.[0] ?? '').trim();
          if (/^\d{1,3}$/.test(nextCol0)) {
            labelCol = 0;
            continue;
          }
        }
        seenCodes.add(code);
        codeCols.push({ colIdx: c, code });
      } else if (labelCol === -1 && looksLikeQuestionHeader(cellStr)) {
        labelCol = c;
      }
    }

    if (codeCols.length >= 1) {
      // Verify at least 1 subsequent row has recognizable answer cells under these columns
      let answerRowHits = 0;
      const checkEnd = Math.min(rows.length, r + 8);
      for (let rr = r + 1; rr < checkEnd; rr++) {
        const dataRow = rows[rr] ?? [];
        const hasAns = codeCols.some((cc) => classifyAnswerCell(dataRow[cc.colIdx]) !== null);
        if (hasAns) answerRowHits++;
      }
      if (answerRowHits >= 1) {
        return {
          rowIdx: r,
          labelCol: labelCol === -1 ? 0 : labelCol,
          codeCols,
        };
      }
    }
  }
  return null;
}

function transposeMatrix(rows: unknown[][]): unknown[][] {
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const out: unknown[][] = [];
  for (let c = 0; c < maxCols; c++) {
    out.push(rows.map((r) => r[c] ?? ''));
  }
  return out;
}

/**
 * Parses a 2D spreadsheet/table matrix (e.g. "Câu\Đề | 1201 | 1202 | 1203 | 1204")
 * containing Part I (A/B/C/D), Part II (ĐSĐS / sub-rows 1a-1d), and Part III (numeric) answers.
 */
export function parseAnswerKeyMatrix(
  rawRows: unknown[][],
  baseConfig: ExamConfig,
  sheetName = 'Sheet1'
): ParsedExcelSheetResult {
  const warnings: string[] = [];
  const rows = rawRows.filter((r) =>
    Array.isArray(r) && r.some((cell) => String(cell ?? '').trim().length > 0)
  );

  if (rows.length < 2) {
    return {
      sheetName,
      keys: [],
      structure: { maxP1: 0, maxP2: 0, maxP3: 0 },
      warnings: [],
    };
  }

  let effectiveRows = rows;
  let header = findHeaderRow(effectiveRows);
  if (!header) {
    // Support transposed layout (Mã đề in column A, question numbers across row 1)
    const transposed = transposeMatrix(rows);
    const transposedHeader = findHeaderRow(transposed);
    if (transposedHeader) {
      effectiveRows = transposed;
      header = transposedHeader;
    }
  }

  if (!header || header.codeCols.length === 0) {
    return {
      sheetName,
      keys: [],
      structure: { maxP1: 0, maxP2: 0, maxP3: 0 },
      warnings: [],
    };
  }

  const keyMap = new Map<string, AnswerKey>();
  for (const { code } of header.codeCols) {
    keyMap.set(code, createEmptyAnswerKey(code, baseConfig));
  }

  let currentSection: 'part1' | 'part2' | 'part3' | undefined;
  let p1Seq = 0;
  let p2Seq = 0;
  let p3Seq = 0;
  const subRowQuestionMap = new Map<string, number>();

  for (let r = header.rowIdx + 1; r < effectiveRows.length; r++) {
    const row = effectiveRows[r] ?? [];
    const labelStr = String(row[header.labelCol] ?? '').trim();

    // Check if this row is a section header ("Phần I", "Phần II", "Phần III")
    const banner = detectSectionBanner(row);
    const anyAnswerInRow = header.codeCols.some(
      (cc) => classifyAnswerCell(row[cc.colIdx], currentSection) !== null
    );
    if (banner && !anyAnswerInRow) {
      currentSection = banner;
      continue;
    }

    // Check for per-sub-item Part II row format like "1a", "Câu 1a", "13b)"
    const subRowMatch = labelStr.match(/^(?:câu\s*)?(\d{1,2})\s*([abcd])\)?$/iu);
    if (subRowMatch) {
      const rawQKey = subRowMatch[1];
      const subKey = subRowMatch[2].toLowerCase() as Part2SubKey;
      const anyDs = header.codeCols.some((cc) => {
        const cStr = String(row[cc.colIdx] ?? '').trim();
        return /^(đúng|dung|sai|true|false|[đdstf])$/iu.test(cStr);
      });
      if (anyDs) {
        let mappedQ = subRowQuestionMap.get(rawQKey);
        if (!mappedQ) {
          p2Seq++;
          mappedQ = p2Seq;
          subRowQuestionMap.set(rawQKey, mappedQ);
        }
        for (const cc of header.codeCols) {
          const cStr = String(row[cc.colIdx] ?? '').trim();
          const val: Part2Choice | null =
            /^(đúng|dung|true)$/iu.test(cStr)
              ? 'D'
              : /^(sai|false)$/iu.test(cStr)
                ? 'S'
                : cStr.length === 1
                  ? mapSingleTrueFalseChar(cStr)
                  : null;
          if (val) {
            const key = keyMap.get(cc.code)!;
            const prev = key.part2[mappedQ] ?? { a: null, b: null, c: null, d: null };
            key.part2[mappedQ] = { ...prev, [subKey]: val };
          }
        }
        continue;
      }
    }

    // Classify every exam-code cell in this row and determine row kind by majority vote
    const classifiedPerCol = header.codeCols.map((cc) => ({
      code: cc.code,
      cell: classifyAnswerCell(row[cc.colIdx], currentSection),
    }));

    const counts = { part1: 0, part2: 0, part3: 0 };
    for (const item of classifiedPerCol) {
      if (item.cell) counts[item.cell.kind]++;
    }
    const totalValid = counts.part1 + counts.part2 + counts.part3;
    if (totalValid === 0) continue;

    let rowKind: 'part1' | 'part2' | 'part3';
    if (counts.part2 >= counts.part1 && counts.part2 >= counts.part3 && counts.part2 > 0) {
      rowKind = 'part2';
    } else if (counts.part3 > counts.part1 && counts.part3 >= counts.part2) {
      rowKind = 'part3';
    } else {
      rowKind = 'part1';
    }

    if (rowKind === 'part1') {
      p1Seq++;
      for (const item of classifiedPerCol) {
        if (item.cell?.kind === 'part1') {
          keyMap.get(item.code)!.part1[p1Seq] = item.cell.value;
        }
      }
    } else if (rowKind === 'part2') {
      p2Seq++;
      for (const item of classifiedPerCol) {
        const resolved =
          item.cell?.kind === 'part2'
            ? item.cell
            : classifyAnswerCell(
                row[header.codeCols.find((cc) => cc.code === item.code)!.colIdx],
                'part2'
              );
        if (resolved?.kind === 'part2') {
          keyMap.get(item.code)!.part2[p2Seq] = { ...resolved.value };
        }
      }
    } else {
      p3Seq++;
      for (const item of classifiedPerCol) {
        if (item.cell?.kind === 'part3') {
          keyMap.get(item.code)!.part3[p3Seq] = item.cell.value;
        }
      }
    }
  }

  const keys = [...keyMap.values()].filter((k) => {
    const hasP1 = Object.values(k.part1).some((v) => v !== null);
    const hasP2 = Object.values(k.part2).some((row) =>
      row ? SUB_KEYS.some((s) => row[s] !== null) : false
    );
    const hasP3 = Object.values(k.part3).some((v) => (v ?? '').trim().length > 0);
    return hasP1 || hasP2 || hasP3;
  });

  if (keys.length === 0) {
    return {
      sheetName,
      keys: [],
      structure: { maxP1: 0, maxP2: 0, maxP3: 0 },
      warnings,
    };
  }

  return {
    sheetName,
    keys,
    structure: {
      maxP1: p1Seq,
      maxP2: p2Seq,
      maxP3: p3Seq,
    },
    warnings,
  };
}

/**
 * Parses an Excel (.xlsx/.xls) or CSV ArrayBuffer into answer keys across all non-empty sheets.
 * Automatically skips empty sheets (e.g. default blank "Trang_tính1") and picks the richest sheet.
 */
export async function parseAnswerKeysFromExcelBuffer(
  buffer: ArrayBuffer,
  baseConfig: ExamConfig
): Promise<ParsedExcelWorkbookResult> {
  const XLSX = await loadXlsx();
  const workbook = XLSX.read(buffer, { type: 'array', raw: false });

  const sheets: ParsedExcelSheetResult[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
    });
    const parsed = parseAnswerKeyMatrix(rows, baseConfig, name);
    if (parsed.keys.length > 0) {
      sheets.push(parsed);
    }
  }

  if (sheets.length === 0) {
    return {
      sheets: [],
      selectedSheetName: '',
      keys: [],
      structure: { maxP1: 0, maxP2: 0, maxP3: 0 },
      warnings: [
        'Không tìm thấy bảng đáp án hợp lệ trong file Excel. Hãy đảm bảo dòng tiêu đề có mã đề (vd: 1201, 1202...) và các dòng dưới chứa đáp án A/B/C/D, ĐSĐS hoặc số.',
      ],
    };
  }

  // Pick sheet with the most total answers (code count * total questions)
  const best = [...sheets].sort((a, b) => {
    const scoreA =
      a.keys.length * (a.structure.maxP1 + a.structure.maxP2 * 4 + a.structure.maxP3);
    const scoreB =
      b.keys.length * (b.structure.maxP1 + b.structure.maxP2 * 4 + b.structure.maxP3);
    return scoreB - scoreA;
  })[0];

  return {
    sheets,
    selectedSheetName: best.sheetName,
    keys: best.keys,
    structure: best.structure,
    warnings: best.warnings,
  };
}

export async function parseAnswerKeysFromExcelFile(
  file: File,
  baseConfig: ExamConfig
): Promise<ParsedExcelWorkbookResult> {
  const buffer = await file.arrayBuffer();
  return parseAnswerKeysFromExcelBuffer(buffer, baseConfig);
}

/**
 * Generates and downloads a ready-to-fill Excel template matching the Vietnamese
 * GDPT 2025 multi-code layout (Câu\Đề | 1201 | 1202 | 1203 | 1204 with P.I, P.II ĐSĐS, P.III số).
 */
export async function downloadSampleAnswerKeyExcel(): Promise<void> {
  const XLSX = await loadXlsx();
  const rows: (string | number)[][] = [
    ['Câu\\Đề', '1201', '1202', '1203', '1204'],
    [1, 'D', 'C', 'C', 'C'],
    [2, 'C', 'B', 'B', 'D'],
    [3, 'D', 'A', 'D', 'C'],
    [4, 'D', 'C', 'B', 'C'],
    [5, 'C', 'A', 'B', 'A'],
    [6, 'C', 'C', 'A', 'C'],
    [7, 'D', 'B', 'D', 'D'],
    [8, 'C', 'A', 'D', 'A'],
    [9, 'A', 'A', 'B', 'A'],
    [10, 'D', 'B', 'A', 'C'],
    [11, 'D', 'D', 'C', 'D'],
    [12, 'B', 'B', 'C', 'A'],
    [13, 'ĐSĐS', 'ĐSSĐ', 'ĐSSĐ', 'ĐSSĐ'],
    [14, 'ĐSSĐ', 'ĐSSĐ', 'ĐSĐS', 'ĐĐĐS'],
    [15, 'ĐSSĐ', 'ĐSĐS', 'ĐSSĐ', 'ĐSSĐ'],
    [16, 'ĐĐĐS', 'ĐĐĐS', 'ĐĐĐS', 'ĐSĐS'],
    [17, '2', '2', '3', '3'],
    [18, '13', '6,2', '13', '2'],
    [19, '6,2', '13', '2', '6,2'],
    [20, '3', '3', '6,2', '13'],
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, ws, 'DapAn');
  XLSX.writeFile(wb, 'Mau_Dap_An_GDPT2025.xlsx');
}

function splitPastedTableRows(text: string): string[][] | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return null;

  // Prefer tab-separated (direct copy from Excel / Google Sheets)
  const tabLines = lines.filter((l) => l.includes('\t')).length;
  if (tabLines >= Math.max(2, Math.floor(lines.length * 0.5))) {
    return lines.map((l) => l.split('\t').map((c) => c.trim()));
  }

  // Or pipe-separated Markdown table
  const pipeLines = lines.filter((l) => l.includes('|')).length;
  if (pipeLines >= Math.max(2, Math.floor(lines.length * 0.5))) {
    return lines
      .filter((l) => !/^\|?[\s\-:|]+\|?$/.test(l))
      .map((l) =>
        l
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim())
      );
  }

  return null;
}

/**
 * Parses unified pasted answer text supporting ALL 3 parts (Phần I ABCD, Phần II ĐSĐS,
 * Phần III điền số) AND full multi-code Excel/Sheets tables copied via Ctrl+C.
 */
export function parseUnifiedQuickPaste(
  rawText: string,
  baseConfig: ExamConfig
): UnifiedQuickPasteResult {
  const trimmed = rawText.trim();
  const emptySingle: ParsedSingleQuickPaste = {
    mode: 'single',
    part1: {},
    part2: {},
    part3: {},
    counts: { p1: 0, p2: 0, p3: 0 },
    structure: { maxP1: 0, maxP2: 0, maxP3: 0 },
  };
  if (!trimmed) return emptySingle;

  // 1. Detect multi-code table pasted directly from Excel / Google Sheets
  const tableRows = splitPastedTableRows(trimmed);
  if (tableRows) {
    const matrixParsed = parseAnswerKeyMatrix(tableRows, baseConfig, 'Clipboard');
    if (matrixParsed.keys.length >= 1) {
      return {
        mode: 'multi',
        keys: matrixParsed.keys,
        structure: matrixParsed.structure,
        warnings: matrixParsed.warnings,
      };
    }
  }

  // 2. Single-code unified parser (handles line-by-line, 2-col Excel copy, mixed inline, or compact ABCD)
  const part1: Record<number, Part1Choice> = {};
  const part2: Record<number, Record<Part2SubKey, Part2Choice | null>> = {};
  const part3: Record<number, string> = {};

  let p1Seq = 0;
  let p2Seq = 0;
  let p3Seq = 0;
  let currentSection: 'part1' | 'part2' | 'part3' | undefined;
  let lastNumericLabel = 0;
  const subRowQuestionMap = new Map<string, number>();

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const pushClassified = (cell: ClassifiedCell, explicitQ?: number) => {
    if (cell.kind === 'part1') {
      p1Seq++;
      const q =
        explicitQ && explicitQ >= 1 && explicitQ <= 120 && currentSection !== 'part2' && currentSection !== 'part3'
          ? explicitQ
          : p1Seq;
      part1[q] = cell.value;
      if (q > p1Seq) p1Seq = q;
    } else if (cell.kind === 'part2') {
      p2Seq++;
      part2[p2Seq] = { ...cell.value };
    } else {
      p3Seq++;
      part3[p3Seq] = cell.value;
    }
  };

  for (const rawLine of lines) {
    // Check if the entire line is a section header or starts with one ("Phần I: A B C D")
    const sectionPrefix = rawLine.match(
      /^(?:phần|phan)\s*(iii|ii|i|3|2|1)\b[^:]*[:\-]?\s*(.*)$/iu
    );
    let lineBody = rawLine;
    if (sectionPrefix) {
      const tag = sectionPrefix[1].toLowerCase();
      currentSection =
        tag === 'iii' || tag === '3'
          ? 'part3'
          : tag === 'ii' || tag === '2'
            ? 'part2'
            : 'part1';
      lineBody = sectionPrefix[2].trim();
      if (!lineBody) continue;
    } else {
      const bannerOnly = detectSectionBanner([rawLine]);
      if (bannerOnly && classifyAnswerCell(rawLine) === null) {
        currentSection = bannerOnly;
        continue;
      }
    }

    // Handle 2-column tab/pipe paste like "1\tD", "13\tĐSĐS", "17\t6,2", or "1a\tĐ"
    if (lineBody.includes('\t')) {
      const cols = lineBody.split('\t').map((c) => c.trim()).filter(Boolean);
      if (cols.length === 2) {
        const subMatch = cols[0].match(/^(?:câu\s*)?(\d{1,2})\s*([abcd])\)?$/iu);
        if (subMatch) {
          const rawKey = subMatch[1];
          const sk = subMatch[2].toLowerCase() as Part2SubKey;
          const val = mapSingleTrueFalseChar(cols[1]);
          if (val) {
            let mappedQ = subRowQuestionMap.get(rawKey);
            if (!mappedQ) {
              p2Seq++;
              mappedQ = p2Seq;
              subRowQuestionMap.set(rawKey, mappedQ);
            }
            const prev = part2[mappedQ] ?? { a: null, b: null, c: null, d: null };
            part2[mappedQ] = { ...prev, [sk]: val };
            continue;
          }
        }
        const cell = classifyAnswerCell(cols[1], currentSection);
        if (cell) {
          const qNum = /^\d{1,3}$/.test(cols[0]) ? parseInt(cols[0], 10) : undefined;
          if (qNum) lastNumericLabel = qNum;
          pushClassified(cell, cell.kind === 'part1' ? qNum : undefined);
          continue;
        }
      }
    }

    // Handle single-line labeled Part II like "Câu 1: a-Đ b-S c-Đ d-S" or "1. a)Đ b)S c)Đ d)S"
    const strippedPrefix = lineBody.replace(/^(?:câu\s*)?\d{1,3}\s*[.:)\-]\s*/iu, '');
    const wholeLineP2 = parsePart2Token(strippedPrefix);
    if (wholeLineP2) {
      pushClassified({ kind: 'part2', value: wholeLineP2 });
      continue;
    }

    // Tokenize line without breaking decimal commas ("6,2") or labeled pairs ("13.ĐSĐS", "19.6,2")
    const rawTokens = lineBody.includes(';')
      ? lineBody.split(/\s*;\s*/).filter(Boolean)
      : lineBody.split(/\s+/).filter(Boolean);

    for (let ti = 0; ti < rawTokens.length; ti++) {
      // Strip trailing separators (",", ";") while preserving internal decimal comma ("6,2")
      let tok = rawTokens[ti].replace(/^[,;|]+|[,;|]+$/g, '').trim();
      if (!tok) continue;

      // Skip standalone "Câu" prefix before a number
      if (/^câu$/iu.test(tok)) continue;

      // Check standalone question index followed by next token ("1." + "D", "13:" + "ĐSĐS", "17)" + "6,2")
      const standaloneIdx = tok.match(/^(\d{1,3})[.:)\-]$/);
      if (standaloneIdx && ti + 1 < rawTokens.length) {
        const nextTok = rawTokens[ti + 1].replace(/^[,;|]+|[,;|]+$/g, '').trim();
        const nextCell = classifyAnswerCell(nextTok, currentSection);
        if (nextCell) {
          const qNum = parseInt(standaloneIdx[1], 10);
          lastNumericLabel = qNum;
          pushClassified(nextCell, nextCell.kind === 'part1' ? qNum : undefined);
          ti++;
          continue;
        }
      }

      // Check numbered token like "1A", "1.D", "13.ĐSĐS", "17:2", "19.6,2", "18)13"
      const numberedExplicit = tok.match(/^(\d{1,3})\s*[:)\-]\s*(.+)$/);
      if (numberedExplicit) {
        const qNum = parseInt(numberedExplicit[1], 10);
        const valCell = classifyAnswerCell(numberedExplicit[2], currentSection);
        if (valCell) {
          lastNumericLabel = qNum;
          pushClassified(valCell, valCell.kind === 'part1' ? qNum : undefined);
          continue;
        }
      }

      // Dot-separated numbered token: "1.D", "13.ĐSĐS", "19.6,2", or "17.2" when sequential
      const dotMatch = tok.match(/^(\d{1,3})\.(.+)$/);
      if (dotMatch) {
        const leftNum = parseInt(dotMatch[1], 10);
        const rightStr = dotMatch[2];
        const rightHasLetterOrComma = /[A-Za-zĐđ,\-]/u.test(rightStr);
        const isSequentialQ =
          lastNumericLabel > 0 && leftNum === lastNumericLabel + 1;
        if (rightHasLetterOrComma || isSequentialQ) {
          const valCell = classifyAnswerCell(rightStr, currentSection);
          if (valCell) {
            lastNumericLabel = leftNum;
            pushClassified(valCell, valCell.kind === 'part1' ? leftNum : undefined);
            continue;
          }
        }
      }

      // Compact numbered letter/ĐSĐS without punctuation: "1A", "12B", "13ĐSĐS"
      const compactNumbered = tok.match(/^(\d{1,3})([ABCDabcd]|[ĐDSđds]{4}|[TFtf]{4})$/u);
      if (compactNumbered) {
        const qNum = parseInt(compactNumbered[1], 10);
        const valCell = classifyAnswerCell(compactNumbered[2], currentSection);
        if (valCell) {
          lastNumericLabel = qNum;
          pushClassified(valCell, valCell.kind === 'part1' ? qNum : undefined);
          continue;
        }
      }

      // Direct cell classification ("D", "ĐSĐS", "2", "13", "6,2", "-1,5")
      const directCell = classifyAnswerCell(tok, currentSection);
      if (directCell) {
        pushClassified(directCell);
        continue;
      }

      // Compact multi-letter Part I string like "DCDDCCDCADDB" or "ABCD"
      if (
        /^[ABCDabcd]{2,}$/.test(tok) &&
        !/^[Đđ]/u.test(tok) &&
        currentSection !== 'part2' &&
        currentSection !== 'part3'
      ) {
        for (const ch of tok.toUpperCase()) {
          p1Seq++;
          part1[p1Seq] = ch as Part1Choice;
        }
      }
    }
  }

  const p1Keys = Object.keys(part1).map(Number);
  const p2Keys = Object.keys(part2).map(Number);
  const p3Keys = Object.keys(part3).map(Number);

  return {
    mode: 'single',
    part1,
    part2,
    part3,
    counts: {
      p1: p1Keys.length,
      p2: p2Keys.length,
      p3: p3Keys.length,
    },
    structure: {
      maxP1: p1Keys.length > 0 ? Math.max(...p1Keys) : 0,
      maxP2: p2Keys.length > 0 ? Math.max(...p2Keys) : 0,
      maxP3: p3Keys.length > 0 ? Math.max(...p3Keys) : 0,
    },
  };
}
