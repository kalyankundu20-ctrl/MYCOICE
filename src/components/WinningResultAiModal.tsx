import {
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Loader2,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  X,
  ZoomIn,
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
import { auth } from '../firebase';
import {
  scanWinningChartPhotos,
  type WinningScannerAuthContext,
} from '../services/aiWinningScanner';
import type { SessionId } from '../types/ledger';
import { AppSounds } from '../utils/sound';
import {
  EXPECTED_RANK_COUNTS,
  formatWinningResultCleanBlock,
  WINNING_RANK_ORDER,
} from '../utils/winningResultFormatter';

interface QueuedPhoto {
  id: string;
  file: File;
  previewUrl: string;
}

interface WinningResultAiModalProps {
  open: boolean;
  onClose: () => void;
  sessionId: SessionId;
  authContext: WinningScannerAuthContext;
  initialBlock?: string;
  onApplyResult: (cleanBlock: string) => void;
}

const MAX_WINNING_PHOTOS = 2;

export function WinningResultAiModal({
  open,
  onClose,
  sessionId,
  authContext,
  initialBlock = '',
  onApplyResult,
}: WinningResultAiModalProps) {
  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  const [rawTextInput, setRawTextInput] = useState('');
  const [cleanBlock, setCleanBlock] = useState('');
  const [scanning, setScanning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [zoomPhotoUrl, setZoomPhotoUrl] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photosRef = useRef<QueuedPhoto[]>([]);
  photosRef.current = photos;

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      for (const p of photosRef.current) {
        URL.revokeObjectURL(p.previewUrl);
      }
    };
  }, []);

  // Pre-warm Firebase ID token when modal opens for instant upload start
  useEffect(() => {
    if (!open) return;
    void auth.currentUser?.getIdToken().catch(() => {
      // Ignore silent pre-warm errors
    });
  }, [open]);

  // Seed initial formatted block when modal opens fresh (without wiping in-progress photo scans)
  useEffect(() => {
    if (!open) return;
    if (!scanning && photosRef.current.length === 0 && !rawTextInput.trim() && initialBlock.trim()) {
      setCleanBlock(formatWinningResultCleanBlock(initialBlock).cleanBlock);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const parsedStats = useMemo(
    () => formatWinningResultCleanBlock(cleanBlock),
    [cleanBlock]
  );

  const runPhotoScan = useCallback(
    async (targetPhotos: QueuedPhoto[]) => {
      if (targetPhotos.length === 0) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setScanning(true);
      setErrorMsg(null);
      setElapsedMs(null);
      const t0 = performance.now();

      try {
        const { result } = await scanWinningChartPhotos({
          files: targetPhotos.map((p) => p.file),
          authContext,
          signal: controller.signal,
          onPartialFormatted: (partial) => {
            if (controller.signal.aborted) return;
            setCleanBlock(partial.cleanBlock);
          },
        });
        if (controller.signal.aborted) return;
        setCleanBlock(result.cleanBlock);
        setElapsedMs(Math.round(performance.now() - t0));
        if (result.totalCount > 0) {
          AppSounds.success();
        } else {
          setErrorMsg('Photo se winning numbers nahi mile — clear full result chart upload karein.');
          AppSounds.warning();
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Scan failed. Please retry.';
        setErrorMsg(msg);
        setElapsedMs(Math.round(performance.now() - t0));
        AppSounds.warning();
      } finally {
        if (!controller.signal.aborted) {
          setScanning(false);
        }
      }
    },
    [authContext]
  );

  const enqueuePhotos = (files: File[], replaceAll = false) => {
    const valid = files.filter((f) => f && f.type.startsWith('image/'));
    if (valid.length === 0) return;

    const current = replaceAll ? [] : photosRef.current;
    if (replaceAll) {
      for (const p of photosRef.current) {
        URL.revokeObjectURL(p.previewUrl);
      }
    }
    const nextList = [...current];
    for (const file of valid) {
      if (nextList.length >= MAX_WINNING_PHOTOS) break;
      nextList.push({
        id: `win_photo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        previewUrl: URL.createObjectURL(file),
      });
    }
    setPhotos(nextList);
    setRawTextInput('');
    setCleanBlock('');
    void runPhotoScan(nextList);
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    AppSounds.tap();
    enqueuePhotos(files, true);
  };

  const handleRemovePhoto = (id: string) => {
    AppSounds.tap();
    const target = photos.find((p) => p.id === id);
    if (target) URL.revokeObjectURL(target.previewUrl);
    const next = photos.filter((p) => p.id !== id);
    setPhotos(next);
    if (next.length === 0) {
      abortRef.current?.abort();
      setScanning(false);
      setCleanBlock('');
      setElapsedMs(null);
    } else {
      void runPhotoScan(next);
    }
  };

  const applyPastedText = (text: string) => {
    const formatted = formatWinningResultCleanBlock(text);
    setRawTextInput(text);
    setCleanBlock(formatted.cleanBlock);
    setElapsedMs(1);
    setErrorMsg(null);
    if (formatted.totalCount > 0) {
      AppSounds.success();
    }
  };

  const handlePasteEvent = (e: ClipboardEvent<HTMLElement>) => {
    const pastedImages: File[] = [];
    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.kind === 'file' && (it.type.startsWith('image/') || !it.type)) {
          const f = it.getAsFile();
          if (f) pastedImages.push(f);
        }
      }
    }
    if (pastedImages.length === 0 && e.clipboardData?.files) {
      for (let i = 0; i < e.clipboardData.files.length; i++) {
        const f = e.clipboardData.files[i];
        if (f && f.type.startsWith('image/')) pastedImages.push(f);
      }
    }
    if (pastedImages.length > 0) {
      e.preventDefault();
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      enqueuePhotos(pastedImages, true);
      return;
    }

    const pastedText = e.clipboardData?.getData('text/plain')?.trim() || '';
    if (pastedText && e.target !== document.getElementById('kk-win-clean-block')) {
      e.preventDefault();
      applyPastedText(pastedText);
    }
  };

  const handlePasteButton = async () => {
    AppSounds.tap();
    setErrorMsg(null);
    try {
      if (typeof navigator.clipboard?.read === 'function') {
        const items = await navigator.clipboard.read();
        const imgs: File[] = [];
        let txt = '';
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            if (blob && blob.size > 0) {
              const ext = imgType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
              imgs.push(new File([blob], `win_${Date.now()}_${imgs.length + 1}.${ext}`, { type: imgType }));
            }
          }
          if (!txt && item.types.includes('text/plain')) {
            const blob = await item.getType('text/plain');
            txt = (await blob.text()).trim();
          }
        }
        if (imgs.length > 0) {
          enqueuePhotos(imgs, true);
          return;
        }
        if (txt) {
          applyPastedText(txt);
          return;
        }
      }
      const clipText = (await navigator.clipboard.readText()).trim();
      if (clipText) {
        applyPastedText(clipText);
        return;
      }
      setErrorMsg('Clipboard khali hai — pehle result photo ya text copy karein.');
    } catch {
      setErrorMsg('Neeche box me tap karke Paste dabayein ya Gallery icon se result photo select karein.');
    }
  };

  const handleCopyCleanBlock = async () => {
    const cleanText = parsedStats.cleanBlock;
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

  const handleClear = () => {
    AppSounds.tap();
    abortRef.current?.abort();
    setScanning(false);
    for (const p of photosRef.current) {
      URL.revokeObjectURL(p.previewUrl);
    }
    setPhotos([]);
    setRawTextInput('');
    setCleanBlock('');
    setElapsedMs(null);
    setErrorMsg(null);
  };

  const handleApply = () => {
    const finalBlock = parsedStats.cleanBlock;
    if (!finalBlock) return;
    AppSounds.success();
    onApplyResult(finalBlock);
    onClose();
  };

  const handleClose = () => {
    AppSounds.tap();
    abortRef.current?.abort();
    setScanning(false);
    onClose();
  };

  if (!open) return null;

  const badgeColors: Record<SessionId, string> = {
    '1PM': 'bg-amber-500 text-white',
    '6PM': 'bg-sky-600 text-white',
    '8PM': 'bg-indigo-600 text-white',
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-[120] bg-slate-950/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onPaste={handlePasteEvent}
    >
      <div className="w-full sm:max-w-xl max-h-[94dvh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/80 rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-gradient-to-r from-indigo-50/90 via-white to-teal-50/70 dark:from-slate-900 dark:via-slate-900 dark:to-teal-950/30">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-teal-500 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-slate-900 dark:text-white truncate">
                Instant Result Chart Extractor
              </h3>
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                Result photo paste ya upload karein — 1st se 5th vertical output
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className={`px-2.5 py-1 rounded-xl text-[11px] font-black tracking-wide ${badgeColors[sessionId]}`}>
              {sessionId}
            </span>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close result scanner"
              className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-3">
          {/* Action Row */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handlePasteButton()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-xs transition-colors cursor-pointer"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              <span>Paste Photo / Text</span>
            </button>

            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                fileInputRef.current?.click();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-500/15 hover:bg-teal-100 dark:hover:bg-teal-500/25 border border-teal-200 dark:border-teal-400/35 rounded-xl transition-colors cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Upload Chart</span>
            </button>

            {photos.length > 0 && !scanning && (
              <button
                type="button"
                onClick={() => void runPhotoScan(photos)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-xs transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Re-Scan</span>
              </button>
            )}

            {scanning && (
              <button
                type="button"
                onClick={() => {
                  abortRef.current?.abort();
                  setScanning(false);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Stop</span>
              </button>
            )}

            {(photos.length > 0 || rawTextInput || cleanBlock) && (
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-500/15 hover:text-rose-700 dark:hover:text-rose-300 rounded-xl transition-colors cursor-pointer ml-auto"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handleFileInputChange}
              className="hidden"
            />
          </div>

          {/* Compact Paste Box + Gallery Trigger */}
          <div className="relative">
            <textarea
              value={rawTextInput}
              onChange={(e) => {
                const val = e.target.value;
                setRawTextInput(val);
                if (val.trim()) {
                  setCleanBlock(formatWinningResultCleanBlock(val).cleanBlock);
                  setElapsedMs(1);
                } else if (photos.length === 0) {
                  setCleanBlock('');
                }
              }}
              placeholder="Result text ya copied official chart photo yahan Paste karein — ya camera icon se Gallery se photo chunein..."
              rows={2}
              className="w-full pr-11 pl-3 py-2.5 text-sm sm:text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-700 rounded-2xl focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 resize-none"
            />
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                fileInputRef.current?.click();
              }}
              title="Upload Result Chart Photo"
              className="absolute right-2.5 bottom-2.5 w-7 h-7 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-indigo-600 dark:text-teal-300 hover:bg-indigo-50 dark:hover:bg-slate-700 flex items-center justify-center cursor-pointer"
            >
              <Camera className="w-4 h-4" />
            </button>
          </div>

          {/* Photo Thumbnail Strip */}
          {photos.length > 0 && (
            <div className="flex items-center gap-2">
              {photos.map((p, idx) => (
                <div
                  key={p.id}
                  className="relative w-16 h-20 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-900 shrink-0 shadow-xs"
                >
                  <button
                    type="button"
                    onClick={() => setZoomPhotoUrl(p.previewUrl)}
                    className="w-full h-full block cursor-zoom-in"
                    title="Zoom chart photo to verify digits"
                  >
                    <img
                      src={p.previewUrl}
                      alt={`Result chart ${idx + 1}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                  <span className="absolute left-1 top-1 px-1.5 py-0.5 rounded bg-black/75 text-white text-[9px] font-black leading-none pointer-events-none">
                    #{idx + 1}
                  </span>
                  <span className="absolute right-1 bottom-1 w-4 h-4 rounded bg-black/65 text-white flex items-center justify-center pointer-events-none">
                    <ZoomIn className="w-2.5 h-2.5" />
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRemovePhoto(p.id)}
                    aria-label="Remove photo"
                    className="absolute right-1 top-1 w-5 h-5 rounded-full bg-rose-600 text-white flex items-center justify-center shadow cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}

              {scanning && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-400/35 text-xs font-bold text-indigo-800 dark:text-indigo-200">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>High-accuracy scan chal raha hai...</span>
                </div>
              )}
            </div>
          )}

          {/* Error Banner */}
          {errorMsg && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-500/40 text-xs font-semibold text-rose-800 dark:text-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Live Rank Counts Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
              {WINNING_RANK_ORDER.map((r) => {
                const c = parsedStats.counts[r];
                const expected = EXPECTED_RANK_COUNTS[r];
                const hasOrderErr = parsedStats.orderIssues.some((iss) => iss.rank === r);
                const ok = c === expected && !hasOrderErr;
                return (
                  <span
                    key={r}
                    className={`px-2 py-0.5 rounded-lg font-mono-tabular ${
                      c === 0
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                        : hasOrderErr
                          ? 'bg-rose-100 dark:bg-rose-500/20 text-rose-800 dark:text-rose-200'
                          : ok
                            ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'
                            : 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200'
                    }`}
                  >
                    {r}:{c}/{expected}
                  </span>
                );
              })}
            </div>
            <div className="flex items-center gap-2 text-[11px] font-bold font-mono-tabular text-slate-500 dark:text-slate-400">
              {parsedStats.totalCount > 0 && (
                <span className={parsedStats.isExactStandardChart ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}>
                  {parsedStats.totalCount}/131
                </span>
              )}
              {elapsedMs !== null && (
                <span>{elapsedMs < 1000 ? `${elapsedMs}ms` : `${(elapsedMs / 1000).toFixed(1)}s`}</span>
              )}
            </div>
          </div>

          {/* Accuracy Verification Strip (Never hides count, order, or length issues) */}
          {!scanning && parsedStats.totalCount > 0 && (
            parsedStats.isExactStandardChart ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-500/35 text-xs font-bold text-emerald-800 dark:text-emerald-200">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Verified: 131/131 numbers exact order me mile (1·10·10·10·100).</span>
              </div>
            ) : (
              <div className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-500/45 text-[11px] font-semibold text-amber-900 dark:text-amber-100 space-y-1">
                <div className="flex items-center gap-1.5 font-extrabold">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>Apply se pehle chart se verify karein:</span>
                </div>
                {parsedStats.countIssues.length > 0 && (
                  <div>
                    Count:{' '}
                    {parsedStats.countIssues
                      .map((ci) => `${ci.rank} (${ci.actual}/${ci.expected})`)
                      .join(', ')}
                  </div>
                )}
                {parsedStats.orderIssues.length > 0 && (
                  <div>
                    Order check:{' '}
                    {parsedStats.orderIssues
                      .slice(0, 5)
                      .map((oi) => `${oi.rank}→${oi.number} (after ${oi.prevNumber})`)
                      .join(', ')}
                    {parsedStats.orderIssues.length > 5
                      ? ` +${parsedStats.orderIssues.length - 5} more`
                      : ''}
                  </div>
                )}
                {parsedStats.skippedInvalidTokens.length > 0 && (
                  <div>
                    Invalid length skipped:{' '}
                    {parsedStats.skippedInvalidTokens
                      .slice(0, 5)
                      .map((s) => `${s.rank}:${s.token}`)
                      .join(', ')}
                  </div>
                )}
              </div>
            )
          )}

          {/* Single Pure Black Plaintext Code Block (Zero Blank Lines, Instant Copy) */}
          <div className="rounded-2xl overflow-hidden border border-slate-800 bg-[#07090e] shadow-lg">
            <div className="px-3.5 py-2 bg-[#11151d] border-b border-white/10 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300 tracking-wide">
                Plaintext
              </span>
              <button
                type="button"
                onClick={() => void handleCopyCleanBlock()}
                disabled={!parsedStats.cleanBlock}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-bold text-slate-200 hover:bg-white/10 disabled:opacity-35 transition-colors cursor-pointer"
                title="Copy clean vertical list"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
            <textarea
              id="kk-win-clean-block"
              value={cleanBlock}
              onChange={(e) => setCleanBlock(e.target.value)}
              spellCheck={false}
              placeholder={`1st\n42401\n2nd\n05172\n10898\n...\n3rd\n1054\n...\n4th\n0662\n...\n5th\n0079`}
              rows={12}
              className="w-full px-4 py-3 bg-[#07090e] text-[#f1f5f9] placeholder:text-slate-600 font-mono text-[13px] leading-[1.35] focus:outline-none resize-y selection:bg-indigo-500/40"
            />
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyCleanBlock()}
            disabled={!parsedStats.cleanBlock}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-bold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 rounded-xl transition-colors cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'Copied!' : 'Copy Block'}</span>
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={parsedStats.totalCount === 0}
            className="flex-[1.4] inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-xs font-extrabold text-white bg-gradient-to-r from-indigo-600 to-teal-600 hover:from-indigo-700 hover:to-teal-700 disabled:opacity-40 rounded-xl shadow-sm transition-colors cursor-pointer"
          >
            <Check className="w-4 h-4" />
            <span>
              Apply {parsedStats.totalCount > 0 ? `${parsedStats.totalCount} Nos ` : ''}to {sessionId}
            </span>
          </button>
        </div>
      </div>

      {zoomPhotoUrl && (
        <div
          className="fixed inset-0 z-[130] bg-black/92 flex flex-col p-3"
          onClick={() => setZoomPhotoUrl(null)}
        >
          <div className="flex justify-end mb-2">
            <button
              type="button"
              onClick={() => setZoomPhotoUrl(null)}
              className="w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
              aria-label="Close zoom preview"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div
            className="flex-1 overflow-auto flex items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={zoomPhotoUrl}
              alt="Zoomed result chart"
              className="max-w-none w-[140%] sm:w-auto sm:max-h-full object-contain rounded-lg"
            />
          </div>
        </div>
      )}
    </div>
  );

  return createPortal(modalContent, document.body);
}
