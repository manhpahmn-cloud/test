import type { GradedPaper } from '../types/exam';
import { isPhachSheetPaper } from './rosterUtils';

export interface PhachMappingRow {
  soPhach: string;
  soThuTu: string;
  sbd?: string;
  studentName: string;
  className?: string;
}

export interface PhachMatchResult {
  matchedCount: number;
  unmatchedCount: number;
  skippedNonPhach: number;
  updatedPapers: GradedPaper[];
  previewRows: Array<{
    paperId: string;
    soPhach: string;
    soThuTu: string;
    oldSbd: string;
    newSbd: string;
    oldName: string;
    newName: string;
    score: number;
  }>;
}

export function normalizePhachCode(raw: string | undefined): string {
  return (raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
}

export function normalizePhachStt(raw: string | undefined): string {
  const clean = (raw ?? '').trim().replace(/\s+/g, '');
  if (!clean) return '';
  if (/^\d+$/.test(clean)) {
    return String(parseInt(clean, 10));
  }
  return clean.toUpperCase();
}

function normHeaderText(cell: unknown): string {
  return String(cell ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRowsToPhachMappings(rows: unknown[][]): {
  mappings: PhachMappingRow[];
  skippedRows: number;
} {
  if (rows.length === 0) return { mappings: [], skippedRows: 0 };

  let headerIdx = -1;
  let phachCol = -1;
  let sttCol = -1;
  let sbdCol = -1;
  let fullNameCol = -1;
  let lastNameCol = -1;
  let firstNameCol = -1;
  let classCol = -1;

  for (let r = 0; r < Math.min(8, rows.length); r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    let fPhach = -1;
    let fStt = -1;
    let fSbd = -1;
    let fFull = -1;
    let fLast = -1;
    let fFirst = -1;
    let fClass = -1;

    row.forEach((cell, idx) => {
      const h = normHeaderText(cell);
      if (!h) return;
      if (fPhach === -1 && (h === 'phach' || h.includes('so phach') || h.includes('ma phach') || h.includes('tui phach'))) {
        fPhach = idx;
      } else if (fStt === -1 && (h === 'stt' || h === 'so tt' || h.includes('so thu tu') || h === 'tt')) {
        fStt = idx;
      } else if (fSbd === -1 && (h === 'sbd' || h.includes('so bao danh') || h.includes('ma hoc sinh') || h.includes('ma thi sinh'))) {
        fSbd = idx;
      } else if (fFull === -1 && (h.includes('ho va ten') || h.includes('ho ten') || h === 'full name' || h === 'student name')) {
        fFull = idx;
      } else if (fLast === -1 && (h === 'ho' || h.includes('ho dem') || h.includes('ho lot'))) {
        fLast = idx;
      } else if (fFirst === -1 && (h === 'ten' || h === 'ten hs' || h === 'ten thi sinh')) {
        fFirst = idx;
      } else if (fClass === -1 && (h === 'lop' || h === 'ten lop' || h === 'class')) {
        fClass = idx;
      }
    });

    if (fPhach !== -1 && (fFull !== -1 || fFirst !== -1 || fSbd !== -1)) {
      headerIdx = r;
      phachCol = fPhach;
      sttCol = fStt;
      sbdCol = fSbd;
      fullNameCol = fFull;
      lastNameCol = fLast;
      firstNameCol = fFirst;
      classCol = fClass;
      break;
    }
  }

  const mappings: PhachMappingRow[] = [];
  let skippedRows = 0;
  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;

  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const cells = row.map((c) => String(c ?? '').trim());
    if (cells.every((c) => c === '')) continue;

    let soPhach = '';
    let soThuTu = '';
    let sbd = '';
    let studentName = '';
    let className = '';

    if (headerIdx >= 0) {
      soPhach = cells[phachCol] ?? '';
      soThuTu = sttCol >= 0 ? (cells[sttCol] ?? '') : '';
      sbd = sbdCol >= 0 ? (cells[sbdCol] ?? '') : '';
      if (fullNameCol >= 0 && cells[fullNameCol]) {
        studentName = cells[fullNameCol];
      } else {
        const parts: string[] = [];
        if (lastNameCol >= 0 && cells[lastNameCol]) parts.push(cells[lastNameCol]);
        if (firstNameCol >= 0 && cells[firstNameCol]) parts.push(cells[firstNameCol]);
        studentName = parts.join(' ').trim();
      }
      className = classCol >= 0 ? (cells[classCol] ?? '') : '';
    } else {
      // Headerless heuristic:
      // 4+ cols: [Số phách, STT, SBD, Họ tên, (Lớp?)]
      // 3 cols:  [Số phách, STT, Họ tên] OR [Số phách, SBD, Họ tên]
      // 2 cols:  [Số phách, Họ tên]
      const nonEmpty = cells.filter(Boolean);
      if (nonEmpty.length < 2) {
        skippedRows++;
        continue;
      }
      // Skip obvious header line that didn't match strict keywords
      const firstNorm = normHeaderText(nonEmpty[0]);
      if (firstNorm.includes('phach') && nonEmpty.some((c) => normHeaderText(c).includes('ten'))) {
        continue;
      }
      if (nonEmpty.length >= 4) {
        soPhach = nonEmpty[0];
        soThuTu = nonEmpty[1];
        sbd = nonEmpty[2];
        studentName = nonEmpty[3];
        className = nonEmpty[4] ?? '';
      } else if (nonEmpty.length === 3) {
        soPhach = nonEmpty[0];
        if (/^\d{1,3}$/.test(nonEmpty[1])) {
          soThuTu = nonEmpty[1];
        } else {
          sbd = nonEmpty[1];
        }
        studentName = nonEmpty[2];
      } else {
        soPhach = nonEmpty[0];
        studentName = nonEmpty[1];
      }
    }

    const normPhach = normalizePhachCode(soPhach);
    if (!normPhach || (!studentName && !sbd)) {
      skippedRows++;
      continue;
    }

    mappings.push({
      soPhach: soPhach.trim(),
      soThuTu: soThuTu.trim(),
      sbd: sbd.trim() || undefined,
      studentName: studentName.replace(/\s+/g, ' ').trim(),
      className: className.trim() || undefined,
    });
  }

  return { mappings, skippedRows };
}

/**
 * Parses pasted TSV/CSV/pipe phách table text into structured rows.
 */
export function parsePhachMappingText(rawText: string): {
  mappings: PhachMappingRow[];
  skippedRows: number;
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return { mappings: [], skippedRows: 0 };

  const rows: string[][] = lines.map((line) => {
    if (line.includes('\t')) return line.split('\t').map((c) => c.trim());
    if (line.includes('|')) return line.split('|').map((c) => c.trim());
    if (line.includes(';')) return line.split(';').map((c) => c.trim());
    if (line.includes(',')) return line.split(',').map((c) => c.trim());
    return line.split(/\s{2,}/).map((c) => c.trim());
  });

  return parseRowsToPhachMappings(rows);
}

/**
 * Parses an uploaded Excel (.xlsx/.xls) or CSV bảng phách file.
 */
export async function parsePhachMappingFile(file: File): Promise<{
  mappings: PhachMappingRow[];
  skippedRows: number;
}> {
  const XLSX = await import('xlsx');
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array', raw: false });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return { mappings: [], skippedRows: 0 };
  const sheet = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    raw: false,
  });
  return parseRowsToPhachMappings(rows);
}

