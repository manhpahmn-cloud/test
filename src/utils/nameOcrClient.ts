export interface OcrNameRequestItem {
  id: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string; // raw base64 without data: prefix
}

export interface OcrNameResponseItem {
  id: string;
  studentName: string;
  confidence: number;
}

export interface OcrPhachResponseItem {
  id: string;
  soPhach: string;
  soThuTu: string;
  confidence: number;
}

const CHUNK_SIZE = 10;

/**
 * Sends cropped "Số phách / Số thứ tự" header boxes from cut-off (rọc phách) answer sheets
 * to the server-side Gemini Vision OCR route in batches of up to 10 crops per request.
 */
export async function recognizePhachInfoBatch(
  items: OcrNameRequestItem[],
  options?: {
    signal?: AbortSignal;
    onChunkComplete?: (results: OcrPhachResponseItem[]) => void;
  }
): Promise<{
  results: Record<string, OcrPhachResponseItem>;
  error?: string;
}> {
  const map: Record<string, OcrPhachResponseItem> = {};
  if (items.length === 0) return { results: map };

  let lastError: string | undefined;

  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    if (options?.signal?.aborted) break;
    const chunk = items.slice(i, i + CHUNK_SIZE);

    try {
      const response = await fetch('/api/ocr/phach-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: chunk }),
        signal: options?.signal,
      });

      const payload = (await response.json().catch(() => ({}))) as {
        results?: OcrPhachResponseItem[];
        error?: string;
      };

      if (!response.ok) {
        lastError =
          payload.error ||
          `Không thể đọc Số phách & STT bằng AI (mã lỗi ${response.status}). Điểm OMR vẫn được giữ nguyên.`;
        if (response.status === 403 || response.status === 429 || response.status === 503) {
          break;
        }
        continue;
      }

      if (Array.isArray(payload.results)) {
        for (const item of payload.results) {
          map[item.id] = item;
        }
        options?.onChunkComplete?.(payload.results);
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        break;
      }
      lastError =
        'Không thể kết nối dịch vụ AI đọc Số phách & STT (có thể thiết bị đang ngoại tuyến). Điểm OMR vẫn đã chấm xong.';
      break;
    }
  }

  return { results: map, error: lastError };
}

/**
 * Sends cropped "4. Họ và tên thí sinh" image strips to the server-side Gemini Vision OCR route
 * in fast batches of up to 10 crops per request.
 */
export async function recognizeStudentNamesBatch(
  items: OcrNameRequestItem[],
  options?: {
    signal?: AbortSignal;
    onChunkComplete?: (results: OcrNameResponseItem[]) => void;
  }
): Promise<{
  results: Record<string, OcrNameResponseItem>;
  error?: string;
}> {
  const map: Record<string, OcrNameResponseItem> = {};
  if (items.length === 0) return { results: map };

  let lastError: string | undefined;

  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    if (options?.signal?.aborted) break;
    const chunk = items.slice(i, i + CHUNK_SIZE);

    try {
      const response = await fetch('/api/ocr/student-names', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: chunk }),
        signal: options?.signal,
      });

      const payload = (await response.json().catch(() => ({}))) as {
        results?: OcrNameResponseItem[];
        error?: string;
      };

      if (!response.ok) {
        lastError =
          payload.error ||
          `Không thể đọc Họ và tên bằng AI (mã lỗi ${response.status}). Điểm OMR vẫn được giữ nguyên.`;
        // Stop further chunks on config/auth/quota errors to avoid spamming
        if (response.status === 403 || response.status === 429 || response.status === 503) {
          break;
        }
        continue;
      }

      if (Array.isArray(payload.results)) {
        for (const item of payload.results) {
          map[item.id] = item;
        }
        options?.onChunkComplete?.(payload.results);
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        break;
      }
      lastError =
        'Không thể kết nối dịch vụ AI đọc chữ viết tay (có thể thiết bị đang ngoại tuyến). Điểm OMR vẫn đã chấm xong.';
      break;
    }
  }

  return { results: map, error: lastError };
}
