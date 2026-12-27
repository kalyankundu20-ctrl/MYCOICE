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

async function compressPhotoForAiVision(file: File): Promise<{ mimeType: 'image/jpeg'; data: string }> {
  const { source, width: origW, height: origH, cleanup } = await loadImageSource(file);
  try {
    // Draw at high working resolution FIRST so thin horizontal slips inside tall black phone
    // screenshots (e.g. 1170x2532 with a strip in the middle) get trimmed before downscaling.
    const WORK_MAX_DIM = 2400;
    const workScale = Math.min(1, WORK_MAX_DIM / Math.max(origW || 1, origH || 1));
    const workW = Math.max(1, Math.round(origW * workScale));
    const workH = Math.max(1, Math.round(origH * workScale));

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = workW;
    tempCanvas.height = workH;
    const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
    if (!tempCtx) throw new Error('Browser canvas unavailable.');

    tempCtx.fillStyle = '#ffffff';
    tempCtx.fillRect(0, 0, workW, workH);
    tempCtx.imageSmoothingEnabled = true;
    tempCtx.imageSmoothingQuality = 'high';
    tempCtx.drawImage(source, 0, 0, workW, workH);

    // Fast strip sampling to trim solid black top/bottom letterbox bars on phone screenshots
    let cropTop = 0;
    let cropBottom = workH - 1;
    try {
      const isRowNearBlack = (y: number): boolean => {
        const row = tempCtx.getImageData(0, y, workW, 1).data;
        let brightPixels = 0;
        const step = Math.max(1, Math.floor(workW / 40));
        let sampled = 0;
        for (let x = 0; x < workW; x += step) {
          const idx = x * 4;
          const lum = 0.299 * row[idx] + 0.587 * row[idx + 1] + 0.114 * row[idx + 2];
          if (lum > 35) brightPixels++;
          sampled++;
        }
        return brightPixels / Math.max(1, sampled) < 0.08;
      };
      const topLimit = Math.floor(workH * 0.47);
      while (cropTop < topLimit && isRowNearBlack(cropTop)) cropTop += 8;
      const bottomLimit = Math.floor(workH * 0.53);
      while (cropBottom > bottomLimit && isRowNearBlack(cropBottom)) cropBottom -= 8;
      // Add small breathing margin and guard against over-cropping genuinely dark images
      cropTop = Math.max(0, cropTop - 8);
      cropBottom = Math.min(workH - 1, cropBottom + 8);
      if (cropBottom - cropTop < 48) {
        cropTop = 0;
        cropBottom = workH - 1;
      }
    } catch {
      cropTop = 0;
      cropBottom = workH - 1;
    }

    const cropH = Math.max(20, cropBottom - cropTop + 1);
    const MAX_OUT_DIM = 1280;
    const outScale = Math.min(1, MAX_OUT_DIM / Math.max(workW, cropH));
    const outW = Math.max(1, Math.round(workW * outScale));
    const outH = Math.max(1, Math.round(cropH * outScale));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const outCtx = outCanvas.getContext('2d');
    if (outCtx) {
      outCtx.fillStyle = '#ffffff';
      outCtx.fillRect(0, 0, outW, outH);
      outCtx.imageSmoothingEnabled = true;
      outCtx.imageSmoothingQuality = 'high';
      outCtx.drawImage(tempCanvas, 0, cropTop, workW, cropH, 0, 0, outW, outH);
    }

    const dataUrl = outCanvas.toDataURL('image/jpeg', 0.85);
    const commaIdx = dataUrl.indexOf(',');
    return {
      mimeType: 'image/jpeg',
      data: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
    };
  } finally {
    cleanup();
  }
}

