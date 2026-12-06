import type { AnswerKey, Part1Choice, Part2Choice, Part2SubKey } from '../types/exam';
import { createEmptyAnswerKey } from '../data/presets';

export interface PdfTextItemInput {
  str: string;
  x: number;
  y: number;
  width?: number;
}

export interface PdfTextCell {
  x: number;
  text: string;
}

export interface PdfTextLine {
  y: number;
  cells: PdfTextCell[];
  text: string;
}

export interface PdfPageText {
  pageNumber: number;
  lines: PdfTextLine[];
  fullText: string;
}

export interface ParsedPdfAnswerKey {
  id: string;
  sourceFile: string;
  pageRange: string;
  rawCode: string;
  code: string;
  title?: string;
  key: AnswerKey;
  counts: {
    part1: number;
    part2Questions: number;
    part2Subs: number;
    part3: number;
  };
  method: 'local' | 'ai';
  warnings: string[];
}

const SUB_KEYS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

/**
 * Normalizes Vietnamese exam codes (e.g. "307" -> "0307", "0102" -> "0102")
 * so they match the 4-digit OMR Mã đề grid on CV 1239.
 */
export function normalizeExamCode(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length <= 4) return digits.padStart(4, '0');
  return digits.slice(-4);
}

/**
 * Normalizes a Phần III short-answer numeric string to CV 1239 4-character format
 * (ASCII minus '-', comma decimal ',', max 4 characters).
 */
export function normalizePart3Value(raw: string): string {
  let clean = raw
    .trim()
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, '')
    .replace(/\./g, ',')
    .replace(/[^0-9,\-]/g, '');

  // Keep only a leading minus sign
  if (clean.includes('-')) {
    const neg = clean.startsWith('-');
    clean = (neg ? '-' : '') + clean.replace(/-/g, '');
  }

  // Keep only first decimal comma
  const firstComma = clean.indexOf(',');
  if (firstComma !== -1) {
    clean =
      clean.slice(0, firstComma + 1) +
      clean.slice(firstComma + 1).replace(/,/g, '');
  }

  // Trim redundant trailing decimal zeros if over 4 chars (e.g. "15,0" -> "15", "25,00" -> "25")
  if (clean.includes(',')) {
    const trimmed = clean.replace(/,0+$/, '').replace(/(,\d*?[1-9])0+$/, '$1');
    if (clean.length > 4 || /,0+$/.test(clean)) {
      clean = trimmed;
    }
  }

  return clean.slice(0, 4);
}

/**
 * Groups raw PDF.js text items into top-to-bottom visual lines and left-to-right cells.
 */
export function buildLinesFromTextItems(items: PdfTextItemInput[]): PdfTextLine[] {
  const cleaned = items.filter((it) => it.str && it.str.trim().length > 0);
  if (cleaned.length === 0) return [];

  // Sort top-to-bottom (higher y first in PDF coordinate system), then left-to-right
  const sorted = [...cleaned].sort((a, b) => {
    if (Math.abs(b.y - a.y) > 4.2) return b.y - a.y;
    return a.x - b.x;
  });

  const rawRows: Array<{ y: number; items: PdfTextItemInput[] }> = [];
  for (const it of sorted) {
    let target = rawRows.find((r) => Math.abs(r.y - it.y) <= 4.2);
    if (!target) {
      target = { y: it.y, items: [] };
      rawRows.push(target);
    }
    target.items.push(it);
  }

  rawRows.sort((a, b) => b.y - a.y);

  return rawRows.map((row) => {
    const ordered = [...row.items].sort((a, b) => a.x - b.x);
    const cells: PdfTextCell[] = [];
    for (const item of ordered) {
      const piece = item.str.trim();
      if (!piece) continue;
      const prev = cells[cells.length - 1];
      // Merge tightly adjacent text fragments within the same visual cell (e.g. "Câu" + "1", "15" + ",0")
      const prevEnd = prev ? prev.x + prev.text.length * 4.8 : -999;
      if (prev && item.x - prevEnd < 10 && item.x - prev.x < 95) {
        const needsSpace =
          !/[,\-–(]$/.test(prev.text) && !/^[,):.\]]/.test(piece);
        prev.text = needsSpace ? `${prev.text} ${piece}` : `${prev.text}${piece}`;
      } else {
        cells.push({ x: item.x, text: piece });
      }
    }
    return {
      y: Math.round(row.y),
      cells,
      text: cells.map((c) => c.text).join('  '),
    };
  });
}

function stripDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function parseTfToken(raw: string): Part2Choice | null {
  const norm = stripDiacritics(raw).trim().toUpperCase();
  if (norm === 'DUNG' || norm === 'D' || norm === 'TRUE' || norm === 'T') return 'D';
  if (norm === 'SAI' || norm === 'S' || norm === 'FALSE' || norm === 'F') return 'S';
  return null;
}

interface PositionedLine extends PdfTextLine {
  pageNumber: number;
}

/**
 * Extracts an exam code (2–4 digits) from a line or a two-line wrap like:
 *   "ĐỀ KIỂM TRA ... (MÃ ĐỀ:"
 *   "307)"
 */
function extractExamCodeFromLines(
  lines: PositionedLine[],
  index: number
): { rawCode: string; normalized: string; consumedNextLine: boolean } | null {
  const cur = lines[index].text;
  const next = lines[index + 1]?.text ?? '';

  // Direct same-line match: "MÃ ĐỀ: 307", "Mã đề thi 0102", "ĐỀ SỐ 307", "Code: 307"
  const sameLineRe =
    /(?:m[aã]\s*đ[eề](?:\s*thi)?|đ[eề]\s*(?:thi\s*)?s[oố]|ma\s*de(?:\s*thi)?|code)\s*[:.\-–]?\s*([0-9]{2,4})\b/i;
  const m1 = cur.match(sameLineRe);
  if (m1) {
    const rawCode = m1[1];
    return { rawCode, normalized: normalizeExamCode(rawCode), consumedNextLine: false };
  }

  // Wrapped across two lines: line ends with "MÃ ĐỀ:" / "Mã đề:" and next line begins with "307)"
  const trailingHeaderRe = /(?:m[aã]\s*đ[eề](?:\s*thi)?|đ[eề]\s*s[oố]|ma\s*de)\s*[:.\-–]?\s*$/i;
  if (trailingHeaderRe.test(cur.trim()) && next) {
    const m2 = next.trim().match(/^([0-9]{2,4})\b/);
    if (m2) {
      const rawCode = m2[1];
      return { rawCode, normalized: normalizeExamCode(rawCode), consumedNextLine: true };
    }
  }

  return null;
}

function extractExamCodeFromFilename(fileName: string): string {
  const base = fileName.replace(/\.pdf$/i, '');
  const tagged = base.match(/(?:ma[\s_-]*de|de[\s_-]*so|de|md)[\s_-]*(\d{3,4})/i);
  if (tagged) return tagged[1];
  return '';
}

function isDetailedSolutionsHeading(text: string): boolean {
  const norm = stripDiacritics(text).trim().toUpperCase();
  return (
    /^(?:II|B|[2-9])\.\s*(?:LOI\s*GIAI|HUONG\s*DAN\s*GIAI|GIAI\s*CHI\s*TIET)/.test(norm) ||
    /^LOI\s*GIAI\s*CHI\s*TIET/.test(norm)
  );
}

