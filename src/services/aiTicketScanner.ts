import { createWorker, PSM, type Worker } from 'tesseract.js';
import { auth } from '../firebase';
import {
  extractTicketsToTsv,
  fixOcrDigitGlitches,
  getTicketRowQty,
  type ExtractedTicketRow,
  type TicketPrefixLetter,
} from '../utils/ticketTextExtractor';

function extractWrittenTotal(rawSection: string): number | null {
  if (!rawSection) return null;
  const re = /(?:^|\n)[ \t]*(?:\*\*)?(?:SLIP_TOTAL|TOTAL)[ \t]*(?:[:=\-][ \t]*|[ \t]+)(\d{2,4})(?:\*\*)?[ \t]*(?=$|\n)/gi;
  const found: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawSection)) !== null) {
    const val = parseInt(m[1], 10);
    if (Number.isFinite(val) && val >= 10 && val <= 2000 && val % 5 === 0) {
      found.push(val);
    }
  }
  // Only enforce single-slip totals; skip multi-sub-total collages to avoid false rescues.
  return found.length === 1 ? found[0] : null;
}

function computeRowsTotalQty(rows: ExtractedTicketRow[]): number {
  let sum = 0;
  for (const r of rows) {
    sum += getTicketRowQty(r);
  }
  return sum;
}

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
  phase?: 'scanning' | 'verifying';
  rescueDone?: number;
  rescueTotal?: number;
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

interface CompressedAiPhoto {
  mimeType: 'image/jpeg';
  data: string;
  thumb: Uint8Array;
}

function areThumbsVisuallySimilar(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  let totalDiff = 0;
  for (let i = 0; i < a.length; i++) {
    totalDiff += Math.abs(a[i] - b[i]);
  }
  return totalDiff / a.length < 8.5;
}

async function compressPhotoForAiVision(
  file: File,
  options?: {
    skipLetterboxProbe?: boolean;
    maxDim?: number;
    jpegQuality?: number;
  }
): Promise<CompressedAiPhoto> {
  const skipLetterboxProbe = Boolean(options?.skipLetterboxProbe);
  const jpegQuality = options?.jpegQuality ?? 0.86;
  const { source, width: origW, height: origH, cleanup } = await loadImageSource(file);
  try {
    const safeOrigW = Math.max(1, origW || 1);
    const safeOrigH = Math.max(1, origH || 1);

    // Only run the 96x96 black letterbox probe on single/small-batch tall screenshots (aspect >= 1.75)
    // to avoid GPU readback stalls when rapidly compressing 10-50 photos on mobile.
    let srcCropY = 0;
    let srcCropH = safeOrigH;
    if (!skipLetterboxProbe && safeOrigH / safeOrigW >= 1.75) {
      const probeCanvas = document.createElement('canvas');
      try {
        const probeSize = 96;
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
      } finally {
        probeCanvas.width = 0;
        probeCanvas.height = 0;
      }
    }

    // Tiny 8x8 grayscale luminance fingerprint (used ONLY to avoid pairing visually similar slips in the same 2-photo batch)
    const thumb = new Uint8Array(64);
    const thumbCanvas = document.createElement('canvas');
    try {
      thumbCanvas.width = 8;
      thumbCanvas.height = 8;
      const tCtx = thumbCanvas.getContext('2d', { willReadFrequently: true });
      if (tCtx) {
        tCtx.fillStyle = '#ffffff';
        tCtx.fillRect(0, 0, 8, 8);
        tCtx.drawImage(source, 0, srcCropY, safeOrigW, srcCropH, 0, 0, 8, 8);
        const tData = tCtx.getImageData(0, 0, 8, 8).data;
        for (let i = 0; i < 64; i++) {
          const p = i * 4;
          thumb[i] = Math.round(0.299 * tData[p] + 0.587 * tData[p + 1] + 0.114 * tData[p + 2]);
        }
      }
    } catch {
      // Leave zeros if unreadable
    } finally {
      thumbCanvas.width = 0;
      thumbCanvas.height = 0;
    }

    const renderJpegBase64 = (maxDimCap: number, quality: number): string => {
      const EDGE_PAD = 20;
      const minSideTarget = options?.maxDim ? 0 : 760;
      const maxLongCap = options?.maxDim ? maxDimCap : Math.max(maxDimCap, 1600);
      const longSrc = Math.max(safeOrigW, srcCropH);
      const shortSrc = Math.min(safeOrigW, srcCropH);
      const targetScale = Math.max(maxDimCap / longSrc, minSideTarget / shortSrc);
      const outScale = Math.min(1, maxLongCap / longSrc, targetScale);
      const outW = Math.max(1, Math.round(safeOrigW * outScale));
      const outH = Math.max(1, Math.round(srcCropH * outScale));

      const outCanvas = document.createElement('canvas');
      try {
        outCanvas.width = outW + EDGE_PAD * 2;
        outCanvas.height = outH + EDGE_PAD * 2;
        const outCtx = outCanvas.getContext('2d');
        if (!outCtx) throw new Error('Browser canvas unavailable.');

        outCtx.fillStyle = '#ffffff';
        outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
        outCtx.imageSmoothingEnabled = true;
        outCtx.imageSmoothingQuality = 'high';
        outCtx.drawImage(source, 0, srcCropY, safeOrigW, srcCropH, EDGE_PAD, EDGE_PAD, outW, outH);

        const dataUrl = outCanvas.toDataURL('image/jpeg', quality);
        const commaIdx = dataUrl.indexOf(',');
        return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
      } finally {
        outCanvas.width = 0;
        outCanvas.height = 0;
      }
    };

    const baseMaxDim = options?.maxDim ?? 1360;
    let base64 = renderJpegBase64(baseMaxDim, jpegQuality);
    // Guard against occasional mobile canvas memory hiccup returning empty data:,
    if (base64.length < 32) {
      base64 = renderJpegBase64(Math.min(1080, baseMaxDim), 0.78);
    }
    return {
      mimeType: 'image/jpeg',
      data: base64,
      thumb,
    };
  } finally {
    cleanup();
  }
}

