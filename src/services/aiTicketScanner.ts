import { createWorker, PSM, type Worker } from 'tesseract.js';
import { auth } from '../firebase';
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

export type PhotoScanEngine = 'local' | 'ai';

export interface PhotoBatchProgress {
  completedPhotos: number;
  totalPhotos: number;
  completedBatches: number;
  totalBatches: number;
  rowsSoFar: ExtractedTicketRow[];
  tsvSoFar: string;
  failedBatches: number;
  photoHasData?: boolean[];
  photoFailed?: boolean[];
  photoTsvs?: string[];
}

export const MAX_SCANNER_PHOTOS = 50;

let lastAiWarmupAt = 0;

/**
 * Pre-warm the AI serverless endpoint, Google JWKS certs, Gemini SDK client & auth cache
 * as soon as the scanner opens so photo extraction runs with zero cold-start delay.
 */
export function warmAiTicketScanner(authContext: AiScannerAuthContext): void {
  const now = Date.now();
  if (now - lastAiWarmupAt < 20_000) return;
  lastAiWarmupAt = now;

  void (async () => {
    try {
      const user = auth.currentUser;
      if (user) {
        const token = await user.getIdToken();
        await fetch('/api/ai/extract-tickets', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            warmup: true,
            agencyId: authContext.agencyId,
            agentId: authContext.agentId || '',
            accessKey: authContext.accessKey || '',
          }),
        });
      } else {
        await fetch('/api/ai/extract-tickets', { method: 'GET', credentials: 'same-origin' });
      }
    } catch {
      // Silent background warmup
    }
  })();
}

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

export function warmLocalOcrWorker(): void {
  void ensureWorkerAtIndex(0).catch(() => {
    // Ignore background warm-up errors
  });
}

async function loadImageSource(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => {
        try {
          bitmap.close();
        } catch {
          // Ignore
        }
      },
    };
  }
  const objectUrl = URL.createObjectURL(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`Photo read nahi hua: ${file.name}`));
    el.src = objectUrl;
  });
  return {
    source: img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    cleanup: () => URL.revokeObjectURL(objectUrl),
  };
}

/**
 * Enhance photo for Local Free OCR:
 * 1. Auto-crop pure black letterbox bars (e.g. iPhone photo viewer screenshots) so white paper isn't misdetected as dark mode!
 * 2. Scale cropped content to optimal OCR resolution (~1500px).
 * 3. Detect true dark-theme chat screenshots ONLY on the cropped content & invert cleanly.
 * 4. Apply gentle grayscale contrast stretch without destroying thin strokes.
 */