function detectPartHeading(text: string): 1 | 2 | 3 | null {
  const norm = stripDiacritics(text).trim().toUpperCase();
  if (
    /(?:^|\b)(?:[1-3]\.\s*)?PHAN\s*III\b/.test(norm) ||
    /TRA\s*LOI\s*NGAN/.test(norm)
  ) {
    return 3;
  }
  if (
    /(?:^|\b)(?:[1-3]\.\s*)?PHAN\s*II\b/.test(norm) ||
    /TRAC\s*NGHIEM\s*DUNG\s*[/\-]\s*SAI/.test(norm)
  ) {
    return 2;
  }
  if (
    /(?:^|\b)(?:[1-3]\.\s*)?PHAN\s*I\b(?!\s*I)/.test(norm) ||
    /NHIEU\s*PHUONG\s*AN\s*LUA\s*CHON/.test(norm)
  ) {
    return 1;
  }
  return null;
}

function parsePart1QuickLines(
  lines: PositionedLine[],
  out: Record<number, Part1Choice | null>
) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Pattern A: Horizontal question header row ("Câu 1 | Câu 2 | ...") followed by choices row ("C | A | ...")
    const qHeaderCells: Array<{ q: number; x: number }> = [];
    for (const cell of line.cells) {
      const m = cell.text.match(/^(?:c[aâ]u\s*)?(\d{1,3})\s*[:.]?$/i);
      if (m) {
        const q = Number(m[1]);
        if (q >= 1 && q <= 120) qHeaderCells.push({ q, x: cell.x });
      } else {
        // Also handle multiple "Câu 1 Câu 2 Câu 3" merged in one cell
        const multi = [...cell.text.matchAll(/c[aâ]u\s*(\d{1,3})\b/gi)];
        if (multi.length >= 2) {
          multi.forEach((mm, idx) => {
            const q = Number(mm[1]);
            if (q >= 1 && q <= 120) qHeaderCells.push({ q, x: cell.x + idx * 40 });
          });
        }
      }
    }

    if (qHeaderCells.length >= 2 && i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      const choiceTokens: Array<{ ch: Part1Choice; x: number }> = [];
      for (const cell of nextLine.cells) {
        const parts = cell.text.trim().split(/\s+/);
        for (const p of parts) {
          if (/^[ABCD]$/i.test(p)) {
            choiceTokens.push({ ch: p.toUpperCase() as Part1Choice, x: cell.x });
          }
        }
      }

      if (choiceTokens.length >= 2) {
        if (choiceTokens.length === qHeaderCells.length) {
          for (let k = 0; k < qHeaderCells.length; k++) {
            out[qHeaderCells[k].q] = choiceTokens[k].ch;
          }
        } else {
          // Match by nearest horizontal x coordinate
          for (const tok of choiceTokens) {
            let bestQ = qHeaderCells[0].q;
            let bestDist = Infinity;
            for (const qh of qHeaderCells) {
              const d = Math.abs(qh.x - tok.x);
              if (d < bestDist) {
                bestDist = d;
                bestQ = qh.q;
              }
            }
            out[bestQ] = tok.ch;
          }
        }
        i++; // skip consumed answer row
        continue;
      }
    }

    // Pattern B: Inline pairs "1. C  2. A" or "Câu 1: C" or "Câu 1 | C"
    const inlineMatches = [
      ...line.text.matchAll(/(?:c[aâ]u\s*)?(\d{1,3})\s*(?:[:.\-–|)]\s*|\s+)([A-D])(?=\s|$|[;,|])/gi),
    ];
    for (const m of inlineMatches) {
      const q = Number(m[1]);
      if (q >= 1 && q <= 120) {
        out[q] = m[2].toUpperCase() as Part1Choice;
      }
    }
  }
}

function parsePart1DetailedLines(
  lines: PositionedLine[],
  out: Record<number, Part1Choice | null>
) {
  for (const line of lines) {
    const matches = [
      ...line.text.matchAll(
        /c[aâ]u\s*(\d{1,3})\s*(?:\(\s*(?:ch[oọ]n|đ[aá]p\s*[aá]n)?\s*[:.]?\s*([A-D])\s*\)|[:.\-–]\s*(?:ch[oọ]n\s*)?([A-D])\b)/gi
      ),
    ];
    for (const m of matches) {
      const q = Number(m[1]);
      const ch = (m[2] || m[3] || '').toUpperCase() as Part1Choice;
      if (q >= 1 && q <= 120 && ['A', 'B', 'C', 'D'].includes(ch)) {
        if (!out[q]) out[q] = ch;
      }
    }
  }
}

