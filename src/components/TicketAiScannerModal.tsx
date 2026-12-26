import {
  AlertCircle,
  Camera,
  Check,
  ClipboardPaste,
  Copy,
  FileText,
  Images,
  Loader2,
  Plus,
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

  const [mode, setMode] = useState<'photo' | 'text'>('photo');
  const [prefixMode, setPrefixMode] = useState<'M' | 'SESSION'>('M');
  const activePrefixLetter: TicketPrefixLetter =
    prefixMode === 'M' ? 'M' : sessionLetter;

  const [rawTextInput, setRawTextInput] = useState('');
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const [outputTsv, setOutputTsv] = useState('');
  const [sellerName, setSellerName] = useState('');

  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<PhotoBatchProgress | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const photosRef = useRef<QueuedPhoto[]>([]);
  photosRef.current = photos;

  // Cleanup preview object URLs on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      for (const p of photosRef.current) {
        URL.revokeObjectURL(p.previewUrl);
      }
    };
  }, []);

  // Re-normalize existing output prefix instantly (<1ms) whenever user toggles M <-> Session prefix
  useEffect(() => {
    setOutputTsv((prev) => {
      if (!prev.trim()) return prev;
      return extractTicketsToTsv(prev, { prefixLetter: activePrefixLetter }).tsv;
    });
  }, [activePrefixLetter]);

  // Instant <5ms text extraction whenever rawTextInput changes in text mode
  useEffect(() => {
    if (mode !== 'text') return;
    if (!rawTextInput.trim()) {
      setOutputTsv('');
      setElapsedMs(null);
      setErrorMsg(null);
      return;
    }
    const t0 = performance.now();
    const res = extractTicketsToTsv(rawTextInput, {
      prefixLetter: activePrefixLetter,
    });
    const dt = Math.max(1, Math.round(performance.now() - t0));
    setOutputTsv(res.tsv);
    setElapsedMs(dt);
    setErrorMsg(null);
  }, [rawTextInput, mode, activePrefixLetter]);

  // Parse final outputTsv cleanly for live row count & ticket count preview + Sheet Add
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
    async (targetFiles: File[]) => {
      if (targetFiles.length === 0) return;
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
          authContext,
          signal: controller.signal,
          onProgress: (prog) => {
            setProgress(prog);
            if (prog.tsvSoFar) {
              setOutputTsv(prog.tsvSoFar);
            }
          },
        });

        if (controller.signal.aborted) return;

        setOutputTsv(result.tsv);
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
      setMode('photo');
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
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === photoId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== photoId);
    });
  };

  const handleClearPhotos = () => {
    AppSounds.tap();
    abortRef.current?.abort();
    setScanning(false);
    for (const p of photosRef.current) {
      URL.revokeObjectURL(p.previewUrl);
    }
    setPhotos([]);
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
    try {
      const clipText = await navigator.clipboard.readText();
      if (clipText) {
        setMode('text');
        setRawTextInput(clipText);
      }
    } catch {
      setErrorMsg('Clipboard read permission blocked — text box me direct paste karein.');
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
                Fast Photo &amp; Text Extractor
              </h3>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                Up to {MAX_SCANNER_PHOTOS} photos in sequence · Instant text · 3-Col Tab Output
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-2 rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
            aria-label="Close scanner"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs + Prefix Toggle */}
        <div className="px-4 pt-3 pb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80">
          <div className="inline-flex p-0.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700">
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setMode('photo');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold cursor-pointer transition-colors ${
                mode === 'photo'
                  ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-teal-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Images className="w-3.5 h-3.5" />
              <span>Photos ({photos.length}/{MAX_SCANNER_PHOTOS})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setMode('text');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold cursor-pointer transition-colors ${
                mode === 'text'
                  ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-teal-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Instant Text</span>
            </button>
          </div>

          <div className="inline-flex items-center gap-1 text-[11px] font-bold">
            <span className="text-slate-500 dark:text-slate-400">Prefix:</span>
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setPrefixMode('M');
              }}
              className={`px-2 py-1 rounded-lg border cursor-pointer transition-colors ${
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
                className={`px-2 py-1 rounded-lg border cursor-pointer transition-colors ${
                  prefixMode === 'SESSION'
                    ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-teal-500 dark:border-teal-500'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {sessionId} ({sessionLetter})
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          {mode === 'photo' ? (
            <div className="space-y-2.5">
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

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={scanning || photos.length >= MAX_SCANNER_PHOTOS}
                  onClick={() => {
                    AppSounds.tap();
                    fileInputRef.current?.click();
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 dark:bg-teal-500 dark:hover:bg-teal-600 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50 shadow-xs"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>
                    {photos.length === 0
                      ? 'Select Photos (1–50)'
                      : `Add More Photos (${photos.length}/${MAX_SCANNER_PHOTOS})`}
                  </span>
                </button>

                {photos.length > 0 && !scanning && (
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      void runPhotoScan(photos.map((p) => p.file));
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer shadow-xs"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Re-Scan All ({photos.length})</span>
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
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Stop</span>
                  </button>
                )}

                {photos.length > 0 && !scanning && (
                  <button
                    type="button"
                    onClick={handleClearPhotos}
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Clear</span>
                  </button>
                )}
              </div>

              {photos.length === 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    fileInputRef.current?.click();
                  }}
                  className="w-full py-6 px-4 rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-teal-400 bg-slate-50/70 dark:bg-slate-800/40 text-center cursor-pointer transition-colors"
                >
                  <Images className="w-7 h-7 mx-auto text-indigo-500 dark:text-teal-400 mb-1.5" />
                  <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                    1 se 50 photos ek sath select karein (ya Ctrl+V paste karein)
                  </div>
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                    WhatsApp screenshots ya handwritten slips — sequence 1 to N maintain rahega
                  </div>
                </button>
              ) : (
                <div className="flex gap-2 overflow-x-auto pb-1.5">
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
                      <span className="absolute top-0.5 left-0.5 px-1 py-0.2 rounded bg-slate-950/75 text-white text-[9px] font-black font-mono-tabular">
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

              {/* Live Progress Bar */}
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
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  WhatsApp message / raw numbers paste karein (Instant &lt; 0.1s):
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handlePasteFromClipboardButton()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-sky-500/15 hover:bg-indigo-100 dark:hover:bg-sky-500/25 text-indigo-700 dark:text-sky-200 text-[11px] font-bold cursor-pointer"
                  >
                    <ClipboardPaste className="w-3 h-3" />
                    <span>Paste Clipboard</span>
                  </button>
                  {rawTextInput && (
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        setRawTextInput('');
                      }}
                      className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-bold cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <textarea
                value={rawTextInput}
                onChange={(e) => setRawTextInput(e.target.value)}
                rows={4}
                placeholder={'Example:\nE5=41484\nE5=55454-455=10\nBooking: 5=13400 to 13409. =50\n53680=10'}
                className="w-full px-3 py-2 text-xs font-mono-tabular rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/70 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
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
              <label className="text-[11px] font-extrabold text-slate-600 dark:text-slate-300 shrink-0">
                Seller Name:
              </label>
              <input
                type="text"
                list="kk-ai-scanner-seller-names"
                value={sellerName}
                onChange={(e) => setSellerName(e.target.value.toUpperCase())}
                placeholder="Optional (sheet me add karne ke liye)"
                className="flex-1 min-w-0 h-8 px-2.5 text-xs font-bold uppercase rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <datalist id="kk-ai-scanner-seller-names">
                {availableNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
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