async function preprocessPhotoForLocalOcr(file: File): Promise<HTMLCanvasElement> {
  const { source, width: origW, height: origH, cleanup } = await loadImageSource(file);

  try {
    const maxDim = Math.max(origW || 1, origH || 1);
    let scale = 1;
    if (maxDim > 1650) {
      scale = 1650 / maxDim;
    } else if (maxDim < 900) {
      scale = Math.min(2, 1200 / maxDim);
    }

    const fullW = Math.max(1, Math.round(origW * scale));
    const fullH = Math.max(1, Math.round(origH * scale));

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = fullW;
    tempCanvas.height = fullH;
    const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
    if (!tempCtx) throw new Error('Browser canvas unavailable.');

    tempCtx.fillStyle = '#ffffff';
    tempCtx.fillRect(0, 0, fullW, fullH);
    tempCtx.imageSmoothingEnabled = true;
    tempCtx.imageSmoothingQuality = 'high';
    tempCtx.drawImage(source, 0, 0, fullW, fullH);

    // Detect and trim solid black top/bottom bars (iPhone/Android photo viewer screenshots)
    const fullData = tempCtx.getImageData(0, 0, fullW, fullH).data;
    const isRowNearBlack = (y: number): boolean => {
      let brightPixels = 0;
      const step = Math.max(1, Math.floor(fullW / 60));
      let sampled = 0;
      for (let x = 0; x < fullW; x += step) {
        const idx = (y * fullW + x) * 4;
        const lum = 0.299 * fullData[idx] + 0.587 * fullData[idx + 1] + 0.114 * fullData[idx + 2];
        if (lum > 35) brightPixels++;
        sampled++;
      }
      return brightPixels / Math.max(1, sampled) < 0.08;
    };

    let cropTop = 0;
    while (cropTop < fullH * 0.47 && isRowNearBlack(cropTop)) {
      cropTop += 2;
    }
    let cropBottom = fullH - 1;
    while (cropBottom > fullH * 0.53 && isRowNearBlack(cropBottom)) {
      cropBottom -= 2;
    }
    if (cropBottom - cropTop < 24) {
      cropTop = 0;
      cropBottom = fullH - 1;
    }

    const cropH = Math.max(20, cropBottom - cropTop + 1);
    const canvas = document.createElement('canvas');
    canvas.width = fullW;
    canvas.height = cropH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Browser canvas unavailable.');

    ctx.drawImage(tempCanvas, 0, cropTop, fullW, cropH, 0, 0, fullW, cropH);

    const imgData = ctx.getImageData(0, 0, fullW, cropH);
    const data = imgData.data;
    const pixelCount = data.length / 4;

    let lumSum = 0;
    const hist = new Uint32Array(256);
    for (let i = 0; i < data.length; i += 4) {
      const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      data[i] = lum;
      lumSum += lum;
      hist[lum]++;
    }

    const avgLum = lumSum / Math.max(1, pixelCount);
    const isDarkTheme = avgLum < 95;

    let lowCut = 20;
    let highCut = 230;
    let acc = 0;
    const lowTarget = pixelCount * 0.02;
    const highTarget = pixelCount * 0.88;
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
    const span = Math.max(35, highCut - lowCut);

    for (let i = 0; i < data.length; i += 4) {
      let v = data[i];
      if (isDarkTheme) {
        v = 255 - v;
        v = v < 60 ? 0 : v > 190 ? 255 : Math.round(((v - 60) / 130) * 255);
      } else {
        const stretched = Math.round(((v - lowCut) / span) * 255);
        v = stretched <= 18 ? 0 : stretched >= 215 ? 255 : stretched;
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

async function compressPhotoForAiVision(
  file: File,
  options?: {
    skipLetterboxProbe?: boolean;
    maxDim?: number;
    jpegQuality?: number;
  }
): Promise<{ mimeType: 'image/jpeg'; data: string }> {
  const skipLetterboxProbe = Boolean(options?.skipLetterboxProbe);
  const jpegQuality = options?.jpegQuality ?? 0.7;
  const { source, width: origW, height: origH, cleanup } = await loadImageSource(file);
  try {
    const safeOrigW = Math.max(1, origW || 1);
    const safeOrigH = Math.max(1, origH || 1);

    // Only run the 96x96 black letterbox probe on single/small-batch tall screenshots (aspect >= 1.75)
    // to avoid GPU readback stalls when rapidly compressing 10-50 photos on mobile.
    let srcCropY = 0;
    let srcCropH = safeOrigH;
    if (!skipLetterboxProbe && safeOrigH / safeOrigW >= 1.75) {
      try {
        const probeSize = 96;
        const probeCanvas = document.createElement('canvas');
        probeCanvas.width = probeSize;
        probeCanvas.height = probeSize;
        const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
        if (probeCtx) {
          probeCtx.fillStyle = '#ffffff';
          probeCtx.fillRect(0, 0, probeSize, probeSize);
          probeCtx.drawImage(source, 0, 0, probeSize, probeSize);
          const px = probeCtx.getImageData(0, 0, probeSize, probeSize).data;

          const isProbeRowNearBlack = (y: number): boolean => {
            let bright = 0;
            for (let x = 0; x < probeSize; x += 2) {
              const idx = (y * probeSize + x) * 4;
              const lum = 0.299 * px[idx] + 0.587 * px[idx + 1] + 0.114 * px[idx + 2];
              if (lum > 35) bright++;
            }
            return bright / (probeSize / 2) < 0.08;
          };

          let topRow = 0;
          const maxTop = Math.floor(probeSize * 0.47);
          while (topRow < maxTop && isProbeRowNearBlack(topRow)) topRow++;

          let botRow = probeSize - 1;
          const minBot = Math.floor(probeSize * 0.53);
          while (botRow > minBot && isProbeRowNearBlack(botRow)) botRow--;

          if ((topRow > 2 || botRow < probeSize - 3) && botRow - topRow >= 6) {
            const padTop = Math.max(0, topRow - 1) / probeSize;
            const padBot = Math.min(probeSize, botRow + 2) / probeSize;
            srcCropY = Math.floor(safeOrigH * padTop);
            srcCropH = Math.max(48, Math.ceil(safeOrigH * (padBot - padTop)));
            if (srcCropY + srcCropH > safeOrigH) {
              srcCropH = safeOrigH - srcCropY;
            }
          }
        }
      } catch {
        srcCropY = 0;
        srcCropH = safeOrigH;
      }
    }

    const EDGE_PAD = 18;
    const minSideTarget = options?.maxDim ? 0 : 560;
    const maxLongCap = options?.maxDim ?? 1120;
    const longSrc = Math.max(safeOrigW, srcCropH);
    const shortSrc = Math.min(safeOrigW, srcCropH);
    const baseMaxDim = options?.maxDim ?? 840;
    const targetScale = Math.max(baseMaxDim / longSrc, minSideTarget / shortSrc);
    const outScale = Math.min(1, maxLongCap / longSrc, targetScale);
    const outW = Math.max(1, Math.round(safeOrigW * outScale));
    const outH = Math.max(1, Math.round(srcCropH * outScale));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW + EDGE_PAD * 2;
    outCanvas.height = outH + EDGE_PAD * 2;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) throw new Error('Browser canvas unavailable.');

    outCtx.fillStyle = '#ffffff';
    outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = 'medium';
    outCtx.drawImage(source, 0, srcCropY, safeOrigW, srcCropH, EDGE_PAD, EDGE_PAD, outW, outH);

    const dataUrl = outCanvas.toDataURL('image/jpeg', jpegQuality);
    const commaIdx = dataUrl.indexOf(',');
    return {
      mimeType: 'image/jpeg',
      data: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
    };
  } finally {
    cleanup();
  }
}

// Global semaphore so parallel batch workers decode up to 6 images on mobile (8 desktop) without exhausting RAM
const MAX_CONCURRENT_IMAGE_DECODES =
  typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    ? 6
    : 8;
let activeImageDecodes = 0;
const imageDecodeWaiters: Array<() => void> = [];

async function withImageDecodeSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeImageDecodes >= MAX_CONCURRENT_IMAGE_DECODES) {
    await new Promise<void>((resolve) => imageDecodeWaiters.push(resolve));
  }
  activeImageDecodes++;
  try {
    return await fn();
  } finally {
    activeImageDecodes--;
    const next = imageDecodeWaiters.shift();
    if (next) next();
  }
}

async function compressBatchSequentially(
  files: File[],
  skipLetterboxProbe: boolean,
  signal?: AbortSignal,
  options?: { maxDim?: number; jpegQuality?: number }
): Promise<Array<{ mimeType: 'image/jpeg'; data: string }>> {
  const out = new Array<{ mimeType: 'image/jpeg'; data: string }>(files.length);
  await Promise.all(
    files.map((file, idx) =>
      withImageDecodeSlot(async () => {
        if (signal?.aborted) return;
        out[idx] = await compressPhotoForAiVision(file, {
          skipLetterboxProbe,
          maxDim: options?.maxDim,
          jpegQuality: options?.jpegQuality,
        });
      })
    )
  );
  return out;
}

async function callAiExtractBatch(params: {
  images: Array<{ mimeType: string; data: string }>;
  prefixLetter: TicketPrefixLetter;
  initialPrefix: string;
  authContext: AiScannerAuthContext;
  batchIndex?: number;
  highAccuracy?: boolean;
  token?: string;
  signal?: AbortSignal;
  tag?: string;
  onPartialText?: (accumulatedText: string) => void;
}): Promise<string> {
  let token = params.token || '';
  if (!token) {
    const user = auth.currentUser;
    if (!user) throw new Error('Please sign in first.');
    token = await user.getIdToken();
  }

  const reqController = new AbortController();
  const onParentAbort = () => reqController.abort();
  if (params.signal) {
    if (params.signal.aborted) reqController.abort();
    else params.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const firstByteTimeoutMs = 16_000;
  const idleChunkTimeoutMs = 10_000;
  let timeoutTimer = window.setTimeout(() => reqController.abort('CLIENT_TIMEOUT'), firstByteTimeoutMs);
  const bumpInactivityTimer = (ms: number) => {
    window.clearTimeout(timeoutTimer);
    timeoutTimer = window.setTimeout(() => reqController.abort('CLIENT_TIMEOUT'), ms);
  };

  const fetchStartMs = performance.now();
  const qs = params.tag ? `?_t=${encodeURIComponent(params.tag)}_${Date.now()}` : `?_t=${Date.now()}`;
  let res: Response;
  try {
    res = await fetch(`/api/ai/extract-tickets${qs}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        agencyId: params.authContext.agencyId,
        agentId: params.authContext.agentId || '',
        accessKey: params.authContext.accessKey || '',
        prefixLetter: params.prefixLetter,
        initialPrefix: params.initialPrefix,
        batchIndex: typeof params.batchIndex === 'number' ? params.batchIndex : 0,
        highAccuracy: Boolean(params.highAccuracy),
        images: params.images,
      }),
      signal: reqController.signal,
    });
  } catch (err: unknown) {
    window.clearTimeout(timeoutTimer);
    if (params.signal) params.signal.removeEventListener('abort', onParentAbort);
    const sec = ((performance.now() - fetchStartMs) / 1000).toFixed(1);
    if (reqController.signal.aborted && !params.signal?.aborted) {
      throw new Error(`Request timeout (${sec}s)`);
    }
    const baseMsg = err instanceof Error ? err.message : 'Network error';
    throw new Error(`${baseMsg} (${sec}s)`);
  }

  bumpInactivityTimer(idleChunkTimeoutMs);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  try {
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(json.error || `AI scan failed (HTTP ${res.status})`);
    }

    if (contentType.includes('application/json')) {
      const json = (await res.json().catch(() => ({}))) as { text?: string };
      const finalText = typeof json.text === 'string' ? json.text : '';
      if (finalText && params.onPartialText) {
        params.onPartialText(finalText);
      }
      return finalText;
    }

    // Live streaming plain-text response (rows appear row-by-row as Gemini writes them!)
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let accumulated = '';
      let lastEmitAt = 0;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bumpInactivityTimer(idleChunkTimeoutMs);
        if (value) {
          const chunk = decoder.decode(value, { stream: true });
          if (chunk) {
            accumulated += chunk;
            const now = performance.now();
            if (params.onPartialText && chunk.includes('\n') && now - lastEmitAt >= 180) {
              lastEmitAt = now;
              params.onPartialText(accumulated);
            }
          }
        }
      }
      const tail = decoder.decode();
      if (tail) accumulated += tail;
      if (accumulated && params.onPartialText) {
        params.onPartialText(accumulated);
      }
      return accumulated;
    }

    const plainText = await res.text();
    if (plainText && params.onPartialText) {
      params.onPartialText(plainText);
    }
    return plainText;
  } finally {
    window.clearTimeout(timeoutTimer);
    if (params.signal) params.signal.removeEventListener('abort', onParentAbort);
  }
}

async function scanPhotosWithLocalOcr(params: {
  files: File[];
  prefixLetter: TicketPrefixLetter;
  initialPrefix: string;
  signal?: AbortSignal;
  onProgress?: (progress: PhotoBatchProgress) => void;
}) {
  const totalPhotos = params.files.length;
  const poolSize = getTargetPoolSize(totalPhotos);
  const photoTexts: Array<string | null> = new Array(totalPhotos).fill(null);
  const photoTsvs: string[] = new Array(totalPhotos).fill('');
  const photoHasData: boolean[] = new Array(totalPhotos).fill(false);
  const photoFailed: boolean[] = new Array(totalPhotos).fill(false);
  const errors: string[] = [];
  let failedPhotos = 0;
  let completedPhotos = 0;

  const rebuildOrderedOutput = () => {
    const combinedRaw = photoTexts
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .join('\n');
    return extractTicketsToTsv(combinedRaw, {
      prefixLetter: params.prefixLetter,
      initialPrefix: params.initialPrefix,
    });
  };

  let nextPhotoCursor = 0;

  const runWorkerLoop = async (workerSlot: number) => {
    const worker = await ensureWorkerAtIndex(workerSlot);

    while (nextPhotoCursor < totalPhotos) {
      if (params.signal?.aborted) return;
      const photoIdx = nextPhotoCursor++;
      const file = params.files[photoIdx];

      try {
        const preprocessedCanvas = await preprocessPhotoForLocalOcr(file);
        if (params.signal?.aborted) return;

        await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
        const pass1 = await worker.recognize(preprocessedCanvas);
        if (params.signal?.aborted) return;

        let repairedText = fixOcrDigitGlitches(pass1.data.text || '');
        const check1 = extractTicketsToTsv(repairedText, {
          prefixLetter: params.prefixLetter,
          initialPrefix: params.initialPrefix,
        });

        let foundRows = check1.rows.length;
        let finalPhotoTsv = check1.tsv;

        // Second-pass fallback with SINGLE_BLOCK if AUTO missed rows
        if (foundRows === 0) {
          await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
          const pass2 = await worker.recognize(preprocessedCanvas);
          if (params.signal?.aborted) return;
          const repaired2 = fixOcrDigitGlitches(pass2.data.text || '');
          const check2 = extractTicketsToTsv(repaired2, {
            prefixLetter: params.prefixLetter,
            initialPrefix: params.initialPrefix,
          });
          if (check2.rows.length > 0) {
            repairedText = repaired2;
            foundRows = check2.rows.length;
            finalPhotoTsv = check2.tsv;
          }
        }

        photoTexts[photoIdx] = repairedText;
        photoTsvs[photoIdx] = finalPhotoTsv;
        photoHasData[photoIdx] = foundRows > 0;
        photoFailed[photoIdx] = false;
      } catch (err: unknown) {
        if (params.signal?.aborted) return;
        failedPhotos++;
        photoTsvs[photoIdx] = '';
        photoHasData[photoIdx] = false;
        photoFailed[photoIdx] = true;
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
            photoHasData: [...photoHasData],
            photoFailed: [...photoFailed],
            photoTsvs: [...photoTsvs],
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
    photoHasData,
    photoFailed,
    photoTsvs,
  };
}

async function scanPhotosWithAiVision(params: {
  files: File[];
  prefixLetter: TicketPrefixLetter;
  initialPrefix: string;
  authContext: AiScannerAuthContext;
  signal?: AbortSignal;
  onProgress?: (progress: PhotoBatchProgress) => void;
}) {
  const totalPhotos = params.files.length;
  // Fast & zero-drop batching:
  // - 1-8 photos: 1 photo/call concurrently (instant ~1-2s results, zero batch ambiguity)
  // - 9-50 photos: max 2 photos/batch, up to 5 concurrent calls + automatic 1-by-1 rescue if any marker/photo is missing
  const targetBatches = totalPhotos <= 8 ? totalPhotos : Math.ceil(totalPhotos / 2);
  const maxConcurrency = totalPhotos <= 8 ? totalPhotos : Math.min(5, targetBatches);

  const batches: Array<{ batchIndex: number; startPhotoIdx: number; files: File[] }> = [];
  let cursorPhoto = 0;
  for (let bIdx = 0; bIdx < targetBatches && cursorPhoto < totalPhotos; bIdx++) {
    const remainingPhotos = totalPhotos - cursorPhoto;
    const remainingBatches = targetBatches - bIdx;
    const count = Math.ceil(remainingPhotos / remainingBatches);
    batches.push({
      batchIndex: bIdx,
      startPhotoIdx: cursorPhoto,
      files: params.files.slice(cursorPhoto, cursorPhoto + count),
    });
    cursorPhoto += count;
  }

  const totalBatches = batches.length;
  const batchRawTexts: Array<string | null> = new Array(totalBatches).fill(null);
  const photoTsvs: string[] = new Array(totalPhotos).fill('');
  const batchDoneCounts: number[] = new Array(totalBatches).fill(0);
  const photoHasData: boolean[] = new Array(totalPhotos).fill(false);
  const photoFailed: boolean[] = new Array(totalPhotos).fill(false);
  const unsplitBatches = new Set<number>();
  const batchErrorByIdx = new Map<number, string>();
  const rescueErrorByPhoto = new Map<number, string>();
  let failedBatches = 0;
  let completedBatches = 0;

  const splitBatchRawByPhoto = (
    rawText: string,
    expectedCount: number,
    requireAllMarkers = false
  ): string[] | null => {
    if (expectedCount <= 1) return [rawText];
    const markerRegex =
      /^[ \t]*(?:\*\*|#+[ \t]*)?(?:={2,}[ \t]*PHOTO[ \t]*(\d+)[ \t]*={2,}|PHOTO[ \t]*(\d+)[ \t]*:)(?:[ \t]*\*\*)?[ \t]*/gim;
    const matches: Array<{ idx: number; end: number; num: number }> = [];
    const seenNums = new Set<number>();
    let m: RegExpExecArray | null;
    while ((m = markerRegex.exec(rawText)) !== null) {
      const num = parseInt(m[1] || m[2], 10);
      if (num >= 1 && num <= expectedCount) {
        matches.push({ idx: m.index, end: m.index + m[0].length, num });
        seenNums.add(num);
      }
    }
    if (matches.length === 0) return null;
    // If Gemini dropped a photo and shifted markers (e.g., returned 1 marker for 2 photos), reject split on final check so ALL photos in the batch get rescued 1-by-1!
    if (requireAllMarkers && seenNums.size < expectedCount) return null;
    const sections = new Array<string>(expectedCount).fill('');
    if (matches[0].idx > 0 && matches[0].num > 1) {
      const leading = rawText.slice(0, matches[0].idx).trim();
      if (leading) sections[0] = leading;
    }
    for (let i = 0; i < matches.length; i++) {
      const cur = matches[i];
      const nextStart = i + 1 < matches.length ? matches[i + 1].idx : rawText.length;
      const body = rawText.slice(cur.end, nextStart).trim();
      sections[cur.num - 1] = sections[cur.num - 1] ? `${sections[cur.num - 1]}\n${body}` : body;
    }
    return sections;
  };

  const markBatchPhotoHasData = (batchIdx: number, rawText: string, isFinal = false) => {
    const b = batches[batchIdx];
    if (!b) return;
    const sections = splitBatchRawByPhoto(rawText, b.files.length, isFinal);
    if (sections) {
      unsplitBatches.delete(batchIdx);
      let liveReady = 0;
      for (let k = 0; k < b.files.length; k++) {
        const pIdx = b.startPhotoIdx + k;
        const sec = sections[k] || '';
        const parsed = sec.trim().length > 0
          ? extractTicketsToTsv(sec, {
              prefixLetter: params.prefixLetter,
              initialPrefix: params.initialPrefix,
            })
          : { rows: [], tsv: '' };
        const hasRows = parsed.rows.length > 0;
        photoHasData[pIdx] = hasRows;
        photoTsvs[pIdx] = parsed.tsv;
        if (hasRows) {
          photoFailed[pIdx] = false;
          liveReady++;
        }
      }
      if (!isFinal) {
        batchDoneCounts[batchIdx] = Math.max(batchDoneCounts[batchIdx], liveReady);
      }
      return;
    }

    // Multi-photo response lacked ===PHOTO N=== markers: queue this batch for per-photo verification
    if (b.files.length > 1 && isFinal) {
      unsplitBatches.add(batchIdx);
    }
    const parsed = rawText.trim().length > 0
      ? extractTicketsToTsv(rawText, {
          prefixLetter: params.prefixLetter,
          initialPrefix: params.initialPrefix,
        })
      : { rows: [], tsv: '' };
    const hasRows = parsed.rows.length > 0;
    for (let k = 0; k < b.files.length; k++) {
      const pIdx = b.startPhotoIdx + k;
      photoHasData[pIdx] = hasRows && k === 0;
      photoTsvs[pIdx] = k === 0 ? parsed.tsv : '';
      if (hasRows && k === 0) {
        photoFailed[pIdx] = false;
      }
    }
  };

  const rebuildOrderedOutput = () => {
    const combinedRaw = batchRawTexts
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .join('\n');
    return extractTicketsToTsv(combinedRaw, {
      prefixLetter: params.prefixLetter,
      initialPrefix: params.initialPrefix,
    });
  };

  const emitProgress = () => {
    if (params.signal?.aborted || !params.onProgress) return;
    const completedPhotos = Math.min(
      totalPhotos,
      batchDoneCounts.reduce((acc, n) => acc + n, 0)
    );
    const merged = rebuildOrderedOutput();
    params.onProgress({
      completedPhotos,
      totalPhotos,
      completedBatches,
      totalBatches,
      rowsSoFar: merged.rows,
      tsvSoFar: merged.tsv,
      failedBatches,
      photoHasData: [...photoHasData],
      photoFailed: [...photoFailed],
      photoTsvs: [...photoTsvs],
    });
  };

  const isDailyQuotaExhausted = (msg: string) =>
    /daily limit pura|requests per day|per day on free tier|retry in\s+\d+\s*h/i.test(msg);

  const isTransientError = (msg: string) =>
    !isDailyQuotaExhausted(msg) &&
    /\b(504|502|503|500|429|408)\b|timeout|network|failed to fetch|load failed|RESOURCE_EXHAUSTED|quota/i.test(msg);

  const isHardAuthError = (msg: string) =>
    /\b(401|402|403|405)\b|billing|credits|API key|UNAUTHENTICATED|ADMIN_ONLY/i.test(msg);

  let sharedDailyQuotaError = '';
  let sawHardAuthFailure = false;

  // Fetch Firebase ID token once up front (in parallel with lightweight image compression)
  const tokenPromise = auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve('');
  const skipLetterboxProbe = totalPhotos > 2;

  const extractBatchWithRetry = async (batchIdx: number, batchFiles: File[]): Promise<string> => {
    if (sharedDailyQuotaError) {
      throw new Error(sharedDailyQuotaError);
    }
    const [compressed, token] = await Promise.all([
      compressBatchSequentially(batchFiles, skipLetterboxProbe, params.signal),
      tokenPromise,
    ]);
    if (params.signal?.aborted) return '';

    // If a multi-photo batch contains identical images (e.g. seller sent the same slip twice),
    // send only 1 image to Gemini and replicate its exact output onto every matching photo slot
    // so Gemini never skips or merges duplicate photos!
    const allIdenticalInBatch =
      compressed.length > 1 &&
      compressed.every((img) => img && img.data === compressed[0].data);
    const imagesToSend = allIdenticalInBatch ? [compressed[0]] : compressed;
    const expandIfIdentical = (txt: string): string => {
      if (!allIdenticalInBatch) return txt;
      const body = txt.trim();
      if (!body) return '';
      return compressed.map((_, idx) => `===PHOTO ${idx + 1}===\n${body}`).join('\n');
    };

    const handleLivePartial = (partial: string) => {
      const expanded = expandIfIdentical(partial);
      batchRawTexts[batchIdx] = expanded;
      markBatchPhotoHasData(batchIdx, expanded, false);
      emitProgress();
    };

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (sharedDailyQuotaError) {
        throw new Error(sharedDailyQuotaError);
      }
      const attemptStartMs = performance.now();
      try {
        const rawRes = await callAiExtractBatch({
          images: imagesToSend,
          prefixLetter: params.prefixLetter,
          initialPrefix: params.initialPrefix,
          authContext: params.authContext,
          batchIndex: batchIdx,
          token,
          signal: params.signal,
          tag: `b${batchIdx}_a${attempt}`,
          onPartialText: handleLivePartial,
        });
        return expandIfIdentical(rawRes);
      } catch (err: unknown) {
        if (params.signal?.aborted) throw err;
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (isDailyQuotaExhausted(msg)) {
          sharedDailyQuotaError = msg;
          throw err;
        }
        if (isHardAuthError(msg)) {
          sawHardAuthFailure = true;
          throw err;
        }
        const elapsedMs = performance.now() - attemptStartMs;
        const isTimeoutErr = /\b504\b|timeout/i.test(msg);
        if (
          !isTransientError(msg) ||
          attempt === 2 ||
          (imagesToSend.length === 1 && isTimeoutErr && elapsedMs > 22_000)
        ) {
          throw err;
        }
        const isRateLimit = /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(msg);
        // If a multi-photo batch dropped or timed out on Attempt 0 (non-429), split into two smaller halves!
        if (!isRateLimit && attempt === 0 && imagesToSend.length >= 2) {
          const mid = Math.ceil(compressed.length / 2);
          const leftImgs = compressed.slice(0, mid);
          const rightImgs = compressed.slice(mid);
          const [leftText, rightText] = await Promise.all([
            callAiExtractBatch({
              images: leftImgs,
              prefixLetter: params.prefixLetter,
              initialPrefix: params.initialPrefix,
              authContext: params.authContext,
              batchIndex: batchIdx * 2,
              token,
              signal: params.signal,
              tag: `b${batchIdx}_L`,
            }),
            callAiExtractBatch({
              images: rightImgs,
              prefixLetter: params.prefixLetter,
              initialPrefix: params.initialPrefix,
              authContext: params.authContext,
              batchIndex: batchIdx * 2 + 1,
              token,
              signal: params.signal,
              tag: `b${batchIdx}_R`,
            }),
          ]);
          const renumberMarkers = (txt: string, offset: number, count: number): string => {
            if (count === 1) return `===PHOTO ${offset + 1}===\n${txt.trim()}`;
            return txt.replace(
              /^[ \t]*(?:\*\*|#+[ \t]*)?(?:={2,}[ \t]*PHOTO[ \t]*(\d+)[ \t]*={2,}|PHOTO[ \t]*(\d+)[ \t]*:?)[ \t]*(?:\*\*)?[ \t]*$/gim,
              (_m, n1, n2) => `===PHOTO ${parseInt(n1 || n2, 10) + offset}===`
            );
          };
          return [
            renumberMarkers(leftText, 0, leftImgs.length),
            renumberMarkers(rightText, mid, rightImgs.length),
          ]
            .filter(Boolean)
            .join('\n');
        }
        const delayMs = isRateLimit
          ? (attempt === 0 ? 1100 : 2200) + Math.round(Math.random() * 450)
          : 280 + Math.round(Math.random() * 200);
        await new Promise((r) => setTimeout(r, delayMs));
        if (params.signal?.aborted) throw err;
      }
    }
    throw lastErr;
  };

  let nextBatchCursor = 0;
  const worker = async () => {
    while (nextBatchCursor < totalBatches) {
      if (params.signal?.aborted) return;
      const myIdx = nextBatchCursor++;
      const batch = batches[myIdx];
      try {
        const rawText = await extractBatchWithRetry(myIdx, batch.files);
        batchRawTexts[myIdx] = rawText;
        markBatchPhotoHasData(myIdx, rawText, true);
        for (let k = 0; k < batch.files.length; k++) {
          photoFailed[batch.startPhotoIdx + k] = false;
        }
      } catch (err: unknown) {
        if (params.signal?.aborted) return;
        const msg = err instanceof Error ? err.message : 'AI photo scan failed';

        // Only fall back to Tesseract local OCR when AI service is unconfigured/unpaid (401/402/403),
        // NEVER on 429/timeout (which would freeze the phone running WASM OCR on 20+ handwritten slips!).
        let rescuedByLocal = false;
        if (isHardAuthError(msg)) {
          try {
            const localFallback = await scanPhotosWithLocalOcr({
              files: batch.files,
              prefixLetter: params.prefixLetter,
              initialPrefix: params.initialPrefix,
              signal: params.signal,
            });
            if (localFallback.rows.length > 0 && localFallback.tsv.trim()) {
              batchRawTexts[myIdx] = localFallback.tsv;
              for (let k = 0; k < batch.files.length; k++) {
                const pIdx = batch.startPhotoIdx + k;
                photoHasData[pIdx] = Boolean(localFallback.photoHasData[k]);
                photoTsvs[pIdx] = localFallback.photoTsvs[k] || '';
                photoFailed[pIdx] = false;
              }
              rescuedByLocal = true;
            }
          } catch {
            // Keep original AI error below
          }
        }

        if (!rescuedByLocal) {
          failedBatches++;
          for (let k = 0; k < batch.files.length; k++) {
            const pIdx = batch.startPhotoIdx + k;
            photoFailed[pIdx] = true;
            photoHasData[pIdx] = false;
            photoTsvs[pIdx] = '';
          }
          const rangeLabel =
            batch.files.length === 1
              ? `Photo #${batch.startPhotoIdx + 1}`
              : `Photos #${batch.startPhotoIdx + 1}-${batch.startPhotoIdx + batch.files.length}`;
          batchErrorByIdx.set(myIdx, `${rangeLabel}: ${msg}`);
        }
      } finally {
        batchDoneCounts[myIdx] = batch.files.length;
        completedBatches++;
        emitProgress();
      }
    }
  };

  const workerCount = Math.min(maxConcurrency, totalBatches);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // Phase 2: Automatic High-Res Single-Photo Rescue Pass
  // Guarantees NO photo is quietly dropped inside a 2-3 photo batch (missing ===PHOTO N=== marker,
  // 0 rows returned by batch pass, or transient batch failure).
  if (!params.signal?.aborted && !sharedDailyQuotaError && !sawHardAuthFailure) {
    const batchIdxByPhoto = new Array<number>(totalPhotos).fill(0);
    batches.forEach((b, bIdx) => {
      for (let k = 0; k < b.files.length; k++) {
        batchIdxByPhoto[b.startPhotoIdx + k] = bIdx;
      }
    });

    const rescueQueue: number[] = [];
    for (let pIdx = 0; pIdx < totalPhotos; pIdx++) {
      const bIdx = batchIdxByPhoto[pIdx];
      if (photoFailed[pIdx] || !photoHasData[pIdx] || unsplitBatches.has(bIdx)) {
        rescueQueue.push(pIdx);
      }
    }

    if (rescueQueue.length > 0) {
      const token = await tokenPromise;
      const dirtyBatches = new Set<number>();
      let rescueCursor = 0;

      const rescueWorker = async () => {
        while (rescueCursor < rescueQueue.length) {
          if (params.signal?.aborted || sharedDailyQuotaError) return;
          const pIdx = rescueQueue[rescueCursor++];
          const bIdx = batchIdxByPhoto[pIdx];
          const wasUnsplitBatch = unsplitBatches.has(bIdx);

          try {
            const hiResImg = await withImageDecodeSlot(() =>
              compressPhotoForAiVision(params.files[pIdx], {
                skipLetterboxProbe: false,
                maxDim: 1080,
                jpegQuality: 0.78,
              })
            );
            if (params.signal?.aborted) return;

            let singleRaw = '';
            let singleErr: unknown = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              if (sharedDailyQuotaError) throw new Error(sharedDailyQuotaError);
              try {
                singleRaw = await callAiExtractBatch({
                  images: [hiResImg],
                  prefixLetter: params.prefixLetter,
                  initialPrefix: params.initialPrefix,
                  authContext: params.authContext,
                  batchIndex: pIdx,
                  highAccuracy: true,
                  token,
                  signal: params.signal,
                  tag: `rescue_p${pIdx}_a${attempt}`,
                });
                singleErr = null;
                break;
              } catch (err: unknown) {
                if (params.signal?.aborted) throw err;
                singleErr = err;
                const msg = err instanceof Error ? err.message : String(err);
                if (isDailyQuotaExhausted(msg)) {
                  sharedDailyQuotaError = msg;
                  throw err;
                }
                if (isHardAuthError(msg) || !isTransientError(msg) || attempt === 2) {
                  throw err;
                }
                const delayMs = /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(msg)
                  ? (attempt === 0 ? 1200 : 2500) + Math.round(Math.random() * 400)
                  : 350;
                await new Promise((r) => setTimeout(r, delayMs));
              }
            }
            if (singleErr) throw singleErr;

            const parsed =
              singleRaw.trim().length > 0
                ? extractTicketsToTsv(singleRaw, {
                    prefixLetter: params.prefixLetter,
                    initialPrefix: params.initialPrefix,
                  })
                : { rows: [], tsv: '' };

            if (parsed.rows.length > 0) {
              photoTsvs[pIdx] = parsed.tsv;
              photoHasData[pIdx] = true;
              photoFailed[pIdx] = false;
              rescueErrorByPhoto.delete(pIdx);
              dirtyBatches.add(bIdx);
            } else {
              photoFailed[pIdx] = false;
              photoHasData[pIdx] = false;
              if (wasUnsplitBatch) {
                photoTsvs[pIdx] = '';
                dirtyBatches.add(bIdx);
              }
            }
          } catch (err: unknown) {
            if (params.signal?.aborted) return;
            const msg = err instanceof Error ? err.message : 'Single photo retry failed';
            photoFailed[pIdx] = true;
            photoHasData[pIdx] = false;
            photoTsvs[pIdx] = '';
            rescueErrorByPhoto.set(pIdx, `Photo #${pIdx + 1}: ${msg}`);
            dirtyBatches.add(bIdx);
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(3, rescueQueue.length) }, () => rescueWorker()));

      for (const bIdx of dirtyBatches) {
        const b = batches[bIdx];
        batchErrorByIdx.delete(bIdx);
        const sections: string[] = [];
        for (let k = 0; k < b.files.length; k++) {
          const pIdx = b.startPhotoIdx + k;
          const tsv = (photoTsvs[pIdx] || '').trim();
          if (tsv) {
            sections.push(b.files.length > 1 ? `===PHOTO ${k + 1}===\n${tsv}` : tsv);
          }
        }
        batchRawTexts[bIdx] = sections.join('\n');
      }

      failedBatches = batches.filter((b) => {
        for (let k = 0; k < b.files.length; k++) {
          if (photoFailed[b.startPhotoIdx + k]) return true;
        }
        return false;
      }).length;
      emitProgress();
    }
  }

  const errors: string[] = [
    ...Array.from(batchErrorByIdx.values()),
    ...Array.from(rescueErrorByPhoto.values()),
  ];

  const finalResult = rebuildOrderedOutput();
  return {
    rows: finalResult.rows,
    tsv: finalResult.tsv,
    failedBatches,
    errors,
    photoHasData,
    photoFailed,
    photoTsvs,
  };
}