async function callAiExtractBatch(params: {
  images: Array<{ mimeType: string; data: string }>;
  prefixLetter: TicketPrefixLetter;
  initialPrefix: string;
  authContext: AiScannerAuthContext;
  token?: string;
  signal?: AbortSignal;
  onPartialText?: (accumulatedText: string) => void;
}): Promise<string> {
  let token = params.token || '';
  if (!token) {
    const user = auth.currentUser;
    if (!user) throw new Error('Please sign in first.');
    token = await user.getIdToken();
  }

  const res = await fetch('/api/ai/extract-tickets', {
    method: 'POST',
    credentials: 'same-origin',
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
      images: params.images,
    }),
    signal: params.signal,
  });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();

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
    let lastEmitLen = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        const chunk = decoder.decode(value, { stream: true });
        if (chunk) {
          accumulated += chunk;
          if (
            params.onPartialText &&
            (chunk.includes('\n') || accumulated.length - lastEmitLen >= 10)
          ) {
            lastEmitLen = accumulated.length;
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

        // Second-pass fallback with SINGLE_BLOCK if AUTO missed rows
        if (check1.rows.length === 0) {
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
          }
        }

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

async function scanPhotosWithAiVision(params: {
  files: File[];
  prefixLetter: TicketPrefixLetter;
  initialPrefix: string;
  authContext: AiScannerAuthContext;
  signal?: AbortSignal;
  onProgress?: (progress: PhotoBatchProgress) => void;
}) {
  const totalPhotos = params.files.length;
  const batchSize = totalPhotos <= 4 ? 1 : totalPhotos <= 15 ? 2 : 3;
  const maxConcurrency = 3;

  const batches: Array<{ batchIndex: number; files: File[] }> = [];
  for (let i = 0; i < totalPhotos; i += batchSize) {
    batches.push({ batchIndex: batches.length, files: params.files.slice(i, i + batchSize) });
  }

  const totalBatches = batches.length;
  const batchRawTexts: Array<string | null> = new Array(totalBatches).fill(null);
  const batchDoneCounts: number[] = new Array(totalBatches).fill(0);
  const errors: string[] = [];
  let failedBatches = 0;
  let completedBatches = 0;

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
    const completedPhotos = batchDoneCounts.reduce((acc, n) => acc + n, 0);
    const merged = rebuildOrderedOutput();
    params.onProgress({
      completedPhotos,
      totalPhotos,
      completedBatches,
      totalBatches,
      rowsSoFar: merged.rows,
      tsvSoFar: merged.tsv,
      failedBatches,
    });
  };

  const isTransientError = (msg: string) =>
    /\b(504|502|503|500|429|408)\b|timeout|network|failed to fetch|load failed/i.test(msg);

  const isHardAuthError = (msg: string) =>
    /\b(401|402|403|405)\b|billing|credits|API key|UNAUTHENTICATED|ADMIN_ONLY/i.test(msg);

  // Fetch Firebase ID token once up front (in parallel with image compression)
  const tokenPromise = auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve('');

  const extractBatchWithRetry = async (batchIdx: number, batchFiles: File[]): Promise<string> => {
    const [compressed, token] = await Promise.all([
      Promise.all(batchFiles.map((f) => compressPhotoForAiVision(f))),
      tokenPromise,
    ]);
    if (params.signal?.aborted) return '';

    const handleLivePartial = (partial: string) => {
      batchRawTexts[batchIdx] = partial;
      emitProgress();
    };

    try {
      return await callAiExtractBatch({
        images: compressed,
        prefixLetter: params.prefixLetter,
        initialPrefix: params.initialPrefix,
        authContext: params.authContext,
        token,
        signal: params.signal,
        onPartialText: handleLivePartial,
      });
    } catch (firstErr: unknown) {
      if (params.signal?.aborted) throw firstErr;
      const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      if (isHardAuthError(firstMsg) || !isTransientError(firstMsg)) {
        throw firstErr;
      }

      // Automatic retry on transient 504/502/500/429/network hiccup
      await new Promise((r) => setTimeout(r, 600));
      if (params.signal?.aborted) throw firstErr;

      if (compressed.length === 1) {
        return await callAiExtractBatch({
          images: compressed,
          prefixLetter: params.prefixLetter,
          initialPrefix: params.initialPrefix,
          authContext: params.authContext,
          token,
          signal: params.signal,
          onPartialText: handleLivePartial,
        });
      }

      // Split multi-photo batch into 1-photo retries so each finishes super fast
      const parts: string[] = [];
      for (const singleImg of compressed) {
        if (params.signal?.aborted) break;
        const singleText = await callAiExtractBatch({
          images: [singleImg],
          prefixLetter: params.prefixLetter,
          initialPrefix: params.initialPrefix,
          authContext: params.authContext,
          token,
          signal: params.signal,
          onPartialText: (p) => {
            batchRawTexts[batchIdx] = [...parts, p].join('\n');
            emitProgress();
          },
        });
        if (singleText.trim()) parts.push(singleText.trim());
      }
      return parts.join('\n');
    }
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
      } catch (err: unknown) {
        if (params.signal?.aborted) return;
        const msg = err instanceof Error ? err.message : 'AI batch failed';

        // Per-batch local OCR safety net if AI timed out / failed on typed screenshots
        let rescuedByLocal = false;
        if (isTransientError(msg) || isHardAuthError(msg)) {
          try {
            const localFallback = await scanPhotosWithLocalOcr({
              files: batch.files,
              prefixLetter: params.prefixLetter,
              initialPrefix: params.initialPrefix,
              signal: params.signal,
            });
            if (localFallback.rows.length > 0 && localFallback.tsv.trim()) {
              batchRawTexts[myIdx] = localFallback.tsv;
              rescuedByLocal = true;
            }
          } catch {
            // Keep original AI error below
          }
        }

        if (!rescuedByLocal) {
          failedBatches++;
          errors.push(`Batch ${myIdx + 1}: ${msg}`);
        }
      } finally {
        batchDoneCounts[myIdx] = batch.files.length;
        completedBatches++;
        emitProgress();
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(maxConcurrency, totalBatches) }, () => worker()));
  const finalResult = rebuildOrderedOutput();
  return {
    rows: finalResult.rows,
    tsv: finalResult.tsv,
    failedBatches,
    errors,
  };
}

/**
 * Scan 1 to 50 photos in exact sequence using Gemini Vision (same model as Gemini Helium)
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
}> {
  const limitedFiles = params.files.slice(0, MAX_SCANNER_PHOTOS);
  if (limitedFiles.length === 0) {
    return { rows: [], tsv: '', failedBatches: 0, errors: [] };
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
