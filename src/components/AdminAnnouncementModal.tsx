import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  EyeOff,
  ImagePlus,
  Megaphone,
  RefreshCw,
  Send,
  ShieldCheck,
  Smile,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  MAX_ANNOUNCEMENT_PHOTOS,
  sanitizeAnnouncementImageDataUrl,
  sanitizeAnnouncementImageDataUrls,
  type CloudAnnouncementKind,
  type CloudPublicAnnouncement,
} from '../services/cloudSync';
import { AppSounds } from '../utils/sound';
import { AnnouncementBanner } from './AnnouncementBanner';

interface AdminAnnouncementModalProps {
  isOpen: boolean;
  onClose: () => void;
  isAdminSignedIn: boolean;
  announcement: CloudPublicAnnouncement | null;
  busy: boolean;
  error: string;
  onAdminSignIn: () => Promise<void>;
  onSaveAnnouncement: (input: {
    active: boolean;
    kind: CloudAnnouncementKind;
    title: string;
    message: string;
    imageDataUrl?: string;
    imageDataUrls?: string[];
  }) => Promise<void>;
}

const QUICK_EMOJIS = [
  '🎉',
  '🔥',
  '💰',
  '🎁',
  '🚨',
  '📢',
  '⏰',
  '✅',
  '🏆',
  '🌟',
  '🙏',
  '📞',
  '💥',
  '⭐',
  '🪔',
  '🎊',
  '❤️',
  '👍',
  '🎯',
  '📣',
  '🤑',
  '⚡',
  '📅',
  '🔔',
];

const QUICK_TEMPLATES: Array<{
  label: string;
  kind: CloudAnnouncementKind;
  title: string;
  message: string;
}> = [
  {
    label: '🎉 Special Offer',
    kind: 'offer',
    title: '🎉 Special Offer — KK Agency 🔥',
    message:
      'Aaj ke special offer ka fayda uthayein! 💰 Zyada jankari ke liye Admin se contact karein. 📞',
  },
  {
    label: '🚨 Urgent Alert',
    kind: 'urgent',
    title: '🚨 Urgent Notice — Timing Update ⏰',
    message:
      'Sabhi Master & Sub-Master dhyan dein: aaj ki entry samay se pehle submit kar dein. ✅',
  },
  {
    label: '📢 Holiday Notice',
    kind: 'notice',
    title: '📢 Important Agency Notice 📅',
    message:
      'Aaj ka schedule update ho gaya hai. Kripya apna bill aur sheet regular check karein. 🙏',
  },
];

// True Retina HD poster budget (up to ~480 KB for a single poster, dynamically balanced for multi-photo sliders,
// safely inside Firestore 680K/photo & 860K total doc limits so posters stay crystal clear like the original!).
const SINGLE_PHOTO_TARGET_CHARS = 640_000;
const TOTAL_PHOTOS_BUDGET_CHARS = 840_000;
const HARD_MAX_IMAGE_DATA_URL_CHARS = 675_000;

function computePerPhotoTargetChars(totalPhotosCount: number, remainingBudgetChars: number, remainingFiles: number): number {
  let ideal = SINGLE_PHOTO_TARGET_CHARS;
  if (totalPhotosCount === 2) ideal = 400_000;
  else if (totalPhotosCount === 3) ideal = 268_000;
  else if (totalPhotosCount === 4) ideal = 200_000;
  else if (totalPhotosCount >= 5) ideal = 136_000;
  const fairShare = Math.floor(Math.max(80_000, remainingBudgetChars) / Math.max(1, remainingFiles));
  return Math.max(90_000, Math.min(ideal, fairShare, HARD_MAX_IMAGE_DATA_URL_CHARS));
}

