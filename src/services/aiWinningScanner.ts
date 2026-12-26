import { auth } from '../firebase';
import {
  formatWinningResultCleanBlock,
  type FormattedWinningResult,
} from '../utils/winningResultFormatter';

export interface WinningScannerAuthContext {
  agencyId: string;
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

function encodeCanvasCrop(
  sourceCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxDim: number,
  quality: number
): { mimeType: 'image/jpeg'; data: string } {
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) throw new Error('Browser canvas unavailable.');

  outCtx.fillStyle = '#ffffff';
  outCtx.fillRect(0, 0, outW, outH);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  let dataUrl = outCanvas.toDataURL('image/jpeg', quality);
  if (dataUrl.length > 3_400_000) {
    dataUrl = outCanvas.toDataURL('image/jpeg', Math.max(0.76, quality - 0.1));
  }
  const commaIdx = dataUrl.indexOf(',');
  return {
    mimeType: 'image/jpeg',
    data: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
  };
}

/**
 * Compresses official lottery result chart photo while preserving razor-sharp detail
 * on all 100 tiny printed 4-digit numbers in the 5th prize grid.
 * Trims solid black phone-viewer bars and, for a single tall vertical chart,
 * automatically emits 2 overlapping high-DPI zoomed crops:
 *   1) Top half (0%–56%) for 1st, 2nd, 3rd, 4th prizes
 *   2) Bottom half (50%–100%) for the dense 5th prize 10×10 table
 */
async function compressWinningChartPhoto(
  file: File,
  allowSplitCrop: boolean
): Promise<Array<{ mimeType: 'image/jpeg'; data: string }>> {
  const { source, width: origW, height: origH, cleanup } = await loadImageSource(file);
  try {
    const preScale = Math.min(1, 2400 / Math.max(origW || 1, origH || 1));
    const preW = Math.max(1, Math.round(origW * preScale));
    const preH = Math.max(1, Math.round(origH * preScale));

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = preW;
    tempCanvas.height = preH;
    const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
    if (!tempCtx) throw new Error('Browser canvas unavailable.');

    tempCtx.fillStyle = '#ffffff';
    tempCtx.fillRect(0, 0, preW, preH);
    tempCtx.imageSmoothingEnabled = true;
    tempCtx.imageSmoothingQuality = 'high';
    tempCtx.drawImage(source, 0, 0, preW, preH);

    // Trim solid black top/bottom bars (like phone photo viewer screenshots)
    let cropTop = 0;
    let cropBottom = preH - 1;
    try {
      const isRowNearBlack = (y: number): boolean => {
        const row = tempCtx.getImageData(0, y, preW, 1).data;
        let brightPixels = 0;
        const step = Math.max(1, Math.floor(preW / 32));
        let sampled = 0;
        for (let x = 0; x < preW; x += step) {
          const idx = x * 4;
          const lum = 0.299 * row[idx] + 0.587 * row[idx + 1] + 0.114 * row[idx + 2];
          if (lum > 35) brightPixels++;
          sampled++;
        }
        return brightPixels / Math.max(1, sampled) < 0.08;
      };
      const topLimit = Math.floor(preH * 0.35);
      while (cropTop < topLimit && isRowNearBlack(cropTop)) cropTop += 6;
      const bottomLimit = Math.floor(preH * 0.65);
      while (cropBottom > bottomLimit && isRowNearBlack(cropBottom)) cropBottom -= 6;
    } catch {
      cropTop = 0;
      cropBottom = preH - 1;
    }

    const cropH = Math.max(40, cropBottom - cropTop + 1);

    // Single full vertical chart: split into crisp top (0%–56%) & bottom (50%–100%) halves
    // so both halves can be scanned in PARALLEL in ~2–5 seconds total!
    if (allowSplitCrop && cropH / preW >= 0.85) {
      const topH = Math.round(cropH * 0.56);
      const bottomStart = cropTop + Math.round(cropH * 0.50);
      const bottomH = Math.max(40, cropTop + cropH - bottomStart);
      return [
        encodeCanvasCrop(tempCanvas, 0, cropTop, preW, topH, 1400, 0.85),
        encodeCanvasCrop(tempCanvas, 0, bottomStart, preW, bottomH, 1600, 0.88),
      ];
    }

    return [encodeCanvasCrop(tempCanvas, 0, cropTop, preW, cropH, 1600, 0.88)];
  } finally {
    cleanup();
  }
}

