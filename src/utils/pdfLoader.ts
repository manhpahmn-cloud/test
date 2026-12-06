export type PdfJsModule = typeof import('pdfjs-dist');
export type PdfDocumentProxy = import('pdfjs-dist').PDFDocumentProxy;

let pdfJsPromise: Promise<PdfJsModule> | null = null;

/**
 * Lazily loads pdfjs-dist and configures the Vite-bundled worker once,
 * keeping PDF.js out of the initial application bundle.
 */
export async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = import('pdfjs-dist').then((pdfjsLib) => {
      if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url
        ).toString();
      }
      return pdfjsLib;
    });
  }
  return pdfJsPromise;
}