let cachedWebPSupport: boolean | null = null;
function supportsCanvasWebP(): boolean {
  if (cachedWebPSupport !== null) return cachedWebPSupport;
  try {
    const testCanvas = document.createElement('canvas');
    testCanvas.width = 2;
    testCanvas.height = 2;
    cachedWebPSupport = testCanvas.toDataURL('image/webp', 0.9).startsWith('data:image/webp;base64,');
  } catch {
    cachedWebPSupport = false;
  }
  return cachedWebPSupport;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Photo read nahi ho paya. Koi JPEG, PNG ya WebP photo chunein.'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Photo load nahi ho paya.'));
      }
    };
    reader.onerror = () => reject(new Error('Photo read karne me problem aayi.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Progressive multi-step downscaling keeps crisp gold text, fine borders, and details sharp
 * instead of softening/aliasing when shrinking high-res 2K/4K phone posters on iOS Safari.
 */
function drawSharpResizedImage(
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  matteDarkBackground: boolean
): HTMLCanvasElement {
  let curW = img.naturalWidth || img.width;
  let curH = img.naturalHeight || img.height;

  // Step down by at most 50% per pass until within 2x of target size
  let source: CanvasImageSource = img;
  while (curW * 0.5 > targetW && curH * 0.5 > targetH) {
    const nextW = Math.max(targetW, Math.round(curW * 0.5));
    const nextH = Math.max(targetH, Math.round(curH * 0.5));
    const stepCanvas = document.createElement('canvas');
    stepCanvas.width = nextW;
    stepCanvas.height = nextH;
    const stepCtx = stepCanvas.getContext('2d');
    if (!stepCtx) break;
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    stepCtx.drawImage(source, 0, 0, nextW, nextH);
    source = stepCanvas;
    curW = nextW;
    curH = nextH;
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = targetW;
  outCanvas.height = targetH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('Browser photo compress support nahi kar raha.');
  }
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  if (matteDarkBackground) {
    outCtx.fillStyle = '#020617';
    outCtx.fillRect(0, 0, targetW, targetH);
  }
  outCtx.drawImage(source, 0, 0, targetW, targetH);
  return outCanvas;
}

async function compressAnnouncementPhoto(file: File, targetChars = SINGLE_PHOTO_TARGET_CHARS): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Kripya sirf Image / Photo file chunein (JPG, PNG, WebP).');
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error('Photo bahut bada hai (25 MB limit). Chhota photo chunein.');
  }

  const rawDataUrl = await readFileAsDataUrl(file);

  // If the uploaded poster is already within HD budget, keep 100% original pixels untouched (zero blur!)
  const directValid = sanitizeAnnouncementImageDataUrl(rawDataUrl);
  if (directValid && directValid.length <= targetChars) {
    return directValid;
  }

  const img = await loadImageElement(rawDataUrl);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) {
    throw new Error('Valid photo nahi mil paya. Doosra photo try karein.');
  }

  const useWebP = supportsCanvasWebP();
  const mime = useWebP ? 'image/webp' : 'image/jpeg';

  // Prioritize ultra-crisp Retina resolution & high quality first; only gently step down if needed.
  const attempts: Array<{ maxSide: number; quality: number }> = [
    { maxSide: 1920, quality: 0.94 },
    { maxSide: 1800, quality: 0.92 },
    { maxSide: 1600, quality: 0.92 },
    { maxSide: 1600, quality: 0.88 },
    { maxSide: 1440, quality: 0.90 },
    { maxSide: 1440, quality: 0.86 },
    { maxSide: 1280, quality: 0.88 },
    { maxSide: 1280, quality: 0.84 },
    { maxSide: 1120, quality: 0.84 },
    { maxSide: 1024, quality: 0.80 },
    { maxSide: 900, quality: 0.76 },
    { maxSide: 780, quality: 0.72 },
  ];

  let lastDrawnKey = '';
  let cachedCanvas: HTMLCanvasElement | null = null;
  let bestDataUrl = '';

  for (const step of attempts) {
    const scale = Math.min(1, step.maxSide / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));
    const dimKey = `${targetW}x${targetH}`;
    if (!cachedCanvas || dimKey !== lastDrawnKey) {
      cachedCanvas = drawSharpResizedImage(img, targetW, targetH, !useWebP);
      lastDrawnKey = dimKey;
    }

    const encoded = cachedCanvas.toDataURL(mime, step.quality);
    bestDataUrl = encoded;
    if (encoded.length <= targetChars) {
      break;
    }
  }

  const sanitized = sanitizeAnnouncementImageDataUrl(bestDataUrl);
  if (!sanitized || sanitized.length > HARD_MAX_IMAGE_DATA_URL_CHARS) {
    throw new Error('Photo size zyada bada hai. Kripya koi chhota ya crop kiya hua photo chunein.');
  }
  return sanitized;
}

