import {
  AlertCircle,
  Camera,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { computeRowQtyAndRange, formatINR } from '../engine/calculations';
import { auth } from '../firebase';
import {
  MAX_SCANNER_PHOTOS,
  scanPhotosInSequence,
  warmAiTicketScanner,
  type AiScannerAuthContext,
  type PhotoBatchProgress,
} from '../services/aiTicketScanner';
import type { SessionId, TicketEntryRow } from '../types/ledger';
import { AppSounds } from '../utils/sound';
import {
  extractTicketsToTsv,
  type TicketPrefixLetter,
} from '../utils/ticketTextExtractor';

interface QueuedPhoto {
  id: string;
  file: File;
  previewUrl: string;
  hasData?: boolean;
}

interface ExistingSheetRowLite {
  id: string;
  resolvedName: string;
  item: string;
  start: string;
  end: string;
  qty: number;
}

interface TicketAiScannerModalProps {
  open: boolean;
  onClose: () => void;
  sessionId: SessionId;
  availableNames: string[];
  readOnly?: boolean;
  authContext: AiScannerAuthContext;
  existingSheetRows?: ExistingSheetRowLite[];
  onAddEntriesToSheet: (entries: Array<Omit<TicketEntryRow, 'id'>>) => void;
  onDeleteRowsFromSheet?: (rowIds: string[]) => void;
}

function getSessionPrefixLetter(sessionId: SessionId): TicketPrefixLetter {
  if (sessionId === '6PM') return 'D';
  if (sessionId === '8PM') return 'E';
  return 'M';
}

function applyBulkItemToTsv(tsv: string, newItem: string): string {
  if (!tsv.trim() || !newItem) return tsv;
  return tsv
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';
      if (trimmed.includes('\t')) {
        const cols = trimmed.split('\t');
        const num = (cols[1] || '').replace(/\D/g, '');
        if (/^\d{5}$/.test(num)) {
          const range = (cols[2] || '').replace(/\D/g, '');
          return `${newItem}\t${num}\t${range}`;
        }
      }
      return line;
    })
    .filter(Boolean)
    .join('\n');
}

