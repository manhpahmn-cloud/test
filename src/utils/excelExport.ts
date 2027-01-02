import type * as XLSX from 'xlsx';
import type { Exam, GradedPaper, StudentNameSource } from '../types/exam';
import { computeExamStats, computeQuestionAnalytics, roundScore } from '../omr/scoring';
import { isPhachSheetPaper, lookupRosterName, normalizeSbd } from './rosterUtils';

export { lookupRosterName, normalizeSbd } from './rosterUtils';

let xlsxModulePromise: Promise<typeof import('xlsx')> | null = null;

async function loadXlsx(): Promise<typeof import('xlsx')> {
  if (!xlsxModulePromise) {
    xlsxModulePromise = import('xlsx');
  }
  return xlsxModulePromise;
}

/**
 * Neutralizes spreadsheet formula injection on untrusted string cells (e.g. OCR text or student names)
 * while preserving ordinary numeric strings cleanly when exported as text.
 */
export function sanitizeSpreadsheetCell(value: string): string {
  const trimmed = value.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) return '';
  if (/^[=+\-@\t]/.test(trimmed)) {
    return `'${trimmed}`;
  }
  return trimmed;
}

function classifyVietnameseGrade(score: number, maxScore: number): string {
  if (maxScore <= 0) return '—';
  const ratio = score / maxScore;
  if (ratio >= 0.8) return 'Giỏi';
  if (ratio >= 0.65) return 'Khá';
  if (ratio >= 0.5) return 'Trung bình';
  return 'Chưa đạt';
}

function formatNameSourceLabel(source?: StudentNameSource): string {
  switch (source) {
    case 'roster':
      return 'Danh sách lớp';
    case 'ai':
      return 'AI đọc tay';
    case 'manual':
      return 'Nhập tay';
    default:
      return '';
  }
}

/**
 * Parses an uploaded Excel (.xlsx/.xls) or CSV class roster file into a normalized SBD -> Họ tên map.
 * Automatically detects Vietnamese column headers (SBD, Số báo danh, Họ và tên, Họ đệm + Tên).
 */
export async function parseClassRosterFile(file: File): Promise<{
  roster: Record<string, string>;
  totalRows: number;
  skippedRows: number;
}> {
  const [XLSX, buffer] = await Promise.all([loadXlsx(), file.arrayBuffer()]);
  const workbook = XLSX.read(buffer, { type: 'array', raw: false });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    return { roster: {}, totalRows: 0, skippedRows: 0 };
  }
  const sheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    raw: false,
  });

  if (rows.length === 0) {
    return { roster: {}, totalRows: 0, skippedRows: 0 };
  }

  // Locate header row within the first 8 rows
  const normHeader = (cell: unknown) =>
    String(cell ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  let headerIdx = -1;
  let sbdCol = -1;
  let fullNameCol = -1;
  let firstNameCol = -1;
  let lastNameCol = -1;

  for (let r = 0; r < Math.min(8, rows.length); r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    let foundSbd = -1;
    let foundFull = -1;
    let foundLast = -1;
    let foundFirst = -1;

    row.forEach((cell, idx) => {
      const h = normHeader(cell);
      if (!h) return;
      if (
        foundSbd === -1 &&
        (h === 'sbd' ||
          h.includes('so bao danh') ||
          h.includes('ma hoc sinh') ||
          h.includes('ma thi sinh') ||
          h === 'ma hs')
      ) {
        foundSbd = idx;
      } else if (
        foundFull === -1 &&
        (h.includes('ho va ten') ||
          h.includes('ho ten') ||
          h.includes('student name') ||
          h === 'full name')
      ) {
        foundFull = idx;
      } else if (foundLast === -1 && (h === 'ho' || h.includes('ho dem') || h.includes('ho lot'))) {
        foundLast = idx;
      } else if (foundFirst === -1 && (h === 'ten' || h === 'ten hoc sinh' || h === 'name')) {
        foundFirst = idx;
      }
    });

    if (foundSbd !== -1 && (foundFull !== -1 || foundFirst !== -1)) {
      headerIdx = r;
      sbdCol = foundSbd;
      fullNameCol = foundFull;
      lastNameCol = foundLast;
      firstNameCol = foundFirst;
      break;
    }
  }

  // Fallback: if no header row matched, assume column 0 = SBD and column 1 = Name
  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
  if (sbdCol === -1) {
    sbdCol = 0;
    fullNameCol = 1;
  }

  const roster: Record<string, string> = {};
  let totalRows = 0;
  let skippedRows = 0;

  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const rawSbd = normalizeSbd(row[sbdCol]);
    let name = '';
    if (fullNameCol !== -1) {
      name = String(row[fullNameCol] ?? '').trim();
    } else if (lastNameCol !== -1 && firstNameCol !== -1) {
      name = `${String(row[lastNameCol] ?? '').trim()} ${String(row[firstNameCol] ?? '').trim()}`.trim();
    } else if (firstNameCol !== -1) {
      name = String(row[firstNameCol] ?? '').trim();
    }

    if (!rawSbd && !name) continue;
    if (rawSbd.length >= 4 && name.length >= 2) {
      roster[rawSbd] = name.replace(/\s+/g, ' ');
      totalRows++;
    } else {
      skippedRows++;
    }
  }

  return { roster, totalRows, skippedRows };
}