function parsePart2QuickLines(
  lines: PositionedLine[],
  out: Record<number, Record<Part2SubKey, Part2Choice | null>>
) {
  let transposedQs: Array<{ q: number; x: number }> | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.text.trim();

    // Detect transposed header row: "Câu 1 | Câu 2 | Câu 3 | Câu 4"
    const headerQs: Array<{ q: number; x: number }> = [];
    for (const cell of line.cells) {
      const m = cell.text.match(/^c[aâ]u\s*(\d{1,2})$/i);
      if (m) {
        const q = Number(m[1]);
        if (q >= 1 && q <= 8) headerQs.push({ q, x: cell.x });
      }
    }
    if (headerQs.length >= 2) {
      transposedQs = headerQs;
      continue;
    }

    // Transposed sub-item row: "a) | Đúng | Sai | ..." or "Ý a) | Đ | S | ..."
    if (transposedQs) {
      const subMatch = trimmed.match(/^(?:[yý]\s*)?([a-d])\s*[).:\-–]?\s+(.+)$/i);
      if (subMatch) {
        const subKey = subMatch[1].toLowerCase() as Part2SubKey;
        const vals: Part2Choice[] = [];
        for (const cell of line.cells.slice(1)) {
          for (const tok of cell.text.split(/[\s,;|\-–]+/)) {
            const tf = parseTfToken(tok);
            if (tf) vals.push(tf);
          }
        }
        if (vals.length >= transposedQs.length) {
          transposedQs.forEach((hq, idx) => {
            if (!out[hq.q]) out[hq.q] = { a: null, b: null, c: null, d: null };
            out[hq.q][subKey] = vals[idx];
          });
          continue;
        }
      }
    }

    // Standard horizontal row: "Câu 1 | ĐÚNG | ĐÚNG | ĐÚNG | SAI" or "1 | Đ | S | Đ | S"
    const qRowMatch = trimmed.match(/^(?:c[aâ]u\s*)?(\d{1,2})\b\s*[:.\-–|]?\s*(.*)$/i);
    if (qRowMatch) {
      const q = Number(qRowMatch[1]);
      if (q < 1 || q > 8) continue;
      const rest = qRowMatch[2];

      // Check explicit labeled sub-items first: "a) Đúng, b) Sai, c) Đ, d) S"
      const labeled = [
        ...rest.matchAll(/([a-d])\s*[).:\-–]\s*(đ[uú]ng|dung|sai|true|false|[đdsft])\b/gi),
      ];
      if (labeled.length >= 2) {
        if (!out[q]) out[q] = { a: null, b: null, c: null, d: null };
        for (const m of labeled) {
          const sk = m[1].toLowerCase() as Part2SubKey;
          const tf = parseTfToken(m[2]);
          if (tf) out[q][sk] = tf;
        }
        continue;
      }

      // Unlabeled 4 tokens in order a, b, c, d: "ĐÚNG  ĐÚNG  ĐÚNG  SAI"
      const tokens = rest.split(/[\s,;|/\\\-–]+/).filter(Boolean);
      const parsedTfs = tokens
        .map((t) => parseTfToken(t))
        .filter((v): v is Part2Choice => v !== null);
      if (parsedTfs.length >= 4) {
        out[q] = {
          a: parsedTfs[0],
          b: parsedTfs[1],
          c: parsedTfs[2],
          d: parsedTfs[3],
        };
      }
    }
  }
}

