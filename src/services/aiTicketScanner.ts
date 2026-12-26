import { createWorker, PSM, type Worker } from 'tesseract.js';
import {
  extractTicketsToTsv,
  fixOcrDigitGlitches,
  type ExtractedTicketRow,
  type TicketPrefixLetter,
} from '../utils/ticketTextExtractor';

export interface AiScannerAuthContext {
  agencyId: string;
  agentId?: string;
  accessKey?: string;
}

export interface PhotoBatchProgress {
  completedPhotos: number;
  totalPhotos: number;
  completedBatches: number;
  totalBatches: number;
  rowsSoFar: ExtractedTicketRow[];
  tsvSoFar: string;
  failedBatches: number;
}

export const MAX_SCANNER_PHOTOS = 50;

// Persistent warm OCR worker pool (reused across scans for fast ~0.5–1.5s/photo extraction)
const workerPool: Worker[] = [];
const workerInitPromises: Array<Promise<Worker>> = [];

function getTargetPoolSize(photoCount: number): number {
  if (typeof navigator === 'undefined') return 1;
  const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  const maxWorkers = isMobile ? 2 : 3;
  return Math.max(1, Math.min(maxWorkers, photoCount));
}

async function createConfiguredWorker(): Promise<Worker> {
  const worker = await createWorker('eng', 1, {
    // Cache traineddata in IndexedDB automatically for instant repeat loads
    cacheMethod: 'write',
  });
  await worker.setParameters({
    tessedit_pageseg_mode: PSM.AUTO,
    preserve_interword_spaces: '1',
  });
  return worker;
}

async function ensureWorkerAtIndex(index: number): Promise<Worker> {
  if (workerPool[index]) return workerPool[index];
  if (!workerInitPromises[index]) {
    workerInitPromises[index] = createConfiguredWorker()
      .then((w) => {
        workerPool[index] = w;
        return w;
      })
      .catch((err) => {
        delete workerInitPromises[index];
        throw err;
      });
  }
  return workerInitPromises[index];
}

/**
 * Pre-warm the first local OCR worker in the background when the modal opens
 * so the very first photo starts scanning immediately with zero cold-start delay.
 */
export function warmLocalOcrWorker(): void {
  void ensureWorkerAtIndex(0).catch(() => {
    // Ignore background warm-up errors; real scan will surface any fatal error
  });
}

/**
 * Enhance photo for maximum OCR accuracy:
 * 1. Scale to optimal OCR resolution (upscale tiny screenshots, downscale huge phone photos).
 * 2. Auto-detect dark mode screenshots and invert to crisp black-on-white.
 * 3. Apply adaptive contrast stretch on grayscale so chat bubbles / ruled paper fade cleanly to white.
 */
