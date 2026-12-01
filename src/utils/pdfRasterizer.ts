import * as pdfjsLib from 'pdfjs-dist';

// Configure Vite-bundled worker for PDF.js so multi-page PDF rasterization works reliably offline/online
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

export interface RasterizedSheetPage {
  sourceLabel: string;
  canvas: HTMLCanvasElement;
}

const MAX_SHEET_DIM = 1550;

function downscaleCanvasIfNeeded(src: HTMLCanvasElement): HTMLCanvasElement {
  const maxSide = Math.max(src.width, src.height);
  if (maxSide <= MAX_SHEET_DIM) return src;
  const ratio = MAX_SHEET_DIM / maxSide;
  const out = document.createElement('canvas');
  out.width = Math.round(src.width * ratio);
  out.height = Math.round(src.height * ratio);
  out.getContext('2d', { willReadFrequently: true })!.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

async function rasterizeImageFile(file: File): Promise<HTMLCanvasElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      const c = document.createElement('canvas');
      c.width = bitmap.width;
      c.height = bitmap.height;
      c.getContext('2d', { willReadFrequently: true })!.drawImage(bitmap, 0, 0);
      bitmap.close();
      return downscaleCanvasIfNeeded(c);
    } catch {
      // Fall back to FileReader + HTMLImageElement below
    }
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Không thể đọc tệp ảnh ${file.name}`));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`Định dạng ảnh ${file.name} không được trình duyệt hỗ trợ.`));
    el.src = dataUrl;
  });

  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  c.getContext('2d', { willReadFrequently: true })!.drawImage(img, 0, 0);
  return downscaleCanvasIfNeeded(c);
}

/**
 * Counts how many total sheet pages exist across a mixed list of image files and multi-page PDFs,
 * and yields each rasterized page sequentially to avoid blowing up iPhone Safari canvas memory.
 */
export async function expandUploadedBatchFiles(
  files: File[],
  onProgress?: (info: { phase: 'preparing'; label: string }) => void
): Promise<Array<{ sourceLabel: string; render: () => Promise<HTMLCanvasElement> }>> {
  const jobs: Array<{ sourceLabel: string; render: () => Promise<HTMLCanvasElement> }> = [];

  for (const file of files) {
    const isPdf =
      file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

    if (isPdf) {
      onProgress?.({ phase: 'preparing', label: `Đang mở tệp PDF ${file.name}...` });
      const buffer = await file.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
      const pdfDoc = await loadingTask.promise;
      const totalPages = pdfDoc.numPages;

      for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
        const label = `${file.name} · Trang ${pageNum}/${totalPages}`;
        jobs.push({
          sourceLabel: label,
          render: async () => {
            const page = await pdfDoc.getPage(pageNum);
            const baseViewport = page.getViewport({ scale: 1 });
            const targetScale = Math.min(
              2.2,
              MAX_SHEET_DIM / Math.max(1, Math.max(baseViewport.width, baseViewport.height))
            );
            const viewport = page.getViewport({ scale: Math.max(1.25, targetScale) });
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(viewport.width);
            canvas.height = Math.round(viewport.height);
            const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;
            page.cleanup();
            return canvas;
          },
        });
      }
    } else {
      jobs.push({
        sourceLabel: file.name,
        render: () => rasterizeImageFile(file),
      });
    }
  }

  return jobs;
}