function parsePart2DetailedLines(
  lines: PositionedLine[],
  out: Record<number, Record<Part2SubKey, Part2Choice | null>>
) {
  let currentQ: number | null = null;
  for (const line of lines) {
    const qMatch = line.text.trim().match(/^[•\-*]?\s*c[aâ]u\s*(\d{1,2})\s*[:.]?/i);
    if (qMatch) {
      const q = Number(qMatch[1]);
      if (q >= 1 && q <= 8) currentQ = q;
    }
    if (!currentQ) continue;
    const subMatch = line.text
      .trim()
      .match(/^(?:[yý]\s*)?([a-d])\s*[).:\-–]\s*(đ[uú]ng|dung|sai|true|false)\b/i);
    if (subMatch) {
      const sk = subMatch[1].toLowerCase() as Part2SubKey;
      const tf = parseTfToken(subMatch[2]);
      if (tf) {
        if (!out[currentQ]) out[currentQ] = { a: null, b: null, c: null, d: null };
        if (!out[currentQ][sk]) out[currentQ][sk] = tf;
      }
    }
  }
}

function parsePart3QuickLines(lines: PositionedLine[], out: Record<number, string>) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Pattern A: Horizontal header row ("Câu 1 | Câu 2 | Câu 3") + value row ("100 | 15 | 25")
    const qHeaderCells: Array<{ q: number; x: number }> = [];
    for (const cell of line.cells) {
      const m = cell.text.match(/^(?:c[aâ]u\s*)?(\d{1,2})\s*[:.]?$/i);
      if (m) {
        const q = Number(m[1]);
        if (q >= 1 && q <= 6) qHeaderCells.push({ q, x: cell.x });
      } else {
        const multi = [...cell.text.matchAll(/c[aâ]u\s*(\d{1,2})\b/gi)];
        if (multi.length >= 2) {
          multi.forEach((mm, idx) => {
            const q = Number(mm[1]);
            if (q >= 1 && q <= 6) qHeaderCells.push({ q, x: cell.x + idx * 50 });
          });
        }
      }
    }

    if (qHeaderCells.length >= 2 && i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      const valTokens: Array<{ val: string; x: number }> = [];
      for (const cell of nextLine.cells) {
        const matches = [...cell.text.matchAll(/[−–\-]?\d+(?:[.,]\d+)?/g)];
        for (const mm of matches) {
          const norm = normalizePart3Value(mm[0]);
          if (norm) valTokens.push({ val: norm, x: cell.x });
        }
      }

      if (valTokens.length >= 1) {
        if (valTokens.length === qHeaderCells.length) {
          for (let k = 0; k < qHeaderCells.length; k++) {
            out[qHeaderCells[k].q] = valTokens[k].val;
          }
        } else {
          for (const tok of valTokens) {
            let bestQ = qHeaderCells[0].q;
            let bestDist = Infinity;
            for (const qh of qHeaderCells) {
              const d = Math.abs(qh.x - tok.x);
              if (d < bestDist) {
                bestDist = d;
                bestQ = qh.q;
              }
            }
            out[bestQ] = tok.val;
          }
        }
        i++; // skip consumed value row
        continue;
      }
    }

    // Pattern B: Inline pairs "Câu 1: 100" or "Câu 1 | -1,5"
    const inlineMatches = [
      ...line.text.matchAll(/c[aâ]u\s*(\d{1,2})\s*[:.\-–|]\s*([−–\-]?\d+(?:[.,]\d+)?)/gi),
    ];
    for (const m of inlineMatches) {
      const q = Number(m[1]);
      const norm = normalizePart3Value(m[2]);
      if (q >= 1 && q <= 6 && norm) {
        out[q] = norm;
      }
    }
  }
}