export function TicketAiScannerModal({
  open,
  onClose,
  sessionId,
  availableNames,
  readOnly = false,
  authContext,
  existingSheetRows = [],
  onAddEntriesToSheet,
  onDeleteRowsFromSheet,
}: TicketAiScannerModalProps) {
  const activePrefixLetter: TicketPrefixLetter = getSessionPrefixLetter(sessionId);

  const [rawTextInput, setRawTextInput] = useState('');
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const [photoTsv, setPhotoTsv] = useState('');
  const [outputTsv, setOutputTsv] = useState('');
  const [sellerName, setSellerName] = useState('');
  const [bulkItemOverride, setBulkItemOverride] = useState('');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deletedBannerMsg, setDeletedBannerMsg] = useState<string | null>(null);

  const uniqueSellerNames = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of availableNames) {
      const clean = (raw || '').trim().toUpperCase();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        list.push(clean);
      }
    }
    return list;
  }, [availableNames]);

  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<PhotoBatchProgress | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photosRef = useRef<QueuedPhoto[]>([]);
  photosRef.current = photos;
  const bulkItemOverrideRef = useRef('');
  bulkItemOverrideRef.current = bulkItemOverride;

  // Cleanup preview object URLs on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      for (const p of photosRef.current) {
        URL.revokeObjectURL(p.previewUrl);
      }
    };
  }, []);

  // Pre-warm Firebase ID token & AI serverless endpoint as soon as scanner opens so scans start in 0ms
  useEffect(() => {
    if (!open) return;
    void auth.currentUser?.getIdToken().catch(() => {
      // Ignore silent pre-warm failure
    });
    warmAiTicketScanner(authContext);
  }, [open, authContext]);

  const computeBaseTsv = useCallback(
    (textVal: string, photoVal: string) => {
      const parts: string[] = [];
      let carryPrefix = `${activePrefixLetter}5`;
      if (textVal.trim().length > 0) {
        const textRes = extractTicketsToTsv(textVal, {
          prefixLetter: activePrefixLetter,
          initialPrefix: carryPrefix,
        });
        if (textRes.tsv) {
          parts.push(textRes.tsv);
          carryPrefix = textRes.lastPrefix;
        }
      }
      if (photoVal.trim().length > 0) {
        const photoRes = extractTicketsToTsv(photoVal, {
          prefixLetter: activePrefixLetter,
          initialPrefix: carryPrefix,
        });
        if (photoRes.tsv) {
          parts.push(photoRes.tsv);
        }
      }
      return parts.join('\n');
    },
    [activePrefixLetter]
  );

  // Recompute unified output instantaneously whenever text, photoTsv, or prefix changes
  useEffect(() => {
    const hasText = rawTextInput.trim().length > 0;
    const hasPhotoTsv = photoTsv.trim().length > 0;

    if (!hasText && !hasPhotoTsv) {
      setOutputTsv('');
      if (!scanning) setElapsedMs(null);
      return;
    }

    const t0 = performance.now();
    const baseTsv = computeBaseTsv(rawTextInput, photoTsv);
    const activeOverride = bulkItemOverrideRef.current;
    setOutputTsv(activeOverride ? applyBulkItemToTsv(baseTsv, activeOverride) : baseTsv);
    if (hasText && !hasPhotoTsv && !scanning) {
      setElapsedMs(Math.max(1, Math.round(performance.now() - t0)));
    }
  }, [rawTextInput, photoTsv, computeBaseTsv, scanning]);

  // Parse final editable outputTsv cleanly for live row count & ticket count preview + Sheet Add.
  // Preserves exact custom item codes (e.g. E10, E25, M10) when rows are already clean 3-column TSV.
  const parsedOutput = useMemo(() => {
    if (!outputTsv.trim()) {
      return { rows: [], totalQty: 0 };
    }
    const rows: Array<{ prefix: string; number: string; range: string }> = [];
    const lines = outputTsv.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const strictMatch = trimmed.match(/^([A-Z]{1,2}\d{1,3})\t(\d{5})\t(\d*)$/i);
      if (strictMatch) {
        rows.push({
          prefix: strictMatch[1].toUpperCase(),
          number: strictMatch[2],
          range: strictMatch[3] || '',
        });
      } else {
        const res = extractTicketsToTsv(trimmed, {
          prefixLetter: activePrefixLetter,
          initialPrefix: bulkItemOverride || `${activePrefixLetter}5`,
        });
        rows.push(...res.rows);
      }
    }
    let totalQty = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const calc = computeRowQtyAndRange({
        id: `ai_${i}`,
        name: '',
        item: r.prefix,
        start: r.number,
        end: r.range,
        qtyOverride: '',
        rangeOverride: '',
      });
      totalQty += calc.qty;
    }
    return { rows, totalQty };
  }, [outputTsv, activePrefixLetter, bulkItemOverride]);

  const handleApplyBulkItem = (code: string) => {
    AppSounds.tap();
    setErrorMsg(null);
    setBulkItemOverride(code);
    setOutputTsv((prev) => applyBulkItemToTsv(prev, code));
  };

  const handleResetBulkItem = () => {
    AppSounds.tap();
    setBulkItemOverride('');
    setErrorMsg(null);
    setOutputTsv(computeBaseTsv(rawTextInput, photoTsv));
  };

  // Detect matching saved rows already present in this session sheet (for re-upload -> delete workflow).
  // Matches exact (item + start + end) first from bottom-to-top, then (start + end) fallback in case
  // All Item override (e.g. D20 -> D10) was applied before saving.
  const sheetMatchInfo = useMemo(() => {
    if (!existingSheetRows || existingSheetRows.length === 0 || parsedOutput.rows.length === 0) {
      return null;
    }
    const targetSeller = sellerName.trim().toUpperCase();
    const bySeller = new Map<string, ExistingSheetRowLite[]>();
    for (let i = existingSheetRows.length - 1; i >= 0; i--) {
      const r = existingSheetRows[i];
      const start = (r.start || '').trim();
      if (!/^\d{5}$/.test(start)) continue;
      const sName = (r.resolvedName || '').trim().toUpperCase() || 'UNASSIGNED';
      if (targetSeller && sName !== targetSeller) continue;
      const bucket = bySeller.get(sName);
      if (bucket) {
        bucket.push(r);
      } else {
        bySeller.set(sName, [r]);
      }
    }

    let best: {
      seller: string;
      rowIds: string[];
      totalQty: number;
      exactCount: number;
      fallbackCount: number;
    } | null = null;

    for (const [sName, candidates] of bySeller.entries()) {
      const used = new Set<string>();
      const matchedIds: string[] = [];
      let totalQty = 0;
      let exactCount = 0;
      let fallbackCount = 0;
      const unmatchedScannedIndices: number[] = [];

      // Pass 1: exact item + start + end
      for (let idx = 0; idx < parsedOutput.rows.length; idx++) {
        const sr = parsedOutput.rows[idx];
        const sItem = sr.prefix.trim().toUpperCase();
        const sNum = sr.number.trim();
        const sEnd = sr.range.trim();
        const hit = candidates.find(
          (c) =>
            !used.has(c.id) &&
            (c.item || '').trim().toUpperCase() === sItem &&
            (c.start || '').trim() === sNum &&
            (c.end || '').trim() === sEnd
        );
        if (hit) {
          used.add(hit.id);
          matchedIds.push(hit.id);
          totalQty += Number(hit.qty) || 0;
          exactCount++;
        } else {
          unmatchedScannedIndices.push(idx);
        }
      }

      // Pass 2: fallback start + end (covers slips saved after clicking D5/D10/D15/D20 override)
      for (const idx of unmatchedScannedIndices) {
        const sr = parsedOutput.rows[idx];
        const sNum = sr.number.trim();
        const sEnd = sr.range.trim();
        const hit = candidates.find(
          (c) =>
            !used.has(c.id) &&
            (c.start || '').trim() === sNum &&
            (c.end || '').trim() === sEnd
        );
        if (hit) {
          used.add(hit.id);
          matchedIds.push(hit.id);
          totalQty += Number(hit.qty) || 0;
          fallbackCount++;
        }
      }

      if (matchedIds.length === 0) continue;
      if (
        !best ||
        matchedIds.length > best.rowIds.length ||
        (matchedIds.length === best.rowIds.length && exactCount > best.exactCount)
      ) {
        best = {
          seller: sName,
          rowIds: matchedIds,
          totalQty,
          exactCount,
          fallbackCount,
        };
      }
    }

    return best;
  }, [existingSheetRows, parsedOutput.rows, sellerName]);

  const handleConfirmDeleteSaved = () => {
    if (readOnly || !onDeleteRowsFromSheet || !sheetMatchInfo || sheetMatchInfo.rowIds.length === 0) {
      return;
    }
    const delCount = sheetMatchInfo.rowIds.length;
    const delSeller = sheetMatchInfo.seller;
    AppSounds.tap();
    onDeleteRowsFromSheet(sheetMatchInfo.rowIds);
    setConfirmDeleteOpen(false);
    setDeletedBannerMsg(`${delSeller} ke ${delCount} rows ${sessionId} sheet se delete ho gaye.`);
    window.setTimeout(() => setDeletedBannerMsg(null), 3500);
  };

  const runPhotoScan = useCallback(
    async (targetPhotos: QueuedPhoto[]) => {
      if (targetPhotos.length === 0) {
        setPhotoTsv('');
        return;
      }
      const targetFiles = targetPhotos.map((p) => p.file);
      const scannedIds = targetPhotos.slice(0, MAX_SCANNER_PHOTOS).map((p) => p.id);

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setScanning(true);
      setErrorMsg(null);
      setBulkItemOverride('');
      setConfirmDeleteOpen(false);
      setDeletedBannerMsg(null);
      setProgress({
        completedPhotos: 0,
        totalPhotos: scannedIds.length,
        completedBatches: 0,
        totalBatches: 1,
        rowsSoFar: [],
        tsvSoFar: '',
        failedBatches: 0,
      });

      const applyPhotoHasData = (flags?: boolean[]) => {
        if (!flags || flags.length === 0) return;
        const mapById = new Map<string, boolean>();
        for (let i = 0; i < scannedIds.length && i < flags.length; i++) {
          mapById.set(scannedIds[i], Boolean(flags[i]));
        }
        setPhotos((prev) =>
          prev.map((p) => (mapById.has(p.id) ? { ...p, hasData: mapById.get(p.id) } : p))
        );
      };

      const startedAt = performance.now();
      try {
        const result = await scanPhotosInSequence({
          files: targetFiles,
          prefixLetter: activePrefixLetter,
          initialPrefix: `${activePrefixLetter}5`,
          authContext,
          signal: controller.signal,
          onProgress: (prog) => {
            setProgress(prog);
            if (prog.tsvSoFar) {
              setPhotoTsv(prog.tsvSoFar);
            }
            if (prog.photoHasData) {
              applyPhotoHasData(prog.photoHasData);
            }
          },
        });

        if (controller.signal.aborted) return;

        applyPhotoHasData(result.photoHasData);
        setPhotoTsv(result.tsv);
        setElapsedMs(Math.max(1, Math.round(performance.now() - startedAt)));

        if (result.errors.length > 0) {
          setErrorMsg(
            result.rows.length > 0
              ? `Kuch photo batch fail hue (${result.failedBatches}): ${result.errors[0]}`
              : result.errors[0]
          );
        } else if (result.rows.length === 0) {
          setErrorMsg('Photo me koi 5-digit ticket number nahi mila.');
        } else {
          AppSounds.success();
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Photo scan failed.';
        setErrorMsg(msg);
      } finally {
        if (!controller.signal.aborted) {
          setScanning(false);
        }
      }
    },
    [activePrefixLetter, authContext]
  );

  const enqueuePhotoFiles = useCallback(
    (incoming: File[], autoScan: boolean) => {
      const imageFiles = incoming.filter(
        (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name)
      );
      if (imageFiles.length === 0) return;

      const remainingSlots = Math.max(0, MAX_SCANNER_PHOTOS - photosRef.current.length);
      if (remainingSlots === 0) {
        setErrorMsg(`Ek sath maximum ${MAX_SCANNER_PHOTOS} photos add kar sakte hain.`);
        return;
      }

      const accepted = imageFiles.slice(0, remainingSlots);
      const nextQueued: QueuedPhoto[] = accepted.map((file, idx) => ({
        id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        previewUrl: URL.createObjectURL(file),
      }));

      const combined = [...photosRef.current, ...nextQueued];
      setPhotos(combined);
      setErrorMsg(
        imageFiles.length > remainingSlots
          ? `Sirf pehle ${MAX_SCANNER_PHOTOS} photos liye gaye.`
          : null
      );

      if (autoScan) {
        void runPhotoScan(combined);
      }
    },
    [runPhotoScan]
  );

  const handleGalleryFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (selected.length === 0) return;
    AppSounds.tap();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    enqueuePhotoFiles(selected, true);
  };

  const handleRemovePhoto = (photoId: string) => {
    AppSounds.tap();
    const nextPhotos = photosRef.current.filter((p) => p.id !== photoId);
    const target = photosRef.current.find((p) => p.id === photoId);
    if (target) URL.revokeObjectURL(target.previewUrl);
    setPhotos(nextPhotos);
    if (nextPhotos.length === 0) {
      setPhotoTsv('');
      setProgress(null);
      setErrorMsg(null);
    } else {
      void runPhotoScan(nextPhotos);
    }
  };

  const handleClearAll = () => {
    AppSounds.tap();
    abortRef.current?.abort();
    setScanning(false);
    for (const p of photosRef.current) {
      URL.revokeObjectURL(p.previewUrl);
    }
    setPhotos([]);
    setRawTextInput('');
    setPhotoTsv('');
    setOutputTsv('');
    setBulkItemOverride('');
    setConfirmDeleteOpen(false);
    setDeletedBannerMsg(null);
    setProgress(null);
    setElapsedMs(null);
    setErrorMsg(null);
  };

  const isOnlyImageFilename = (text: string): boolean => {
    const t = text.trim();
    if (!t) return true;
    // Ignore bare image filenames/URLs that iOS/macOS sometimes attach alongside copied photos
    return /^[^\n]{1,120}\.(?:jpe?g|png|webp|heic|heif|gif)$/i.test(t) && !/\d{5}/.test(t);
  };

  const extractDataUriImagesFromHtml = (html: string, startIndex: number): File[] => {
    if (!html || !html.includes('data:image/')) return [];
    const extracted: File[] = [];
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const imgs = doc.querySelectorAll('img[src^="data:image/"]');
      imgs.forEach((img) => {
        const src = img.getAttribute('src') || '';
        const match = src.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!match) return;
        const mimeType = match[1].toLowerCase();
        const b64 = match[2].replace(/\s+/g, '');
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const ext = mimeType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
        extracted.push(
          new File([bytes], `pasted_html_${Date.now()}_${startIndex + extracted.length + 1}.${ext}`, {
            type: mimeType,
          })
        );
      });
    } catch {
      // Ignore malformed HTML / base64
    }
    return extracted;
  };

  const handlePasteEvent = (e: ClipboardEvent<HTMLDivElement>) => {
    // Allow normal editing inside the bottom TSV output textarea
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.dataset?.tsvOutput === 'true') {
      return;
    }

    const pastedImages: File[] = [];
    const seenFileKeys = new Set<string>();
    const addUniqueImageFile = (f: File | null) => {
      if (!f) return;
      if (!(f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name))) return;
      const key = `${f.name}_${f.size}_${f.type}_${f.lastModified}`;
      if (seenFileKeys.has(key)) return;
      seenFileKeys.add(key);
      pastedImages.push(f);
    };

    const textItemPromises: Array<Promise<string>> = [];
    const items = e.clipboardData?.items;

    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.kind === 'file' && (it.type.startsWith('image/') || !it.type)) {
          addUniqueImageFile(it.getAsFile());
        } else if (it.kind === 'string' && it.type === 'text/plain') {
          textItemPromises.push(
            new Promise<string>((resolve) => {
              try {
                it.getAsString((str) => resolve(str || ''));
              } catch {
                resolve('');
              }
            })
          );
        }
      }
    }

    if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
      for (let i = 0; i < e.clipboardData.files.length; i++) {
        addUniqueImageFile(e.clipboardData.files[i]);
      }
    }

    const htmlData = e.clipboardData?.getData('text/html') || '';
    if (pastedImages.length === 0 && htmlData.includes('data:image/')) {
      for (const imgFile of extractDataUriImagesFromHtml(htmlData, pastedImages.length)) {
        addUniqueImageFile(imgFile);
      }
    }

    // Intercept whenever images OR multiple separate text/plain pasteboard items are pasted (e.g. iOS WhatsApp multi-select)
    if (pastedImages.length > 0 || textItemPromises.length > 1) {
      e.preventDefault();
      const fallbackPlain = (e.clipboardData?.getData('text/plain') || '').trim();

      if (textItemPromises.length > 0) {
        void Promise.all(textItemPromises).then((chunks) => {
          const validChunks = chunks
            .map((c) => c.trim())
            .filter((c) => c.length > 0 && !(pastedImages.length > 0 && isOnlyImageFilename(c)));
          const combinedText =
            validChunks.length > 0
              ? validChunks.join('\n')
              : fallbackPlain && !(pastedImages.length > 0 && isOnlyImageFilename(fallbackPlain))
                ? fallbackPlain
                : '';
          if (combinedText) {
            setRawTextInput((prev) => (prev.trim() ? `${prev}\n${combinedText}` : combinedText));
          }
        });
      } else if (fallbackPlain && !isOnlyImageFilename(fallbackPlain)) {
        setRawTextInput((prev) => (prev.trim() ? `${prev}\n${fallbackPlain}` : fallbackPlain));
      }

      if (pastedImages.length > 0) {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        enqueuePhotoFiles(pastedImages, true);
      }
    }
  };

  const handlePasteFromClipboardButton = async () => {
    AppSounds.tap();
    setErrorMsg(null);
    try {
      if (typeof navigator.clipboard?.read === 'function') {
        const clipboardItems = await navigator.clipboard.read();
        const pastedImages: File[] = [];
        const textChunks: string[] = [];

        for (const item of clipboardItems) {
          let gotImageFromItem = false;
          const imageTypes = item.types.filter((t) => t.startsWith('image/'));
          const orderedImageTypes = [
            ...imageTypes.filter((t) => t === 'image/jpeg'),
            ...imageTypes.filter((t) => t === 'image/png'),
            ...imageTypes.filter((t) => t === 'image/webp'),
            ...imageTypes.filter((t) => t !== 'image/jpeg' && t !== 'image/png' && t !== 'image/webp'),
          ];

          for (const imgType of orderedImageTypes) {
            try {
              const blob = await item.getType(imgType);
              if (blob && blob.size > 0) {
                const ext = imgType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
                pastedImages.push(
                  new File([blob], `pasted_${Date.now()}_${pastedImages.length + 1}.${ext}`, {
                    type: imgType,
                  })
                );
                gotImageFromItem = true;
                break;
              }
            } catch {
              // Try next image representation in this ClipboardItem
            }
          }

          let gotTextFromItem = false;
          if (item.types.includes('text/plain')) {
            try {
              const blob = await item.getType('text/plain');
              const txt = (await blob.text()).trim();
              if (txt && !(gotImageFromItem && isOnlyImageFilename(txt))) {
                textChunks.push(txt);
                gotTextFromItem = true;
              }
            } catch {
              // Fall through to text/html check if available
            }
          }

          if (item.types.includes('text/html')) {
            try {
              const blob = await item.getType('text/html');
              const html = await blob.text();
              if (!gotImageFromItem && html.includes('data:image/')) {
                const htmlImgs = extractDataUriImagesFromHtml(html, pastedImages.length);
                if (htmlImgs.length > 0) {
                  pastedImages.push(...htmlImgs);
                  gotImageFromItem = true;
                }
              }
              if (!gotTextFromItem) {
                const doc = new DOMParser().parseFromString(html, 'text/html');
                const txt = (doc.body?.innerText || doc.body?.textContent || '').trim();
                if (txt && !(gotImageFromItem && isOnlyImageFilename(txt))) {
                  textChunks.push(txt);
                }
              }
            } catch {
              // Ignore unreadable HTML item
            }
          }
        }

        if (textChunks.length > 0) {
          const joined = textChunks.join('\n');
          setRawTextInput((prev) => (prev.trim() ? `${prev}\n${joined}` : joined));
        }
        if (pastedImages.length > 0) {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          enqueuePhotoFiles(pastedImages, true);
        }
        if (pastedImages.length > 0 || textChunks.length > 0) {
          return;
        }
      }

      const clipText = await navigator.clipboard.readText();
      if (clipText) {
        setRawTextInput((prev) => (prev.trim() ? `${prev}\n${clipText}` : clipText));
        return;
      }
      setErrorMsg('Clipboard khali hai — pehle text ya photo copy karein.');
    } catch {
      try {
        const clipText = await navigator.clipboard.readText();
        if (clipText) {
          setRawTextInput((prev) => (prev.trim() ? `${prev}\n${clipText}` : clipText));
          return;
        }
      } catch {
        // Ignore fallback failure
      }
      setErrorMsg('Box me tap karke Paste dabayein — copied text aur photos dono direct paste ho jayenge.');
    }
  };

  const handleCopyTsv = async () => {
    const cleanText = outputTsv.trim();
    if (!cleanText) return;
    try {
      await navigator.clipboard.writeText(cleanText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = cleanText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    AppSounds.success();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleAddToSheet = () => {
    if (readOnly || parsedOutput.rows.length === 0) return;
    const cleanSeller = sellerName.trim().toUpperCase();
    const entries: Array<Omit<TicketEntryRow, 'id'>> = parsedOutput.rows.map((r, idx) => ({
      name: idx === 0 ? cleanSeller : '',
      item: r.prefix,
      start: r.number,
      end: r.range,
      qtyOverride: '',
      rangeOverride: '',
    }));
    onAddEntriesToSheet(entries);

    // Clear all images whose data was extracted (keep only failed/0-row photos if any) & empty both text/output boxes
    abortRef.current?.abort();
    setScanning(false);
    const remainingFailedPhotos: QueuedPhoto[] = [];
    for (const p of photosRef.current) {
      if (p.hasData === false) {
        remainingFailedPhotos.push(p);
      } else {
        URL.revokeObjectURL(p.previewUrl);
      }
    }
    setPhotos(remainingFailedPhotos);
    setRawTextInput('');
    setPhotoTsv('');
    setOutputTsv('');
    setBulkItemOverride('');
    setConfirmDeleteOpen(false);
    setDeletedBannerMsg(null);
    setProgress(null);
    setElapsedMs(null);
    setErrorMsg(null);
    onClose();
  };

  const handleClose = () => {
    AppSounds.tap();
    abortRef.current?.abort();
    setScanning(false);
    onClose();
  };

  if (!open) return null;

  const modalContent = (
    <div
      className="fixed inset-0 z-[120] bg-slate-950/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onPaste={handlePasteEvent}
    >
      <div className="w-full sm:max-w-2xl max-h-[94dvh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/80 rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-gradient-to-r from-indigo-50/90 via-white to-teal-50/70 dark:from-slate-900 dark:via-slate-900 dark:to-teal-950/30">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-teal-500 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-slate-900 dark:text-white truncate">
                Instant Text &amp; Photo Extractor
              </h3>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                Direct text ya 1–{MAX_SCANNER_PHOTOS} photos paste karein · 3-Col Tab Output
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-indigo-600 text-white dark:bg-teal-500 whitespace-nowrap">
              {sessionId} ({activePrefixLetter})
            </span>
            <button
              type="button"
              onClick={handleClose}
              className="p-2 rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
              aria-label="Close scanner"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body — Clean Single Paste Text / Photo Workflow */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          {/* Minimal Toolbar: Paste Text / Photo + Re-Scan / Stop / Clear */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handlePasteFromClipboardButton()}
                className="h-8 inline-flex items-center gap-1.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 dark:bg-teal-500 dark:hover:bg-teal-600 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50 shadow-xs"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span>Paste Text / Photo</span>
              </button>

              {photos.length > 0 && !scanning && (
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    void runPhotoScan(photos);
                  }}
                  className="h-8 inline-flex items-center gap-1 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Re-Scan ({photos.length})</span>
                </button>
              )}

              {scanning && (
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    abortRef.current?.abort();
                    setScanning(false);
                  }}
                  className="h-8 inline-flex items-center gap-1 px-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop</span>
                </button>
              )}
            </div>

            {(rawTextInput || photos.length > 0 || outputTsv) && !scanning && (
              <button
                type="button"
                onClick={handleClearAll}
                className="h-8 inline-flex items-center gap-1 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}
          </div>

          {/* Unified Instant Text + Copied Photos Paste Box + Direct Gallery Camera Icon */}
          <div className="relative">
            <input
              ref={fileInputRef}
              id="kk-ai-scanner-gallery-input"
              type="file"
              accept="image/*"
              multiple
              disabled={scanning}
              onChange={handleGalleryFileChange}
              className="hidden"
            />
            <textarea
              value={rawTextInput}
              onChange={(e) => {
                setRawTextInput(e.target.value);
                if (errorMsg && !photos.length) setErrorMsg(null);
              }}
              rows={4}
              placeholder={'WhatsApp text ya copied photos yahan Paste karein — ya camera icon se direct Gallery se 1–50 photos add karein...'}
              className="w-full pl-3 pr-12 py-2 text-xs font-mono-tabular rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/70 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <label
              htmlFor="kk-ai-scanner-gallery-input"
              onClick={() => AppSounds.tap()}
              title="Gallery se 1–50 photos direct add karein"
              aria-label="Add photos from gallery"
              className={`absolute right-2.5 bottom-2.5 w-8 h-8 rounded-xl border flex items-center justify-center shadow-xs transition-colors ${
                scanning
                  ? 'pointer-events-none opacity-40 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400'
                  : 'cursor-pointer bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-teal-950/50 border-slate-200 dark:border-slate-600 text-indigo-600 dark:text-teal-300'
              }`}
            >
              <Camera className="w-4 h-4" />
            </label>
          </div>

          {/* Attached Photos Strip (Sequence #1..#50) */}
          {photos.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {photos.map((p, idx) => (
                <div
                  key={p.id}
                  className="relative w-14 h-16 shrink-0 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800"
                >
                  <img
                    src={p.previewUrl}
                    alt={`Photo ${idx + 1}`}
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute top-0.5 left-0.5 px-1 rounded bg-slate-950/75 text-white text-[9px] font-black font-mono-tabular">
                    #{idx + 1}
                  </span>
                  {!scanning && (
                    <button
                      type="button"
                      onClick={() => handleRemovePhoto(p.id)}
                      className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-rose-600 text-white flex items-center justify-center cursor-pointer"
                      aria-label={`Remove photo ${idx + 1}`}
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Live Progress Bar for Photos */}
          {scanning && progress && (
            <div className="rounded-xl bg-indigo-50/90 dark:bg-teal-950/40 border border-indigo-200 dark:border-teal-500/30 px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-extrabold text-indigo-900 dark:text-teal-200">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    Scanning {progress.completedPhotos}/{progress.totalPhotos} photos
                    {progress.totalBatches > 1
                      ? ` (Batch ${progress.completedBatches}/${progress.totalBatches})`
                      : ''}
                  </span>
                </span>
                <span className="font-mono-tabular">
                  {progress.rowsSoFar.length} rows ready
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-indigo-200/70 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-indigo-600 dark:bg-teal-400 transition-all duration-200"
                  style={{
                    width: `${Math.max(
                      8,
                      Math.round(
                        (progress.completedPhotos / Math.max(1, progress.totalPhotos)) * 100
                      )
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-500/40 px-3 py-2 text-xs font-bold text-rose-800 dark:text-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Clean 3-Column Tab-Separated Plaintext Output */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-2">
                <span>Clean 3-Column Tab Output</span>
                {parsedOutput.rows.length > 0 && (
                  <span className="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 text-[11px] font-mono-tabular font-extrabold">
                    {parsedOutput.rows.length} rows · Qty {formatINR(parsedOutput.totalQty)}
                  </span>
                )}
              </div>
              {elapsedMs !== null && !scanning && (
                <span className="text-[11px] font-mono-tabular font-bold text-slate-500 dark:text-slate-400">
                  {elapsedMs < 1000 ? `${elapsedMs} ms` : `${(elapsedMs / 1000).toFixed(1)}s`}
                </span>
              )}
            </div>

            {outputTsv.trim().length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 px-2 py-1.5">
                <span className="text-[10px] font-black uppercase tracking-wide text-slate-500 dark:text-slate-400 pr-0.5 shrink-0">
                  All Item:
                </span>
                {[5, 10, 15, 20].map((m) => {
                  const code = `${activePrefixLetter}${m}`;
                  const isActive = bulkItemOverride === code;
                  return (
                    <button
                      key={code}
                      type="button"
                      disabled={scanning}
                      onClick={() => handleApplyBulkItem(code)}
                      className={`h-7 px-3 rounded-lg text-[11px] font-black font-mono-tabular transition-colors cursor-pointer disabled:opacity-50 shrink-0 ${
                        isActive
                          ? 'bg-indigo-600 dark:bg-teal-500 text-white shadow-xs'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-indigo-50 dark:hover:bg-teal-950/50'
                      }`}
                    >
                      {code}
                    </button>
                  );
                })}
                {bulkItemOverride && (
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={handleResetBulkItem}
                    className="h-7 px-2.5 ml-auto rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer shrink-0"
                  >
                    Reset
                  </button>
                )}
              </div>
            )}

            <textarea
              data-tsv-output="true"
              value={outputTsv}
              onChange={(e) => setOutputTsv(e.target.value)}
              rows={8}
              spellCheck={false}
              placeholder={`${activePrefixLetter}5\t53680\t89\n${activePrefixLetter}10\t41484\t`}
              className="w-full px-3 py-2.5 text-xs leading-5 font-mono-tabular rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-950 text-emerald-300 placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-teal-500 whitespace-pre overflow-x-auto [tab-size:10]"
            />

            {deletedBannerMsg && (
              <div className="flex items-center gap-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-500/40 px-3 py-2 text-xs font-extrabold text-emerald-800 dark:text-emerald-200">
                <Check className="w-4 h-4 shrink-0" />
                <span>{deletedBannerMsg}</span>
              </div>
            )}

            {!readOnly && onDeleteRowsFromSheet && sheetMatchInfo && !scanning && (
              <div className="rounded-xl bg-rose-50/90 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-500/40 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                {confirmDeleteOpen ? (
                  <>
                    <span className="text-xs font-extrabold text-rose-900 dark:text-rose-200">
                      {sheetMatchInfo.seller} ke {sheetMatchInfo.rowIds.length} saved rows ({sessionId}) delete karein?
                    </span>
                    <div className="flex items-center gap-1.5 ml-auto">
                      <button
                        type="button"
                        onClick={() => {
                          AppSounds.tap();
                          setConfirmDeleteOpen(false);
                        }}
                        className="h-7 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmDeleteSaved}
                        className="h-7 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-extrabold cursor-pointer"
                      >
                        Yes, Delete
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-[11px] font-bold text-rose-900 dark:text-rose-200 min-w-0">
                      <span className="font-black">Sheet me saved mila:</span>{' '}
                      {sheetMatchInfo.rowIds.length}/{parsedOutput.rows.length} rows ·{' '}
                      <span className="font-black uppercase">{sheetMatchInfo.seller}</span> · Qty{' '}
                      {formatINR(sheetMatchInfo.totalQty)}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        setConfirmDeleteOpen(true);
                      }}
                      className="h-7 inline-flex items-center gap-1 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-extrabold cursor-pointer shrink-0 ml-auto"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Delete {sheetMatchInfo.rowIds.length} Saved</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/95 space-y-2.5">
          {!readOnly && (
            <div className="flex items-center gap-2">
              <label
                htmlFor="kk-ai-scanner-seller-select"
                className="text-[11px] font-extrabold text-slate-600 dark:text-slate-300 shrink-0"
              >
                Seller Name:
              </label>
              <div className="relative flex-1 min-w-0">
                <select
                  id="kk-ai-scanner-seller-select"
                  value={sellerName}
                  onChange={(e) => {
                    AppSounds.tap();
                    setSellerName(e.target.value);
                    setConfirmDeleteOpen(false);
                  }}
                  className="w-full h-9 pl-3 pr-8 text-xs font-extrabold uppercase rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 appearance-none cursor-pointer"
                >
                  <option value="">
                    -- Select Seller ({uniqueSellerNames.length}) --
                  </option>
                  {uniqueSellerNames.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-500 dark:text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={parsedOutput.rows.length === 0}
              onClick={() => void handleCopyTsv()}
              className={`h-9 inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-extrabold border cursor-pointer disabled:opacity-40 transition-colors ${
                copied
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied (Excel Ready)' : 'Copy Tab Data'}</span>
            </button>

            {!readOnly && (
              <button
                type="button"
                disabled={parsedOutput.rows.length === 0 || scanning}
                onClick={handleAddToSheet}
                className="h-9 inline-flex items-center gap-1.5 px-4 rounded-xl text-xs font-extrabold text-white bg-gradient-to-r from-indigo-600 to-teal-600 hover:from-indigo-700 hover:to-teal-700 disabled:opacity-40 cursor-pointer shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  Add {parsedOutput.rows.length || ''} to {sessionId} Sheet
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
