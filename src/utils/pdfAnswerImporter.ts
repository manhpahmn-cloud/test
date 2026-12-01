import * as pdfjsLib from 'pdfjs-dist';
import type { AnswerKey, Part1Choice, Part2Choice, Part2SubKey } from '../types/exam';
import { createEmptyAnswerKey } from '../data/presets';
import {
  type ParsedPdfAnswerKey,
  type PdfPageText,
  type PdfTextItemInput,
  buildLinesFromTextItems,
  normalizeExamCode,
  normalizePart3Value,
  parseAnswerKeysFromPdfPages,
} from '../omr/pdfAnswerParser';

// Ensure Vite-bundled PDF.js worker is configured
if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();
}

export const SAMPLE_ANSWER_PDF_URL = '/assets/aistudio/_e___kie__m_tra_12A5-2_97f85576.pdf';
export const SAMPLE_ANSWER_PDF_NAME = 'De_kiem_tra_12A5_MaDe_307.pdf';

export interface PdfImportBatchResult {
  keys: ParsedPdfAnswerKey[];
  errors: string[];
  fileCount: number;
}

interface AiParsedKeyPayload {
  code?: string;
  part1?: Array<{ q: number; answer: string }>;
  part2?: Array<{ q: number; a?: string; b?: string; c?: string; d?: string }>;
  part3?: Array<{ q: number; answer: string }>;
}

const SUB_KEYS: Part2SubKey[] = ['a', 'b', 'c', 'd'];

function parseAiChoice(val: unknown): Part1Choice | null {
  if (typeof val !== 'string') return null;
  const u = val.trim().toUpperCase();
  return u === 'A' || u === 'B' || u === 'C' || u === 'D' ? u : null;
}

function parseAiTf(val: unknown): Part2Choice | null {
  if (typeof val !== 'string') return null;
  const u = val.trim().toUpperCase();
  if (u === 'D' || u === 'Đ' || u === 'ĐÚNG' || u === 'DUNG' || u === 'T' || u === 'TRUE') {
    return 'D';
  }
  if (u === 'S' || u === 'SAI' || u === 'F' || u === 'FALSE') {
    return 'S';
  }
  return null;
}

/**
 * Fallback for scanned/image-only answer key PDFs: rasterizes up to 6 pages
 * and sends them to our server-side Gemini endpoint `/api/ocr/parse-answer-pdf`.
 */