/**
 * Scan 1 to 50 photos in exact sequence using Gemini Vision
 * with automatic silent local OCR fallback for typed screenshots if the API key is missing/unconfigured.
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
  photoHasData: boolean[];
  photoFailed: boolean[];
  photoTsvs: string[];
}> {
  const limitedFiles = params.files.slice(0, MAX_SCANNER_PHOTOS);
  if (limitedFiles.length === 0) {
    return {
      rows: [],
      tsv: '',
      failedBatches: 0,
      errors: [],
      photoHasData: [],
      photoFailed: [],
      photoTsvs: [],
    };
  }
  const initialPrefix = params.initialPrefix || `${params.prefixLetter}5`;

  // Primary: Fast Gemini Vision AI (handles handwritten slips & typed screenshots identically to Gemini Helium)
  const aiResult = await scanPhotosWithAiVision({
    files: limitedFiles,
    prefixLetter: params.prefixLetter,
    initialPrefix,
    authContext: params.authContext,
    signal: params.signal,
    onProgress: params.onProgress,
  });

  if (params.signal?.aborted) return aiResult;

  // If AI succeeded or extracted rows, return immediately
  if (aiResult.rows.length > 0 || aiResult.errors.length === 0) {
    return aiResult;
  }

  // If AI failed due to missing/unconfigured/depleted key, silently try local OCR for typed screenshots
  const firstErr = aiResult.errors[0] || '';
  if (/401|402|405|503|NOT_CONFIGURED|billing|credits|API key/i.test(firstErr)) {
    const localResult = await scanPhotosWithLocalOcr({
      files: limitedFiles,
      prefixLetter: params.prefixLetter,
      initialPrefix,
      signal: params.signal,
      onProgress: params.onProgress,
    });
    if (localResult.rows.length > 0) {
      return localResult;
    }
  }

  return aiResult;
}