/**
 * Generates and downloads a ready-to-use Vietnamese sample class roster Excel template (.xlsx).
 */
export async function downloadSampleRosterTemplate(examName: string): Promise<void> {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  const data = [
    ['STT', 'Số báo danh', 'Họ và tên', 'Lớp'],
    [1, '24010112', 'Nguyễn Minh Khôi', '12A1'],
    [2, '24010145', 'Trần Thảo Vy', '12A1'],
    [3, '24010208', 'Lê Hoàng Nam', '12A1'],
    [4, '24010614', 'Phạm Gia Huy', '12A1'],
    [5, '24010722', 'Võ Ngọc Lan Anh', '12A1'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = [{ wch: 6 }, { wch: 16 }, { wch: 26 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Danh sách lớp');
  const safeName = examName.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 32) || 'Lop';
  XLSX.writeFile(wb, `Mau_DanhSachLop_${safeName}.xlsx`);
}

/**
 * Builds a complete 3-sheet Excel workbook (Bảng điểm, Chi tiết câu, Thống kê)
 * suitable for immediate download or programmatic testing.
 */
export async function buildExamWorkbook(
  exam: Exam,
  papersOverride?: GradedPaper[]
): Promise<XLSX.WorkBook> {
  const XLSX = await loadXlsx();
  const papers = papersOverride ?? exam.papers;
  const hasPhachPapers = papers.some((p) => isPhachSheetPaper(p));
  const syntheticExam: Exam = { ...exam, papers };
  const stats = computeExamStats(papers);
  const analytics = computeQuestionAnalytics(syntheticExam);
  const wb = XLSX.utils.book_new();

  // ---- SHEET 1: Bảng điểm ----
  const scoreHeader = [
    'STT',
    ...(hasPhachPapers ? ['Số phách', 'Số thứ tự'] : []),
    'Số báo danh',
    'Họ và tên',
    'Mã đề',
    `Phần I (/${roundScore(exam.config.part1Count * exam.config.part1PointsPerQ)})`,
    `Phần II (/${roundScore(exam.config.part2Count * exam.config.part2MaxPointsPerQ)})`,
    `Phần III (/${roundScore(exam.config.part3Count * exam.config.part3PointsPerQ)})`,
    ...(exam.config.includePart4Essay ? [`Tự luận (/${exam.config.part4MaxPoints})`] : []),
    'Tổng điểm',
    'Thang điểm',
    'Xếp loại',
    'Nguồn họ tên',
    'Ghi chú',
  ];

  const sheet1Rows: (string | number)[][] = [
    [
      hasPhachPapers
        ? 'BẢNG ĐIỂM THI TRẮC NGHIỆM — PHIẾU RỌC PHÁCH GDPT 2025'
        : 'BẢNG ĐIỂM THI TRẮC NGHIỆM — MẪU BỘ GD 2025 (CV 1239)',
    ],
    ['Kỳ thi:', sanitizeSpreadsheetCell(exam.name), 'Môn:', sanitizeSpreadsheetCell(exam.subject), 'Ngày:', exam.date],
    [
      'Tổng số bài:',
      stats.count,
      'Điểm TB:',
      stats.count > 0 ? stats.average : 0,
      'Cao nhất / Thấp nhất:',
      stats.count > 0 ? `${stats.highest.toFixed(2)} / ${stats.lowest.toFixed(2)}` : '—',
    ],
    [],
    scoreHeader,
  ];

  papers.forEach((p, idx) => {
    const isPhach = isPhachSheetPaper(p);
    const soPhach = p.detected?.soPhach?.trim() || (isPhach ? p.sbd.trim() : '');
    const soThuTu = p.detected?.soThuTu?.trim() || '';
    const notes: string[] = [];
    if (isPhach) {
      if (!soPhach || soPhach.includes('?')) notes.push('Kiểm tra số phách');
    } else if (p.sbd.includes('?') || p.sbd.length < 8) {
      notes.push('Kiểm tra SBD');
    }
    if (!exam.answerKeys.some((k) => k.code === p.examCode)) notes.push('Chưa có đáp án mã đề');
    if (p.detected.warnings.length > 0) notes.push(`${p.detected.warnings.length} cảnh báo OMR`);

    sheet1Rows.push([
      idx + 1,
      ...(hasPhachPapers
        ? [sanitizeSpreadsheetCell(soPhach), sanitizeSpreadsheetCell(soThuTu)]
        : []),
      sanitizeSpreadsheetCell(p.sbd),
      sanitizeSpreadsheetCell(p.studentName ?? ''),
      sanitizeSpreadsheetCell(p.examCode),
      roundScore(p.breakdown.part1Score),
      roundScore(p.breakdown.part2Score),
      roundScore(p.breakdown.part3Score),
      ...(exam.config.includePart4Essay ? [roundScore(p.breakdown.part4Score)] : []),
      roundScore(p.breakdown.totalScore),
      roundScore(p.breakdown.totalMax),
      classifyVietnameseGrade(p.breakdown.totalScore, p.breakdown.totalMax),
      formatNameSourceLabel(p.studentNameSource),
      sanitizeSpreadsheetCell(notes.join('; ')),
    ]);
  });

  const ws1 = XLSX.utils.aoa_to_sheet(sheet1Rows);
  ws1['!cols'] = [
    { wch: 6 },
    ...(hasPhachPapers ? [{ wch: 12 }, { wch: 11 }] : []),
    { wch: 15 },
    { wch: 26 },
    { wch: 10 },
    { wch: 14 },
    { wch: 14 },
    { wch: 15 },
    ...(exam.config.includePart4Essay ? [{ wch: 13 }] : []),
    { wch: 12 },
    { wch: 12 },
    { wch: 13 },
    { wch: 16 },
    { wch: 28 },
  ];
  XLSX.utils.book_append_sheet(wb, ws1, 'Bảng điểm');

  // ---- SHEET 2: Chi tiết câu ----
  const detailHeader: string[] = [
    'STT',
    ...(hasPhachPapers ? ['Số phách', 'Số thứ tự'] : []),
    'Số báo danh',
    'Họ và tên',
    'Mã đề',
    'Tổng điểm',
  ];
  for (let q = 1; q <= exam.config.part1Count; q++) detailHeader.push(`PI.C${q}`);
  for (let q = 1; q <= exam.config.part2Count; q++) detailHeader.push(`PII.C${q}`);
  for (let q = 1; q <= exam.config.part3Count; q++) detailHeader.push(`PIII.C${q}`);

  const sheet2Rows: (string | number)[][] = [detailHeader];
  papers.forEach((p, idx) => {
    const isPhach = isPhachSheetPaper(p);
    const soPhach = p.detected?.soPhach?.trim() || (isPhach ? p.sbd.trim() : '');
    const soThuTu = p.detected?.soThuTu?.trim() || '';
    const row: (string | number)[] = [
      idx + 1,
      ...(hasPhachPapers
        ? [sanitizeSpreadsheetCell(soPhach), sanitizeSpreadsheetCell(soThuTu)]
        : []),
      sanitizeSpreadsheetCell(p.sbd),
      sanitizeSpreadsheetCell(p.studentName ?? ''),
      sanitizeSpreadsheetCell(p.examCode),
      roundScore(p.breakdown.totalScore),
    ];

    for (let q = 1; q <= exam.config.part1Count; q++) {
      const it = p.breakdown.part1Items[q - 1];
      if (!it) {
        row.push('');
      } else {
        const mark = it.selected === 'MULTI' ? '2+ ô' : (it.selected ?? '—');
        row.push(sanitizeSpreadsheetCell(`${mark} (${it.isCorrect ? 'Đ' : 'S'})`));
      }
    }

    for (let q = 1; q <= exam.config.part2Count; q++) {
      const it = p.breakdown.part2Items[q - 1];
      if (!it) {
        row.push('');
      } else {
        const summary = (['a', 'b', 'c', 'd'] as const)
          .map((sub) => {
            const val = it.subResults[sub].selected;
            return `${sub}:${val === 'D' ? 'Đ' : val === 'S' ? 'S' : val === 'MULTI' ? '?' : '-'}`;
          })
          .join(' ');
        row.push(sanitizeSpreadsheetCell(`${summary} (+${it.points.toFixed(2)})`));
      }
    }

    for (let q = 1; q <= exam.config.part3Count; q++) {
      const it = p.breakdown.part3Items[q - 1];
      if (!it) {
        row.push('');
      } else {
        row.push(sanitizeSpreadsheetCell(`${it.detected || '—'} (${it.isCorrect ? 'Đ' : 'S'})`));
      }
    }

    sheet2Rows.push(row);
  });

  const ws2 = XLSX.utils.aoa_to_sheet(sheet2Rows);
  ws2['!cols'] = [
    { wch: 6 },
    ...(hasPhachPapers ? [{ wch: 12 }, { wch: 11 }] : []),
    { wch: 14 },
    { wch: 24 },
    { wch: 9 },
    { wch: 11 },
    ...Array.from({ length: exam.config.part1Count }, () => ({ wch: 9 })),
    ...Array.from({ length: exam.config.part2Count }, () => ({ wch: 22 })),
    ...Array.from({ length: exam.config.part3Count }, () => ({ wch: 12 })),
  ];
  XLSX.utils.book_append_sheet(wb, ws2, 'Chi tiết câu');

  // ---- SHEET 3: Thống kê ----
  const bucketLabels = ['0 – 2', '2 – 4', '4 – 6', '6 – 8', '8 – 10'];
  const sheet3Rows: (string | number)[][] = [
    ['THỐNG KÊ KẾT QUẢ & PHÂN TÍCH CÂU HỎI'],
    ['Kỳ thi', sanitizeSpreadsheetCell(exam.name)],
    ['Môn thi', sanitizeSpreadsheetCell(exam.subject)],
    ['Ngày thi', exam.date],
    ['Số bài đã chấm', stats.count],
    ['Điểm trung bình', stats.count > 0 ? stats.average : 0],
    ['Điểm cao nhất', stats.count > 0 ? stats.highest : 0],
    ['Điểm thấp nhất', stats.count > 0 ? stats.lowest : 0],
    ['Tỷ lệ đạt (≥ 50%)', `${stats.passRate}%`],
    [],
    ['PHỔ ĐIỂM (THANG 10)'],
    ['Khoảng điểm', 'Số bài', 'Tỷ lệ (%)'],
    ...bucketLabels.map((label, i) => [
      label,
      stats.distribution[i] ?? 0,
      stats.count > 0 ? Math.round(((stats.distribution[i] ?? 0) / stats.count) * 100) : 0,
    ]),
    [],
    ['PHÂN TÍCH TỶ LỆ LÀM ĐÚNG THEO CÂU (TỪ KHÓ ĐẾN DỄ)'],
    ['Câu hỏi', 'Số bài đúng', 'Tổng số bài', 'Tỷ lệ đúng (%)'],
    ...analytics.map((q) => [q.label, q.correctCount, q.totalCount, q.accuracyPercent]),
  ];

  const ws3 = XLSX.utils.aoa_to_sheet(sheet3Rows);
  ws3['!cols'] = [{ wch: 30 }, { wch: 16 }, { wch: 16 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, ws3, 'Thống kê');

  return wb;
}

/**
 * Exports an exam (or a batch subset of papers) into a real multi-sheet .xlsx file.
 */
export async function exportExamToXlsx(
  exam: Exam,
  papersOverride?: GradedPaper[],
  filenamePrefix = 'BangDiem'
): Promise<string> {
  const XLSX = await loadXlsx();
  const wb = await buildExamWorkbook(exam, papersOverride);
  const safeName = exam.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'CV1239';
  const filename = `${filenamePrefix}_${safeName}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}
