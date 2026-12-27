import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const GEMINI_MODEL = 'gemini-4-hydrogen';
const MAX_BATCH_ITEMS = 10;
const MAX_PDF_PAGES = 6;
const MAX_BASE64_LENGTH = 700_000; // ~525 KB raw image max per cropped name strip
const SAFE_ITEM_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;

function createApiRateLimiter(maxRequests: number, windowMs: number): express.RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 500) {
      for (const [key, entry] of hits.entries()) {
        if (entry.resetAt <= now) {
          hits.delete(key);
        }
      }
    }

    const clientKey = req.ip || req.socket.remoteAddress || 'unknown';
    const existing = hits.get(clientKey);
    if (!existing || existing.resetAt <= now) {
      hits.set(clientKey, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (existing.count >= maxRequests) {
      res.status(429).json({
        error: 'Bạn đã gửi quá nhiều yêu cầu AI trong thời gian ngắn. Vui lòng thử lại sau ít phút.',
      });
      return;
    }

    existing.count += 1;
    next();
  };
}

function handleGeminiRouteError(
  res: express.Response,
  err: unknown,
  routeLabel: string,
  messages: { forbidden: string; rateLimit: string; generic: string }
): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
    res.status(403).json({ error: messages.forbidden });
    return;
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    res.status(429).json({ error: messages.rateLimit });
    return;
  }
  console.error(`[${routeLabel}] Gemini request failed:`, msg);
  res.status(500).json({ error: messages.generic });
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function sanitizeParsedAnswerKeys(rawKeys: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(rawKeys)) return [];
  const cleanKeys: Array<Record<string, unknown>> = [];
  for (const entry of rawKeys.slice(0, 50)) {
    if (!isPlainObject(entry)) continue;
    const code = typeof entry.code === 'string' ? entry.code.trim().slice(0, 32) : '';
    const part1 = Array.isArray(entry.part1) ? entry.part1.filter(isPlainObject).slice(0, 120) : [];
    const part2 = Array.isArray(entry.part2) ? entry.part2.filter(isPlainObject).slice(0, 20) : [];
    const part3 = Array.isArray(entry.part3) ? entry.part3.filter(isPlainObject).slice(0, 20) : [];
    cleanKeys.push({ code, part1, part2, part3 });
  }
  return cleanKeys;
}

function sanitizeNormalizedBox(
  raw: unknown
): { u0: number; v0: number; u1: number; v1: number } | undefined {
  if (!isPlainObject(raw)) return undefined;
  const u0Raw = Number(raw.u0);
  const v0Raw = Number(raw.v0);
  const u1Raw = Number(raw.u1);
  const v1Raw = Number(raw.v1);
  if (
    !Number.isFinite(u0Raw) ||
    !Number.isFinite(v0Raw) ||
    !Number.isFinite(u1Raw) ||
    !Number.isFinite(v1Raw)
  ) {
    return undefined;
  }
  const u0 = Math.max(0, Math.min(1, u0Raw));
  const v0 = Math.max(0, Math.min(1, v0Raw));
  const u1 = Math.max(0, Math.min(1, u1Raw));
  const v1 = Math.max(0, Math.min(1, v1Raw));
  if (u0 >= u1 || v0 >= v1) return undefined;
  return { u0, v0, u1, v1 };
}

function sanitizeBoundedInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeAnalyzedTemplate(raw: unknown, aspectRatio: number): Record<string, unknown> {
  const src = isPlainObject(raw) ? raw : {};
  const fiducialStyle =
    src.fiducialStyle === 'cv1239_ten_squares' ||
    src.fiducialStyle === 'four_corners_black' ||
    src.fiducialStyle === 'page_frame'
      ? src.fiducialStyle
      : 'four_corners_black';

  const sbdBox = sanitizeNormalizedBox(src.sbdRegion);
  const sbdRaw = isPlainObject(src.sbdRegion) ? src.sbdRegion : null;
  const examCodeBox = sanitizeNormalizedBox(src.examCodeRegion);
  const examCodeRaw = isPlainObject(src.examCodeRegion) ? src.examCodeRegion : null;

  const part1Blocks = Array.isArray(src.part1Blocks)
    ? src.part1Blocks
        .slice(0, 20)
        .map((blk) => {
          const box = sanitizeNormalizedBox(blk);
          if (!box || !isPlainObject(blk)) return null;
          return {
            ...box,
            startQuestion: sanitizeBoundedInt(blk.startQuestion, 1, 1, 200),
            questionCount: sanitizeBoundedInt(blk.questionCount, 10, 1, 60),
            optionsCount: sanitizeBoundedInt(blk.optionsCount, 4, 2, 4),
          };
        })
        .filter((b): b is NonNullable<typeof b> => b !== null)
    : [];

  const part2Blocks = Array.isArray(src.part2Blocks)
    ? src.part2Blocks
        .slice(0, 10)
        .map((blk) => {
          const box = sanitizeNormalizedBox(blk);
          if (!box || !isPlainObject(blk)) return null;
          return {
            ...box,
            startQuestion: sanitizeBoundedInt(blk.startQuestion, 1, 1, 100),
            questionCount: sanitizeBoundedInt(blk.questionCount, 4, 1, 16),
            subItems: sanitizeBoundedInt(blk.subItems, 4, 1, 4),
          };
        })
        .filter((b): b is NonNullable<typeof b> => b !== null)
    : [];

  const part3Blocks = Array.isArray(src.part3Blocks)
    ? src.part3Blocks
        .slice(0, 10)
        .map((blk) => {
          const box = sanitizeNormalizedBox(blk);
          if (!box || !isPlainObject(blk)) return null;
          return {
            ...box,
            startQuestion: sanitizeBoundedInt(blk.startQuestion, 1, 1, 100),
            questionCount: sanitizeBoundedInt(blk.questionCount, 6, 1, 12),
            columnsPerQuestion: sanitizeBoundedInt(blk.columnsPerQuestion, 4, 2, 6),
          };
        })
        .filter((b): b is NonNullable<typeof b> => b !== null)
    : [];

  return {
    name: typeof src.name === 'string' ? src.name.trim().slice(0, 160) : '',
    description: typeof src.description === 'string' ? src.description.trim().slice(0, 400) : '',
    fiducialStyle,
    hasSbd: typeof src.hasSbd === 'boolean' ? src.hasSbd : undefined,
    sbdRegion:
      sbdBox && sbdRaw
        ? {
            ...sbdBox,
            columns: sanitizeBoundedInt(sbdRaw.columns, 6, 3, 10),
            rows: sanitizeBoundedInt(sbdRaw.rows, 10, 10, 10),
          }
        : undefined,
    hasExamCode: typeof src.hasExamCode === 'boolean' ? src.hasExamCode : undefined,
    examCodeRegion:
      examCodeBox && examCodeRaw
        ? {
            ...examCodeBox,
            columns: sanitizeBoundedInt(examCodeRaw.columns, 3, 2, 6),
            rows: sanitizeBoundedInt(examCodeRaw.rows, 10, 10, 10),
          }
        : undefined,
    part1Blocks,
    part2Blocks,
    part3Blocks,
    nameStripRegion: sanitizeNormalizedBox(src.nameStripRegion),
    aspectRatio,
  };
}

function createGenAIClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface OcrNameInputItem {
  id: string;
  mimeType: string;
  data: string;
}

interface OcrNameResultItem {
  id: string;
  studentName: string;
  confidence: number;
}

interface OcrPhachResultItem {
  id: string;
  soPhach: string;
  soThuTu: string;
  confidence: number;
}

function sanitizePhachCode(raw: string): string {
  const cleaned = raw
    .replace(/^(số\s*phách|so\s*phach|phách|phach)\s*[:\-–—.]*\s*/iu, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, '')
    .replace(/[^a-zA-Z0-9\-_/.]/g, '')
    .trim()
    .toUpperCase()
    .slice(0, 24);
  return cleaned;
}

function sanitizeSttValue(raw: string): string {
  const cleaned = raw
    .replace(/^(số\s*thứ\s*tự|so\s*thu\s*tu|stt)\s*[:\-–—.#]*\s*/iu, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, '')
    .replace(/[^a-zA-Z0-9\-_/]/g, '')
    .trim()
    .toUpperCase()
    .slice(0, 12);
  return cleaned;
}

interface OcrSpaceOverlayLine {
  LineText?: string;
  MinTop?: number;
  MaxHeight?: number;
}

interface OcrSpaceApiResponse {
  IsErroredOnProcessing?: boolean;
  ErrorMessage?: string | string[];
  ParsedResults?: Array<{
    ParsedText?: string;
    TextOverlay?: {
      Lines?: OcrSpaceOverlayLine[];
    };
  }>;
}

function normalizeAsciiFold(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
}

function classifyPhachHeaderLine(line: string): 'phach_header' | 'stt_header' | 'other_header' | null {
  const folded = normalizeAsciiFold(line).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!folded) return 'other_header';
  if (/(so|s0|s6)?\s*ph[a0o]ch/.test(folded) || /^phach$/.test(folded)) return 'phach_header';
  if (/(so|s0|s6)?\s*th[u0]\s*t[u0]/.test(folded) || /^stt$/.test(folded)) return 'stt_header';
  if (/(diem|bai thi|viet bang|giam khao|ma de)/.test(folded)) return 'other_header';
  return null;
}

export function parseOcrSpacePhachResult(
  id: string,
  payload: OcrSpaceApiResponse
): OcrPhachResultItem {
  const first = payload.ParsedResults?.[0];
  if (!first) {
    return { id, soPhach: '', soThuTu: '', confidence: 0 };
  }

  const overlayLines = Array.isArray(first.TextOverlay?.Lines)
    ? first.TextOverlay!.Lines!
        .map((l) => ({
          text: String(l.LineText ?? '').trim(),
          top: typeof l.MinTop === 'number' && Number.isFinite(l.MinTop) ? l.MinTop : -1,
          height: typeof l.MaxHeight === 'number' && Number.isFinite(l.MaxHeight) ? l.MaxHeight : 0,
        }))
        .filter((l) => l.text.length > 0)
        .sort((a, b) => a.top - b.top)
    : [];

  if (overlayLines.length > 0 && overlayLines.every((l) => l.top >= 0)) {
    let sttHeaderTop: number | null = null;
    let phachHeaderTop: number | null = null;
    let maxBottom = 0;

    for (const l of overlayLines) {
      maxBottom = Math.max(maxBottom, l.top + l.height);
      const kind = classifyPhachHeaderLine(l.text);
      if (kind === 'stt_header' && sttHeaderTop === null) {
        sttHeaderTop = l.top;
      } else if (kind === 'phach_header' && phachHeaderTop === null) {
        phachHeaderTop = l.top;
      }
    }

    // Divider between upper "Số phách" box and lower "Số thứ tự" box
    const splitY =
      sttHeaderTop !== null
        ? sttHeaderTop
        : Math.max(1, maxBottom) * 0.62;

    const topCandidates: string[] = [];
    const botCandidates: string[] = [];

    for (const l of overlayLines) {
      const kind = classifyPhachHeaderLine(l.text);
      if (kind !== null) continue;
      // Ignore stray text above the "Số phách" label
      if (phachHeaderTop !== null && l.top + l.height < phachHeaderTop) continue;
      if (l.top < splitY) {
        topCandidates.push(l.text);
      } else {
        botCandidates.push(l.text);
      }
    }

    const soPhach = sanitizePhachCode(topCandidates.join(''));
    const soThuTu = sanitizeSttValue(botCandidates.join(''));
    return {
      id,
      soPhach,
      soThuTu,
      confidence: soPhach && soThuTu ? 0.88 : soPhach || soThuTu ? 0.65 : 0,
    };
  }

  // Fallback: line-order parsing from ParsedText when overlay coordinates are absent
  const rawLines = String(first.ParsedText ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  let section: 'phach' | 'stt' = 'phach';
  const topTokens: string[] = [];
  const botTokens: string[] = [];

  for (const line of rawLines) {
    const kind = classifyPhachHeaderLine(line);
    if (kind === 'phach_header') {
      section = 'phach';
      continue;
    }
    if (kind === 'stt_header') {
      section = 'stt';
      continue;
    }
    if (kind === 'other_header') continue;

    if (section === 'phach') {
      topTokens.push(line);
    } else {
      botTokens.push(line);
    }
  }

  // If no header was detected at all and 2 standalone lines appeared, map line 1 -> phach, line 2 -> stt
  if (topTokens.length >= 2 && botTokens.length === 0) {
    botTokens.push(topTokens.pop()!);
  }

  const soPhach = sanitizePhachCode(topTokens.join(''));
  const soThuTu = sanitizeSttValue(botTokens.join(''));
  return {
    id,
    soPhach,
    soThuTu,
    confidence: soPhach && soThuTu ? 0.82 : soPhach || soThuTu ? 0.6 : 0,
  };
}

async function callOcrSpacePhachSingle(
  apiKey: string,
  item: OcrNameInputItem,
  engine: '2' | '3'
): Promise<{ ok: true; result: OcrPhachResultItem } | { ok: false; error: string; status?: number }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const body = new URLSearchParams();
    body.set('base64Image', `data:${item.mimeType};base64,${item.data}`);
    body.set('OCREngine', engine);
    body.set('scale', 'true');
    body.set('isOverlayRequired', 'true');
    if (engine === '2') {
      body.set('language', 'eng');
    }

    const resp = await fetch('https://api.ocr.space/parse/image', {
      method: 'POST',
      headers: {
        apikey: apiKey,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: controller.signal,
    });

    if (resp.status === 401 || resp.status === 403) {
      return {
        ok: false,
        status: 403,
        error: 'Khóa OCR_SPACE_API_KEY không hợp lệ. Vui lòng kiểm tra lại trong Settings > Secrets.',
      };
    }
    if (resp.status === 429) {
      return {
        ok: false,
        status: 429,
        error: 'OCR.space đã chạm giới hạn lượt gọi miễn phí (500 lượt/ngày).',
      };
    }
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        error: `OCR.space phản hồi mã lỗi ${resp.status}.`,
      };
    }

    const payload = (await resp.json()) as OcrSpaceApiResponse;
    if (payload.IsErroredOnProcessing) {
      const msg = Array.isArray(payload.ErrorMessage)
        ? payload.ErrorMessage.join('; ')
        : String(payload.ErrorMessage ?? 'OCR.space lỗi xử lý ảnh');
      return { ok: false, error: msg };
    }

    return { ok: true, result: parseOcrSpacePhachResult(item.id, payload) };
  } catch (err: unknown) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'OCR.space phản hồi chậm (quá thời gian chờ).'
        : err instanceof Error
          ? err.message
          : 'Không thể kết nối OCR.space.';
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timeout);
  }
}