function parsePart3DetailedLines(lines: PositionedLine[], out: Record<number, string>) {
  for (const line of lines) {
    const matches = [
      ...line.text.matchAll(
        /c[aâ]u\s*(\d{1,2})\s*\(\s*(?:đ[aá]p\s*s[oố]|đ[aá]p\s*[aá]n|k[eế]t\s*qu[aả]|kq)\s*[:.]?\s*([−–\-]?\d+(?:[.,]\d+)?)\s*\)/gi
      ),
    ];
    for (const m of matches) {
      const q = Number(m[1]);
      const norm = normalizePart3Value(m[2]);
      if (q >= 1 && q <= 6 && norm && !out[q]) {
        out[q] = norm;
      }
    }
  }
}

interface ExamCodeSection {
  rawCode: string;
  normalizedCode: string;
  title?: string;
  lines: PositionedLine[];
}

function parseSingleSection(
  section: ExamCodeSection,
  sourceFile: string,
  sectionIndex: number
): ParsedPdfAnswerKey | null {
  const key = createEmptyAnswerKey(section.normalizedCode || '0000');
  const warnings: string[] = [];

  // Partition lines into quick-answer region vs detailed-solutions region
  let splitIdx = section.lines.findIndex((l) => isDetailedSolutionsHeading(l.text));
  const quickRegion = splitIdx === -1 ? section.lines : section.lines.slice(0, splitIdx);
  const detailedRegion = splitIdx === -1 ? [] : section.lines.slice(splitIdx + 1);

  const bucketByPart = (region: PositionedLine[]) => {
    const buckets: Record<1 | 2 | 3, PositionedLine[]> = { 1: [], 2: [], 3: [] };
    let curPart: 1 | 2 | 3 | null = null;
    for (const l of region) {
      const detected = detectPartHeading(l.text);
      if (detected) {
        curPart = detected;
        continue;
      }
      if (curPart) {
        buckets[curPart].push(l);
      }
    }
    return buckets;
  };

  const quickBuckets = bucketByPart(quickRegion);
  const detailedBuckets = bucketByPart(detailedRegion);

  // Parse Quick Table first (highest precision)
  parsePart1QuickLines(quickBuckets[1], key.part1);
  parsePart2QuickLines(quickBuckets[2], key.part2);
  parsePart3QuickLines(quickBuckets[3], key.part3);

  // Fallback to detailed solutions for any part that was empty in quick table
  const countP1 = () => Object.values(key.part1).filter(Boolean).length;
  const countP2Subs = () =>
    Object.values(key.part2).reduce(
      (sum, row) => sum + SUB_KEYS.filter((s) => row?.[s] != null).length,
      0
    );
  const countP3 = () => Object.values(key.part3).filter((v) => v && v.trim().length > 0).length;

  if (countP1() === 0) {
    parsePart1DetailedLines(
      detailedBuckets[1].length > 0 ? detailedBuckets[1] : quickBuckets[1],
      key.part1
    );
  }
  if (countP2Subs() === 0) {
    parsePart2DetailedLines(
      detailedBuckets[2].length > 0 ? detailedBuckets[2] : quickBuckets[2],
      key.part2
    );
  }
  if (countP3() === 0) {
    parsePart3DetailedLines(
      detailedBuckets[3].length > 0 ? detailedBuckets[3] : quickBuckets[3],
      key.part3
    );
  }

  // Fallback if PDF had NO "Phần I / II / III" headers at all: try scanning whole quick region as Phần I
  if (countP1() === 0 && countP2Subs() === 0 && countP3() === 0) {
    parsePart1QuickLines(quickRegion, key.part1);
    parsePart1DetailedLines(section.lines, key.part1);
  }

  const p1Count = countP1();
  const p2Subs = countP2Subs();
  const p2Questions = Object.values(key.part2).filter((row) =>
    SUB_KEYS.some((s) => row?.[s] != null)
  ).length;
  const p3Count = countP3();

  if (p1Count === 0 && p2Subs === 0 && p3Count === 0) {
    return null;
  }

  if (!section.normalizedCode) {
    warnings.push('Không tìm thấy Mã đề trong file PDF — vui lòng nhập 4 chữ số trước khi lưu.');
  } else if (section.rawCode && section.rawCode.length < 4) {
    warnings.push(`Đã tự chuẩn hóa mã đề "${section.rawCode}" thành 4 số "${section.normalizedCode}" theo phiếu CV 1239.`);
  }

  const pageNums = section.lines.map((l) => l.pageNumber);
  const minP = Math.min(...pageNums);
  const maxP = Math.max(...pageNums);
  const pageRange = minP === maxP ? `Trang ${minP}` : `Trang ${minP}–${maxP}`;

  return {
    id: `pdfkey-${Date.now()}-${sectionIndex}-${section.normalizedCode || 'none'}`,
    sourceFile,
    pageRange,
    rawCode: section.rawCode,
    code: section.normalizedCode,
    title: section.title,
    key: {
      ...key,
      code: section.normalizedCode || '',
    },
    counts: {
      part1: p1Count,
      part2Questions: p2Questions,
      part2Subs: p2Subs,
      part3: p3Count,
    },
    method: 'local',
    warnings,
  };
}

