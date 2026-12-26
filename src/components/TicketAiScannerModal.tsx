import {
  AlertCircle,
  Camera,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  ExternalLink,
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
  type ClipboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { computeRowQtyAndRange, formatINR } from '../engine/calculations';
import {
  MAX_SCANNER_PHOTOS,
  scanPhotosInSequence,
  warmLocalOcrWorker,
  type AiScannerAuthContext,
  type PhotoBatchProgress,
  type PhotoScanEngine,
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

function buildGeminiRulesPrompt(prefixLetter: TicketPrefixLetter): string {
  return [
    '1. Column Structure (3 Columns + Tab Separation)',
    'Data hamesha 3 columns mein hoga aur columns ke beech mein Tab (Space nahi) ka use hoga taaki Excel/Google Sheets mein direct paste ho sake:',
    `Column 1 (Prefix): Hamesha ${prefixLetter} format mein hoga (jaise ${prefixLetter}5, ${prefixLetter}10, ${prefixLetter}15, ${prefixLetter}20). Agar 53680=10 jaisa format ho, toh prefix ${prefixLetter}10 banega.`,
    'Column 2 (5-Digit Number): Kisi bhi symbol (-, /, =, _to ya space) ke baad wala poora 5-digit number yahan aayega.',
    'Column 3 (Valid Range / Empty): Agar dash ke baad range di ho (jaise 53680-89), toh aakhri hissa (89) yahan aayega. Agar sirf quantity ho (jaise -5 ya -10) ya koi range na ho, toh yeh column bilkul khali rahega.',
    '2. Autofill & Line Logic',
    'Agar kisi line par naya prefix alag se likha hai, toh wahi maana jayega.',
    'Agar koi prefix nahi likha hai, toh theek upar wale item ka prefix autofill ho jayega.',
    '3. Exclusions (Kya nahi chahiye)',
    '=50ps jaisi total quantity, ya /5, /10, BOX, BOOK jaisi total lines ko bilkul exclude kar dena hai.',
    '4. Sequence & Verification',
    'Images ko pehli se aakhri photo tak ke sequence mein process karein taaki order maintain rahe aur koi line na chute.',
    '5. Clean Code Block Format',
    'Pura output sirf ek single code block (```text) ke andar hona chahiye.',
    'Code block ke andar koi bhi extra text, explanation, metadata tags ([span], [cite]), ya brackets nahi hone chahiye.',
  ].join('\n');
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
  const sessionLetter = getSessionPrefixLetter(sessionId);

  const [prefixMode, setPrefixMode] = useState<'M' | 'SESSION'>('M');
  const [scanEngine, setScanEngine] = useState<PhotoScanEngine>('local');
  const activePrefixLetter: TicketPrefixLetter =
    prefixMode === 'M' ? 'M' : sessionLetter;

  const [rawTextInput, setRawTextInput] = useState('');
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const [photoTsv, setPhotoTsv] = useState('');
  const [outputTsv, setOutputTsv] = useState('');
  const [sellerName, setSellerName] = useState('');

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
  const [promptCopied, setPromptCopied] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const photosRef = useRef<QueuedPhoto[]>([]);
  photosRef.current = photos;

  // Pre-warm local OCR engine as soon as modal opens so photo scans start immediately
  useEffect(() => {
    if (open) {
      warmLocalOcrWorker();
    }
  }, [open]);

  // Cleanup preview object URLs on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      for (const p of photosRef.current) {
        URL.revokeObjectURL(p.previewUrl);
      }
    };
  }, []);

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
    const parts: string[] = [];
    let carryPrefix = `${activePrefixLetter}5`;

    if (hasText) {
      const textRes = extractTicketsToTsv(rawTextInput, {
        prefixLetter: activePrefixLetter,
        initialPrefix: carryPrefix,
      });
      if (textRes.tsv) {
        parts.push(textRes.tsv);
        carryPrefix = textRes.lastPrefix;
      }
    }

    if (hasPhotoTsv) {
      const photoRes = extractTicketsToTsv(photoTsv, {
        prefixLetter: activePrefixLetter,
        initialPrefix: carryPrefix,
      });
      if (photoRes.tsv) {
        parts.push(photoRes.tsv);
      }
    }

    setOutputTsv(parts.join('\n'));
    if (hasText && !hasPhotoTsv && !scanning) {
      setElapsedMs(Math.max(1, Math.round(performance.now() - t0)));
    }
  }, [rawTextInput, photoTsv, activePrefixLetter, scanning]);

  // Parse final editable outputTsv cleanly for live row count & ticket count preview + Sheet Add
  const parsedOutput = useMemo(() => {
    if (!outputTsv.trim()) {
      return { rows: [], totalQty: 0 };
    }
    const res = extractTicketsToTsv(outputTsv, {
      prefixLetter: activePrefixLetter,
    });
    let totalQty = 0;
    for (let i = 0; i < res.rows.length; i++) {
      const r = res.rows[i];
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
    return { rows: res.rows, totalQty };
  }, [outputTsv, activePrefixLetter]);

  const runPhotoScan = useCallback(
    async (targetFiles: File[], overrideEngine?: PhotoScanEngine) => {
      if (targetFiles.length === 0) {
        setPhotoTsv('');
        return;
      }
      const engineToUse = overrideEngine || scanEngine;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setScanning(true);
      setErrorMsg(null);
      setProgress({
        completedPhotos: 0,
        totalPhotos: Math.min(targetFiles.length, MAX_SCANNER_PHOTOS),
        completedBatches: 0,
        totalBatches: 1,
        rowsSoFar: [],
        tsvSoFar: '',
        failedBatches: 0,
      });

      const startedAt = performance.now();
      try {
        const result = await scanPhotosInSequence({
          files: targetFiles,
          prefixLetter: activePrefixLetter,
          initialPrefix: `${activePrefixLetter}5`,
          engine: engineToUse,
          authContext,
          signal: controller.signal,
          onProgress: (prog) => {
            setProgress(prog);
            if (prog.tsvSoFar) {
              setPhotoTsv(prog.tsvSoFar);
            }
          },
        });

        if (controller.signal.aborted) return;

        setPhotoTsv(result.tsv);
        setElapsedMs(Math.max(1, Math.round(performance.now() - startedAt)));

        if (result.errors.length > 0) {
          setErrorMsg(
            result.rows.length > 0
              ? `Kuch photo batch fail hue (${result.failedBatches}): ${result.errors[0]}`
              : result.errors[0]
          );
        } else if (result.rows.length === 0) {
          setErrorMsg(
            engineToUse === 'local'
              ? 'Free Local OCR sirf typed/WhatsApp screenshots padhta hai — handwritten paper slip ke liye upar "AI (Handwriting)" mode chunein.'
              : 'Photo me koi 5-digit ticket number nahi mila.'
          );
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
    [activePrefixLetter, authContext, scanEngine]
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
        void runPhotoScan(combined.map((p) => p.file));
      }
    },
    [runPhotoScan]
  );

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
      void runPhotoScan(nextPhotos.map((p) => p.file));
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
    setProgress(null);
    setElapsedMs(null);
    setErrorMsg(null);
  };

  const handlePasteEvent = (e: ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedImages: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const file = it.getAsFile();
        if (file) pastedImages.push(file);
      }
    }
    if (pastedImages.length > 0) {
      e.preventDefault();
      enqueuePhotoFiles(pastedImages, true);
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
          const imageType = item.types.find((t) => t.startsWith('image/'));
          if (imageType) {
            const blob = await item.getType(imageType);
            const ext = imageType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
            pastedImages.push(
              new File([blob], `pasted_${Date.now()}_${pastedImages.length + 1}.${ext}`, {
                type: imageType,
              })
            );
          } else if (item.types.includes('text/plain')) {
            const blob = await item.getType('text/plain');
            const txt = await blob.text();
            if (txt.trim()) textChunks.push(txt);
          }
        }

        if (pastedImages.length > 0) {
          enqueuePhotoFiles(pastedImages, true);
        }
        if (textChunks.length > 0) {
          const joined = textChunks.join('\n');
          setRawTextInput((prev) => (prev.trim() ? `${prev}\n${joined}` : joined));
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
      setErrorMsg('Box me tap karke Paste dabayein — text aur photo dono direct paste ho jayenge.');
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

  const handleCopyGeminiPrompt = async () => {
    const promptText = buildGeminiRulesPrompt(activePrefixLetter);
    try {
      await navigator.clipboard.writeText(promptText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = promptText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    AppSounds.success();
    setPromptCopied(true);
    window.setTimeout(() => setPromptCopied(false), 2200);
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
                100% Free · Direct text ya photo paste karein (up to {MAX_SCANNER_PHOTOS} photos)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setPrefixMode('M');
              }}
              className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border cursor-pointer transition-colors ${
                prefixMode === 'M'
                  ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-teal-500 dark:border-teal-500'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              M Format
            </button>
            {sessionLetter !== 'M' && (
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setPrefixMode('SESSION');
                }}
                className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border cursor-pointer transition-colors ${
                  prefixMode === 'SESSION'
                    ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-teal-500 dark:border-teal-500'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {sessionId} ({sessionLetter})
              </button>
            )}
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

        {/* Hidden multi-photo gallery picker (triggered via corner camera icon inside text box) */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (files.length > 0) {
              enqueuePhotoFiles(files, true);
            }
          }}
        />

        {/* Scrollable Body — Unified Paste Text / Photo Area */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          {/* 100% Free Gemini App 1-Tap Prompt Bar (Zero Billing — Handwriting + 50 Photos) */}
          <div className="rounded-2xl bg-gradient-to-r from-indigo-50 via-sky-50/80 to-teal-50/80 dark:from-indigo-950/50 dark:via-slate-800/80 dark:to-teal-950/40 border border-indigo-200/80 dark:border-teal-500/30 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-black text-indigo-950 dark:text-teal-200">
                Free Gemini App (Bina Billing · Handwriting + 50 Photos)
              </div>
              <div className="text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                1. Prompt copy karke Gemini me photo bhejein → 2. Reply copy karke neeche Paste karein
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleCopyGeminiPrompt()}
                className={`h-7 inline-flex items-center gap-1 px-2.5 rounded-lg text-[11px] font-extrabold border cursor-pointer transition-colors ${
                  promptCopied
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-teal-200 border-indigo-200 dark:border-slate-700 hover:bg-indigo-50 dark:hover:bg-slate-800'
                }`}
              >
                {promptCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{promptCopied ? 'Prompt Copied!' : 'Copy Prompt'}</span>
              </button>
              <a
                href="https://gemini.google.com/app"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => void handleCopyGeminiPrompt()}
                className="h-7 inline-flex items-center gap-1 px-2.5 rounded-lg text-[11px] font-extrabold text-white bg-indigo-600 hover:bg-indigo-700 dark:bg-teal-500 dark:hover:bg-teal-600 shadow-xs"
              >
                <span>Open Gemini</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>

          {/* Clean Toolbar: Direct Paste (Text + Photo) + Engine Mode + Re-Scan + Clear */}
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

              <div className="inline-flex p-0.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    AppSounds.tap();
                    setScanEngine('local');
                    if (photos.length > 0) {
                      void runPhotoScan(
                        photos.map((p) => p.file),
                        'local'
                      );
                    }
                  }}
                  className={`px-2 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer transition-colors ${
                    scanEngine === 'local'
                      ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Free OCR
                </button>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    AppSounds.tap();
                    setScanEngine('ai');
                    if (photos.length > 0) {
                      void runPhotoScan(
                        photos.map((p) => p.file),
                        'ai'
                      );
                    }
                  }}
                  className={`px-2 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer transition-colors ${
                    scanEngine === 'ai'
                      ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-teal-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  AI (Handwriting)
                </button>
              </div>

              {photos.length > 0 && !scanning && (
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    void runPhotoScan(photos.map((p) => p.file));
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

          {/* Unified Instant Text + Photo Paste Box (with subtle corner gallery icon for 1–50 photos) */}
          <div className="relative">
            <textarea
              value={rawTextInput}
              onChange={(e) => {
                setRawTextInput(e.target.value);
                if (errorMsg && !photos.length) setErrorMsg(null);
              }}
              rows={4}
              placeholder={'Yahan WhatsApp text ya copied photo direct paste karein...\n(Multiple 1–50 photos ke liye neeche camera icon tap karein)'}
              className="w-full px-3 py-2 pr-11 text-xs font-mono-tabular rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/70 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="button"
              disabled={scanning || photos.length >= MAX_SCANNER_PHOTOS}
              onClick={() => {
                AppSounds.tap();
                fileInputRef.current?.click();
              }}
              title={`Select up to ${MAX_SCANNER_PHOTOS} photos from gallery`}
              aria-label="Select photos from gallery"
              className="absolute right-2 bottom-2.5 w-8 h-8 rounded-xl bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-indigo-600 dark:text-teal-300 flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-40"
            >
              <Camera className="w-4 h-4" />
            </button>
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

          {/* Clean 3-Column Tab-Separated Code Output */}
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

            <textarea
              value={outputTsv}
              onChange={(e) => setOutputTsv(e.target.value)}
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