async function fetchWinningSectionStream(params: {
  agencyId: string;
  token: string;
  images: Array<{ mimeType: 'image/jpeg'; data: string }>;
  section: 'all' | 'top' | 'bottom';
  highAccuracy?: boolean;
  signal?: AbortSignal;
  onChunk: (accumulatedText: string) => void;
}): Promise<string> {
  const res = await fetch('/api/ai/extract-winning', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.token}`,
    },
    body: JSON.stringify({
      agencyId: params.agencyId,
      images: params.images,
      section: params.section,
      ...(params.highAccuracy ? { highAccuracy: true } : {}),
    }),
    signal: params.signal,
  });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || `Winning scan failed (HTTP ${res.status})`);
  }

  if (contentType.includes('application/json')) {
    const json = (await res.json().catch(() => ({}))) as { text?: string };
    const finalText = typeof json.text === 'string' ? json.text : '';
    params.onChunk(finalText);
    return finalText;
  }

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
          if (chunk.includes('\n') || accumulated.length - lastEmitLen >= 8) {
            lastEmitLen = accumulated.length;
            params.onChunk(accumulated);
          }
        }
      }
    }
    const tail = decoder.decode();
    if (tail) accumulated += tail;
    params.onChunk(accumulated);
    return accumulated;
  }

  const plainText = await res.text();
  params.onChunk(plainText);
  return plainText;
}

export async function scanWinningChartPhotos(params: {
  files: File[];
  authContext: WinningScannerAuthContext;
  highAccuracy?: boolean;
  signal?: AbortSignal;
  onPartialFormatted?: (result: FormattedWinningResult, rawText: string) => void;
}): Promise<{ result: FormattedWinningResult; rawText: string }> {
  const limited = params.files.slice(0, 2);
  if (limited.length === 0) {
    return { result: formatWinningResultCleanBlock(''), rawText: '' };
  }

  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');

  const allowSplitCrop = limited.length === 1;
  const [compressedNested, token] = await Promise.all([
    Promise.all(limited.map((f) => compressWinningChartPhoto(f, allowSplitCrop))),
    user.getIdToken(),
  ]);
  const compressed = compressedNested.flat().slice(0, 4);
  if (params.signal?.aborted) {
    return { result: formatWinningResultCleanBlock(''), rawText: '' };
  }

  const emitCombined = (combined: string) => {
    if (!params.onPartialFormatted || params.signal?.aborted) return;
    params.onPartialFormatted(formatWinningResultCleanBlock(combined), combined);
  };

  // Fast dual-parallel path: single tall chart split into Top (1st-4th) & Bottom (5th)
  if (allowSplitCrop && compressed.length === 2) {
    let topRaw = '';
    let bottomRaw = '';
    const emitMerged = () => {
      const merged = [topRaw.trim(), bottomRaw.trim()].filter(Boolean).join('\n');
      emitCombined(merged);
    };

    const [topOutcome, bottomOutcome] = await Promise.allSettled([
      fetchWinningSectionStream({
        agencyId: params.authContext.agencyId,
        token,
        images: [compressed[0]],
        section: 'top',
        highAccuracy: params.highAccuracy,
        signal: params.signal,
        onChunk: (txt) => {
          topRaw = txt;
          emitMerged();
        },
      }),
      fetchWinningSectionStream({
        agencyId: params.authContext.agencyId,
        token,
        images: [compressed[1]],
        section: 'bottom',
        highAccuracy: params.highAccuracy,
        signal: params.signal,
        onChunk: (txt) => {
          bottomRaw = txt;
          emitMerged();
        },
      }),
    ]);

    if (params.signal?.aborted) {
      return { result: formatWinningResultCleanBlock(''), rawText: '' };
    }

    const topFinal = topOutcome.status === 'fulfilled' ? topOutcome.value : '';
    const bottomFinal = bottomOutcome.status === 'fulfilled' ? bottomOutcome.value : '';
    const combinedFinal = [topFinal.trim(), bottomFinal.trim()].filter(Boolean).join('\n');

    if (!combinedFinal) {
      const firstErr =
        topOutcome.status === 'rejected'
          ? topOutcome.reason
          : bottomOutcome.status === 'rejected'
            ? bottomOutcome.reason
            : new Error('Winning scan failed.');
      throw firstErr instanceof Error ? firstErr : new Error(String(firstErr));
    }

    const formatted = formatWinningResultCleanBlock(combinedFinal);
    emitCombined(combinedFinal);
    if (topOutcome.status === 'rejected' || bottomOutcome.status === 'rejected') {
      const errObj =
        topOutcome.status === 'rejected'
          ? topOutcome.reason
          : (bottomOutcome as PromiseRejectedResult).reason;
      console.warn('[KK AI Winning] Partial dual scan error:', errObj);
    }
    return { result: formatted, rawText: combinedFinal };
  }

  // Multi-photo or landscape photo fallback: single 'all' request
  const plainText = await fetchWinningSectionStream({
    agencyId: params.authContext.agencyId,
    token,
    images: compressed,
    section: 'all',
    highAccuracy: params.highAccuracy,
    signal: params.signal,
    onChunk: emitCombined,
  });
  const formatted = formatWinningResultCleanBlock(plainText);
  emitCombined(plainText);
  return { result: formatted, rawText: plainText };
}