function estimateDataUrlKB(dataUrl: string): number {
  if (!dataUrl) return 0;
  const commaIdx = dataUrl.indexOf(',');
  const b64Len = commaIdx >= 0 ? dataUrl.length - commaIdx - 1 : dataUrl.length;
  return Math.max(1, Math.round((b64Len * 0.75) / 1024));
}

export function AdminAnnouncementModal({
  isOpen,
  onClose,
  isAdminSignedIn,
  announcement,
  busy,
  error,
  onAdminSignIn,
  onSaveAnnouncement,
}: AdminAnnouncementModalProps) {
  const [kind, setKind] = useState<CloudAnnouncementKind>('offer');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [imageDataUrls, setImageDataUrls] = useState<string[]>([]);
  const [imageBusy, setImageBusy] = useState(false);
  const [activeField, setActiveField] = useState<'title' | 'message'>('message');
  const [localError, setLocalError] = useState('');

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLocalError('');
    if (announcement) {
      setKind(announcement.kind || 'offer');
      setTitle(announcement.title || '');
      setMessage(announcement.message || '');
      setImageDataUrls(
        sanitizeAnnouncementImageDataUrls(announcement.imageDataUrls, announcement.imageDataUrl)
      );
    } else {
      setKind('offer');
      setTitle('');
      setMessage('');
      setImageDataUrls([]);
    }
  }, [isOpen, announcement]);

  const isCurrentlyLive = Boolean(
    announcement?.active &&
      (announcement.title.trim() ||
        announcement.message.trim() ||
        Boolean(announcement.imageDataUrl) ||
        (announcement.imageDataUrls?.length || 0) > 0)
  );
  const hasContent = Boolean(title.trim() || message.trim() || imageDataUrls.length > 0);

  const handleInsertEmoji = (emoji: string) => {
    AppSounds.tap();
    setLocalError('');
    if (activeField === 'title') {
      const el = titleInputRef.current;
      const start = el?.selectionStart ?? title.length;
      const end = el?.selectionEnd ?? title.length;
      const next = (title.slice(0, start) + emoji + title.slice(end)).slice(0, 120);
      setTitle(next);
      requestAnimationFrame(() => {
        if (!el) return;
        const pos = Math.min(next.length, start + emoji.length);
        el.focus();
        el.setSelectionRange(pos, pos);
      });
    } else {
      const el = messageInputRef.current;
      const start = el?.selectionStart ?? message.length;
      const end = el?.selectionEnd ?? message.length;
      const next = (message.slice(0, start) + emoji + message.slice(end)).slice(0, 1000);
      setMessage(next);
      requestAnimationFrame(() => {
        if (!el) return;
        const pos = Math.min(next.length, start + emoji.length);
        el.focus();
        el.setSelectionRange(pos, pos);
      });
    }
  };

  const handlePhotoSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    const remainingSlots = MAX_ANNOUNCEMENT_PHOTOS - imageDataUrls.length;
    if (remainingSlots <= 0) {
      setLocalError(`Maximum ${MAX_ANNOUNCEMENT_PHOTOS} photos add kar sakte hain.`);
      return;
    }

    const filesToProcess = files.slice(0, remainingSlots);
    setLocalError('');
    setImageBusy(true);
    try {
      const added: string[] = [];
      let failedCount = 0;
      const existingChars = imageDataUrls.reduce((sum, u) => sum + u.length, 0);
      let usedChars = existingChars;
      const projectedTotal = imageDataUrls.length + filesToProcess.length;
      for (let i = 0; i < filesToProcess.length; i++) {
        const file = filesToProcess[i];
        const remainingFiles = filesToProcess.length - i;
        const remainingBudget = Math.max(90_000, TOTAL_PHOTOS_BUDGET_CHARS - usedChars);
        const perPhotoTarget = computePerPhotoTargetChars(
          projectedTotal,
          remainingBudget,
          remainingFiles
        );
        try {
          const compressed = await compressAnnouncementPhoto(file, perPhotoTarget);
          added.push(compressed);
          usedChars += compressed.length;
        } catch {
          failedCount++;
        }
      }
      if (added.length > 0) {
        setImageDataUrls((prev) =>
          sanitizeAnnouncementImageDataUrls([...prev, ...added])
        );
        AppSounds.success();
      }
      if (failedCount > 0 && added.length === 0) {
        setLocalError('Photo read/compress nahi ho paya. Kripya JPG ya PNG photo chunein.');
      } else if (files.length > remainingSlots) {
        setLocalError(`Sirf ${MAX_ANNOUNCEMENT_PHOTOS} photos tak add ho sakte hain.`);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Photo add karne me problem aayi.');
    } finally {
      setImageBusy(false);
    }
  };

  const handleRemovePhoto = (indexToRemove: number) => {
    AppSounds.remove();
    setImageDataUrls((prev) => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handlePublish = async () => {
    if (!hasContent) {
      setLocalError('Kripya Headline, Message ya Photo me se kam se kam ek add karein.');
      return;
    }
    setLocalError('');
    AppSounds.tap();
    await onSaveAnnouncement({
      active: true,
      kind,
      title: title.trim(),
      message: message.trim(),
      imageDataUrl: imageDataUrls[0] || '',
      imageDataUrls,
    });
  };

  const handlePause = async () => {
    setLocalError('');
    AppSounds.tap();
    await onSaveAnnouncement({
      active: false,
      kind,
      title: title.trim(),
      message: message.trim(),
      imageDataUrl: imageDataUrls[0] || '',
      imageDataUrls,
    });
  };

  const handleClear = async () => {
    setLocalError('');
    AppSounds.remove();
    setTitle('');
    setMessage('');
    setImageDataUrls([]);
    await onSaveAnnouncement({
      active: false,
      kind: 'offer',
      title: '',
      message: '',
      imageDataUrl: '',
      imageDataUrls: [],
    });
  };

  const displayError = localError || error;
  const totalImagesKB = imageDataUrls.reduce((sum, url) => sum + estimateDataUrlKB(url), 0);

  if (!isOpen) return null;

  return (
    <div
      onClick={() => {
        AppSounds.tap();
        onClose();
      }}
      className="fixed inset-0 z-50 bg-slate-950/60 flex items-end sm:items-center justify-center pt-[max(3.25rem,calc(env(safe-area-inset-top)+0.75rem))] px-0 pb-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ad-modal-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="kk-modal-in w-full sm:max-w-lg max-h-full sm:max-h-[86dvh] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="kk-brand-gradient text-white px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-amber-400/20 text-amber-300 ring-1 ring-amber-300/40 flex items-center justify-center shrink-0">
              <Megaphone className="w-4.5 h-4.5" />
            </span>
            <div className="min-w-0">
              <h2 id="ad-modal-title" className="text-sm sm:text-base font-extrabold tracking-tight truncate">
                Advertisement &amp; Urgent Message
              </h2>
              <p className="text-[11px] font-medium text-indigo-100 truncate">
                Photo, Emoji &amp; Offer — Sabhi Master &amp; Sub-Master ko live dikhega
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              AppSounds.tap();
              onClose();
            }}
            aria-label="Close advertisement modal"
            className="p-2 rounded-xl text-white/80 hover:text-white hover:bg-white/15 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Always-Visible Pinned Live/Off Status Strip (never hidden behind top notch or scroll) */}
        <div
          className={`shrink-0 px-4 py-2.5 border-b flex items-center justify-between gap-2 text-xs font-bold ${
            isCurrentlyLive
              ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
              : 'bg-slate-100/95 border-slate-200 text-slate-800'
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                isCurrentlyLive ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
              }`}
            />
            <span className="leading-snug">
              {isCurrentlyLive
                ? 'LIVE — Sabhi Master, Sub-Master & Link par show ho raha hai'
                : 'OFF — Abhi koi advertisement live nahi hai'}
            </span>
          </span>
          {isCurrentlyLive ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <span className="px-2 py-0.5 rounded-md bg-slate-200 text-slate-700 text-[10px] font-extrabold uppercase tracking-wide shrink-0">
              OFF
            </span>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4">

              {!isAdminSignedIn ? (
                <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 space-y-3">
                  <div className="text-xs font-bold text-amber-950 leading-relaxed">
                    Sabhi Master, Sub-Master aur App Link par live Offer / Photo / Urgent Message bhejne ke liye pehle Admin Google Sign-In karein.
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      AppSounds.tap();
                      void onAdminSignIn();
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
                  >
                    {busy ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <ShieldCheck className="w-4 h-4 text-emerald-300" />
                    )}
                    <span>Admin Google Sign-In Karein</span>
                  </button>
                </div>
              ) : (
                <>
                  {/* Banner Type Selector */}
                  <div className="space-y-1.5">
                    <div className="text-xs font-extrabold text-slate-800">
                      Message Type Chunein
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          {
                            id: 'offer' as const,
                            label: 'Special Offer',
                            sub: 'Gold Ad Banner',
                            icon: Sparkles,
                            activeCls:
                              'bg-[#0B1E47] text-white border-amber-400 ring-2 ring-amber-300/60',
                            idleCls:
                              'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100',
                          },
                          {
                            id: 'urgent' as const,
                            label: 'Urgent Alert',
                            sub: 'Red Highlight',
                            icon: AlertTriangle,
                            activeCls:
                              'bg-rose-700 text-white border-rose-500 ring-2 ring-rose-300/60',
                            idleCls:
                              'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100',
                          },
                          {
                            id: 'notice' as const,
                            label: 'Notice',
                            sub: 'Clean Update',
                            icon: Megaphone,
                            activeCls:
                              'bg-indigo-700 text-white border-indigo-500 ring-2 ring-indigo-300/60',
                            idleCls:
                              'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100',
                          },
                        ]
                      ).map((opt) => {
                        const OptIcon = opt.icon;
                        const selected = kind === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              AppSounds.tap();
                              setKind(opt.id);
                            }}
                            className={`rounded-xl border px-2.5 py-2.5 text-left transition-all cursor-pointer ${
                              selected ? opt.activeCls : opt.idleCls
                            }`}
                          >
                            <OptIcon className="w-4 h-4 mb-1" />
                            <div className="text-xs font-extrabold leading-tight">{opt.label}</div>
                            <div
                              className={`text-[10px] font-semibold mt-0.5 ${
                                selected ? 'opacity-85' : 'text-slate-500'
                              }`}
                            >
                              {opt.sub}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Quick Templates */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold text-slate-500">Quick Templates:</div>
                    <div className="flex flex-wrap gap-1.5">
                      {QUICK_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl.label}
                          type="button"
                          onClick={() => {
                            AppSounds.tap();
                            setKind(tpl.kind);
                            setTitle(tpl.title);
                            setMessage(tpl.message);
                            setLocalError('');
                          }}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-200 text-[11px] font-bold text-slate-800 transition-colors cursor-pointer"
                        >
                          {tpl.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Headline Input */}
                  <label className="block space-y-1">
                    <div className="flex items-center justify-between text-xs font-extrabold text-slate-800">
                      <span>Headline / Offer Title</span>
                      <span className="text-[11px] font-mono-tabular text-slate-400">
                        {title.length}/120
                      </span>
                    </div>
                    <input
                      ref={titleInputRef}
                      type="text"
                      maxLength={120}
                      value={title}
                      onFocus={() => setActiveField('title')}
                      onChange={(e) => {
                        setTitle(e.target.value);
                        if (localError) setLocalError('');
                      }}
                      placeholder="e.g. 🎉 Special Diwali Offer! / 🚨 Urgent 1PM Cutoff"
                      className="w-full px-3.5 py-2.5 text-sm font-bold text-slate-950 bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-[var(--kk-brand)] focus:outline-none placeholder:font-medium placeholder:text-slate-400"
                    />
                  </label>

                  {/* Message Body */}
                  <label className="block space-y-1">
                    <div className="flex items-center justify-between text-xs font-extrabold text-slate-800">
                      <span>Full Message / Advertisement Details</span>
                      <span className="text-[11px] font-mono-tabular text-slate-400">
                        {message.length}/1000
                      </span>
                    </div>
                    <textarea
                      ref={messageInputRef}
                      rows={3}
                      maxLength={1000}
                      value={message}
                      onFocus={() => setActiveField('message')}
                      onChange={(e) => {
                        setMessage(e.target.value);
                        if (localError) setLocalError('');
                      }}
                      placeholder="Apna offer, bonus rate, holiday timing ya urgent message yahan likhein..."
                      className="w-full px-3.5 py-2.5 text-sm font-medium text-slate-950 bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-[var(--kk-brand)] focus:outline-none resize-none placeholder:text-slate-400 leading-relaxed"
                    />
                  </label>

                  {/* Quick Emoji Picker */}
                  <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-800">
                        <Smile className="w-4 h-4 text-amber-500" />
                        <span>Quick Emoji Add Karein</span>
                      </span>
                      <div className="inline-flex items-center rounded-lg bg-white border border-slate-200 p-0.5 text-[10px] font-bold">
                        <button
                          type="button"
                          onClick={() => setActiveField('title')}
                          className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                            activeField === 'title'
                              ? 'bg-slate-900 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Title
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveField('message')}
                          className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                            activeField === 'message'
                              ? 'bg-slate-900 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Message
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-8 sm:grid-cols-12 gap-1">
                      {QUICK_EMOJIS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => handleInsertEmoji(emoji)}
                          title={`Add ${emoji} to ${activeField === 'title' ? 'Headline' : 'Message'}`}
                          className="h-8 rounded-lg bg-white hover:bg-amber-50 active:scale-95 border border-slate-200 hover:border-amber-300 text-base flex items-center justify-center transition-all cursor-pointer"
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Multi-Photo / Poster Upload (up to 6 photos) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-slate-800">
                        Photos / Posters (Max {MAX_ANNOUNCEMENT_PHOTOS})
                      </span>
                      {imageDataUrls.length > 0 && (
                        <span className="text-[11px] font-bold text-emerald-700">
                          {imageDataUrls.length} Photo{imageDataUrls.length > 1 ? 's' : ''} · {totalImagesKB} KB
                        </span>
                      )}
                    </div>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => void handlePhotoSelect(e)}
                      className="hidden"
                    />

                    {imageDataUrls.length === 0 ? (
                      <button
                        type="button"
                        disabled={busy || imageBusy}
                        onClick={() => {
                          AppSounds.tap();
                          fileInputRef.current?.click();
                        }}
                        className="w-full py-3.5 px-4 rounded-2xl border-2 border-dashed border-slate-300 hover:border-[var(--kk-brand)] bg-slate-50 hover:bg-indigo-50/40 text-slate-700 transition-colors flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-55"
                      >
                        {imageBusy ? (
                          <RefreshCw className="w-5 h-5 animate-spin text-[var(--kk-brand)]" />
                        ) : (
                          <ImagePlus className="w-5 h-5 text-[var(--kk-brand)]" />
                        )}
                        <div className="text-left">
                          <div className="text-xs font-extrabold text-slate-900">
                            {imageBusy
                              ? 'Photos Compress Ho Rahe Hain...'
                              : 'Gallery se Ek ya Multiple Photos Chunein'}
                          </div>
                          <div className="text-[10.5px] font-semibold text-slate-500">
                            Max {MAX_ANNOUNCEMENT_PHOTOS} photos add kar sakte hain — Fit screen live slider chalega
                          </div>
                        </div>
                      </button>
                    ) : (
                      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-2.5 space-y-2.5">
                        <div className="grid grid-cols-3 gap-2">
                          {imageDataUrls.map((url, idx) => (
                            <div
                              key={`${idx}-${url.slice(-16)}`}
                              className="relative aspect-[4/3] rounded-xl overflow-hidden bg-slate-900/5 border border-slate-200 group"
                            >
                              <img
                                src={url}
                                alt={`Ad photo ${idx + 1}`}
                                className="w-full h-full object-cover block"
                              />
                              <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-md bg-slate-950/75 text-white text-[10px] font-extrabold font-mono-tabular">
                                #{idx + 1}
                              </span>
                              <button
                                type="button"
                                disabled={busy || imageBusy}
                                onClick={() => handleRemovePhoto(idx)}
                                aria-label={`Remove photo ${idx + 1}`}
                                className="absolute top-1 right-1 w-6 h-6 rounded-full bg-rose-600 hover:bg-rose-700 text-white flex items-center justify-center shadow-sm cursor-pointer disabled:opacity-55"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                          {imageDataUrls.length < MAX_ANNOUNCEMENT_PHOTOS && (
                            <button
                              type="button"
                              disabled={busy || imageBusy}
                              onClick={() => {
                                AppSounds.tap();
                                fileInputRef.current?.click();
                              }}
                              className="aspect-[4/3] rounded-xl border-2 border-dashed border-slate-300 hover:border-[var(--kk-brand)] bg-white hover:bg-indigo-50/40 flex flex-col items-center justify-center gap-1 text-slate-700 cursor-pointer disabled:opacity-55"
                            >
                              {imageBusy ? (
                                <RefreshCw className="w-4 h-4 animate-spin text-[var(--kk-brand)]" />
                              ) : (
                                <ImagePlus className="w-4 h-4 text-[var(--kk-brand)]" />
                              )}
                              <span className="text-[10.5px] font-extrabold">Add Photo</span>
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {imageDataUrls.length < MAX_ANNOUNCEMENT_PHOTOS && (
                            <button
                              type="button"
                              disabled={busy || imageBusy}
                              onClick={() => {
                                AppSounds.tap();
                                fileInputRef.current?.click();
                              }}
                              className="flex-1 py-2 px-3 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-xs font-extrabold text-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-55"
                            >
                              <ImagePlus className="w-3.5 h-3.5" />
                              <span>Aur Photo Add Karein ({imageDataUrls.length}/{MAX_ANNOUNCEMENT_PHOTOS})</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy || imageBusy}
                            onClick={() => {
                              AppSounds.remove();
                              setImageDataUrls([]);
                            }}
                            className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-xs font-extrabold text-rose-700 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-55"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Sab Hatayein</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Live Preview */}
                  {hasContent && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                        Live Preview (HD Poster View)
                      </div>
                      <AnnouncementBanner
                        announcement={{
                          active: true,
                          kind,
                          title: title.trim(),
                          message: message.trim(),
                          imageDataUrl: imageDataUrls[0] || '',
                          imageDataUrls,
                          updatedAtMs: 0,
                        }}
                        variant="login"
                        forceVisible
                      />
                    </div>
                  )}

                  {displayError && (
                    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                      <span>{displayError}</span>
                    </div>
                  )}

                  {/* Action Buttons */}
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || imageBusy || !hasContent}
                      onClick={() => void handlePublish()}
                      className="flex-1 min-w-[170px] py-3 px-4 rounded-xl kk-brand-gradient text-white text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 shadow-md hover:opacity-95 disabled:opacity-50 transition-opacity cursor-pointer"
                    >
                      {busy ? (
                        <RefreshCw className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                      <span>{isCurrentlyLive ? 'Update Live Ad' : 'Publish Live to All'}</span>
                    </button>

                    {isCurrentlyLive && (
                      <button
                        type="button"
                        disabled={busy || imageBusy}
                        onClick={() => void handlePause()}
                        className="py-3 px-3.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <EyeOff className="w-4 h-4" />
                        <span>Hide</span>
                      </button>
                    )}

                    {(hasContent || isCurrentlyLive) && (
                      <button
                        type="button"
                        disabled={busy || imageBusy}
                        onClick={() => void handleClear()}
                        title="Clear & remove advertisement"
                        className="py-3 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>Clear</span>
                      </button>
                    )}
                  </div>
                </>
              )}
        </div>
      </div>
    </div>
  );
}