async function runOcrSpacePhachBatch(
  apiKey: string,
  items: OcrNameInputItem[]
): Promise<{
  results: Map<string, OcrPhachResultItem>;
  fallbackIds: Set<string>;
  fatalError?: { status: number; message: string };
}> {
  const results = new Map<string, OcrPhachResultItem>();
  const fallbackIds = new Set<string>();
  let fatalError: { status: number; message: string } | undefined;

  const CONCURRENCY = 3;
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    if (fatalError) break;
    const chunk = items.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (item) => {
        // Step 1: Fast OCR.space Engine 2 (25,000/month free quota)
        const e2 = await callOcrSpacePhachSingle(apiKey, item, '2');
        if (!e2.ok) {
          if (e2.status === 403 || e2.status === 429) {
            fatalError = { status: e2.status, message: e2.error };
          }
          fallbackIds.add(item.id);
          return;
        }

        // If Engine 2 read Số phách cleanly (and STT if present), accept immediately
        if (e2.result.soPhach && e2.result.soThuTu) {
          results.set(item.id, e2.result);
          return;
        }

        // Step 2: Escalate only missed handwriting items to OCR.space Engine 3 (handwriting AI)
        const e3 = await callOcrSpacePhachSingle(apiKey, item, '3');
        if (e3.ok) {
          const merged: OcrPhachResultItem = {
            id: item.id,
            soPhach: e3.result.soPhach || e2.result.soPhach,
            soThuTu: e3.result.soThuTu || e2.result.soThuTu,
            confidence: Math.max(e2.result.confidence, e3.result.confidence),
          };
          results.set(item.id, merged);
          if (!merged.soPhach && !merged.soThuTu) {
            fallbackIds.add(item.id);
          }
          return;
        }

        // Keep partial Engine 2 result if Engine 3 errored (e.g. Engine 3 monthly cap reached)
        results.set(item.id, e2.result);
        if (!e2.result.soPhach && !e2.result.soThuTu) {
          fallbackIds.add(item.id);
        }
      })
    );
  }

  return { results, fallbackIds, fatalError };
}

function validateOcrItems(raw: unknown): { ok: true; items: OcrNameInputItem[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: 'Danh sách ảnh cần nhận diện trống.' };
  }
  if (raw.length > MAX_BATCH_ITEMS) {
    return {
      ok: false,
      error: `Mỗi lượt nhận diện tối đa ${MAX_BATCH_ITEMS} phiếu để đảm bảo tốc độ ổn định.`,
    };
  }

  const items: OcrNameInputItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') {
      return { ok: false, error: `Mục thứ ${i + 1} không hợp lệ.` };
    }
    const { id, mimeType, data } = item as Record<string, unknown>;
    const trimmedId = typeof id === 'string' ? id.trim() : '';
    if (!trimmedId || trimmedId.length > 100 || !SAFE_ITEM_ID_REGEX.test(trimmedId)) {
      return { ok: false, error: `Mã định danh phiếu thứ ${i + 1} không hợp lệ.` };
    }
    if (typeof mimeType !== 'string' || !ALLOWED_MIME_TYPES.has(mimeType)) {
      return {
        ok: false,
        error: `Định dạng ảnh không được hỗ trợ cho phiếu ${trimmedId} (chỉ hỗ trợ JPG, PNG, WEBP).`,
      };
    }
    if (typeof data !== 'string' || data.length < 32 || data.length > MAX_BASE64_LENGTH) {
      return {
        ok: false,
        error: `Kích thước vùng ảnh họ tên của phiếu ${trimmedId} không hợp lệ hoặc quá lớn.`,
      };
    }
    // Verify clean base64 characters only
    if (!/^[A-Za-z0-9+/=\s]+$/.test(data)) {
      return { ok: false, error: `Dữ liệu ảnh base64 của phiếu ${trimmedId} không hợp lệ.` };
    }
    items.push({ id: trimmedId, mimeType, data: data.replace(/\s+/g, '') });
  }

  return { ok: true, items };
}

