import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Edit3,
  Eye,
  EyeOff,
  Megaphone,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CloudAnnouncementKind, CloudPublicAnnouncement } from '../services/cloudSync';
import { AppSounds } from '../utils/sound';

interface AnnouncementBannerProps {
  announcement: Pick<
    CloudPublicAnnouncement,
    'active' | 'kind' | 'title' | 'message' | 'imageDataUrl' | 'imageDataUrls' | 'updatedAtMs'
  > | null;
  variant?: 'portal' | 'login' | 'admin';
  onEdit?: () => void;
  forceVisible?: boolean;
}

const AD_HIDE_PREF_KEY = 'kk-ad-hidden-pref:v1';

type AdHidePrefMap = Record<string, { sig: string; hidden: boolean }>;

function readAdHidePref(variant: string, sig: string): boolean | null {
  if (typeof window === 'undefined' || !sig) return null;
  try {
    const raw = window.localStorage.getItem(AD_HIDE_PREF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AdHidePrefMap | null;
    const entry = parsed?.[variant];
    if (entry && entry.sig === sig && typeof entry.hidden === 'boolean') {
      return entry.hidden;
    }
  } catch {
    // Ignore storage restrictions
  }
  return null;
}

function writeAdHidePref(variant: string, sig: string, hidden: boolean): void {
  if (typeof window === 'undefined' || !sig) return;
  try {
    const raw = window.localStorage.getItem(AD_HIDE_PREF_KEY);
    const parsed: AdHidePrefMap = raw ? (JSON.parse(raw) as AdHidePrefMap) || {} : {};
    parsed[variant] = { sig, hidden };
    window.localStorage.setItem(AD_HIDE_PREF_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage restrictions
  }
}

const KIND_STYLES: Record<
  CloudAnnouncementKind,
  {
    wrapper: string;
    captionBar: string;
    iconWrap: string;
    label: string;
    title: string;
    body: string;
    toggleBtn: string;
    editBtn: string;
  }
> = {
  urgent: {
    wrapper:
      'bg-gradient-to-r from-rose-700 via-red-700 to-rose-800 text-white border border-rose-400/40 shadow-md',
    captionBar: 'bg-rose-950/95 text-white border-t border-rose-500/30',
    iconWrap: 'bg-white/15 text-amber-200 ring-1 ring-white/25',
    label: 'URGENT',
    title: 'text-white',
    body: 'text-rose-50/95',
    toggleBtn: 'text-white/85 hover:text-white hover:bg-white/15',
    editBtn: 'bg-white/15 text-white hover:bg-white/25 border border-white/20',
  },
  offer: {
    wrapper:
      'bg-gradient-to-r from-[#0B1E47] via-[#132C63] to-[#1D3B7A] text-white border border-white/15 shadow-md',
    captionBar: 'bg-[#0B142B] text-white border-t border-white/10',
    iconWrap: 'bg-amber-400/20 text-amber-300 ring-1 ring-amber-300/35',
    label: 'OFFER',
    title: 'text-white',
    body: 'text-indigo-100/95',
    toggleBtn: 'text-slate-200 hover:text-white hover:bg-white/12',
    editBtn: 'bg-white/15 text-white hover:bg-white/25 border border-white/20',
  },
  notice: {
    wrapper:
      'bg-indigo-50/95 text-indigo-950 border border-indigo-200/90 shadow-xs',
    captionBar: 'bg-slate-900 text-white border-t border-white/10',
    iconWrap: 'bg-indigo-600 text-white shadow-2xs',
    label: 'NOTICE',
    title: 'text-indigo-950',
    body: 'text-indigo-900/90',
    toggleBtn: 'text-indigo-700 hover:bg-indigo-100',
    editBtn: 'bg-indigo-700 text-white hover:bg-indigo-800',
  },
};

export function AnnouncementBanner({
  announcement,
  variant = 'portal',
  onEdit,
  forceVisible = false,
}: AnnouncementBannerProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [activeSlide, setActiveSlide] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [touchPaused, setTouchPaused] = useState(false);
  const sliderRef = useRef<HTMLDivElement | null>(null);
  const touchResumeTimerRef = useRef<number | null>(null);

  const photos = useMemo(() => {
    if (!announcement) return [] as string[];
    const list: string[] = [];
    if (Array.isArray(announcement.imageDataUrls)) {
      for (const u of announcement.imageDataUrls) {
        if (typeof u === 'string' && u.startsWith('data:image/') && !list.includes(u)) {
          list.push(u);
        }
      }
    }
    if (
      list.length === 0 &&
      typeof announcement.imageDataUrl === 'string' &&
      announcement.imageDataUrl.startsWith('data:image/')
    ) {
      list.push(announcement.imageDataUrl);
    }
    return list;
  }, [announcement]);

  const imgSig = photos.map((u) => `${u.length}:${u.slice(-16)}`).join(',');
  const signature = announcement
    ? `${announcement.kind}|${announcement.title}|${announcement.message}|${imgSig}|${announcement.updatedAtMs}`
    : '';

  // Admin: defaults to HIDDEN after publishing/updating an ad (can tap Show anytime).
  // Master / Sub-Master (portal/login): defaults to SHOWN on new/updated ads, hides only when user taps Hide.
  const [bannerHidden, setBannerHidden] = useState<boolean>(() => {
    if (forceVisible) return false;
    if (variant === 'admin') return true;
    const saved = readAdHidePref(variant, signature);
    return saved !== null ? saved : false;
  });

  // Sync hide/show state whenever Admin publishes or updates the advertisement
  useEffect(() => {
    setCollapsed(false);
    setActiveSlide(0);
    setLightboxOpen(false);
    if (sliderRef.current) {
      sliderRef.current.scrollTo({ left: 0, behavior: 'auto' });
    }
    if (forceVisible) {
      setBannerHidden(false);
      return;
    }
    if (variant === 'admin') {
      // Always stay cleanly hidden on Admin side after publishing/updating
      setBannerHidden(true);
      return;
    }
    const saved = readAdHidePref(variant, signature);
    setBannerHidden(saved !== null ? saved : false);
  }, [signature, variant, forceVisible]);

  // Clamp activeSlide if photo list shrinks
  useEffect(() => {
    if (activeSlide >= photos.length && photos.length > 0) {
      setActiveSlide(0);
    }
  }, [photos.length, activeSlide]);

  // Gentle auto-advance for multi-photo banners (pauses while hidden, collapsed, or zoomed)
  useEffect(() => {
    if (photos.length <= 1 || bannerHidden || collapsed || lightboxOpen || touchPaused) return;
    const timer = window.setInterval(() => {
      setActiveSlide((prev) => {
        const next = (prev + 1) % photos.length;
        const el = sliderRef.current;
        if (el) {
          el.scrollTo({ left: next * el.clientWidth, behavior: 'smooth' });
        }
        return next;
      });
    }, 4500);
    return () => window.clearInterval(timer);
  }, [photos.length, bannerHidden, collapsed, lightboxOpen, touchPaused]);

  useEffect(() => {
    return () => {
      if (touchResumeTimerRef.current) {
        window.clearTimeout(touchResumeTimerRef.current);
      }
    };
  }, []);

  if (!announcement) return null;
  const title = (announcement.title || '').trim();
  const message = (announcement.message || '').trim();
  if (!title && !message && photos.length === 0) return null;
  if (!forceVisible && !announcement.active) return null;

  const style = KIND_STYLES[announcement.kind] || KIND_STYLES.offer;
  const Icon =
    announcement.kind === 'urgent'
      ? AlertTriangle
      : announcement.kind === 'offer'
        ? Sparkles
        : Megaphone;

  const hasText = Boolean(title || message);
  const hasPhotos = photos.length > 0;
  const isLongMessage = message.length > 140 || message.includes('\n');
  const canToggleText = hasText && isLongMessage;
  const canHideBanner = !forceVisible;
  const safeSlide = Math.min(activeSlide, Math.max(0, photos.length - 1));

  const handleSetHidden = (nextHidden: boolean) => {
    AppSounds.tap();
    setBannerHidden(nextHidden);
    if (nextHidden) {
      setLightboxOpen(false);
    }
    if (variant !== 'admin') {
      writeAdHidePref(variant, signature, nextHidden);
    }
  };

  const pauseAutoSlideBriefly = () => {
    setTouchPaused(true);
    if (touchResumeTimerRef.current) {
      window.clearTimeout(touchResumeTimerRef.current);
    }
    touchResumeTimerRef.current = window.setTimeout(() => {
      setTouchPaused(false);
    }, 7000);
  };

  const goToSlide = (nextIdx: number) => {
    if (photos.length <= 1) return;
    const wrapped = (nextIdx + photos.length) % photos.length;
    setActiveSlide(wrapped);
    pauseAutoSlideBriefly();
    const el = sliderRef.current;
    if (el) {
      el.scrollTo({ left: wrapped * el.clientWidth, behavior: 'smooth' });
    }
  };

  const handleSliderScroll = () => {
    const el = sliderRef.current;
    if (!el || el.clientWidth <= 0 || photos.length <= 1) return;
    const idx = Math.round(el.scrollLeft / el.clientWidth);
    if (idx >= 0 && idx < photos.length && idx !== activeSlide) {
      setActiveSlide(idx);
    }
  };

  // Compact 1-Line Hidden Strip (Admin default after publish, or Master/Sub-Master after tapping Hide)
  if (canHideBanner && bannerHidden) {
    const compactLabel =
      title ||
      (message ? message.split('\n')[0].slice(0, 44) : '') ||
      (variant === 'admin' ? 'Advertisement Live' : 'Advertisement');

    return (
      <div
        role="status"
        aria-live="polite"
        className="rounded-xl px-3 py-2 bg-[#0D1A32]/92 dark:bg-[#0D1A32]/92 border border-white/12 shadow-sm flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="w-6 h-6 rounded-lg bg-amber-400/18 text-amber-300 border border-amber-300/25 flex items-center justify-center shrink-0">
            <Icon className="w-3.5 h-3.5" aria-hidden="true" />
          </span>
          <span className="text-xs font-bold text-slate-100 truncate">
            {compactLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => handleSetHidden(false)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/35 text-sky-100 text-[11px] font-extrabold transition-colors cursor-pointer"
          >
            <Eye className="w-3 h-3" />
            <span>Show Ad</span>
          </button>
          {variant === 'admin' && onEdit && (
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                onEdit();
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 border border-white/15 text-white text-[11px] font-bold transition-colors cursor-pointer"
            >
              <Edit3 className="w-3 h-3" />
              <span>Edit</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <div
        role="status"
        aria-live={announcement.kind === 'urgent' ? 'assertive' : 'polite'}
        className={
          hasPhotos
            ? 'group relative rounded-2xl overflow-hidden border border-white/10 shadow-lg transition-all'
            : `rounded-2xl overflow-hidden transition-all ${style.wrapper}`
        }
      >
        {/* Clean Full-Bleed HD Poster Banner (zero distortion, zero black sidebars, Sky Points style) */}
        {hasPhotos && (
          <div className="relative w-full overflow-hidden">
            {photos.length === 1 ? (
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setLightboxOpen(true);
                }}
                aria-label="Poster full screen me dekhein"
                className="relative block w-full overflow-hidden cursor-pointer focus:outline-none"
              >
                <img
                  src={photos[0]}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-90 pointer-events-none select-none"
                />
                <img
                  src={photos[0]}
                  alt={title || 'KK Agency Advertisement'}
                  decoding="async"
                  className="relative z-10 w-full h-auto max-h-[540px] sm:max-h-[560px] object-contain mx-auto block select-none"
                />
              </button>
            ) : (
              <>
                <div
                  ref={sliderRef}
                  onScroll={handleSliderScroll}
                  onTouchStart={pauseAutoSlideBriefly}
                  className="flex items-stretch w-full overflow-x-auto snap-x snap-mandatory scroll-smooth no-scrollbar"
                >
                  {photos.map((photoUrl, idx) => (
                    <div
                      key={`${idx}-${photoUrl.slice(-16)}`}
                      className="relative w-full shrink-0 snap-center flex items-center justify-center overflow-hidden"
                    >
                      <img
                        src={photoUrl}
                        alt=""
                        aria-hidden="true"
                        className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-90 pointer-events-none select-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          AppSounds.tap();
                          setActiveSlide(idx);
                          setLightboxOpen(true);
                        }}
                        aria-label={`Poster ${idx + 1} full screen me dekhein`}
                        className="relative z-10 block w-full overflow-hidden cursor-pointer focus:outline-none"
                      >
                        <img
                          src={photoUrl}
                          alt={`${title || 'KK Agency Advertisement'} (${idx + 1})`}
                          decoding="async"
                          className="w-full h-auto max-h-[500px] sm:max-h-[540px] object-contain mx-auto block select-none"
                        />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Desktop Hover Prev / Next Controls (mobile stays 100% unobstructed with native swipe) */}
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    goToSlide(safeSlide - 1);
                  }}
                  aria-label="Previous poster"
                  className="hidden sm:flex absolute left-2 top-1/2 -translate-y-1/2 z-20 w-8 h-8 rounded-full bg-slate-950/55 hover:bg-slate-950/80 text-white items-center justify-center backdrop-blur-[2px] shadow-md opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    goToSlide(safeSlide + 1);
                  }}
                  aria-label="Next poster"
                  className="hidden sm:flex absolute right-2 top-1/2 -translate-y-1/2 z-20 w-8 h-8 rounded-full bg-slate-950/55 hover:bg-slate-950/80 text-white items-center justify-center backdrop-blur-[2px] shadow-md opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>

                {/* Minimal Centered Circular Pagination Dots (Sky Points Style) */}
                <div className="absolute bottom-2.5 inset-x-0 z-20 flex items-center justify-center gap-2 pointer-events-none">
                  {photos.map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        goToSlide(idx);
                      }}
                      aria-label={`Slide ${idx + 1}`}
                      className={`pointer-events-auto w-2 h-2 rounded-full transition-all cursor-pointer ${
                        idx === safeSlide
                          ? 'bg-white scale-110 shadow-[0_1px_4px_rgba(0,0,0,0.75)]'
                          : 'bg-white/45 hover:bg-white/75 ring-1 ring-black/25 shadow-[0_1px_3px_rgba(0,0,0,0.5)]'
                      }`}
                    />
                  ))}
                </div>
              </>
            )}

            {/* Discreet Corner Hide (+ Admin Edit) Controls on Poster-Only Banner */}
            {!hasText && (canHideBanner || (variant === 'admin' && onEdit)) && (
              <div className="absolute top-2 right-2 z-20 flex items-center gap-1.5">
                {canHideBanner && (
                  <button
                    type="button"
                    onClick={() => handleSetHidden(true)}
                    aria-label="Hide advertisement"
                    title="Hide advertisement"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-950/55 hover:bg-slate-950/80 text-white/95 border border-white/20 backdrop-blur-[2px] text-[10.5px] font-bold shadow-sm transition-colors cursor-pointer"
                  >
                    <EyeOff className="w-3 h-3" />
                    <span>Hide</span>
                  </button>
                )}
                {variant === 'admin' && onEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      onEdit();
                    }}
                    aria-label="Edit advertisement"
                    title="Edit advertisement"
                    className="w-7 h-7 rounded-lg bg-slate-950/55 hover:bg-slate-950/80 text-white/95 border border-white/20 backdrop-blur-[2px] flex items-center justify-center shadow-sm transition-colors cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Caption Strip below Poster (only if Admin entered Title or Message) OR Text-Only Banner */}
        {hasText && (
          <div
            className={`px-3.5 py-2.5 flex items-center justify-between gap-2.5 ${
              hasPhotos ? style.captionBar : ''
            }`}
          >
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              {!hasPhotos && (
                <div
                  className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${style.iconWrap}`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                </div>
              )}

              <div className="flex-1 min-w-0">
                {title && (
                  <div
                    className={`text-xs sm:text-[13px] font-extrabold leading-snug ${
                      hasPhotos ? 'text-white' : style.title
                    }`}
                  >
                    {title}
                  </div>
                )}

                {message && (
                  <p
                    className={`${title ? 'mt-0.5' : ''} text-[11.5px] sm:text-xs font-medium leading-relaxed break-words ${
                      hasPhotos ? 'text-slate-200' : style.body
                    } ${collapsed ? 'line-clamp-2' : 'whitespace-pre-line'}`}
                  >
                    {message}
                  </p>
                )}
              </div>
            </div>

            {(canToggleText || canHideBanner || (variant === 'admin' && onEdit)) && (
              <div className="flex items-center gap-1.5 shrink-0">
                {canToggleText && (
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setCollapsed((prev) => !prev);
                    }}
                    aria-label={collapsed ? 'Expand message' : 'Collapse message'}
                    className={`p-1 rounded-lg transition-colors cursor-pointer ${
                      hasPhotos ? 'text-white/80 hover:text-white hover:bg-white/10' : style.toggleBtn
                    }`}
                  >
                    {collapsed ? (
                      <ChevronDown className="w-4 h-4" />
                    ) : (
                      <ChevronUp className="w-4 h-4" />
                    )}
                  </button>
                )}

                {canHideBanner && (
                  <button
                    type="button"
                    onClick={() => handleSetHidden(true)}
                    aria-label="Hide advertisement"
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-bold transition-colors cursor-pointer ${
                      hasPhotos
                        ? 'bg-white/10 hover:bg-white/20 text-slate-100 border border-white/15'
                        : style.editBtn
                    }`}
                  >
                    <EyeOff className="w-3 h-3" />
                    <span>Hide</span>
                  </button>
                )}

                {variant === 'admin' && onEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      onEdit();
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-bold transition-colors cursor-pointer ${
                      hasPhotos
                        ? 'bg-white/12 hover:bg-white/20 text-white border border-white/15'
                        : style.editBtn
                    }`}
                  >
                    <Edit3 className="w-3 h-3" />
                    <span>Edit</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Full-screen HD photo preview lightbox (portaled to document.body so it covers header & bottom nav) */}
      {lightboxOpen &&
        photos.length > 0 &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Advertisement Poster Preview"
            onClick={() => {
              AppSounds.tap();
              setLightboxOpen(false);
            }}
            className="fixed inset-0 z-[80] bg-slate-950/95 backdrop-blur-xs flex flex-col items-center justify-center p-3 sm:p-5"
          >
            <div className="w-full max-w-2xl flex items-center justify-between gap-3 mb-3">
              <div className="text-white text-sm font-extrabold truncate">
                {title || 'Advertisement Poster'}
                {photos.length > 1 ? ` (${safeSlide + 1}/${photos.length})` : ''}
              </div>
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setLightboxOpen(false);
                }}
                aria-label="Close photo preview"
                className="p-2 rounded-xl bg-white/15 hover:bg-white/25 text-white transition-colors cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-2xl flex items-center justify-center"
            >
              <img
                src={photos[safeSlide]}
                alt={title || 'KK Agency Advertisement'}
                className="w-full max-h-[82dvh] object-contain rounded-2xl shadow-2xl"
              />
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      goToSlide(safeSlide - 1);
                    }}
                    aria-label="Previous photo"
                    className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-slate-950/75 hover:bg-slate-950 text-white flex items-center justify-center shadow-lg cursor-pointer"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      goToSlide(safeSlide + 1);
                    }}
                    aria-label="Next photo"
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-slate-950/75 hover:bg-slate-950 text-white flex items-center justify-center shadow-lg cursor-pointer"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>
            {photos.length > 1 && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="mt-3 flex items-center gap-2 overflow-x-auto max-w-full py-1 px-2"
              >
                {photos.map((thumb, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      goToSlide(idx);
                    }}
                    className={`w-12 h-12 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition-all ${
                      idx === safeSlide
                        ? 'border-white scale-105'
                        : 'border-white/25 opacity-65 hover:opacity-100'
                    }`}
                  >
                    <img src={thumb} alt={`Slide ${idx + 1}`} className="w-full h-full object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