/**
 * Parses one or multiple exam answer keys from extracted PDF page lines.
 * Automatically splits multi-code PDFs whenever a new "MÃ ĐỀ" block begins.
 */
export function parseAnswerKeysFromPdfPages(
  pages: PdfPageText[],
  sourceFile: string
): ParsedPdfAnswerKey[] {
  const allLines: PositionedLine[] = [];
  for (const page of pages) {
    for (const line of page.lines) {
      allLines.push({ ...line, pageNumber: page.pageNumber });
    }
  }
  if (allLines.length === 0) return [];

  const sections: ExamCodeSection[] = [];
  let current: ExamCodeSection | null = null;

  for (let i = 0; i < allLines.length; i++) {
    const line = allLines[i];
    const codeHit = extractExamCodeFromLines(allLines, i);

    if (codeHit) {
      const sameAsCurrent =
        current && current.normalizedCode && current.normalizedCode === codeHit.normalized;

      if (!current) {
        current = {
          rawCode: codeHit.rawCode,
          normalizedCode: codeHit.normalized,
          title: line.text.slice(0, 90),
          lines: [line],
        };
        sections.push(current);
      } else if (!current.normalizedCode) {
        // Attach discovered code to initial preamble section
        current.rawCode = codeHit.rawCode;
        current.normalizedCode = codeHit.normalized;
        current.title = current.title ?? line.text.slice(0, 90);
        current.lines.push(line);
      } else if (!sameAsCurrent) {
        // Brand-new exam code encountered inside the same PDF!
        current = {
          rawCode: codeHit.rawCode,
          normalizedCode: codeHit.normalized,
          title: line.text.slice(0, 90),
          lines: [line],
        };
        sections.push(current);
      } else {
        // Same exam code repeated in running header/footer on page 2 -> stay in current section
        current.lines.push(line);
      }

      if (codeHit.consumedNextLine && i + 1 < allLines.length) {
        current.lines.push(allLines[i + 1]);
        i++;
      }
      continue;
    }

    if (!current) {
      current = {
        rawCode: '',
        normalizedCode: '',
        lines: [],
      };
      sections.push(current);
    }
    current.lines.push(line);
  }

  // Filename fallback if only 1 section and no code was found in PDF text
  if (sections.length === 1 && !sections[0].normalizedCode) {
    const fromName = extractExamCodeFromFilename(sourceFile);
    if (fromName) {
      sections[0].rawCode = fromName;
      sections[0].normalizedCode = normalizeExamCode(fromName);
    }
  }

  const results: ParsedPdfAnswerKey[] = [];
  sections.forEach((sec, idx) => {
    const parsed = parseSingleSection(sec, sourceFile, idx);
    if (parsed) results.push(parsed);
  });

  return results;
}
