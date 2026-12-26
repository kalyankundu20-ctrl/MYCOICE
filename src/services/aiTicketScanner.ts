import { auth } from '../firebase';
import {
  extractTicketsToTsv,
  type ExtractedTicketRow,
  type TicketPrefixLetter,
} from '../utils/ticketTextExtractor';

export interface AiScannerAuthContext {
  agencyId: string;
  agentId?: string;
  accessKey?: string;
}

export interface CompressedPhotoPayload {
  mimeType: 'image/jpeg';
  data: string; // base64 without data: prefix
  width: number;
  height: number;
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

/**
 * Compress a photo in-browser using Canvas to keep OCR fast (~80–160KB per photo)
 * while preserving crisp legibility for small 5-digit numbers and handwriting.
 */
export async function compressPhotoForTicketOcr(file: File): Promise<CompressedPhotoPayload> {
  const MAX_DIM = 1152;
  const JPEG_QUALITY = 0.75;

  // Prefer createImageBitmap when available (fast off-main-thread decode)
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
      el.onerror = () => reject(new Error(`Unable to read image: ${file.name}`));
      el.src = objectUrl;
    });
    source = img;
    origW = img.naturalWidth || img.width;
    origH = img.naturalHeight || img.height;
    cleanup = () => URL.revokeObjectURL(objectUrl);
  }

  try {
    const scale = Math.min(1, MAX_DIM / Math.max(origW || 1, origH || 1));
    const targetW = Math.max(1, Math.round(origW * scale));
    const targetH = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, targetW, targetH);

    const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    const commaIdx = dataUrl.indexOf(',');
    const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;

    return {
      mimeType: 'image/jpeg',
      data: base64,
      width: targetW,
      height: targetH,
    };
  } finally {
    cleanup();
  }
}

async function getBearerToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first to scan photos.');
  }
  return user.getIdToken();
}

async function callExtractBatchEndpoint(params: {
  images: Array<{ mimeType: string; data: string }>;
  prefixLetter: TicketPrefixLetter;
  initialPrefix: string;
  authContext: AiScannerAuthContext;
  signal?: AbortSignal;
}): Promise<string> {
  const token = await getBearerToken();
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

  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    text?: string;
    error?: string;
  };

  if (!res.ok) {
    if (res.status === 405 && !json.error) {
      throw new Error(
        'Photo scan server route deploy nahi hua (HTTP 405). App ko re-deploy karein aur GEMINI_API_KEY set karein.'
      );
    }
    throw new Error(json.error || `Scan failed (HTTP ${res.status})`);
  }

  return typeof json.text === 'string' ? json.text : '';
}

/**
 * Process 1 to 50 photos in exact upload sequence using parallel ordered batches
 * for maximum speed (~1-2s for 1-4 photos, fast parallel streaming for 50 photos).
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

  // Dynamic batch sizing (keeps payloads well below 1MB for fast mobile & Vercel execution):
  // - 1..4 photos: 1 per batch so first numbers stream immediately
  // - 5..12 photos: 2 per batch
  // - 13..50 photos: 3 per batch with 4 parallel workers
  const batchSize = totalPhotos <= 4 ? 1 : totalPhotos <= 12 ? 2 : 3;
  const maxConcurrency = 4;

  const batches: Array<{ batchIndex: number; files: File[] }> = [];
  for (let i = 0; i < totalPhotos; i += batchSize) {
    batches.push({
      batchIndex: batches.length,
      files: limitedFiles.slice(i, i + batchSize),
    });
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
      initialPrefix,
    });
  };

  let nextBatchCursor = 0;

  const worker = async () => {
    while (nextBatchCursor < totalBatches) {
      if (params.signal?.aborted) return;
      const myIdx = nextBatchCursor++;
      const batch = batches[myIdx];

      try {
        // Compress this batch's photos in parallel (~30-80ms total)
        const compressed = await Promise.all(
          batch.files.map((f) => compressPhotoForTicketOcr(f))
        );
        if (params.signal?.aborted) return;

        const rawText = await callExtractBatchEndpoint({
          images: compressed.map((c) => ({ mimeType: c.mimeType, data: c.data })),
          prefixLetter: params.prefixLetter,
          initialPrefix,
          authContext: params.authContext,
          signal: params.signal,
        });

        batchRawTexts[myIdx] = rawText;
      } catch (err: unknown) {
        if (params.signal?.aborted) return;
        failedBatches++;
        const msg = err instanceof Error ? err.message : 'Batch failed';
        errors.push(`Batch ${myIdx + 1}: ${msg}`);
      } finally {
        batchDoneCounts[myIdx] = batch.files.length;
        completedBatches++;

        if (!params.signal?.aborted && params.onProgress) {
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
        }
      }
    }
  };

  const workerCount = Math.min(maxConcurrency, totalBatches);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const finalResult = rebuildOrderedOutput();
  return {
    rows: finalResult.rows,
    tsv: finalResult.tsv,
    failedBatches,
    errors,
  };
}