// Global semaphore so parallel batch workers decode up to 3 images on mobile (6 desktop) without exhausting iOS Safari RAM
const MAX_CONCURRENT_IMAGE_DECODES =
  typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    ? 3
    : 6;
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
): Promise<CompressedAiPhoto[]> {
  const out = new Array<CompressedAiPhoto>(files.length);
  await Promise.all(
    files.map((file, idx) =>
      withImageDecodeSlot(async () => {
        if (signal?.aborted) return;
        try {
          out[idx] = await compressPhotoForAiVision(file, {
            skipLetterboxProbe,
            maxDim: options?.maxDim,
            jpegQuality: options?.jpegQuality,
          });
        } catch {
          try {
            out[idx] = await compressPhotoForAiVision(file, {
              skipLetterboxProbe: true,
              maxDim: 720,
              jpegQuality: 0.65,
            });
          } catch {
            out[idx] = { mimeType: 'image/jpeg', data: '', thumb: new Uint8Array(64) };
          }
        }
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
  verifyHint?: string;
  token?: string;
  signal?: AbortSignal;
  tag?: string;
  firstByteTimeoutMs?: number;
  idleChunkTimeoutMs?: number;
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
  const firstByteTimeoutMs = params.firstByteTimeoutMs ?? 22_000;
  const idleChunkTimeoutMs = params.idleChunkTimeoutMs ?? 10_000;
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
        ...(params.verifyHint ? { verifyHint: params.verifyHint.slice(0, 400) } : {}),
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
  const photoTsvs: string[] = new Array(totalPhotos).fill('');
  const photoHasData: boolean[] = new Array(totalPhotos).fill(false);
  const photoFailed: boolean[] = new Array(totalPhotos).fill(false);
  const photoWrittenTotals: Array<number | null> = new Array(totalPhotos).fill(null);
  const photoExtractedQtys: number[] = new Array(totalPhotos).fill(0);

  // Fetch Firebase ID token in parallel with fast upfront compression of all queued photos
  const tokenPromise = auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve('');
  const skipLetterboxProbe = totalPhotos > 4;
  const allCompressed = await compressBatchSequentially(
    params.files,
    skipLetterboxProbe,
    params.signal,
    totalPhotos > 20
      ? { maxDim: 1200, jpegQuality: 0.82 }
      : totalPhotos <= 3
        ? { maxDim: 1500, jpegQuality: 0.88 }
        : { maxDim: 1360, jpegQuality: 0.86 }
  );
  if (params.signal?.aborted) {
    return {
      rows: [],
      tsv: '',
      failedBatches: 0,
      errors: [],
      photoHasData,
      photoFailed,
      photoTsvs,
    };
  }

  // Group exact-identical compressed images across ALL 1..50 photos so:
  // 1) Identical copies (even scattered inside 20-30 photos) are scanned ONCE and fanned out
  //    to EVERY matching photo slot in exact original order (never skipped/merged by Gemini!).
  // 2) Visually similar (re-encoded) duplicates are NEVER paired together in the same 2-photo batch.
  interface UniqueScanItem {
    uniqueIdx: number;
    compressed: CompressedAiPhoto;
    repFile: File;
    repPhotoIdx: number;
    photoIndices: number[];
  }

  const uniqueItems: UniqueScanItem[] = [];
  const uniqueByData = new Map<string, UniqueScanItem>();
  for (let pIdx = 0; pIdx < totalPhotos; pIdx++) {
    const comp = allCompressed[pIdx];
    const key = comp?.data && comp.data.length >= 32 ? comp.data : `__empty_${pIdx}`;
    const existing = uniqueByData.get(key);
    if (existing) {
      existing.photoIndices.push(pIdx);
    } else {
      const item: UniqueScanItem = {
        uniqueIdx: uniqueItems.length,
        compressed: comp,
        repFile: params.files[pIdx],
        repPhotoIdx: pIdx,
        photoIndices: [pIdx],
      };
      uniqueItems.push(item);
      uniqueByData.set(key, item);
    }
  }

  // Gemini-App-grade accuracy batching over UNIQUE HD images:
  // - 1-12 unique photos: 1 photo/call with High Thinking (zero cross-photo confusion!)
  // - 13-50 unique photos: max 2 visually distinct HD photos/batch with Medium Thinking
  //   + automatic 1-by-1 1600px High-Thinking rescue if any marker/photo is missing
  const maxBatchSize = uniqueItems.length <= 12 ? 1 : 2;
  const batches: Array<{ batchIndex: number; items: UniqueScanItem[] }> = [];
  if (maxBatchSize === 1) {
    for (let i = 0; i < uniqueItems.length; i++) {
      batches.push({ batchIndex: i, items: [uniqueItems[i]] });
    }
  } else {
    const remaining = [...uniqueItems];
    while (remaining.length > 0) {
      const first = remaining.shift()!;
      const firstHasData = Boolean(first.compressed?.data && first.compressed.data.length >= 32);
      if (!firstHasData || remaining.length === 0) {
        batches.push({ batchIndex: batches.length, items: [first] });
        continue;
      }
      const group: UniqueScanItem[] = [first];
      while (group.length < maxBatchSize && remaining.length > 0) {
        // Pick the first remaining valid photo that is NOT visually similar to ANY photo already in `group`
        // so even re-encoded copies of the same slip are NEVER sent together in the same batch!
        const partnerIdx = remaining.findIndex(
          (cand) =>
            Boolean(cand.compressed?.data && cand.compressed.data.length >= 32) &&
            group.every((g) => !areThumbsVisuallySimilar(g.compressed.thumb, cand.compressed.thumb))
        );
        if (partnerIdx >= 0) {
          const [partner] = remaining.splice(partnerIdx, 1);
          group.push(partner);
        } else {
          break;
        }
      }
      batches.push({ batchIndex: batches.length, items: group });
    }
  }

  const totalBatches = batches.length;
  const maxConcurrency = uniqueItems.length <= 12 ? Math.min(5, uniqueItems.length) : Math.min(4, totalBatches);
  const batchDoneCounts: number[] = new Array(totalBatches).fill(0);
  const unsplitBatches = new Set<number>();
  const batchErrorByIdx = new Map<number, string>();
  const rescueErrorByUnique = new Map<number, string>();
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

  const applyItemResult = (
    item: UniqueScanItem,
    tsv: string,
    hasRows: boolean,
    failed: boolean,
    writtenTotal: number | null = null,
    extractedQty = 0
  ) => {
    for (const pIdx of item.photoIndices) {
      photoTsvs[pIdx] = tsv;
      photoHasData[pIdx] = hasRows;
      photoFailed[pIdx] = failed;
      photoWrittenTotals[pIdx] = writtenTotal;
      photoExtractedQtys[pIdx] = extractedQty;
    }
  };

  const markBatchPhotoHasData = (batchIdx: number, rawText: string, isFinal = false) => {
    const b = batches[batchIdx];
    if (!b) return;
    const sections = splitBatchRawByPhoto(rawText, b.items.length, isFinal);
    if (sections) {
      unsplitBatches.delete(batchIdx);
      let liveReadyPhotos = 0;
      for (let k = 0; k < b.items.length; k++) {
        const item = b.items[k];
        const sec = sections[k] || '';
        const parsed =
          sec.trim().length > 0
            ? extractTicketsToTsv(sec, {
                prefixLetter: params.prefixLetter,
                initialPrefix: params.initialPrefix,
              })
            : { rows: [], tsv: '' };
        const hasRows = parsed.rows.length > 0;
        const writtenTotal = isFinal ? extractWrittenTotal(sec) : null;
        const extractedQty = hasRows ? computeRowsTotalQty(parsed.rows) : 0;
        applyItemResult(item, parsed.tsv, hasRows, false, writtenTotal, extractedQty);
        if (hasRows) {
          liveReadyPhotos += item.photoIndices.length;
        }
      }
      if (!isFinal) {
        batchDoneCounts[batchIdx] = Math.max(batchDoneCounts[batchIdx], liveReadyPhotos);
      }
      return;
    }

    // Multi-photo response lacked complete ===PHOTO N=== markers: queue this batch for per-photo verification
    if (b.items.length > 1 && isFinal) {
      unsplitBatches.add(batchIdx);
    }
    const parsed =
      rawText.trim().length > 0
        ? extractTicketsToTsv(rawText, {
            prefixLetter: params.prefixLetter,
            initialPrefix: params.initialPrefix,
          })
        : { rows: [], tsv: '' };
    const hasRows = parsed.rows.length > 0;
    const writtenTotal = isFinal && b.items.length === 1 ? extractWrittenTotal(rawText) : null;
    const extractedQty = hasRows ? computeRowsTotalQty(parsed.rows) : 0;
    for (let k = 0; k < b.items.length; k++) {
      const item = b.items[k];
      applyItemResult(
        item,
        k === 0 ? parsed.tsv : '',
        hasRows && k === 0,
        false,
        k === 0 ? writtenTotal : null,
        k === 0 ? extractedQty : 0
      );
    }
  };

  const rebuildOrderedOutput = () => {
    const combinedTsv = photoTsvs
      .map((t) => (t || '').trim())
      .filter(Boolean)
      .join('\n');
    return extractTicketsToTsv(combinedTsv, {
      prefixLetter: params.prefixLetter,
      initialPrefix: params.initialPrefix,
    });
  };

  let activePhase: 'scanning' | 'verifying' = 'scanning';
  let rescueTotal = 0;
  let rescueDone = 0;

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
      phase: activePhase,
      rescueDone,
      rescueTotal,
    });
  };

  const isDailyQuotaExhausted = (msg: string) =>
    /daily limit pura|requests per day|per day on free tier|retry in\s+\d+\s*h/i.test(msg);

  const isTransientError = (msg: string) =>
    !isDailyQuotaExhausted(msg) &&
    /\b(504|502|503|500|429|408)\b|timeout|network|failed to fetch|load failed|RESOURCE_EXHAUSTED|quota/i.test(msg);

  const isHardAuthError = (msg: string) =>
    /\b(401|402|403|405)\b|billing|credits|API key|UNAUTHENTICATED|ADMIN_ONLY/i.test(msg);

  const sanitizeScannerError = (msg: string): string =>
    msg
      .replace(/\s*or upgrade your tier at\s+https?:\/\/[^\s)]+\.?/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

  const computeRateLimitDelayMs = (msg: string, attempt: number, maxCapMs = 6_000): number => {
    const secMatch = msg.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
    if (secMatch) {
      const hintedMs = Math.ceil(parseFloat(secMatch[1]) * 1000);
      return Math.min(maxCapMs, Math.max(1_800, hintedMs + 250));
    }
    const base = attempt === 0 ? 2_200 : attempt === 1 ? 4_200 : 5_500;
    return Math.min(maxCapMs, base + Math.round(Math.random() * 500));
  };

  let sharedDailyQuotaError = '';
  let sawHardAuthFailure = false;

  const extractBatchWithRetry = async (
    batchIdx: number,
    batchItems: UniqueScanItem[]
  ): Promise<string> => {
    if (sharedDailyQuotaError) {
      throw new Error(sharedDailyQuotaError);
    }
    const token = await tokenPromise;
    if (params.signal?.aborted) return '';

    const imagesToSend = batchItems.map((it) => ({
      mimeType: it.compressed.mimeType,
      data: it.compressed.data,
    }));

    const handleLivePartial = (partial: string) => {
      markBatchPhotoHasData(batchIdx, partial, false);
      emitProgress();
    };

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (sharedDailyQuotaError) {
        throw new Error(sharedDailyQuotaError);
      }
      const attemptStartMs = performance.now();
      try {
        return await callAiExtractBatch({
          images: imagesToSend,
          prefixLetter: params.prefixLetter,
          initialPrefix: params.initialPrefix,
          authContext: params.authContext,
          batchIndex: batchIdx + attempt,
          token,
          signal: params.signal,
          tag: `b${batchIdx}_a${attempt}`,
          onPartialText: handleLivePartial,
        });
      } catch (err: unknown) {
        if (params.signal?.aborted) throw err;
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (isDailyQuotaExhausted(msg)) {
          sharedDailyQuotaError = sanitizeScannerError(msg);
          throw err;
        }
        if (isHardAuthError(msg)) {
          sawHardAuthFailure = true;
          throw err;
        }
        const elapsedMs = performance.now() - attemptStartMs;
        const isTimeoutErr = /\b504\b|timeout/i.test(msg);
        const isRateLimit = /\b429\b|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg);
        const maxAttempts = isRateLimit ? 3 : 2;
        if (
          !isTransientError(msg) ||
          attempt >= maxAttempts - 1 ||
          (imagesToSend.length === 1 && isTimeoutErr && elapsedMs > 24_000)
        ) {
          throw err;
        }
        // If a multi-photo batch dropped or timed out on Attempt 0 (non-429), split into two smaller halves!
        if (!isRateLimit && attempt === 0 && imagesToSend.length >= 2) {
          const mid = Math.ceil(imagesToSend.length / 2);
          const leftImgs = imagesToSend.slice(0, mid);
          const rightImgs = imagesToSend.slice(mid);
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
          ? computeRateLimitDelayMs(msg, attempt)
          : 320 + Math.round(Math.random() * 200);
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
      const batchTotalPhotoCount = batch.items.reduce((acc, it) => acc + it.photoIndices.length, 0);
      try {
        const rawText = await extractBatchWithRetry(myIdx, batch.items);
        markBatchPhotoHasData(myIdx, rawText, true);
      } catch (err: unknown) {
        if (params.signal?.aborted) return;
        const msg = err instanceof Error ? err.message : 'AI photo scan failed';

        // Only fall back to Tesseract local OCR when AI service is unconfigured/unpaid (401/402/403),
        // NEVER on 429/timeout (which would freeze the phone running WASM OCR on 20+ handwritten slips!).
        let rescuedByLocal = false;
        if (isHardAuthError(msg)) {
          try {
            const localFallback = await scanPhotosWithLocalOcr({
              files: batch.items.map((it) => it.repFile),
              prefixLetter: params.prefixLetter,
              initialPrefix: params.initialPrefix,
              signal: params.signal,
            });
            if (localFallback.rows.length > 0 && localFallback.tsv.trim()) {
              for (let k = 0; k < batch.items.length; k++) {
                applyItemResult(
                  batch.items[k],
                  localFallback.photoTsvs[k] || '',
                  Boolean(localFallback.photoHasData[k]),
                  false
                );
              }
              rescuedByLocal = true;
            }
          } catch {
            // Keep original AI error below
          }
        }

        if (!rescuedByLocal) {
          failedBatches++;
          for (const item of batch.items) {
            applyItemResult(item, '', false, true);
          }
          const labels = batch.items.map((it) => `#${it.repPhotoIdx + 1}`).join(', ');
          batchErrorByIdx.set(myIdx, `Photo ${labels}: ${msg}`);
        }
      } finally {
        batchDoneCounts[myIdx] = batchTotalPhotoCount;
        completedBatches++;
        emitProgress();
      }
    }
  };

  const workerCount = Math.min(maxConcurrency, totalBatches);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // Phase 2: Automatic High-Res Single-Photo Rescue Pass
  // Guarantees NO photo (or any of its duplicate copies!) is quietly dropped inside a 2-photo batch.
  if (!params.signal?.aborted && !sharedDailyQuotaError && !sawHardAuthFailure) {
    const batchIdxByUnique = new Array<number>(uniqueItems.length).fill(0);
    batches.forEach((b, bIdx) => {
      for (const item of b.items) {
        batchIdxByUnique[item.uniqueIdx] = bIdx;
      }
    });

    const rescueQueue: UniqueScanItem[] = [];
    for (const item of uniqueItems) {
      const bIdx = batchIdxByUnique[item.uniqueIdx];
      const repIdx = item.repPhotoIdx;
      const wTotal = photoWrittenTotals[repIdx];
      const exQty = photoExtractedQtys[repIdx];
      const hasTotalMismatch =
        !photoFailed[repIdx] &&
        photoHasData[repIdx] &&
        wTotal !== null &&
        exQty !== wTotal &&
        Math.abs(exQty - wTotal) <= 500;
      if (photoFailed[repIdx] || !photoHasData[repIdx] || unsplitBatches.has(bIdx) || hasTotalMismatch) {
        rescueQueue.push(item);
      }
    }

    if (rescueQueue.length > 0) {
      activePhase = 'verifying';
      rescueTotal = rescueQueue.length;
      rescueDone = 0;
      emitProgress();

      const token = await tokenPromise;
      const dirtyBatches = new Set<number>();
      let rescueCursor = 0;

      const rescueWorker = async () => {
        while (rescueCursor < rescueQueue.length) {
          if (params.signal?.aborted || sharedDailyQuotaError) return;
          const item = rescueQueue[rescueCursor++];
          const bIdx = batchIdxByUnique[item.uniqueIdx];
          const wasUnsplitBatch = unsplitBatches.has(bIdx);
          const wasFailed = Boolean(photoFailed[item.repPhotoIdx]);
          const prevTsv = photoTsvs[item.repPhotoIdx];
          const prevHasData = Boolean(photoHasData[item.repPhotoIdx]);
          const prevWrittenTotal = photoWrittenTotals[item.repPhotoIdx];
          const prevExtractedQty = photoExtractedQtys[item.repPhotoIdx];
          const isTotalMismatch =
            !wasFailed &&
            prevHasData &&
            !wasUnsplitBatch &&
            prevWrittenTotal !== null &&
            prevExtractedQty !== prevWrittenTotal;
          const verifyHint = isTotalMismatch
            ? `Previous read summed to qty ${prevExtractedQty}, but the slip shows total ${prevWrittenTotal} (diff: ${prevWrittenTotal! - prevExtractedQty >= 0 ? '+' : ''}${prevWrittenTotal! - prevExtractedQty}). Rotate sideways slips mentally upright, check any top-left vertical margin prefix (e.g. "5|" or "5/" spanning rows below!), re-read EVERY line from very top edge to bottom (including repeating-digit tickets like 11111/00000 and the row directly above any horizontal divider!), keep ALL 3 digits of 3-digit range suffixes (e.g. 31100-120-105 -> 120, NEVER drop or shorten 120 to 20!), and remember trailing "-10"/"-20"/"=20" on a range row (e.g. 61917-18-10, 77887-88-10) is TOTAL QTY (tickets × prefix), NEVER the prefix! Still SKIP genuinely crossed-out 5-digit rows.`
            : undefined;

          try {
            // Reuse existing HD compressed image when available to avoid slow mobile re-decode
            const hasExistingCompressed = Boolean(
              item.compressed?.data && item.compressed.data.length >= 32
            );
            const imgToSend =
              hasExistingCompressed && !wasFailed && !wasUnsplitBatch && !isTotalMismatch
                ? { mimeType: item.compressed.mimeType, data: item.compressed.data }
                : await withImageDecodeSlot(() =>
                    compressPhotoForAiVision(item.repFile, {
                      skipLetterboxProbe: false,
                      maxDim: isTotalMismatch ? 1600 : 1360,
                      jpegQuality: isTotalMismatch ? 0.9 : 0.86,
                    })
                  ).then((r) => ({ mimeType: r.mimeType, data: r.data }));
            if (params.signal?.aborted) return;

            let singleRaw = '';
            let singleErr: unknown = null;
            for (let attempt = 0; attempt < 2; attempt++) {
              if (sharedDailyQuotaError) throw new Error(sharedDailyQuotaError);
              try {
                singleRaw = await callAiExtractBatch({
                  images: [imgToSend],
                  prefixLetter: params.prefixLetter,
                  initialPrefix: params.initialPrefix,
                  authContext: params.authContext,
                  batchIndex: item.repPhotoIdx + attempt,
                  highAccuracy: wasFailed || wasUnsplitBatch || isTotalMismatch,
                  verifyHint,
                  firstByteTimeoutMs: isTotalMismatch ? 22_000 : 18_000,
                  idleChunkTimeoutMs: 9_000,
                  token,
                  signal: params.signal,
                  tag: `rescue_u${item.uniqueIdx}_a${attempt}`,
                });
                singleErr = null;
                break;
              } catch (err: unknown) {
                if (params.signal?.aborted) throw err;
                singleErr = err;
                const msg = err instanceof Error ? err.message : String(err);
                if (isDailyQuotaExhausted(msg)) {
                  sharedDailyQuotaError = sanitizeScannerError(msg);
                  throw err;
                }
                const isRateLimit = /\b429\b|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg);
                const maxAttempts = isRateLimit ? 2 : 1;
                if (isHardAuthError(msg) || !isTransientError(msg) || attempt >= maxAttempts - 1) {
                  throw err;
                }
                await new Promise((r) => setTimeout(r, computeRateLimitDelayMs(msg, attempt, 4_000)));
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
            const newWrittenTotal = extractWrittenTotal(singleRaw);
            const newQty = parsed.rows.length > 0 ? computeRowsTotalQty(parsed.rows) : 0;

            if (isTotalMismatch && prevWrittenTotal !== null) {
              // Keep the re-scanned rows ONLY if non-empty and strictly closer to (or matching) the written total
              const oldDiff = Math.abs(prevExtractedQty - prevWrittenTotal);
              const newDiff = Math.abs(newQty - prevWrittenTotal);
              if (parsed.rows.length > 0 && newDiff < oldDiff) {
                applyItemResult(item, parsed.tsv, true, false, newWrittenTotal ?? prevWrittenTotal, newQty);
                rescueErrorByUnique.delete(item.uniqueIdx);
                dirtyBatches.add(bIdx);
              }
            } else if (parsed.rows.length > 0) {
              applyItemResult(item, parsed.tsv, true, false, newWrittenTotal, newQty);
              rescueErrorByUnique.delete(item.uniqueIdx);
              dirtyBatches.add(bIdx);
            } else {
              applyItemResult(
                item,
                wasUnsplitBatch ? '' : prevTsv,
                false,
                false,
                newWrittenTotal,
                0
              );
              if (wasUnsplitBatch) {
                dirtyBatches.add(bIdx);
              }
            }
          } catch (err: unknown) {
            if (params.signal?.aborted) return;
            if (isTotalMismatch) {
              // Keep the valid Pass 1 read if the optional mismatch audit request hit a transient error
              continue;
            }
            const rawMsg = err instanceof Error ? err.message : 'Single photo retry failed';
            const cleanMsg = sanitizeScannerError(rawMsg);
            applyItemResult(item, '', false, true, null, 0);
            rescueErrorByUnique.set(item.uniqueIdx, `Photo #${item.repPhotoIdx + 1}: ${cleanMsg}`);
            dirtyBatches.add(bIdx);
          } finally {
            rescueDone++;
            emitProgress();
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(4, rescueQueue.length) }, () => rescueWorker()));

      for (const bIdx of dirtyBatches) {
        batchErrorByIdx.delete(bIdx);
      }

      failedBatches = batches.filter((b) =>
        b.items.some((it) => photoFailed[it.repPhotoIdx])
      ).length;
      emitProgress();
    }
  }

  // Only report errors for items that actually remain failed after Phase 2 rescue
  const activeBatchErrors = Array.from(batchErrorByIdx.entries())
    .filter(([bIdx]) => batches[bIdx]?.items.some((it) => photoFailed[it.repPhotoIdx]))
    .map(([, err]) => sanitizeScannerError(err));
  const activeRescueErrors = Array.from(rescueErrorByUnique.entries())
    .filter(([uIdx]) => {
      const it = uniqueItems[uIdx];
      return it ? photoFailed[it.repPhotoIdx] : false;
    })
    .map(([, err]) => err);
  const errors: string[] = [...activeRescueErrors, ...activeBatchErrors];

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