/**
 * Matches phách table rows `(Số phách, Số thứ tự)` to graded papers, updating student name & optional SBD
 * while preserving `detected.soPhach` and `detected.soThuTu` intact.
 */
export function matchPhachMappingsToPapers(
  papers: GradedPaper[],
  mappings: PhachMappingRow[],
  options?: { overwriteSbd?: boolean }
): PhachMatchResult {
  const overwriteSbd = options?.overwriteSbd !== false;
  const byPair = new Map<string, PhachMappingRow>();
  const byPhachList = new Map<string, PhachMappingRow[]>();

  for (const row of mappings) {
    const pKey = normalizePhachCode(row.soPhach);
    const sKey = normalizePhachStt(row.soThuTu);
    if (!pKey) continue;
    if (sKey) {
      byPair.set(`${pKey}::${sKey}`, row);
    }
    const arr = byPhachList.get(pKey) ?? [];
    arr.push(row);
    byPhachList.set(pKey, arr);
  }

  let matchedCount = 0;
  let unmatchedCount = 0;
  let skippedNonPhach = 0;
  const updatedPapers: GradedPaper[] = [];
  const previewRows: PhachMatchResult['previewRows'] = [];

  for (const paper of papers) {
    const isPhach = isPhachSheetPaper(paper);
    const rawPhach = paper.detected?.soPhach?.trim() || (isPhach ? paper.sbd.trim() : '');
    const rawStt = paper.detected?.soThuTu?.trim() || '';
    const normPhach = normalizePhachCode(rawPhach);
    const normStt = normalizePhachStt(rawStt);

    if (!normPhach) {
      skippedNonPhach++;
      continue;
    }

    let matched: PhachMappingRow | undefined;
    if (normStt) {
      matched = byPair.get(`${normPhach}::${normStt}`);
    }
    if (!matched && !normStt) {
      const candidates = byPhachList.get(normPhach);
      if (candidates && candidates.length === 1) {
        matched = candidates[0];
      }
    }

    if (!matched) {
      unmatchedCount++;
      continue;
    }

    const nextSbd =
      overwriteSbd && matched.sbd && matched.sbd.length > 0 ? matched.sbd : paper.sbd;
    const nextName = matched.studentName || paper.studentName || '';
    const nextPaper: GradedPaper = {
      ...paper,
      sbd: nextSbd,
      studentName: nextName || undefined,
      studentNameSource: nextName ? 'roster' : paper.studentNameSource,
      detected: {
        ...paper.detected,
        soPhach: paper.detected?.soPhach?.trim() || rawPhach,
        soThuTu: paper.detected?.soThuTu?.trim() || rawStt || matched.soThuTu || undefined,
      },
    };

    matchedCount++;
    updatedPapers.push(nextPaper);
    previewRows.push({
      paperId: paper.id,
      soPhach: nextPaper.detected.soPhach || rawPhach,
      soThuTu: nextPaper.detected.soThuTu || '',
      oldSbd: paper.sbd,
      newSbd: nextSbd,
      oldName: paper.studentName ?? '',
      newName: nextName,
      score: paper.breakdown.totalScore,
    });
  }

  return {
    matchedCount,
    unmatchedCount,
    skippedNonPhach,
    updatedPapers,
    previewRows,
  };
}