async function preprocessPhotoForLocalOcr(file: File): Promise<HTMLCanvasElement> {
  let source: CanvasImageSource;
  let origW = 0;
  let origH = 0;
  let cleanup: () => void = () => {};

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    source = bitmap;
    origW = bitmap.width;
    origH = bitmap.height;
    cleanup = () => {
      try {
        bitmap.close();
      } catch {
        // Ignore
      }
    };
  } else {
    const objectUrl = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Photo read nahi hua: ${file.name}`));
      el.src = objectUrl;
    });
    source = img;
    origW = img.naturalWidth || img.width;
    origH = img.naturalHeight || img.height;
    cleanup = () => URL.revokeObjectURL(objectUrl);
  }

  try {
    const maxDim = Math.max(origW || 1, origH || 1);
    // Target ~1500px longest side: sharp enough for tiny 5-digit text, compact enough for fast OCR
    let scale = 1;
    if (maxDim > 1650) {
      scale = 1650 / maxDim;
    } else if (maxDim < 900) {
      scale = Math.min(2, 1200 / maxDim);
    }

    const targetW = Math.max(1, Math.round(origW * scale));
    const targetH = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Browser canvas unavailable.');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, targetW, targetH);

    // Grayscale + auto-invert dark screenshots + high-contrast stretch
    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    const data = imgData.data;
    const pixelCount = data.length / 4;

    // First pass: grayscale & average brightness + histogram percentiles
    let lumSum = 0;
    const hist = new Uint32Array(256);
    for (let i = 0; i < data.length; i += 4) {
      const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      data[i] = lum;
      lumSum += lum;
      hist[lum]++;
    }

    const avgLum = lumSum / Math.max(1, pixelCount);
    const isDarkTheme = avgLum < 118;

    // Find 2nd and 85th percentile to stretch contrast cleanly without clipping text
    let lowCut = 25;
    let highCut = 225;
    let acc = 0;
    const lowTarget = pixelCount * 0.02;
    const highTarget = pixelCount * 0.85;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= lowTarget) {
        lowCut = v;
        break;
      }
    }
    acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= highTarget) {
        highCut = v;
        break;
      }
    }
    const span = Math.max(30, highCut - lowCut);

    for (let i = 0; i < data.length; i += 4) {
      let v = data[i];
      if (isDarkTheme) {
        v = 255 - v;
        // For inverted dark theme, simple clean contrast boost
        v = v < 65 ? 0 : v > 185 ? 255 : Math.round(((v - 65) / 120) * 255);
      } else {
        // Stretch grayscale so ink is dark black and background/bubbles are pure white
        const stretched = Math.round(((v - lowCut) / span) * 255);
        v = stretched <= 20 ? 0 : stretched >= 210 ? 255 : stretched;
      }
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
  } finally {
    cleanup();
  }
}

/**
 * 100% Free, Zero-API-Key, Offline Browser OCR for 1 to 50 photos in exact sequence.
 * Uses parallel warm Tesseract.js workers + canvas contrast preprocessing + deterministic 3-col TSV cleanup.
 */
export async function scanPhotosInSequence(params: {
  files: File[];
  prefixLetter: TicketPrefixLetter;
  initialPrefix?: string;
  authContext: AiScannerAuthContext;
  signal?: AbortSignal;
  onProgress?: (progress: PhotoBatchProgress) => void;
}): Promise<{
  rows: ExtractedTicketRow[];
  tsv: string;
  failedBatches: number;
  errors: string[];
}> {
  const limitedFiles = params.files.slice(0, MAX_SCANNER_PHOTOS);
  const totalPhotos = limitedFiles.length;
  if (totalPhotos === 0) {
    return { rows: [], tsv: '', failedBatches: 0, errors: [] };
  }

  const initialPrefix = params.initialPrefix || `${params.prefixLetter}5`;
  const poolSize = getTargetPoolSize(totalPhotos);

  const photoTexts: Array<string | null> = new Array(totalPhotos).fill(null);
  const errors: string[] = [];
  let failedPhotos = 0;
  let completedPhotos = 0;

  const rebuildOrderedOutput = () => {
    const combinedRaw = photoTexts
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .join('\n');
    return extractTicketsToTsv(combinedRaw, {
      prefixLetter: params.prefixLetter,
      initialPrefix,
    });
  };

  let nextPhotoCursor = 0;

  const runWorkerLoop = async (workerSlot: number) => {
    const worker = await ensureWorkerAtIndex(workerSlot);

    while (nextPhotoCursor < totalPhotos) {
      if (params.signal?.aborted) return;
      const photoIdx = nextPhotoCursor++;
      const file = limitedFiles[photoIdx];

      try {
        const preprocessedCanvas = await preprocessPhotoForLocalOcr(file);
        if (params.signal?.aborted) return;

        const { data } = await worker.recognize(preprocessedCanvas);
        if (params.signal?.aborted) return;

        const repairedText = fixOcrDigitGlitches(data.text || '');
        photoTexts[photoIdx] = repairedText;
      } catch (err: unknown) {
        if (params.signal?.aborted) return;
        failedPhotos++;
        const msg = err instanceof Error ? err.message : 'OCR failed';
        errors.push(`Photo #${photoIdx + 1}: ${msg}`);
      } finally {
        completedPhotos++;
        if (!params.signal?.aborted && params.onProgress) {
          const merged = rebuildOrderedOutput();
          params.onProgress({
            completedPhotos,
            totalPhotos,
            completedBatches: completedPhotos,
            totalBatches: totalPhotos,
            rowsSoFar: merged.rows,
            tsvSoFar: merged.tsv,
            failedBatches: failedPhotos,
          });
        }
      }
    }
  };

  await Promise.all(Array.from({ length: poolSize }, (_, idx) => runWorkerLoop(idx)));

  const finalResult = rebuildOrderedOutput();
  return {
    rows: finalResult.rows,
    tsv: finalResult.tsv,
    failedBatches: failedPhotos,
    errors,
  };
}