function sanitizeStudentName(raw: string): string {
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^(4\.?\s*)?(họ\s*và\s*tên(\s*thí\s*sinh)?\s*[:.\-–]?\s*)/i, '')
    .replace(/\.{2,}/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 80) return '';
  // Reject placeholder dots/lines
  if (/^[._\-\s]+$/.test(cleaned)) return '';
  return cleaned;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self)');
    next();
  });
  app.use(express.json({ limit: '6mb' }));
  const aiRateLimiter = createApiRateLimiter(60, 60_000);

  app.get('/api/health', (_req, res) => {
    const geminiAvailable = Boolean(process.env.GEMINI_API_KEY?.trim());
    const ocrSpaceAvailable = Boolean(process.env.OCR_SPACE_API_KEY?.trim());
    res.json({
      ok: true,
      ocrAvailable: geminiAvailable || ocrSpaceAvailable,
      ocrSpaceAvailable,
      geminiAvailable,
    });
  });

  /**
   * Batch Vietnamese student name OCR endpoint using Gemini Vision (server-side only).
   * Receives up to 10 tightly cropped "4. Họ và tên thí sinh" image strips from warped CV 1239 sheets.
   */
  app.post('/api/ocr/student-names', aiRateLimiter, async (req, res) => {
    const validated = validateOcrItems(req.body?.items);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const ai = createGenAIClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Dịch vụ AI đọc chữ viết tay chưa có khóa GEMINI_API_KEY. Hãy cấu hình trong Settings > Secrets để bật tự động đọc Họ và tên.',
      });
      return;
    }

    try {
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
        {
          text: [
            'Bạn là hệ thống OCR chuyên đọc Họ và tên thí sinh tiếng Việt trên phiếu trả lời trắc nghiệm Bộ GD 2025 (CV 1239).',
            'Mỗi ảnh dưới đây là vùng cắt mục "4. Họ và tên thí sinh" tương ứng với một mã phiếu (id).',
            'Quy tắc nghiêm ngặt:',
            '1. Đọc chính xác họ và tên viết tay hoặc in trên dòng "4. Họ và tên thí sinh", giữ đầy đủ dấu tiếng Việt và viết hoa chữ cái đầu mỗi từ (ví dụ: "Nguyễn Minh Khôi").',
            '2. KHÔNG đưa chữ in sẵn của biểu mẫu ("4. Họ và tên thí sinh", "1. Hội đồng thi", dấu chấm "....") vào kết quả.',
            '3. Nếu dòng họ tên để trống hoặc hoàn toàn không thể đọc được, trả về chuỗi rỗng "" và confidence = 0. TUYỆT ĐỐI KHÔNG tự bịa tên.',
            '4. Trả về đúng số lượng phần tử và đúng giá trị id như thứ tự đã gửi.',
          ].join('\n'),
        },
      ];

      for (const item of validated.items) {
        parts.push({ text: `--- Mã phiếu id="${item.id}" ---` });
        parts.push({
          inlineData: {
            mimeType: item.mimeType,
            data: item.data,
          },
        });
      }

      const callGeminiOcr = () =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: { parts },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                results: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.STRING, description: 'Exact sheet id provided in the prompt.' },
                      studentName: {
                        type: Type.STRING,
                        description:
                          'Detected Vietnamese full name in Title Case with diacritics, or empty string if blank/unreadable.',
                      },
                      confidence: {
                        type: Type.NUMBER,
                        description: 'Confidence score from 0 to 1.',
                      },
                    },
                    required: ['id', 'studentName', 'confidence'],
                  },
                },
              },
              required: ['results'],
            },
          },
        });

      let response;
      const retryDelays = [600, 1400];
      for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        try {
          response = await callGeminiOcr();
          break;
        } catch (attemptErr: unknown) {
          const attemptMsg = attemptErr instanceof Error ? attemptErr.message : String(attemptErr);
          const isPermanent =
            attemptMsg.includes('API_KEY_INVALID') ||
            attemptMsg.includes('PERMISSION_DENIED') ||
            attemptMsg.includes('403') ||
            attemptMsg.includes('400');
          if (isPermanent || attempt === retryDelays.length) {
            throw attemptErr;
          }
          await new Promise((r) => setTimeout(r, retryDelays[attempt]));
        }
      }
      if (!response) {
        throw new Error('Empty OCR response');
      }

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Dịch vụ AI không trả về dữ liệu nhận diện tên.' });
        return;
      }

      let parsed: { results?: OcrNameResultItem[] };
      try {
        parsed = JSON.parse(rawText) as { results?: OcrNameResultItem[] };
      } catch {
        res.status(502).json({ error: 'Không thể phân tích kết quả JSON từ dịch vụ OCR.' });
        return;
      }

      const byId = new Map<string, OcrNameResultItem>();
      if (Array.isArray(parsed.results)) {
        for (const r of parsed.results) {
          if (r && typeof r.id === 'string') {
            byId.set(r.id.trim(), {
              id: r.id.trim(),
              studentName: sanitizeStudentName(typeof r.studentName === 'string' ? r.studentName : ''),
              confidence:
                typeof r.confidence === 'number' && Number.isFinite(r.confidence)
                  ? Math.max(0, Math.min(1, r.confidence))
                  : 0,
            });
          }
        }
      }

      const normalizedResults: OcrNameResultItem[] = validated.items.map(
        (item) =>
          byId.get(item.id) ?? {
            id: item.id,
            studentName: '',
            confidence: 0,
          }
      );

      res.json({ results: normalizedResults });
    } catch (err: unknown) {
      handleGeminiRouteError(res, err, 'POST /api/ocr/student-names', {
        forbidden:
          'Khóa GEMINI_API_KEY không hợp lệ hoặc không có quyền truy cập. Vui lòng kiểm tra lại trong Settings > Secrets.',
        rateLimit:
          'Đã tạm chạm giới hạn lượt gọi AI đọc tên. Hệ thống vẫn giữ nguyên toàn bộ điểm OMR — bạn có thể thử đọc lại tên sau ít phút.',
        generic:
          'Không thể nhận diện chữ viết tay lúc này. Điểm trắc nghiệm OMR vẫn được chấm chính xác.',
      });
    }
  });

  /**
   * Batch Vietnamese "Số phách" & "Số thứ tự" OCR endpoint (server-side only).
   * Priority:
   * 1. OCR.space API (`OCR_SPACE_API_KEY`): fast OCREngine=2 -> OCREngine=3 handwriting fallback.
   * 2. Gemini Vision (`GEMINI_API_KEY`): fallback when OCR.space is unavailable or returns blank.
   */
  app.post('/api/ocr/phach-info', aiRateLimiter, async (req, res) => {
    const validated = validateOcrItems(req.body?.items);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const ocrSpaceKey = process.env.OCR_SPACE_API_KEY?.trim();
    const ai = createGenAIClient();
    if (!ocrSpaceKey && !ai) {
      res.status(503).json({
        error:
          'Chưa có khóa OCR_SPACE_API_KEY hoặc GEMINI_API_KEY. Hãy cấu hình trong Settings > Secrets để bật tự động đọc Số phách & STT.',
      });
      return;
    }

    const combinedById = new Map<string, OcrPhachResultItem>();
    let itemsForGemini = validated.items;
    let usedProvider: 'ocr.space' | 'gemini' | 'hybrid' = 'gemini';

    if (ocrSpaceKey) {
      const ocrSpaceRes = await runOcrSpacePhachBatch(ocrSpaceKey, validated.items);
      for (const [id, val] of ocrSpaceRes.results.entries()) {
        combinedById.set(id, val);
      }

      if (ocrSpaceRes.fatalError && !ai) {
        res.status(ocrSpaceRes.fatalError.status).json({ error: ocrSpaceRes.fatalError.message });
        return;
      }

      itemsForGemini = validated.items.filter((it) => ocrSpaceRes.fallbackIds.has(it.id));
      if (itemsForGemini.length === 0 || !ai) {
        const normalizedResults: OcrPhachResultItem[] = validated.items.map(
          (item) =>
            combinedById.get(item.id) ?? {
              id: item.id,
              soPhach: '',
              soThuTu: '',
              confidence: 0,
            }
        );
        res.json({ results: normalizedResults, provider: 'ocr.space' });
        return;
      }
      usedProvider = combinedById.size > 0 ? 'hybrid' : 'gemini';
    }

    if (!ai) {
      const normalizedResults: OcrPhachResultItem[] = validated.items.map(
        (item) =>
          combinedById.get(item.id) ?? {
            id: item.id,
            soPhach: '',
            soThuTu: '',
            confidence: 0,
          }
      );
      res.json({ results: normalizedResults, provider: 'ocr.space' });
      return;
    }

    try {
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
        {
          text: [
            'Bạn là hệ thống OCR chuyên đọc "Số phách" và "Số thứ tự" viết tay (bằng bút đỏ, bút xanh hoặc bút đen) trên phiếu trả lời trắc nghiệm bản rọc phách (GDPT 2025).',
            'Mỗi ảnh dưới đây là vùng cắt 2 ô bảng: ô trên có tiêu đề in sẵn "Số phách" và ô dưới có tiêu đề in sẵn "Số thứ tự", tương ứng với một mã phiếu (id).',
            'Quy tắc nghiêm ngặt:',
            '1. soPhach: Đọc chính xác mã số phách viết tay trong ô "Số phách" (thường gồm chữ cái viết hoa và/hoặc chữ số, ví dụ: "X07", "A12", "105", "B04"). Giữ nguyên chữ số 0 ở đầu nếu có (ví dụ "X07" giữ "X07", KHÔNG rút thành "X7").',
            '2. soThuTu: Đọc chính xác số thứ tự viết tay trong ô "Số thứ tự" (ví dụ: "01", "12", "05"). Giữ nguyên chữ số 0 ở đầu nếu người viết có ghi (ví dụ "01").',
            '3. KHÔNG đưa tiêu đề in sẵn của bảng ("Số phách", "Số thứ tự", "Điểm bài thi", "Giám khảo") vào kết quả.',
            '4. Nếu một ô để trống hoặc hoàn toàn không thể đọc được, trả về chuỗi rỗng "" cho ô đó (KHÔNG tự bịa). Nếu cả 2 ô trống thì confidence = 0.',
            '5. Trả về đúng số lượng phần tử và đúng giá trị id như thứ tự đã gửi.',
          ].join('\n'),
        },
      ];

      for (const item of itemsForGemini) {
        parts.push({ text: `--- Mã phiếu id="${item.id}" ---` });
        parts.push({
          inlineData: {
            mimeType: item.mimeType,
            data: item.data,
          },
        });
      }

      const callGeminiPhachOcr = () =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: { parts },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                results: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.STRING, description: 'Exact sheet id provided in the prompt.' },
                      soPhach: {
                        type: Type.STRING,
                        description:
                          'Handwritten Số phách code in uppercase (e.g. "X07", "A12", "105"), or empty string if blank/unreadable.',
                      },
                      soThuTu: {
                        type: Type.STRING,
                        description:
                          'Handwritten Số thứ tự value (e.g. "01", "12"), or empty string if blank/unreadable.',
                      },
                      confidence: {
                        type: Type.NUMBER,
                        description: 'Confidence score from 0 to 1.',
                      },
                    },
                    required: ['id', 'soPhach', 'soThuTu', 'confidence'],
                  },
                },
              },
              required: ['results'],
            },
          },
        });

      let response;
      const retryDelays = [600, 1400];
      for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        try {
          response = await callGeminiPhachOcr();
          break;
        } catch (attemptErr: unknown) {
          const attemptMsg = attemptErr instanceof Error ? attemptErr.message : String(attemptErr);
          const isPermanent =
            attemptMsg.includes('API_KEY_INVALID') ||
            attemptMsg.includes('PERMISSION_DENIED') ||
            attemptMsg.includes('403') ||
            attemptMsg.includes('400');
          if (isPermanent || attempt === retryDelays.length) {
            throw attemptErr;
          }
          await new Promise((r) => setTimeout(r, retryDelays[attempt]));
        }
      }
      if (!response) {
        throw new Error('Empty phach OCR response');
      }

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Dịch vụ AI không trả về dữ liệu nhận diện Số phách.' });
        return;
      }

      let parsed: { results?: OcrPhachResultItem[] };
      try {
        parsed = JSON.parse(rawText) as { results?: OcrPhachResultItem[] };
      } catch {
        res.status(502).json({ error: 'Không thể phân tích kết quả JSON từ dịch vụ OCR Số phách.' });
        return;
      }

      const byId = new Map<string, OcrPhachResultItem>();
      if (Array.isArray(parsed.results)) {
        for (const r of parsed.results) {
          if (r && typeof r.id === 'string') {
            byId.set(r.id.trim(), {
              id: r.id.trim(),
              soPhach: sanitizePhachCode(typeof r.soPhach === 'string' ? r.soPhach : ''),
              soThuTu: sanitizeSttValue(typeof r.soThuTu === 'string' ? r.soThuTu : ''),
              confidence:
                typeof r.confidence === 'number' && Number.isFinite(r.confidence)
                  ? Math.max(0, Math.min(1, r.confidence))
                  : 0,
            });
          }
        }
      }

      const normalizedResults: OcrPhachResultItem[] = validated.items.map((item) => {
        const gem = byId.get(item.id);
        const prev = combinedById.get(item.id);
        if (gem && (gem.soPhach || gem.soThuTu)) {
          return {
            id: item.id,
            soPhach: gem.soPhach || prev?.soPhach || '',
            soThuTu: gem.soThuTu || prev?.soThuTu || '',
            confidence: Math.max(gem.confidence, prev?.confidence ?? 0),
          };
        }
        return (
          prev ?? {
            id: item.id,
            soPhach: '',
            soThuTu: '',
            confidence: 0,
          }
        );
      });

      res.json({ results: normalizedResults, provider: usedProvider });
    } catch (err: unknown) {
      // If OCR.space already produced partial results before Gemini fallback hit high-demand/429,
      // return the OCR.space results cleanly instead of failing the whole batch!
      if (combinedById.size > 0) {
        const partialResults: OcrPhachResultItem[] = validated.items.map(
          (item) =>
            combinedById.get(item.id) ?? {
              id: item.id,
              soPhach: '',
              soThuTu: '',
              confidence: 0,
            }
        );
        res.json({ results: partialResults, provider: 'ocr.space' });
        return;
      }
      handleGeminiRouteError(res, err, 'POST /api/ocr/phach-info', {
        forbidden:
          'Khóa GEMINI_API_KEY không hợp lệ hoặc không có quyền truy cập. Vui lòng kiểm tra lại trong Settings > Secrets.',
        rateLimit:
          'Đã tạm chạm giới hạn lượt gọi AI đọc Số phách. Điểm OMR vẫn được giữ nguyên — bạn có thể thử đọc lại sau ít phút.',
        generic:
          'Không thể nhận diện Số phách & STT lúc này. Điểm trắc nghiệm OMR vẫn được chấm chính xác.',
      });
    }
  });

  /**
   * Server-side Gemini Vision fallback for scanned/image-only answer-key PDFs
   * (used when a PDF has no selectable text layer or uses an unusual non-standard table).
   */
  app.post('/api/ocr/parse-answer-pdf', aiRateLimiter, async (req, res) => {
    const rawPages = req.body?.pages;
    if (!Array.isArray(rawPages) || rawPages.length === 0 || rawPages.length > MAX_PDF_PAGES) {
      res.status(400).json({
        error: `Cần gửi từ 1 đến ${MAX_PDF_PAGES} trang PDF để trích xuất đáp án.`,
      });
      return;
    }

    const validatedPages: Array<{ pageNumber: number; mimeType: string; data: string }> = [];
    for (let i = 0; i < rawPages.length; i++) {
      const p = rawPages[i] as Record<string, unknown>;
      if (!p || typeof p !== 'object') {
        res.status(400).json({ error: `Trang thứ ${i + 1} không hợp lệ.` });
        return;
      }
      const mimeType = typeof p.mimeType === 'string' ? p.mimeType : '';
      const data = typeof p.data === 'string' ? p.data : '';
      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({ error: `Định dạng ảnh trang ${i + 1} không được hỗ trợ.` });
        return;
      }
      if (data.length < 32 || data.length > 900_000 || !/^[A-Za-z0-9+/=\s]+$/.test(data)) {
        res.status(400).json({ error: `Dữ liệu ảnh trang ${i + 1} không hợp lệ hoặc quá lớn.` });
        return;
      }
      let pageNumber = i + 1;
      if (p.pageNumber !== undefined) {
        if (
          typeof p.pageNumber !== 'number' ||
          !Number.isInteger(p.pageNumber) ||
          p.pageNumber < 1 ||
          p.pageNumber > MAX_PDF_PAGES
        ) {
          res.status(400).json({ error: `Số trang thứ ${i + 1} không hợp lệ.` });
          return;
        }
        pageNumber = p.pageNumber;
      }
      validatedPages.push({
        pageNumber,
        mimeType,
        data: data.replace(/\s+/g, ''),
      });
    }

    const ai = createGenAIClient();
    if (!ai) {
      res.status(503).json({
        error:
          'File PDF dạng ảnh scan cần GEMINI_API_KEY để AI đọc bảng đáp án. Hãy cấu hình trong Settings > Secrets hoặc dùng PDF có lớp văn bản gốc.',
      });
      return;
    }

    try {
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
        {
          text: [
            'Bạn là hệ thống trích xuất Bảng Đáp Án chuẩn Bộ GD 2025 (CV 1239) từ các trang ảnh PDF đề kiểm tra tiếng Việt.',
            'Một file PDF có thể chứa 1 hoặc NHIỀU Mã đề khác nhau (ví dụ Mã đề 307, 308, 309...).',
            'Hãy trích xuất TẤT CẢ các mã đề có trong tài liệu theo đúng định dạng JSON:',
            '- code: chuỗi chữ số mã đề (ví dụ "307" hoặc "0307"; nếu không thấy để chuỗi rỗng "").',
            '- part1: danh sách câu Phần I (Trắc nghiệm A/B/C/D): { q: số câu 1..40, answer: "A"|"B"|"C"|"D" }.',
            '- part2: danh sách câu Phần II (Đúng/Sai): { q: số câu 1..8, a: "D"|"S", b: "D"|"S", c: "D"|"S", d: "D"|"S" } (chỉ dùng "D" cho Đúng và "S" cho Sai).',
            '- part3: danh sách câu Phần III (Trả lời ngắn): { q: số câu 1..6, answer: giá trị số chuẩn dùng dấu phẩy thập phân, ví dụ "100", "-1,5", "25" }.',
            'Chỉ trích xuất đáp án có thật trong ảnh, tuyệt đối không bịa thêm câu.',
          ].join('\n'),
        },
      ];

      for (const pg of validatedPages) {
        parts.push({ text: `--- Trang ${pg.pageNumber} ---` });
        parts.push({ inlineData: { mimeType: pg.mimeType, data: pg.data } });
      }

      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: { parts },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              keys: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    code: { type: Type.STRING, description: 'Exam code digits, e.g. 307 or 0307' },
                    part1: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          q: { type: Type.INTEGER },
                          answer: { type: Type.STRING },
                        },
                        required: ['q', 'answer'],
                      },
                    },
                    part2: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          q: { type: Type.INTEGER },
                          a: { type: Type.STRING },
                          b: { type: Type.STRING },
                          c: { type: Type.STRING },
                          d: { type: Type.STRING },
                        },
                        required: ['q'],
                      },
                    },
                    part3: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          q: { type: Type.INTEGER },
                          answer: { type: Type.STRING },
                        },
                        required: ['q', 'answer'],
                      },
                    },
                  },
                  required: ['code', 'part1', 'part2', 'part3'],
                },
              },
            },
            required: ['keys'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Dịch vụ AI không trả về dữ liệu bảng đáp án.' });
        return;
      }

      let parsed: { keys?: unknown };
      try {
        parsed = JSON.parse(rawText) as { keys?: unknown };
      } catch {
        res.status(502).json({ error: 'Không thể phân tích kết quả JSON từ dịch vụ đọc PDF đáp án.' });
        return;
      }

      res.json({ keys: sanitizeParsedAnswerKeys(parsed?.keys) });
    } catch (err: unknown) {
      handleGeminiRouteError(res, err, 'POST /api/ocr/parse-answer-pdf', {
        forbidden: 'Khóa GEMINI_API_KEY không hợp lệ. Vui lòng kiểm tra trong Settings > Secrets.',
        rateLimit: 'Tạm chạm giới hạn lượt gọi AI đọc PDF scan. Vui lòng thử lại sau ít phút.',
        generic: 'Không thể trích xuất bảng đáp án từ file PDF scan này.',
      });
    }
  });

  /**
   * Server-side Gemini Vision analyzer for custom imported blank answer sheets.
   * Detects normalized bounding regions (0..1) of SBD, Exam Code, and Parts I–III bubble grids
   * so teachers can import any custom multiple-choice sheet once and grade locally thereafter.
   */
  app.post('/api/templates/analyze', aiRateLimiter, async (req, res) => {
    const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : '';
    const data = typeof req.body?.data === 'string' ? req.body.data : '';
    const aspectRatio =
      typeof req.body?.aspectRatio === 'number' && Number.isFinite(req.body.aspectRatio)
        ? Math.max(0.5, Math.min(2.5, req.body.aspectRatio))
        : 1.414;

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Định dạng ảnh mẫu phiếu không hợp lệ (chỉ hỗ trợ JPG, PNG, WEBP).' });
      return;
    }
    if (data.length < 32 || data.length > 1_600_000 || !/^[A-Za-z0-9+/=\s]+$/.test(data)) {
      res.status(400).json({ error: 'Kích thước ảnh mẫu phiếu không hợp lệ hoặc quá lớn.' });
      return;
    }

    const ai = createGenAIClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Tính năng AI tự phân tích mẫu phiếu mới cần GEMINI_API_KEY trong Settings > Secrets. Bạn vẫn có thể tinh chỉnh vùng lưới thủ công ngay bên dưới.',
      });
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: {
          parts: [
            {
              text: [
                'Bạn là chuyên gia thị giác máy tính phân tích bố cục Phiếu Trả Lời Trắc Nghiệm (OMR) tiếng Việt hoặc quốc tế.',
                'Ảnh dưới đây ĐÃ ĐƯỢC NẮN PHẲNG SAO CHO TÂM 4 Ô VUÔNG ĐEN Ở 4 GÓC NẰM TẠI ĐÚNG 4 GÓC ẢNH (0,0), (1,0), (1,1), (0,1).',
                'Hãy trả về tọa độ chuẩn hóa (0.0 đến 1.0 theo u ngang, v dọc) của ĐÚNG TÂM CÁC Ô TRÒN RỖNG ĐẦU TIÊN VÀ CUỐI CÙNG trong từng khối lưới.',
                'QUY TẮC BẮT BUỘC (tránh lệch khung):',
                '1. TUYỆT ĐỐI KHÔNG lấy hàng tiêu đề chữ cái A, B, C, D (hoặc các chấm tròn đen đặc/in đậm tiêu đề A B C D nằm trên câu 1) vào part1Blocks. v0 phải là tâm ô tròn rỗng của CÂU HỎI ĐẦU TIÊN (câu 1, câu 11, câu 26...), v1 là tâm ô tròn câu cuối cùng của khối.',
                '2. TUYỆT ĐỐI KHÔNG lấy cột nhãn số thứ tự câu (1, 2, 3...) hay cột chữ số (0)..(9) in sẵn bên trái SBD vào u0. u0 phải là tâm cột ô tròn rỗng ĐẦU TIÊN được tô.',
                '3. Với vùng SBD và Mã đề: TUYỆT ĐỐI KHÔNG lấy hàng ô vuông viết chữ số [ ][ ][ ] ở phía trên hay hàng chữ "Số báo danh / Mã đề" vào v0. v0 phải là tâm hàng ô tròn số 0, v1 là tâm hàng ô tròn số 9 (đúng 10 hàng).',
                '4. KHÔNG gộp các khối nằm ở hai tầng dọc khác nhau (ví dụ phiếu 40 câu có khối 1-10 nằm cùng tầng ngang với SBD ở góc phải trên, còn các khối 11-20, 21-30, 31-40 nằm ở tầng dưới): hãy tách thành từng khối riêng theo đúng thứ tự câu tăng dần.',
                '5. KHÔNG lấy viền khung chữ nhật hoặc ô vuông đen định vị vào tọa độ u0, v0, u1, v1.',
                'Mô tả các trường:',
                '- name: tên ngắn gọn mô tả mẫu phiếu (ví dụ: "Phiếu Trắc nghiệm 50 câu A–D", "Phiếu kiểm tra 30 câu").',
                '- description: mô tả ngắn số câu từng phần và kiểu mốc góc.',
                '- fiducialStyle: "cv1239_ten_squares" nếu có 10 ô vuông đen dọc 2 cạnh chuẩn Bộ GD 2025, "four_corners_black" nếu có 4 ô vuông đen ở 4 góc, ngược lại "page_frame".',
                '- sbdRegion (nếu có lưới tô Số báo danh): { u0 (tâm cột tô đầu tiên bên trái), v0 (tâm ô số 0 hàng trên cùng), u1 (tâm cột tô cuối cùng bên phải), v1 (tâm ô số 9 hàng dưới cùng), columns (thường 6 hoặc 8), rows (10) }.',
                '- examCodeRegion (nếu có lưới tô Mã đề): { u0 (tâm cột tô đầu tiên bên trái), v0 (tâm ô số 0 hàng trên cùng), u1 (tâm cột tô cuối cùng bên phải), v1 (tâm ô số 9 hàng dưới cùng), columns (thường 3 hoặc 4), rows (10) }.',
                '- part1Blocks: danh sách các khối cột câu hỏi trắc nghiệm A/B/C/D theo thứ tự câu tăng dần (ví dụ 2 khối 25 câu hoặc 4 khối 12-13 câu). Mỗi khối gồm { u0 (ĐÚNG TÂM ô tròn rỗng A), u1 (ĐÚNG TÂM ô tròn rỗng D), v0 (ĐÚNG TÂM ô tròn câu đầu tiên của khối, dưới hàng tiêu đề A B C D), v1 (ĐÚNG TÂM ô tròn câu cuối cùng của khối), startQuestion, questionCount, optionsCount (4) }.',
                '- part2Blocks (mảng rỗng [] nếu phiếu không có phần Đúng/Sai a,b,c,d): mỗi khối { u0, v0, u1, v1, startQuestion, questionCount, subItems (4) }.',
                '- part3Blocks (mảng rỗng [] nếu phiếu không có phần Trả lời ngắn tô số): mỗi khối { u0, v0, u1, v1, startQuestion, questionCount, columnsPerQuestion (4) }.',
                '- nameStripRegion: vùng dòng Họ và tên thí sinh { u0, v0, u1, v1 }.',
                'Đảm bảo 0 < u0 < u1 < 1 và 0 < v0 < v1 < 1.',
              ].join('\n'),
            },
            {
              inlineData: {
                mimeType,
                data: data.replace(/\s+/g, ''),
              },
            },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              description: { type: Type.STRING },
              fiducialStyle: { type: Type.STRING },
              hasSbd: { type: Type.BOOLEAN },
              sbdRegion: {
                type: Type.OBJECT,
                properties: {
                  u0: { type: Type.NUMBER },
                  v0: { type: Type.NUMBER },
                  u1: { type: Type.NUMBER },
                  v1: { type: Type.NUMBER },
                  columns: { type: Type.INTEGER },
                  rows: { type: Type.INTEGER },
                },
                required: ['u0', 'v0', 'u1', 'v1', 'columns', 'rows'],
              },
              hasExamCode: { type: Type.BOOLEAN },
              examCodeRegion: {
                type: Type.OBJECT,
                properties: {
                  u0: { type: Type.NUMBER },
                  v0: { type: Type.NUMBER },
                  u1: { type: Type.NUMBER },
                  v1: { type: Type.NUMBER },
                  columns: { type: Type.INTEGER },
                  rows: { type: Type.INTEGER },
                },
                required: ['u0', 'v0', 'u1', 'v1', 'columns', 'rows'],
              },
              part1Blocks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    u0: { type: Type.NUMBER },
                    v0: { type: Type.NUMBER },
                    u1: { type: Type.NUMBER },
                    v1: { type: Type.NUMBER },
                    startQuestion: { type: Type.INTEGER },
                    questionCount: { type: Type.INTEGER },
                    optionsCount: { type: Type.INTEGER },
                  },
                  required: ['u0', 'v0', 'u1', 'v1', 'startQuestion', 'questionCount', 'optionsCount'],
                },
              },
              part2Blocks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    u0: { type: Type.NUMBER },
                    v0: { type: Type.NUMBER },
                    u1: { type: Type.NUMBER },
                    v1: { type: Type.NUMBER },
                    startQuestion: { type: Type.INTEGER },
                    questionCount: { type: Type.INTEGER },
                    subItems: { type: Type.INTEGER },
                  },
                  required: ['u0', 'v0', 'u1', 'v1', 'startQuestion', 'questionCount', 'subItems'],
                },
              },
              part3Blocks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    u0: { type: Type.NUMBER },
                    v0: { type: Type.NUMBER },
                    u1: { type: Type.NUMBER },
                    v1: { type: Type.NUMBER },
                    startQuestion: { type: Type.INTEGER },
                    questionCount: { type: Type.INTEGER },
                    columnsPerQuestion: { type: Type.INTEGER },
                  },
                  required: ['u0', 'v0', 'u1', 'v1', 'startQuestion', 'questionCount', 'columnsPerQuestion'],
                },
              },
              nameStripRegion: {
                type: Type.OBJECT,
                properties: {
                  u0: { type: Type.NUMBER },
                  v0: { type: Type.NUMBER },
                  u1: { type: Type.NUMBER },
                  v1: { type: Type.NUMBER },
                },
                required: ['u0', 'v0', 'u1', 'v1'],
              },
            },
            required: ['name', 'description', 'fiducialStyle', 'part1Blocks'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Dịch vụ AI không trả về dữ liệu phân tích mẫu phiếu.' });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        res.status(502).json({ error: 'Không thể phân tích kết quả JSON từ dịch vụ phân tích mẫu phiếu.' });
        return;
      }

      res.json({
        template: sanitizeAnalyzedTemplate(parsed, aspectRatio),
      });
    } catch (err: unknown) {
      handleGeminiRouteError(res, err, 'POST /api/templates/analyze', {
        forbidden: 'Khóa GEMINI_API_KEY không hợp lệ. Vui lòng kiểm tra trong Settings > Secrets.',
        rateLimit:
          'Tạm chạm giới hạn lượt gọi AI phân tích mẫu phiếu. Bạn có thể thử lại sau ít phút hoặc chỉnh lưới thủ công.',
        generic: 'Không thể phân tích mẫu phiếu lúc này. Bạn vẫn có thể cấu hình lưới ô tô thủ công.',
      });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const assetsDir = path.join(distDir, 'assets');
    app.use('/assets', express.static(assetsDir, { maxAge: '1y', immutable: true }));
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(`${path.sep}index.html`) || filePath.endsWith('/index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get(/.*/, (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Cham Thi 2025 server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
