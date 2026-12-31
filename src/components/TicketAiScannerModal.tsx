import {
  AlertCircle,
  Camera,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Loader2,
  Plus,
  Redo2,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Undo2,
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
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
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
  type ExtractedTicketRow,
  type TicketPrefixLetter,
} from '../utils/ticketTextExtractor';

interface QueuedPhoto {
  id: string;
  file: File;
  previewUrl: string;
  hasData?: boolean;
  failed?: boolean;
  extractedTsv?: string;
}

interface PasteDataSnapshot {
  rawTextInput: string;
  photos: QueuedPhoto[];
  bulkItemOverride: string;
  manualOutputTsv: string | null;
}

interface PasteHistoryState {
  undo: PasteDataSnapshot[];
  redo: PasteDataSnapshot[];
}

const MAX_PASTE_HISTORY = 40;

function combinePhotoTsvs(list: QueuedPhoto[]): string {
  return list
    .map((p) => (p.extractedTsv || '').trim())
    .filter(Boolean)
    .join('\n');
}

interface TicketAiScannerModalProps {
  open: boolean;
  onClose: () => void;
  sessionId: SessionId;
  availableNames: string[];
  readOnly?: boolean;
  authContext: AiScannerAuthContext;
  onAddEntriesToSheet: (entries: Array<Omit<TicketEntryRow, 'id'>>) => void;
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
  onAddEntriesToSheet,
}: TicketAiScannerModalProps) {
  const activePrefixLetter: TicketPrefixLetter = getSessionPrefixLetter(sessionId);

  const [rawTextInput, setRawTextInput] = useState('');
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const [photoTsv, setPhotoTsv] = useState('');
  const [manualOutputTsv, setManualOutputTsv] = useState<string | null>(null);
  const [sellerName, setSellerName] = useState('');
  const [bulkItemOverride, setBulkItemOverride] = useState('');
  const [pasteHistory, setPasteHistory] = useState<PasteHistoryState>({ undo: [], redo: [] });
  const pasteHistoryRef = useRef<PasteHistoryState>({ undo: [], redo: [] });
  pasteHistoryRef.current = pasteHistory;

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
  const [liveScanSec, setLiveScanSec] = useState(0);
  const [progress, setProgress] = useState<PhotoBatchProgress | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pasteNoticeMsg, setPasteNoticeMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pasteBoxRef = useRef<HTMLDivElement | null>(null);
  const isHarvestingPasteRef = useRef(false);
  const rawTextInputRef = useRef('');
  rawTextInputRef.current = rawTextInput;
  const photosRef = useRef<QueuedPhoto[]>([]);
  photosRef.current = photos;
  const scanningRef = useRef(false);
  scanningRef.current = scanning;
  const bulkItemOverrideRef = useRef('');
  bulkItemOverrideRef.current = bulkItemOverride;
  const manualOutputTsvRef = useRef<string | null>(null);
  manualOutputTsvRef.current = manualOutputTsv;
  const sellerManuallyChosenRef = useRef(false);
  const lastDetectedSignatureRef = useRef('');
  const lastTypingUndoTsRef = useRef<{ source: 'pasteBox' | 'outputBox'; ts: number }>({
    source: 'pasteBox',
    ts: 0,
  });
  const createdObjectUrlsRef = useRef<Set<string>>(new Set());

  const capturePasteSnapshot = useCallback((): PasteDataSnapshot => {
    return {
      rawTextInput: rawTextInputRef.current,
      photos: photosRef.current.map((p) => ({ ...p })),
      bulkItemOverride: bulkItemOverrideRef.current,
      manualOutputTsv: manualOutputTsvRef.current,
    };
  }, []);

  const snapshotsEqual = (a: PasteDataSnapshot, b: PasteDataSnapshot): boolean => {
    if (
      a.rawTextInput !== b.rawTextInput ||
      a.bulkItemOverride !== b.bulkItemOverride ||
      a.manualOutputTsv !== b.manualOutputTsv ||
      a.photos.length !== b.photos.length
    ) {
      return false;
    }
    for (let i = 0; i < a.photos.length; i++) {
      if (
        a.photos[i].id !== b.photos[i].id ||
        a.photos[i].extractedTsv !== b.photos[i].extractedTsv
      ) {
        return false;
      }
    }
    return true;
  };

  const pushUndoSnapshot = useCallback(
    (snapshot?: PasteDataSnapshot) => {
      const snap = snapshot ?? capturePasteSnapshot();
      const prev = pasteHistoryRef.current;
      const last = prev.undo[prev.undo.length - 1];
      const next: PasteHistoryState =
        last && snapshotsEqual(last, snap)
          ? prev.redo.length > 0
            ? { undo: prev.undo, redo: [] }
            : prev
          : {
              undo: [...prev.undo.slice(-(MAX_PASTE_HISTORY - 1)), snap],
              redo: [],
            };
      if (next !== prev) {
        pasteHistoryRef.current = next;
        setPasteHistory(next);
      }
    },
    [capturePasteSnapshot]
  );

  const restorePasteSnapshot = useCallback((snap: PasteDataSnapshot) => {
    rawTextInputRef.current = snap.rawTextInput;
    photosRef.current = snap.photos;
    bulkItemOverrideRef.current = snap.bulkItemOverride;
    manualOutputTsvRef.current = snap.manualOutputTsv;
    lastTypingUndoTsRef.current = { source: 'pasteBox', ts: 0 };

    setRawTextInput(snap.rawTextInput);
    setPhotos(snap.photos);
    setPhotoTsv(combinePhotoTsvs(snap.photos));
    setBulkItemOverride(snap.bulkItemOverride);
    setManualOutputTsv(snap.manualOutputTsv);
    if (pasteBoxRef.current) {
      pasteBoxRef.current.innerText = snap.rawTextInput;
    }
    setErrorMsg(null);
  }, []);

  const canUndo = pasteHistory.undo.length > 0;
  const canRedo = pasteHistory.redo.length > 0;

  const handleUndoPasteData = useCallback(() => {
    if (scanningRef.current) return;
    const prev = pasteHistoryRef.current;
    if (prev.undo.length === 0) return;
    const target = prev.undo[prev.undo.length - 1];
    const current = capturePasteSnapshot();
    const next: PasteHistoryState = {
      undo: prev.undo.slice(0, -1),
      redo: [...prev.redo.slice(-(MAX_PASTE_HISTORY - 1)), current],
    };
    pasteHistoryRef.current = next;
    setPasteHistory(next);
    AppSounds.tap();
    restorePasteSnapshot(target);
    setPasteNoticeMsg('Undo ho gaya.');
  }, [capturePasteSnapshot, restorePasteSnapshot]);

  const handleRedoPasteData = useCallback(() => {
    if (scanningRef.current) return;
    const prev = pasteHistoryRef.current;
    if (prev.redo.length === 0) return;
    const target = prev.redo[prev.redo.length - 1];
    const current = capturePasteSnapshot();
    const next: PasteHistoryState = {
      undo: [...prev.undo.slice(-(MAX_PASTE_HISTORY - 1)), current],
      redo: prev.redo.slice(0, -1),
    };
    pasteHistoryRef.current = next;
    setPasteHistory(next);
    AppSounds.tap();
    restorePasteSnapshot(target);
    setPasteNoticeMsg('Redo ho gaya.');
  }, [capturePasteSnapshot, restorePasteSnapshot]);

  // Keep contentEditable paste box synced when rawTextInput changes programmatically (Paste button / Clear / Undo / Redo / Add)
  useEffect(() => {
    if (isHarvestingPasteRef.current) return;
    const el = pasteBoxRef.current;
    if (!el) return;
    const currentDomText = (el.innerText || '').replace(/\r\n?/g, '\n').replace(/^\n$/, '');
    if (currentDomText !== rawTextInput) {
      el.innerText = rawTextInput;
    }
  }, [rawTextInput, open]);

  // Cleanup all tracked preview object URLs on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      for (const url of createdObjectUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      createdObjectUrlsRef.current.clear();
    };
  }, []);

  // Pre-warm Firebase ID token & AI serverless endpoint on mount and on scanner open so the first scan has 0ms cold start
  useEffect(() => {
    void auth.currentUser?.getIdToken().catch(() => {
      // Ignore silent pre-warm failure
    });
    warmAiTicketScanner(authContext);
  }, [open, authContext]);

  // Live elapsed timer during photo scan so user sees instant second-by-second feedback
  useEffect(() => {
    if (!scanning) {
      setLiveScanSec(0);
      return;
    }
    const startMs = Date.now();
    setLiveScanSec(0);
    const id = window.setInterval(() => {
      setLiveScanSec(Math.floor((Date.now() - startMs) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [scanning]);

  const rawTextExtraction = useMemo(() => {
    if (!rawTextInput.trim()) {
      return {
        rows: [] as ExtractedTicketRow[],
        tsv: '',
        lastPrefix: `${activePrefixLetter}5`,
        skippedLines: 0,
        detectedSellers: [] as string[],
        lastSellerName: '',
      };
    }
    return extractTicketsToTsv(rawTextInput, {
      prefixLetter: activePrefixLetter,
      initialPrefix: `${activePrefixLetter}5`,
      knownNames: uniqueSellerNames,
    });
  }, [rawTextInput, activePrefixLetter, uniqueSellerNames]);

  const computeBaseTsv = useCallback(
    (textVal: string, photoVal: string) => {
      const parts: string[] = [];
      let carryPrefix = `${activePrefixLetter}5`;
      if (textVal.trim().length > 0) {
        const textRes = extractTicketsToTsv(textVal, {
          prefixLetter: activePrefixLetter,
          initialPrefix: carryPrefix,
          knownNames: uniqueSellerNames,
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
    [activePrefixLetter, uniqueSellerNames]
  );

  // Compute unified output synchronously during render whenever text, photoTsv, prefix, or bulk override changes
  // (unless a manual output textarea edit is active). Guarantees rawTextInput and outputTsv never fall out of sync.
  const autoOutput = useMemo(() => {
    const hasText = rawTextInput.trim().length > 0;
    const hasPhotoTsv = photoTsv.trim().length > 0;
    if (!hasText && !hasPhotoTsv) {
      return { tsv: '', ms: null as number | null };
    }
    const t0 = performance.now();
    const baseTsv = computeBaseTsv(rawTextInput, photoTsv);
    const tsv = bulkItemOverride ? applyBulkItemToTsv(baseTsv, bulkItemOverride) : baseTsv;
    const ms =
      hasText && !hasPhotoTsv && !scanning
        ? Math.max(1, Math.round(performance.now() - t0))
        : null;
    return { tsv, ms };
  }, [rawTextInput, photoTsv, computeBaseTsv, bulkItemOverride, scanning]);

  const outputTsv = manualOutputTsv !== null ? manualOutputTsv : autoOutput.tsv;
  const displayElapsedMs =
    manualOutputTsv === null &&
    rawTextInput.trim().length > 0 &&
    photoTsv.trim().length === 0 &&
    !scanning
      ? autoOutput.ms
      : elapsedMs;

  // Parse final editable outputTsv cleanly for live row count & ticket count preview + Sheet Add.
  // Preserves exact custom item codes (e.g. E10, E25, M10) when rows are already clean 3-column TSV,
  // and preserves auto-detected seller names from pasted text (or explicit 4-column TSV).
  const parsedOutput = useMemo(() => {
    if (!outputTsv.trim()) {
      return {
        rows: [] as Array<{ prefix: string; number: string; range: string; sellerName: string }>,
        totalQty: 0,
      };
    }
    const rawRows: Array<{ prefix: string; number: string; range: string; sellerName: string }> = [];
    const lines = outputTsv.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const strictMatch = trimmed.match(/^([A-Z]{1,2}\d{1,3})\t(\d{5})\t(\d*)$/i);
      if (strictMatch) {
        rawRows.push({
          prefix: strictMatch[1].toUpperCase(),
          number: strictMatch[2],
          range: strictMatch[3] || '',
          sellerName: '',
        });
      } else {
        const res = extractTicketsToTsv(trimmed, {
          prefixLetter: activePrefixLetter,
          initialPrefix: bulkItemOverride || `${activePrefixLetter}5`,
          knownNames: uniqueSellerNames,
        });
        for (const r of res.rows) {
          rawRows.push({
            prefix: r.prefix,
            number: r.number,
            range: r.range,
            sellerName: (r.sellerName || '').trim().toUpperCase(),
          });
        }
      }
    }

    const fallbackPhotoSeller =
      rawTextExtraction.lastSellerName ||
      (rawTextExtraction.detectedSellers.length === 1
        ? rawTextExtraction.detectedSellers[0]
        : '');
    const isAutoSyncedOutput = manualOutputTsv === null;
    const rows = rawRows.map((r, idx) => {
      if (r.sellerName) return r;
      if (isAutoSyncedOutput) {
        const fromTextRow =
          idx < rawTextExtraction.rows.length
            ? (rawTextExtraction.rows[idx].sellerName || '').trim().toUpperCase()
            : '';
        return {
          ...r,
          sellerName: fromTextRow || fallbackPhotoSeller,
        };
      }
      if (rawTextExtraction.detectedSellers.length === 1) {
        return { ...r, sellerName: rawTextExtraction.detectedSellers[0] };
      }
      return r;
    });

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
  }, [
    outputTsv,
    manualOutputTsv,
    activePrefixLetter,
    bulkItemOverride,
    uniqueSellerNames,
    rawTextExtraction,
  ]);

  const detectedRowSellers = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const r of parsedOutput.rows) {
      const s = (r.sellerName || '').trim().toUpperCase();
      if (s && !seen.has(s)) {
        seen.add(s);
        list.push(s);
      }
    }
    if (list.length > 0) return list;
    return rawTextExtraction.detectedSellers;
  }, [parsedOutput.rows, rawTextExtraction.detectedSellers]);

  const detectedSignature = detectedRowSellers.join('|');

  useEffect(() => {
    if (detectedSignature === lastDetectedSignatureRef.current) {
      return;
    }
    lastDetectedSignatureRef.current = detectedSignature;
    if (detectedRowSellers.length === 1) {
      sellerManuallyChosenRef.current = false;
      setSellerName(detectedRowSellers[0]);
      setErrorMsg((prev) => (prev?.includes('Seller Name') ? null : prev));
    } else if (detectedRowSellers.length > 1) {
      sellerManuallyChosenRef.current = false;
      setSellerName('');
      setErrorMsg((prev) => (prev?.includes('Seller Name') ? null : prev));
    } else if (!sellerManuallyChosenRef.current) {
      setSellerName('');
    }
  }, [detectedSignature, detectedRowSellers]);

  const allRowsHaveDetectedSeller =
    parsedOutput.rows.length > 0 && parsedOutput.rows.every((r) => Boolean(r.sellerName));
  const hasAutoDetectedSeller =
    !sellerManuallyChosenRef.current &&
    (allRowsHaveDetectedSeller ||
      (detectedRowSellers.length === 1 && parsedOutput.rows.length > 0));
  const needsSellerSelection =
    parsedOutput.rows.length > 0 && !sellerName.trim() && !allRowsHaveDetectedSeller;

  // Separate Text vs Photo breakdown so user sees exact Text count, Photo count, and Total
  const sourceBreakdown = useMemo(() => {
    const sumRows = (rows: Array<{ prefix: string; number: string; range: string }>) => {
      let qty = 0;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const effPrefix = bulkItemOverride || r.prefix;
        const calc = computeRowQtyAndRange({
          id: `brk_${i}`,
          name: '',
          item: effPrefix,
          start: r.number,
          end: r.range,
          qtyOverride: '',
          rangeOverride: '',
        });
        qty += calc.qty;
      }
      return { rows: rows.length, qty };
    };

    const carryPrefix = rawTextExtraction.lastPrefix || `${activePrefixLetter}5`;
    let textStats = { count: 0, qty: 0 };
    if (rawTextInput.trim().length > 0) {
      const sum = sumRows(rawTextExtraction.rows);

      // Count copied messages/blocks (e.g., 8 WhatsApp messages) rather than ticket row count
      const waHeaderRegex =
        /^\s*\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\]?(?:\s|$)/gim;
      const waMatches = rawTextInput.match(waHeaderRegex);
      let msgCount = 0;
      if (waMatches && waMatches.length > 0) {
        msgCount = waMatches.length;
        const firstIdx = rawTextInput.search(waHeaderRegex);
        if (firstIdx > 0 && /\d{5}/.test(rawTextInput.slice(0, firstIdx))) {
          msgCount += 1;
        }
      } else {
        const blocksWithTickets = rawTextInput
          .trim()
          .split(/\n\s*\n+/)
          .filter((blk) => /\d{5}/.test(blk));
        msgCount = blocksWithTickets.length > 0 ? blocksWithTickets.length : 1;
      }

      textStats = { count: msgCount, qty: sum.qty };
    }

    let photoStats = { qty: 0 };
    if (photoTsv.trim().length > 0) {
      const photoRes = extractTicketsToTsv(photoTsv, {
        prefixLetter: activePrefixLetter,
        initialPrefix: carryPrefix,
      });
      photoStats = { qty: sumRows(photoRes.rows).qty };
    }

    return { text: textStats, photo: photoStats };
  }, [rawTextInput, rawTextExtraction, photoTsv, activePrefixLetter, bulkItemOverride]);

  const handleApplyBulkItem = (code: string) => {
    AppSounds.tap();
    pushUndoSnapshot();
    setErrorMsg(null);
    manualOutputTsvRef.current = null;
    setManualOutputTsv(null);
    bulkItemOverrideRef.current = code;
    setBulkItemOverride(code);
  };

  const handleResetBulkItem = () => {
    AppSounds.tap();
    pushUndoSnapshot();
    setErrorMsg(null);
    manualOutputTsvRef.current = null;
    setManualOutputTsv(null);
    bulkItemOverrideRef.current = '';
    setBulkItemOverride('');
  };

  const failedPhotos = useMemo(
    () => photos.filter((p) => p.failed === true || p.hasData !== true),
    [photos]
  );

  const runPhotoScan = useCallback(
    async (targetPhotos: QueuedPhoto[], basePhotosSnapshot?: QueuedPhoto[]) => {
      const currentList = basePhotosSnapshot ?? photosRef.current;
      if (targetPhotos.length === 0) {
        setPhotoTsv(combinePhotoTsvs(currentList));
        return;
      }
      const cappedTargets = targetPhotos.slice(0, MAX_SCANNER_PHOTOS);
      const targetFiles = cappedTargets.map((p) => p.file);
      const scannedIds = cappedTargets.map((p) => p.id);

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setScanning(true);
      setErrorMsg(null);
      setBulkItemOverride('');
      setProgress({
        completedPhotos: 0,
        totalPhotos: scannedIds.length,
        completedBatches: 0,
        totalBatches: scannedIds.length,
        rowsSoFar: [],
        tsvSoFar: '',
        failedBatches: 0,
      });

      const applyScanSnapshot = (
        hasDataFlags?: boolean[],
        failedFlags?: boolean[],
        perPhotoTsvs?: string[],
        isFinal = false
      ): QueuedPhoto[] => {
        const idxById = new Map<string, number>();
        for (let i = 0; i < scannedIds.length; i++) {
          idxById.set(scannedIds[i], i);
        }
        const sourceList = photosRef.current.length > 0 ? photosRef.current : currentList;
        const updatedList = sourceList.map((p) => {
          const idx = idxById.get(p.id);
          if (idx === undefined) return p;
          const nextTsv =
            perPhotoTsvs && idx < perPhotoTsvs.length ? perPhotoTsvs[idx] : p.extractedTsv;
          const nextFailed =
            failedFlags && idx < failedFlags.length ? Boolean(failedFlags[idx]) : p.failed;
          const nextHasData =
            hasDataFlags && idx < hasDataFlags.length
              ? Boolean(hasDataFlags[idx])
              : isFinal
                ? Boolean((nextTsv || '').trim())
                : p.hasData;
          return {
            ...p,
            extractedTsv: nextTsv,
            failed: nextFailed,
            hasData: nextHasData,
          };
        });
        photosRef.current = updatedList;
        setPhotos(updatedList);
        manualOutputTsvRef.current = null;
        setManualOutputTsv(null);
        setPhotoTsv(combinePhotoTsvs(updatedList));
        if (isFinal) {
          const updatedById = new Map(updatedList.map((p) => [p.id, p]));
          const patchSnap = (snap: PasteDataSnapshot): PasteDataSnapshot => {
            let changed = false;
            const nextPhotos = snap.photos.map((p) => {
              const newer = updatedById.get(p.id);
              if (newer && newer !== p) {
                changed = true;
                return { ...newer };
              }
              return p;
            });
            return changed ? { ...snap, photos: nextPhotos } : snap;
          };
          setPasteHistory((prev) => ({
            undo: prev.undo.map(patchSnap),
            redo: prev.redo.map(patchSnap),
          }));
        }
        return updatedList;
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
            if (prog.photoTsvs || prog.photoHasData || prog.photoFailed) {
              applyScanSnapshot(prog.photoHasData, prog.photoFailed, prog.photoTsvs, false);
            }
          },
        });

        if (controller.signal.aborted) return;

        const updatedAll = applyScanSnapshot(
          result.photoHasData,
          result.photoFailed,
          result.photoTsvs,
          true
        );
        setElapsedMs(Math.max(1, Math.round(performance.now() - startedAt)));

        const failedNumbers: string[] = [];
        const zeroRowNumbers: string[] = [];
        updatedAll.forEach((p, i) => {
          if (p.failed === true) failedNumbers.push(`#${i + 1}`);
          else if (p.hasData === false) zeroRowNumbers.push(`#${i + 1}`);
        });

        const totalCombinedTsv = combinePhotoTsvs(updatedAll);
        if (failedNumbers.length > 0) {
          const detail = result.errors[0] ? ` (${result.errors[0]})` : '';
          setErrorMsg(
            `${failedNumbers.length} photo fail hue (${failedNumbers.join(', ')})${detail} — sirf fail photo dobara scan karne ke liye "Re-Scan Failed" dabayein.`
          );
        } else if (!totalCombinedTsv.trim()) {
          setErrorMsg('Photo me koi 5-digit ticket number nahi mila.');
        } else if (zeroRowNumbers.length > 0) {
          setErrorMsg(
            `${zeroRowNumbers.length} photo me data nahi mila (${zeroRowNumbers.join(', ')}) — unhein dobara scan karne ke liye "Re-Scan Failed" dabayein.`
          );
        } else {
          setErrorMsg(null);
          AppSounds.success();
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Photo scan failed.';
        // Mark targeted photos as failed so user can immediately retry just those
        const targetIdSet = new Set(scannedIds);
        const marked = photosRef.current.map((p) =>
          targetIdSet.has(p.id) ? { ...p, failed: true, hasData: false } : p
        );
        photosRef.current = marked;
        setPhotos(marked);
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
    (incoming: File[], autoScan: boolean, skipUndoSnapshot = false) => {
      const imageFiles = incoming.filter(
        (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name)
      );
      if (imageFiles.length === 0) return;

      const remainingSlots = Math.max(0, MAX_SCANNER_PHOTOS - photosRef.current.length);
      if (remainingSlots === 0) {
        setErrorMsg(`Ek sath maximum ${MAX_SCANNER_PHOTOS} photos add kar sakte hain.`);
        return;
      }

      if (!skipUndoSnapshot) {
        pushUndoSnapshot();
      }
      manualOutputTsvRef.current = null;
      setManualOutputTsv(null);

      const accepted = imageFiles.slice(0, remainingSlots);
      const nextQueued: QueuedPhoto[] = accepted.map((file, idx) => {
        const previewUrl = URL.createObjectURL(file);
        createdObjectUrlsRef.current.add(previewUrl);
        return {
          id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
          file,
          previewUrl,
          failed: false,
          extractedTsv: '',
        };
      });

      const combined = [...photosRef.current, ...nextQueued];
      photosRef.current = combined;
      setPhotos(combined);
      setErrorMsg(
        imageFiles.length > remainingSlots
          ? `Sirf pehle ${MAX_SCANNER_PHOTOS} photos liye gaye.`
          : null
      );

      if (autoScan) {
        // If another scan was still in flight, scan all photos that haven't finished yet
        // (preserving already-completed photos); otherwise scan ONLY the newly added photos.
        const toScan = scanningRef.current
          ? combined.filter((p) => p.hasData !== true && p.failed !== true)
          : nextQueued;
        void runPhotoScan(toScan.length > 0 ? toScan : nextQueued, combined);
      }
    },
    [pushUndoSnapshot, runPhotoScan]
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
    pushUndoSnapshot();
    manualOutputTsvRef.current = null;
    setManualOutputTsv(null);
    const nextPhotos = photosRef.current.filter((p) => p.id !== photoId);
    photosRef.current = nextPhotos;
    setPhotos(nextPhotos);
    if (nextPhotos.length === 0) {
      setPhotoTsv('');
      setProgress(null);
      setErrorMsg(null);
    } else {
      setPhotoTsv(combinePhotoTsvs(nextPhotos));
      if (!nextPhotos.some((p) => p.failed === true)) {
        setErrorMsg(null);
      }
    }
  };

  const handleClearAll = () => {
    AppSounds.tap();
    pushUndoSnapshot();
    abortRef.current?.abort();
    setScanning(false);
    manualOutputTsvRef.current = null;
    rawTextInputRef.current = '';
    photosRef.current = [];
    bulkItemOverrideRef.current = '';
    sellerManuallyChosenRef.current = false;
    lastDetectedSignatureRef.current = '';
    setPhotos([]);
    setRawTextInput('');
    setPhotoTsv('');
    setManualOutputTsv(null);
    setBulkItemOverride('');
    setSellerName('');
    setProgress(null);
    setElapsedMs(null);
    setErrorMsg(null);
    setPasteNoticeMsg(null);
  };

  const isOnlyImageFilename = (text: string): boolean => {
    const t = text.trim();
    if (!t) return true;
    // Ignore bare image filenames/URLs that iOS/macOS sometimes attach alongside copied photos
    return (
      (/^[^\n]{1,160}\.(?:jpe?g|png|webp|heic|heif|gif)$/i.test(t) ||
        /^(?:https?:\/\/|file:\/\/|webkit-fake-url:\/\/)[^\s]+$/i.test(t)) &&
      !/\d{5}/.test(t)
    );
  };

  const extractCleanTextFromNode = (root: Node): string => {
    const BLOCK_TAGS = new Set([
      'DIV',
      'P',
      'LI',
      'TR',
      'SECTION',
      'ARTICLE',
      'HEADER',
      'FOOTER',
      'H1',
      'H2',
      'H3',
      'H4',
      'H5',
      'H6',
      'BLOCKQUOTE',
      'PRE',
    ]);
    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'IMG', 'SVG']);
    const pieces: string[] = [];
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const val = node.nodeValue || '';
        if (val) pieces.push(val);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as Element;
      const tag = el.tagName.toUpperCase();
      if (SKIP_TAGS.has(tag)) return;
      if (tag === 'BR') {
        pieces.push('\n');
        return;
      }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock && pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
        pieces.push('\n');
      }
      for (let i = 0; i < el.childNodes.length; i++) {
        walk(el.childNodes[i]);
      }
      if (isBlock && pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
        pieces.push('\n');
      }
    };
    walk(root);
    return pieces
      .join('')
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };

  const extractCleanTextFromHtml = (html: string): string => {
    if (!html || !html.trim()) return '';
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      return doc.body ? extractCleanTextFromNode(doc.body) : '';
    } catch {
      return '';
    }
  };

  const mergeUniqueTextChunks = (chunks: string[], hasImages: boolean): string => {
    const kept: string[] = [];
    for (const raw of chunks) {
      const cleaned = raw.replace(/\r\n?/g, '\n').trim();
      if (!cleaned) continue;
      if (hasImages && isOnlyImageFilename(cleaned)) continue;
      if (kept.some((existing) => existing === cleaned || existing.includes(cleaned))) {
        continue;
      }
      // If the new chunk is a superset of an already-kept shorter chunk, replace the shorter one
      const subsetIdx = kept.findIndex((existing) => cleaned.includes(existing));
      if (subsetIdx >= 0) {
        kept[subsetIdx] = cleaned;
      } else {
        kept.push(cleaned);
      }
    }
    return kept.join('\n');
  };

  const readDataTransferStringWithTimeout = (
    item: DataTransferItem,
    timeoutMs = 250
  ): Promise<string> =>
    new Promise<string>((resolve) => {
      let settled = false;
      const done = (val: string) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(val);
      };
      const timer = window.setTimeout(() => done(''), timeoutMs);
      try {
        item.getAsString((str) => done(str || ''));
      } catch {
        done('');
      }
    });

  const dataUriToImageFile = (src: string, idx: number, prefix = 'pasted_html'): File | null => {
    const match = src.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) return null;
    try {
      const mimeType = match[1].toLowerCase();
      const b64 = match[2].replace(/\s+/g, '');
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const ext = mimeType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
      return new File([bytes], `${prefix}_${Date.now()}_${idx}.${ext}`, { type: mimeType });
    } catch {
      return null;
    }
  };

  const extractDataUriImagesFromHtml = (html: string, startIndex: number): File[] => {
    if (!html || !html.includes('data:image/')) return [];
    const extracted: File[] = [];
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const imgs = doc.querySelectorAll('img[src^="data:image/"]');
      imgs.forEach((img) => {
        const file = dataUriToImageFile(
          img.getAttribute('src') || '',
          startIndex + extracted.length + 1
        );
        if (file) extracted.push(file);
      });
    } catch {
      // Ignore malformed HTML / base64
    }
    return extracted;
  };

  const extractAllImagesFromHtmlAsync = async (html: string, startIndex: number): Promise<File[]> => {
    if (!html || !/<img\b/i.test(html)) return [];
    const extracted: File[] = [];
    const blobCache = new Map<string, Blob | null>();
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const imgs = Array.from(doc.querySelectorAll('img[src]'));
      for (const img of imgs) {
        const src = (img.getAttribute('src') || '').trim();
        if (!src) continue;
        if (src.startsWith('data:image/')) {
          const f = dataUriToImageFile(src, startIndex + extracted.length + 1);
          if (f) extracted.push(f);
        } else if (src.startsWith('blob:')) {
          try {
            let blob = blobCache.get(src);
            if (blob === undefined) {
              const res = await fetch(src);
              const fetched = await res.blob();
              blob = fetched && fetched.size > 0 ? fetched : null;
              blobCache.set(src, blob);
            }
            if (blob && blob.size > 0) {
              const mime = blob.type.toLowerCase().startsWith('image/') ? blob.type : 'image/png';
              const ext = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
              extracted.push(
                new File([blob], `pasted_blob_${Date.now()}_${startIndex + extracted.length + 1}.${ext}`, {
                  type: mime,
                })
              );
            }
          } catch {
            blobCache.set(src, null);
          }
        }
      }
    } catch {
      // Ignore malformed HTML
    }
    return extracted;
  };

  const imageElementToBlob = async (img: HTMLImageElement): Promise<Blob | null> => {
    const src = (img.getAttribute('src') || img.src || '').trim();
    if (!src) return null;

    if (src.startsWith('data:image/')) {
      const f = dataUriToImageFile(src, 1, 'pasted_dom');
      return f ? f : null;
    }

    if (src.startsWith('blob:')) {
      try {
        const res = await fetch(src);
        const blob = await res.blob();
        if (blob && blob.size > 0) {
          return blob;
        }
      } catch {
        // Fall through to canvas recovery below
      }
    }

    // Fallback: wait for DOM <img> to decode (recovers webkit-fake-url:// or iOS pasteboard images)
    // Use generous 3000ms timeout + img.decode() so pasting 20-30 photos on iPhone never times out!
    try {
      if (!img.complete || img.naturalWidth === 0) {
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            resolve();
          };
          const timer = window.setTimeout(done, 3000);
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
          if (typeof img.decode === 'function') {
            void img.decode().then(done).catch(() => {
              // Wait for load/error or timer fallback
            });
          }
        });
      }
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
        const scale = Math.min(1, 1024 / maxDim);
        const canvas = document.createElement('canvas');
        try {
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const blob = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.82)
            );
            if (blob && blob.size > 0) {
              return blob;
            }
          }
        } finally {
          // Immediately free iOS Safari GPU canvas backing memory so 25-50 pasted photos never OOM
          canvas.width = 0;
          canvas.height = 0;
        }
      }
    } catch {
      // Ignore tainted canvas / unreadable image
    }
    return null;
  };

  /**
   * Convert pasted DOM <img> elements safely (max 2 concurrent) while caching decoded Blobs by src.
   * Guarantees every <img> element (including repeated identical photos sharing a blob/webkit-fake-url)
   * produces its own fresh File without hitting iOS Safari's canvas memory limit or 600ms timeout.
   */
  const harvestDomImagesSafe = async (imgs: HTMLImageElement[], startIndex = 1): Promise<File[]> => {
    if (imgs.length === 0) return [];
    const results: Array<File | null> = new Array(imgs.length).fill(null);
    const blobBySrc = new Map<string, Promise<Blob | null>>();
    const nowTs = Date.now();
    let cursor = 0;

    const worker = async () => {
      while (cursor < imgs.length) {
        const idx = cursor++;
        const img = imgs[idx];
        const src = (img.getAttribute('src') || img.src || '').trim();
        let blobPromise = src ? blobBySrc.get(src) : undefined;
        if (!blobPromise) {
          blobPromise = imageElementToBlob(img);
          if (src) blobBySrc.set(src, blobPromise);
        }
        const blob = await blobPromise;
        if (blob && blob.size > 0) {
          const mime =
            blob.type && blob.type.toLowerCase().startsWith('image/') ? blob.type : 'image/jpeg';
          const ext = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'jpg';
          results[idx] = new File([blob], `pasted_dom_${nowTs}_${startIndex + idx}.${ext}`, {
            type: mime,
          });
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(2, imgs.length) }, () => worker()));
    return results.filter((f): f is File => f !== null);
  };

  const getImageFileFingerprint = async (f: File): Promise<string> => {
    try {
      const tailStart = Math.max(0, f.size - 64);
      const [headBuf, tailBuf] = await Promise.all([
        f.slice(0, 64).arrayBuffer(),
        f.slice(tailStart, f.size).arrayBuffer(),
      ]);
      const headArr = Array.from(new Uint8Array(headBuf)).join(',');
      const tailArr = Array.from(new Uint8Array(tailBuf)).join(',');
      return `${f.size}|${headArr}|${tailArr}`;
    } catch {
      return `${f.name}_${f.size}_${f.type}_${f.lastModified}`;
    }
  };

  /**
   * Merge image lists obtained from multiple clipboard representations of the SAME paste event
   * (e.g. clipboardData.items, clipboardData.files, text/html <img>, contentEditable DOM <img>)
   * WITHOUT dropping genuinely repeated identical photos pasted by the user.
   * Each individual source preserves its own duplicate multiplicity; across sources we take
   * the max multiplicity per photo fingerprint so 1 pasted photo stays 1, while 2 identical
   * pasted photos stay 2.
   */
  const mergeImageSourcesPreservingDuplicates = async (sources: File[][]): Promise<File[]> => {
    const nonEmpty = sources.filter((s) => s.length > 0);
    if (nonEmpty.length === 0) return [];
    if (nonEmpty.length === 1) return nonEmpty[0];

    const fpLists = await Promise.all(
      nonEmpty.map((list) => Promise.all(list.map((f) => getImageFileFingerprint(f))))
    );

    // Start from the richest source (most images; ties favor earlier higher-priority source)
    let richestIdx = 0;
    for (let i = 1; i < nonEmpty.length; i++) {
      if (nonEmpty[i].length > nonEmpty[richestIdx].length) {
        richestIdx = i;
      }
    }

    const result: File[] = [...nonEmpty[richestIdx]];
    const keptCountByFp = new Map<string, number>();
    for (const fp of fpLists[richestIdx]) {
      keptCountByFp.set(fp, (keptCountByFp.get(fp) || 0) + 1);
    }

    for (let sIdx = 0; sIdx < nonEmpty.length; sIdx++) {
      if (sIdx === richestIdx) continue;
      const srcFiles = nonEmpty[sIdx];
      const srcFps = fpLists[sIdx];
      const seenInSrc = new Map<string, number>();
      for (let i = 0; i < srcFiles.length; i++) {
        const fp = srcFps[i];
        const nextSeen = (seenInSrc.get(fp) || 0) + 1;
        seenInSrc.set(fp, nextSeen);
        const alreadyKept = keptCountByFp.get(fp) || 0;
        if (nextSeen > alreadyKept) {
          result.push(srcFiles[i]);
          keptCountByFp.set(fp, alreadyKept + 1);
        }
      }
    }

    return result;
  };

  const isAppleTouchBrowser = (): boolean => {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return (
      /iPad|iPhone|iPod/i.test(ua) ||
      (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)
    );
  };

  const handlePasteEvent = (e: ClipboardEvent<HTMLDivElement>) => {
    // Allow normal editing inside the bottom TSV output textarea
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.dataset?.tsvOutput === 'true') {
      return;
    }

    const prePasteSnapshot = capturePasteSnapshot();
    const isInsidePasteBox = Boolean(targetEl?.closest('[data-paste-box="true"]'));

    // Synchronously read clipboard text/HTML FIRST (before preventDefault / blur) so iOS WebKit never drops it
    const syncPlain = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    const syncHtml = e.clipboardData?.getData('text/html') || '';

    const isImageFile = (f: File | null): f is File =>
      Boolean(
        f &&
          (f.type.toLowerCase().startsWith('image/') ||
            /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name))
      );

    // Keep each clipboard representation separate (NEVER drop duplicate identical photos within a source!)
    const itemImages: File[] = [];
    const fileListImages: File[] = [];
    const syncHtmlDataUriImages: File[] = [];

    const plainItemPromises: Array<Promise<string>> = [];
    const htmlItemPromises: Array<Promise<string>> = [];
    const items = e.clipboardData?.items;

    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const mime = (it.type || '').toLowerCase();
        if (it.kind === 'file' && (mime.startsWith('image/') || !mime)) {
          const f = it.getAsFile();
          if (f && (mime.startsWith('image/') || isImageFile(f))) itemImages.push(f);
        } else if (it.kind === 'string' && mime.startsWith('text/plain')) {
          plainItemPromises.push(readDataTransferStringWithTimeout(it));
        } else if (it.kind === 'string' && mime.startsWith('text/html')) {
          htmlItemPromises.push(readDataTransferStringWithTimeout(it));
        }
      }
    }

    if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
      for (let i = 0; i < e.clipboardData.files.length; i++) {
        const f = e.clipboardData.files[i];
        if (isImageFile(f)) fileListImages.push(f);
      }
    }

    if (syncHtml.includes('data:image/')) {
      for (const imgFile of extractDataUriImagesFromHtml(syncHtml, 0)) {
        if (isImageFile(imgFile)) syncHtmlDataUriImages.push(imgFile);
      }
    }

    const hasSyncImages =
      itemImages.length > 0 || fileListImages.length > 0 || syncHtmlDataUriImages.length > 0;

    // CRITICAL iOS Safari fix:
    // When pasting mixed WhatsApp text + photos into a contentEditable box on iOS Safari,
    // WebKit omits photos from e.clipboardData.files when text comes first — ONLY an un-prevented
    // native paste inserts ALL UIPasteboard.general.items (both text AND <img src="blob:...">)
    // into the contentEditable DOM! Let Safari insert natively, then harvest every <img> + clean text.
    const shouldLetNativeDomPasteRun =
      isInsidePasteBox && (isAppleTouchBrowser() || (!hasSyncImages && /<img\b/i.test(syncHtml)));

    if (shouldLetNativeDomPasteRun) {
      isHarvestingPasteRef.current = true;
      const asyncStringsPromise = Promise.all([
        Promise.all(plainItemPromises),
        Promise.all(htmlItemPromises),
      ]);

      window.setTimeout(() => {
        void (async () => {
          try {
            const el = pasteBoxRef.current;
            const [plainChunks, htmlChunks] = await asyncStringsPromise;
            const domImages: File[] = [];

            if (el) {
              // Wait briefly for iOS Safari to finish inserting ALL 20-30 <img> nodes into the DOM
              let prevImgCount = el.querySelectorAll('img').length;
              if (prevImgCount >= 4 || prevImgCount === 0) {
                for (let waitRound = 0; waitRound < 4; waitRound++) {
                  await new Promise<void>((r) => window.setTimeout(r, 90));
                  const nextImgCount = el.querySelectorAll('img').length;
                  if (nextImgCount === prevImgCount) break;
                  prevImgCount = nextImgCount;
                }
              }

              const imgs = Array.from(el.querySelectorAll('img'));
              const harvested = await harvestDomImagesSafe(imgs, 1);
              domImages.push(...harvested);
              for (const img of imgs) {
                img.remove();
              }

              // Catch any late-inserted <img> that appeared while the first batch was converting
              const lateImgs = Array.from(el.querySelectorAll('img'));
              if (lateImgs.length > 0) {
                const lateHarvested = await harvestDomImagesSafe(lateImgs, domImages.length + 1);
                domImages.push(...lateHarvested);
                for (const img of lateImgs) {
                  img.remove();
                }
              }
            }

            const htmlImageLists: File[][] = [];
            const allHtmlSources = [syncHtml, ...htmlChunks].filter(Boolean);
            for (const h of allHtmlSources) {
              if (/<img\b/i.test(h)) {
                const found = await extractAllImagesFromHtmlAsync(h, domImages.length);
                if (found.length > 0) htmlImageLists.push(found);
              }
            }

            // On iOS Safari native DOM paste, DOM <img> elements already contain every pasted photo
            // (including genuine identical duplicates!). Prefer domImages directly when it has at least
            // as many images as clipboardData.items/files/html so canvas-reencoded webkit-fake-url images
            // never double-count against clipboardData.items.
            const maxNonDomCount = Math.max(
              itemImages.length,
              fileListImages.length,
              syncHtmlDataUriImages.length,
              ...htmlImageLists.map((l) => l.length),
              0
            );
            const allImages =
              domImages.length > 0 && domImages.length >= maxNonDomCount
                ? domImages
                : await mergeImageSourcesPreservingDuplicates([
                    itemImages,
                    fileListImages,
                    syncHtmlDataUriImages,
                    ...htmlImageLists,
                  ]);
            const hasAnyImages = allImages.length > 0;

            const domText = el ? extractCleanTextFromNode(el) : '';
            const extraText = mergeUniqueTextChunks(
              [...plainChunks, syncPlain, ...allHtmlSources.map((h) => extractCleanTextFromHtml(h))],
              hasAnyImages
            );

            // Combine DOM text (which already includes any prior text in box + newly pasted text)
            // with any extra clipboard text that DOM might have missed, without duplicating.
            const finalText = mergeUniqueTextChunks(
              [domText, extraText].filter(Boolean),
              hasAnyImages
            );

            if (el) {
              el.innerText = finalText;
            }
            isHarvestingPasteRef.current = false;

            if (finalText !== prePasteSnapshot.rawTextInput || hasAnyImages) {
              pushUndoSnapshot(prePasteSnapshot);
            }
            manualOutputTsvRef.current = null;
            setManualOutputTsv(null);
            rawTextInputRef.current = finalText;
            setRawTextInput(finalText);
            if (errorMsg && !hasAnyImages) setErrorMsg(null);

            if (allImages.length > 0) {
              enqueuePhotoFiles(allImages, true, true);
              if (!finalText) {
                window.setTimeout(() => {
                  if (document.activeElement instanceof HTMLElement) {
                    document.activeElement.blur();
                  }
                }, 40);
              }
            }
          } catch {
            isHarvestingPasteRef.current = false;
          }
        })();
      }, 60);
      return;
    }

    // Standard path (Desktop/Android Chrome, or pasting outside the paste box)
    if (
      isInsidePasteBox ||
      hasSyncImages ||
      plainItemPromises.length > 1 ||
      syncPlain.trim().length > 0
    ) {
      e.preventDefault();

      void Promise.all([Promise.all(plainItemPromises), Promise.all(htmlItemPromises)]).then(
        async ([plainChunks, htmlChunks]) => {
          const htmlImageLists: File[][] = [];
          const allHtmlSources = [syncHtml, ...htmlChunks].filter(Boolean);
          for (const h of allHtmlSources) {
            if (/<img\b/i.test(h)) {
              const found = await extractAllImagesFromHtmlAsync(h, 0);
              if (found.length > 0) htmlImageLists.push(found);
            }
          }

          const allImages = await mergeImageSourcesPreservingDuplicates([
            itemImages,
            fileListImages,
            syncHtmlDataUriImages,
            ...htmlImageLists,
          ]);
          const hasAnyImages = allImages.length > 0;
          const candidateTexts: string[] = [
            ...plainChunks,
            syncPlain,
            ...allHtmlSources.map((h) => extractCleanTextFromHtml(h)),
          ];
          const combinedText = mergeUniqueTextChunks(candidateTexts, hasAnyImages);

          if (hasAnyImages || combinedText) {
            pushUndoSnapshot(prePasteSnapshot);
            manualOutputTsvRef.current = null;
            setManualOutputTsv(null);
          }

          if (allImages.length > 0) {
            enqueuePhotoFiles(allImages, true, true);
          }

          if (combinedText) {
            const nextText = rawTextInputRef.current.trim()
              ? `${rawTextInputRef.current}\n${combinedText}`
              : combinedText;
            rawTextInputRef.current = nextText;
            setRawTextInput(nextText);
            if (errorMsg && !hasAnyImages) setErrorMsg(null);
          }

          if (hasAnyImages && !combinedText) {
            window.setTimeout(() => {
              if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
              }
            }, 40);
          }
        }
      );
    }
  };

  const handlePasteBoxInput = (e: FormEvent<HTMLDivElement>) => {
    if (isHarvestingPasteRef.current) return;
    const el = e.currentTarget;
    // Safety net: if a browser inserts inline <img> nodes outside paste (e.g. delayed iOS paste / drag), harvest them asynchronously
    const inlineImgs = Array.from(el.querySelectorAll('img'));
    if (inlineImgs.length > 0) {
      const preSnapshot = capturePasteSnapshot();
      isHarvestingPasteRef.current = true;
      void (async () => {
        try {
          const recovered = await harvestDomImagesSafe(inlineImgs, 1);
          for (const img of inlineImgs) {
            img.remove();
          }
          const cleanText = extractCleanTextFromNode(el);
          el.innerText = cleanText;
          isHarvestingPasteRef.current = false;
          if (cleanText !== preSnapshot.rawTextInput || recovered.length > 0) {
            pushUndoSnapshot(preSnapshot);
          }
          manualOutputTsvRef.current = null;
          setManualOutputTsv(null);
          rawTextInputRef.current = cleanText;
          setRawTextInput(cleanText);
          if (recovered.length > 0) {
            enqueuePhotoFiles(recovered, true, true);
          }
        } catch {
          isHarvestingPasteRef.current = false;
        }
      })();
      return;
    }
    const nextText = (el.innerText || '').replace(/\r\n?/g, '\n').replace(/^\n$/, '');
    const now = Date.now();
    const last = lastTypingUndoTsRef.current;
    if (
      nextText !== rawTextInputRef.current &&
      (last.source !== 'pasteBox' || now - last.ts > 700)
    ) {
      pushUndoSnapshot();
    }
    lastTypingUndoTsRef.current = { source: 'pasteBox', ts: now };
    manualOutputTsvRef.current = null;
    setManualOutputTsv(null);
    rawTextInputRef.current = nextText;
    setRawTextInput(nextText);
    if (errorMsg && !photos.length) setErrorMsg(null);
  };

  const handlePasteBoxDrop = (e: DragEvent<HTMLDivElement>) => {
    const droppedFiles = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    const droppedImages = droppedFiles.filter(
      (f) => f.type.toLowerCase().startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name)
    );
    const droppedText = (e.dataTransfer?.getData('text/plain') || '').trim();
    const usableText =
      droppedText && !(droppedImages.length > 0 && isOnlyImageFilename(droppedText))
        ? droppedText
        : '';
    if (droppedImages.length > 0 || droppedText) {
      e.preventDefault();
      if (usableText || droppedImages.length > 0) {
        pushUndoSnapshot();
        manualOutputTsvRef.current = null;
        setManualOutputTsv(null);
      }
      if (usableText) {
        const nextText = rawTextInputRef.current.trim()
          ? `${rawTextInputRef.current}\n${usableText}`
          : usableText;
        rawTextInputRef.current = nextText;
        setRawTextInput(nextText);
      }
      if (droppedImages.length > 0) {
        enqueuePhotoFiles(droppedImages, true, true);
      }
    }
  };

  const copyPlainTextReliable = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  };

  const handleCopyTsv = async () => {
    const cleanText = outputTsv.trim();
    if (!cleanText) return;
    await copyPlainTextReliable(cleanText);
    AppSounds.success();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handlePasteData = async () => {
    AppSounds.tap();
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const clip = (await navigator.clipboard.readText()).replace(/\r\n?/g, '\n').trim();
        if (clip) {
          pushUndoSnapshot();
          manualOutputTsvRef.current = null;
          setManualOutputTsv(null);
          const nextText = rawTextInputRef.current.trim()
            ? `${rawTextInputRef.current}\n${clip}`
            : clip;
          rawTextInputRef.current = nextText;
          setRawTextInput(nextText);
          setErrorMsg(null);
          setPasteNoticeMsg('Data paste ho gaya! Check karke Sheet me Add karein.');
          AppSounds.success();
          return;
        }
      }
    } catch {
      // iOS Safari may require direct tap-and-paste into the input box
    }
    pasteBoxRef.current?.focus();
    setPasteNoticeMsg('Niche wale box par long-press karke "Paste" dabayein.');
  };

  const handleAddToSheet = () => {
    if (readOnly || parsedOutput.rows.length === 0) return;
    const cleanSeller = sellerName.trim().toUpperCase();
    const everyRowDetected = parsedOutput.rows.every((r) => Boolean(r.sellerName));
    if (!cleanSeller && !everyRowDetected) {
      AppSounds.tap();
      setErrorMsg('Pehle Seller Name select karein, uske baad sheet me Add karein.');
      return;
    }
    let prevEffectiveName = '';
    const entries: Array<Omit<TicketEntryRow, 'id'>> = parsedOutput.rows.map((r, idx) => {
      const rowDetected = (r.sellerName || '').trim().toUpperCase();
      const effectiveSeller = sellerManuallyChosenRef.current
        ? cleanSeller
        : rowDetected || cleanSeller;
      const stampedName =
        idx === 0 || effectiveSeller !== prevEffectiveName ? effectiveSeller : '';
      prevEffectiveName = effectiveSeller;
      return {
        name: stampedName,
        item: r.prefix,
        start: r.number,
        end: r.range,
        qtyOverride: '',
        rangeOverride: '',
      };
    });
    onAddEntriesToSheet(entries);

    // Clear all images whose data was extracted (keep only failed/0-row photos if any) & empty both text/output boxes
    abortRef.current?.abort();
    setScanning(false);
    const remainingFailedPhotos: QueuedPhoto[] = [];
    const keptUrls = new Set<string>();
    for (const p of photosRef.current) {
      if (p.failed === true || p.hasData === false) {
        remainingFailedPhotos.push(p);
        keptUrls.add(p.previewUrl);
      }
    }
    for (const url of Array.from(createdObjectUrlsRef.current)) {
      if (!keptUrls.has(url)) {
        URL.revokeObjectURL(url);
        createdObjectUrlsRef.current.delete(url);
      }
    }
    photosRef.current = remainingFailedPhotos;
    rawTextInputRef.current = '';
    bulkItemOverrideRef.current = '';
    manualOutputTsvRef.current = null;
    if (!sellerManuallyChosenRef.current) {
      setSellerName('');
    }
    lastDetectedSignatureRef.current = '';
    setPhotos(remainingFailedPhotos);
    setPasteHistory({ undo: [], redo: [] });
    setRawTextInput('');
    setPhotoTsv('');
    setManualOutputTsv(null);
    setBulkItemOverride('');
    setProgress(null);
    setElapsedMs(null);
    setErrorMsg(null);
    setPasteNoticeMsg(null);
    onClose();
  };

  const handleClose = () => {
    AppSounds.tap();
    abortRef.current?.abort();
    setScanning(false);
    onClose();
  };

  const handleModalKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (scanningRef.current) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.dataset?.tsvOutput === 'true') return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) {
      if (canUndo) {
        e.preventDefault();
        handleUndoPasteData();
      }
    } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
      if (canRedo) {
        e.preventDefault();
        handleRedoPasteData();
      }
    }
  };

  if (!open) return null;

  const modalContent = (
    <div
      className="fixed inset-0 z-[120] bg-slate-950/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onPaste={handlePasteEvent}
      onKeyDown={handleModalKeyDown}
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
          {/* 1-Tap Paste Data + Undo / Redo Bar (Main Admin & Share Admin) */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handlePasteData()}
                className="flex-1 h-9 inline-flex items-center justify-center gap-1.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold cursor-pointer shadow-xs transition-colors"
              >
                <ClipboardPaste className="w-3.5 h-3.5 shrink-0" />
                <span>Paste Data</span>
              </button>

              <div className="inline-flex items-center shrink-0">
                <button
                  type="button"
                  disabled={!canUndo || scanning}
                  onClick={handleUndoPasteData}
                  title="Undo Paste Data (Ctrl+Z)"
                  aria-label="Undo Paste Data"
                  className="h-9 inline-flex items-center gap-1 px-2.5 sm:px-3 rounded-l-xl text-xs font-extrabold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 cursor-pointer disabled:opacity-40 disabled:cursor-default transition-colors"
                >
                  <Undo2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  disabled={!canRedo || scanning}
                  onClick={handleRedoPasteData}
                  title="Redo Paste Data (Ctrl+Y)"
                  aria-label="Redo Paste Data"
                  className="h-9 inline-flex items-center gap-1 px-2.5 sm:px-3 rounded-r-xl text-xs font-extrabold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-l-0 border-slate-300 dark:border-slate-600 cursor-pointer disabled:opacity-40 disabled:cursor-default transition-colors"
                >
                  <Redo2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Redo</span>
                </button>
              </div>
            </div>

            {pasteNoticeMsg && (
              <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 leading-snug px-1">
                {pasteNoticeMsg}
              </div>
            )}
          </div>

          {/* Minimal Toolbar: Re-Scan / Stop / Clear */}
          {(photos.length > 0 || scanning || Boolean(rawTextInput) || Boolean(outputTsv)) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {photos.length > 0 && !scanning && failedPhotos.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      void runPhotoScan(failedPhotos);
                    }}
                    className="h-8 inline-flex items-center gap-1 px-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold cursor-pointer shadow-xs"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Re-Scan Failed ({failedPhotos.length})</span>
                  </button>
                )}

                {photos.length > 0 && !scanning && failedPhotos.length === 0 && (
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
          )}

          {/* Unified Instant Text + Copied Photos Rich Paste Box (Gemini-style) + Direct Gallery Camera Icon */}
          <div className="relative">
            <input
              ref={fileInputRef}
              id="kk-ai-scanner-gallery-input"
              type="file"
              accept="image/*"
              multiple
              onChange={handleGalleryFileChange}
              className="hidden"
            />
            {!rawTextInput && (
              <div
                aria-hidden="true"
                className="pointer-events-none select-none absolute inset-x-0 top-0 pl-3 pr-12 py-2 text-xs font-mono-tabular text-slate-400 dark:text-slate-500 leading-relaxed"
              >
                WhatsApp se photos + text ek sath copy karke yahan Paste karein — ya camera icon se Gallery se 1–50 photos add karein...
              </div>
            )}
            <div
              ref={pasteBoxRef}
              contentEditable
              suppressContentEditableWarning
              role="textbox"
              aria-multiline="true"
              aria-label="Paste WhatsApp photos and text together"
              data-paste-box="true"
              spellCheck={false}
              onInput={handlePasteBoxInput}
              onDrop={handlePasteBoxDrop}
              onDragOver={(e) => e.preventDefault()}
              className="w-full min-h-[92px] max-h-[180px] overflow-y-auto whitespace-pre-wrap break-words pl-3 pr-12 py-2 text-xs font-mono-tabular leading-relaxed rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/70 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <label
              htmlFor="kk-ai-scanner-gallery-input"
              onClick={() => AppSounds.tap()}
              title="Gallery se 1–50 photos direct add karein"
              aria-label="Add photos from gallery"
              className="absolute right-2.5 bottom-2.5 w-8 h-8 rounded-xl border flex items-center justify-center shadow-xs transition-colors cursor-pointer bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-teal-950/50 border-slate-200 dark:border-slate-600 text-indigo-600 dark:text-teal-300"
            >
              <Camera className="w-4 h-4" />
            </label>
          </div>

          {/* Attached Photos Strip (Sequence #1..#50) */}
          {photos.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {photos.map((p, idx) => {
                const isFail = !scanning && (p.failed === true || p.hasData !== true);
                return (
                  <div
                    key={p.id}
                    className={`relative w-14 h-16 shrink-0 rounded-xl overflow-hidden border bg-slate-100 dark:bg-slate-800 ${
                      isFail
                        ? 'border-rose-500 ring-2 ring-rose-500/60'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <img
                      src={p.previewUrl}
                      alt={`Photo ${idx + 1}`}
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute top-0.5 left-0.5 px-1 rounded bg-slate-950/75 text-white text-[9px] font-black font-mono-tabular">
                      #{idx + 1}
                    </span>
                    {isFail && !scanning && (
                      <span className="absolute inset-x-0 bottom-0 bg-rose-600/95 text-white text-[8px] font-black text-center leading-3.5 tracking-wide">
                        FAIL
                      </span>
                    )}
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
                );
              })}
            </div>
          )}

          {/* Live Progress Bar for Photos */}
          {scanning && progress && (
            <div className="rounded-xl bg-indigo-50/90 dark:bg-teal-950/40 border border-indigo-200 dark:border-teal-500/30 px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-extrabold text-indigo-900 dark:text-teal-200">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    {progress.phase === 'verifying'
                      ? `Verifying ${progress.rescueDone ?? 0}/${progress.rescueTotal ?? 0} photo`
                      : `Scanning ${progress.completedPhotos}/${progress.totalPhotos} photos`}
                    {liveScanSec > 0 ? ` · ${liveScanSec}s` : ''}
                  </span>
                </span>
                <span className="font-mono-tabular">
                  {parsedOutput.rows.length} rows ready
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
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-500/40 px-3 py-2 text-xs font-bold text-rose-800 dark:text-rose-200">
              <div className="flex items-start gap-2 flex-1 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words min-w-0 leading-relaxed">{errorMsg}</span>
              </div>
              {failedPhotos.length > 0 && !scanning && (
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    void runPhotoScan(failedPhotos);
                  }}
                  className="h-7 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-extrabold inline-flex items-center justify-center gap-1 cursor-pointer shrink-0 self-start sm:self-center"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Re-Scan Failed ({failedPhotos.length})</span>
                </button>
              )}
            </div>
          )}

          {/* Clean 3-Column Tab-Separated Plaintext Output */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-black text-slate-900 dark:text-white">
                Clean 3-Column Tab Output
              </div>
              {displayElapsedMs !== null && !scanning && (
                <span className="text-[11px] font-mono-tabular font-bold text-slate-500 dark:text-slate-400">
                  {displayElapsedMs < 1000
                    ? `${displayElapsedMs} ms`
                    : `${(displayElapsedMs / 1000).toFixed(1)}s`}
                </span>
              )}
            </div>

            {(parsedOutput.rows.length > 0 || rawTextInput.trim().length > 0 || photos.length > 0) && (
              <div className="grid grid-cols-3 gap-1.5">
                <div className="rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50/80 dark:bg-indigo-950/30 px-2.5 py-1.5">
                  <div className="text-[10px] font-extrabold uppercase tracking-wide text-indigo-600 dark:text-indigo-300">
                    Text{sourceBreakdown.text.count > 0 ? ` (${sourceBreakdown.text.count})` : ''}
                  </div>
                  <div className="text-[11px] font-mono-tabular font-black text-indigo-950 dark:text-indigo-100 leading-tight mt-0.5">
                    Qty {formatINR(sourceBreakdown.text.qty)}
                  </div>
                </div>

                <div className="rounded-xl border border-teal-200 dark:border-teal-500/30 bg-teal-50/80 dark:bg-teal-950/30 px-2.5 py-1.5">
                  <div className="text-[10px] font-extrabold uppercase tracking-wide text-teal-700 dark:text-teal-300">
                    Photo{photos.length > 0 ? ` (${photos.length})` : ''}
                  </div>
                  <div className="text-[11px] font-mono-tabular font-black text-teal-950 dark:text-teal-100 leading-tight mt-0.5">
                    Qty {formatINR(sourceBreakdown.photo.qty)}
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-300 dark:border-emerald-500/40 bg-emerald-100/90 dark:bg-emerald-500/20 px-2.5 py-1.5">
                  <div className="text-[10px] font-extrabold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                    Total
                    {sourceBreakdown.text.count + photos.length > 0
                      ? ` (${sourceBreakdown.text.count + photos.length})`
                      : ''}
                  </div>
                  <div className="text-[11px] font-mono-tabular font-black text-emerald-950 dark:text-emerald-100 leading-tight mt-0.5">
                    Qty {formatINR(parsedOutput.totalQty)}
                  </div>
                </div>
              </div>
            )}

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
              onChange={(e) => {
                const nextVal = e.target.value;
                const now = Date.now();
                const last = lastTypingUndoTsRef.current;
                if (last.source !== 'outputBox' || now - last.ts > 700) {
                  pushUndoSnapshot();
                }
                lastTypingUndoTsRef.current = { source: 'outputBox', ts: now };
                manualOutputTsvRef.current = nextVal;
                setManualOutputTsv(nextVal);
              }}
              rows={8}
              spellCheck={false}
              placeholder={`${activePrefixLetter}5\t53680\t89\n${activePrefixLetter}10\t41484\t`}
              className="w-full px-3 py-2.5 text-xs leading-5 font-mono-tabular rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-950 text-emerald-300 placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-teal-500 whitespace-pre overflow-x-auto [tab-size:10]"
            />
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/95 space-y-2.5">
          {!readOnly && (
            <div className="space-y-1">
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
                      const val = e.target.value;
                      sellerManuallyChosenRef.current = Boolean(val.trim());
                      setSellerName(val);
                      if (val.trim() && errorMsg?.includes('Seller Name')) {
                        setErrorMsg(null);
                      }
                    }}
                    className={`w-full h-9 pl-3 pr-8 text-xs font-extrabold uppercase rounded-xl border bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 appearance-none cursor-pointer ${
                      needsSellerSelection
                        ? 'border-amber-500 dark:border-amber-400 ring-1 ring-amber-400/60 focus:ring-amber-500'
                        : hasAutoDetectedSeller
                          ? 'border-emerald-500 dark:border-emerald-400 ring-1 ring-emerald-400/40 focus:ring-emerald-500'
                          : 'border-slate-300 dark:border-slate-700 focus:ring-indigo-500'
                    }`}
                  >
                    <option value="">
                      {detectedRowSellers.length > 1 && allRowsHaveDetectedSeller
                        ? `-- Auto (${detectedRowSellers.length}): ${detectedRowSellers.join(', ')} --`
                        : `-- Select Seller (${uniqueSellerNames.length}) --`}
                    </option>
                    {sellerName.trim() && !uniqueSellerNames.includes(sellerName.trim().toUpperCase()) && (
                      <option value={sellerName.trim().toUpperCase()}>
                        {sellerName.trim().toUpperCase()} (Auto)
                      </option>
                    )}
                    {uniqueSellerNames.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-500 dark:text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                </div>
              </div>
              {needsSellerSelection && (
                <div className="text-[11px] font-bold text-amber-700 dark:text-amber-300 text-right">
                  Sheet me Add karne ke liye pehle Seller Name select karein
                </div>
              )}
              {!needsSellerSelection && hasAutoDetectedSeller && (
                <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 text-right">
                  {detectedRowSellers.length > 1
                    ? `Auto Sellers detected (${detectedRowSellers.join(', ')}) · Direct Add karein`
                    : `Auto Seller: ${detectedRowSellers[0]} · Direct Add karein`}
                </div>
              )}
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
                disabled={parsedOutput.rows.length === 0 || scanning || needsSellerSelection}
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