async function fallbackParsePdfWithAi(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  fileName: string
): Promise<{ keys: ParsedPdfAnswerKey[]; error?: string }> {
  const maxPages = Math.min(6, pdfDoc.numPages);
  const pagesBase64: Array<{ pageNumber: number; mimeType: string; data: string }> = [];

  for (let p = 1; p <= maxPages; p++) {
    const page = await pdfDoc.getPage(p);
    const baseVp = page.getViewport({ scale: 1 });
    const scale = Math.min(1.8, 1280 / Math.max(1, Math.max(baseVp.width, baseVp.height)));
    const vp = page.getViewport({ scale: Math.max(1.1, scale) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
    page.cleanup();
    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    pagesBase64.push({
      pageNumber: p,
      mimeType: 'image/jpeg',
      data: dataUrl.replace(/^data:image\/jpeg;base64,/, ''),
    });
  }

  try {
    const resp = await fetch('/api/ocr/parse-answer-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName, pages: pagesBase64 }),
    });
    const body = (await resp.json().catch(() => ({}))) as {
      keys?: AiParsedKeyPayload[];
      error?: string;
    };
    if (!resp.ok) {
      return {
        keys: [],
        error: body.error || `Không thể đọc file scan PDF "${fileName}" qua AI (HTTP ${resp.status}).`,
      };
    }

    const rawList = Array.isArray(body.keys) ? body.keys : [];
    const results: ParsedPdfAnswerKey[] = [];

    rawList.forEach((raw, idx) => {
      const rawCode = typeof raw.code === 'string' ? raw.code.trim() : '';
      const code = normalizeExamCode(rawCode);
      const key: AnswerKey = createEmptyAnswerKey(code || '0000');

      if (Array.isArray(raw.part1)) {
        for (const item of raw.part1) {
          const q = Number(item?.q);
          const ans = parseAiChoice(item?.answer);
          if (q >= 1 && q <= 40 && ans) key.part1[q] = ans;
        }
      }
      if (Array.isArray(raw.part2)) {
        for (const item of raw.part2) {
          const q = Number(item?.q);
          if (q >= 1 && q <= 8) {
            key.part2[q] = {
              a: parseAiTf(item?.a),
              b: parseAiTf(item?.b),
              c: parseAiTf(item?.c),
              d: parseAiTf(item?.d),
            };
          }
        }
      }
      if (Array.isArray(raw.part3)) {
        for (const item of raw.part3) {
          const q = Number(item?.q);
          const ans = typeof item?.answer === 'string' ? normalizePart3Value(item.answer) : '';
          if (q >= 1 && q <= 6 && ans) key.part3[q] = ans;
        }
      }

      const p1 = Object.values(key.part1).filter(Boolean).length;
      const p2Subs = Object.values(key.part2).reduce(
        (sum, row) => sum + SUB_KEYS.filter((s) => row?.[s] != null).length,
        0
      );
      const p2Questions = Object.values(key.part2).filter((row) =>
        SUB_KEYS.some((s) => row?.[s] != null)
      ).length;
      const p3 = Object.values(key.part3).filter((v) => v && v.trim().length > 0).length;

      if (p1 === 0 && p2Subs === 0 && p3 === 0) return;

      const warnings: string[] = [];
      if (!code) {
        warnings.push('AI chưa đọc rõ Mã đề — vui lòng nhập 4 chữ số trước khi lưu.');
      } else if (rawCode && rawCode.length < 4) {
        warnings.push(`Đã tự chuẩn hóa mã đề "${rawCode}" thành "${code}".`);
      }

      results.push({
        id: `aikey-${Date.now()}-${idx}-${code || 'none'}`,
        sourceFile: fileName,
        pageRange: maxPages === 1 ? 'Trang 1 (AI)' : `Trang 1–${maxPages} (AI)`,
        rawCode,
        code,
        key: { ...key, code },
        counts: { part1: p1, part2Questions: p2Questions, part2Subs: p2Subs, part3: p3 },
        method: 'ai',
        warnings,
      });
    });

    return { keys: results };
  } catch {
    return {
      keys: [],
      error: `Không thể kết nối máy chủ để nhận diện file PDF scan "${fileName}".`,
    };
  }
}

/**
 * Reads one or multiple answer-key PDF files concurrently/sequentially, extracting all
 * exam codes and Phần I / II / III answers locally via PDF.js, with automatic AI OCR
 * fallback for scanned image-only PDFs.
 */
export async function importAnswerKeysFromPdfFiles(
  files: File[],
  onProgress?: (label: string) => void
): Promise<PdfImportBatchResult> {
  const allKeys: ParsedPdfAnswerKey[] = [];
  const errors: string[] = [];

  for (let fi = 0; fi < files.length; fi++) {
    const file = files[fi];
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      errors.push(`"${file.name}" không phải tệp PDF.`);
      continue;
    }

    onProgress?.(`Đang đọc file ${fi + 1}/${files.length}: ${file.name}...`);

    try {
      const buffer = await file.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
      const pdfDoc = await loadingTask.promise;

      const pages: PdfPageText[] = [];
      for (let p = 1; p <= pdfDoc.numPages; p++) {
        const page = await pdfDoc.getPage(p);
        const textContent = await page.getTextContent();
        const items: PdfTextItemInput[] = [];
        for (const rawItem of textContent.items) {
          if ('str' in rawItem && rawItem.str.trim().length > 0) {
            items.push({
              str: rawItem.str,
              x: rawItem.transform[4],
              y: rawItem.transform[5],
              width: rawItem.width,
            });
          }
        }
        const lines = buildLinesFromTextItems(items);
        pages.push({
          pageNumber: p,
          lines,
          fullText: lines.map((l) => l.text).join('\n'),
        });
        page.cleanup();
      }

      const localKeys = parseAnswerKeysFromPdfPages(pages, file.name);
      if (localKeys.length > 0) {
        allKeys.push(...localKeys);
      } else {
        // Scanned/image-only PDF or non-standard layout -> automatic AI Vision fallback
        onProgress?.(`File "${file.name}" dạng ảnh scan — đang dùng AI trích xuất đáp án...`);
        const aiRes = await fallbackParsePdfWithAi(pdfDoc, file.name);
        if (aiRes.keys.length > 0) {
          allKeys.push(...aiRes.keys);
        } else {
          errors.push(
            aiRes.error ||
              `Không tìm thấy bảng đáp án hợp lệ trong file "${file.name}".`
          );
        }
      }

      await loadingTask.destroy();
    } catch {
      errors.push(`Không thể mở tệp PDF "${file.name}". File có thể bị hỏng hoặc đặt mật khẩu.`);
    }
  }

  return {
    keys: allKeys,
    errors,
    fileCount: files.length,
  };
}

/**
 * Fetches the built-in sample answer-key PDF (`Mã đề 307`) as a File object for 1-click testing.
 */
export async function fetchSampleAnswerPdfFile(): Promise<File> {
  const resp = await fetch(SAMPLE_ANSWER_PDF_URL);
  if (!resp.ok) {
    throw new Error('Không thể tải file PDF đáp án mẫu.');
  }
  const blob = await resp.blob();
  return new File([blob], SAMPLE_ANSWER_PDF_NAME, { type: 'application/pdf' });
}
