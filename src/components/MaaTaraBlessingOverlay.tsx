import { Volume2, VolumeX } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AppSounds, isSoundEnabled } from '../utils/sound';

const BLESSING_EVENT_NAME = 'kk-maa-tara-blessing';
const MAA_TARA_YT_VIDEO_ID = 'h9cz-kCnF3M';
const MAA_TARA_VIDEO_MP4_SRC = '/assets/maa-tara-aarti.mp4';
const MAA_TARA_VIDEO_POSTER_SRC = '/assets/maa-tara-aarti-poster.jpg';
const FALLBACK_OVERLAY_DURATION_MS = 5200;
const FADE_OUT_MS = 450;

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  unMute: () => void;
  mute: () => void;
  setVolume: (volume: number) => void;
  getPlayerState: () => number;
  destroy: () => void;
}

interface YTNamespace {
  Player: new (
    element: HTMLElement | string,
    config: {
      videoId: string;
      width?: number | string;
      height?: number | string;
      playerVars?: Record<string, number | string>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
        onError?: (event: { data: number }) => void;
      };
    }
  ) => YTPlayerInstance;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTNamespace> | null = null;

function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('No window'));
  }
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevReady === 'function') {
        try {
          prevReady();
        } catch {
          // ignore
        }
      }
      if (window.YT && typeof window.YT.Player === 'function') {
        resolve(window.YT);
      } else {
        reject(new Error('YT API unavailable'));
      }
    };

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existing) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => {
        ytApiPromise = null;
        reject(new Error('Failed to load YouTube IFrame API'));
      };
      document.head.appendChild(tag);
    }
  });

  return ytApiPromise;
}

/**
 * Triggers the full-screen Hibiscus (🌺) flower shower + "Jay Tara Jay Maa Tara" YouTube tone.
 * Dispatches synchronously inside the click/tap gesture so mobile browsers allow audio playback.
 */
export function triggerMaaTaraBlessing() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([12, 32, 16]);
    }
  } catch {
    // ignore unsupported vibration
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(BLESSING_EVENT_NAME));
  }
}

/**
 * Crisp custom Joba Phul / Red Hibiscus (🌺) vector illustration matching vibrant crimson-pink
 * petals, golden-red stamen, and fresh green leaves with transparent background.
 */
const HibiscusSvg = memo(function HibiscusSvg({ size }: { size: number }) {
  const uid = useId();
  const petalGradId = `hb-p-${uid}`;
  const centerGradId = `hb-c-${uid}`;
  const leafGradId = `hb-l-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
      className="block overflow-visible"
    >
      <defs>
        <radialGradient id={petalGradId} cx="48%" cy="62%" r="60%">
          <stop offset="0%" stopColor="#9F1239" />
          <stop offset="32%" stopColor="#E11D48" />
          <stop offset="72%" stopColor="#F43F5E" />
          <stop offset="100%" stopColor="#FB7185" />
        </radialGradient>
        <radialGradient id={centerGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4C0519" />
          <stop offset="100%" stopColor="#881337" />
        </radialGradient>
        <linearGradient id={leafGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#4ADE80" />
          <stop offset="100%" stopColor="#15803D" />
        </linearGradient>
      </defs>

      {/* Two green hibiscus leaves */}
      <path
        d="M27 71 C14 73 10 86 18 92 C28 94 38 84 37 74 Z"
        fill={`url(#${leafGradId})`}
      />
      <path
        d="M73 71 C86 73 90 86 82 92 C72 94 62 84 63 74 Z"
        fill={`url(#${leafGradId})`}
      />

      {/* Five lush layered crimson-pink hibiscus petals */}
      {[0, 72, 144, 216, 288].map((deg) => (
        <g key={deg} transform={`rotate(${deg} 50 50)`}>
          <path
            d="M50 50 C34 40 24 18 39 10 C46 6 54 6 61 10 C76 18 66 40 50 50 Z"
            fill={`url(#${petalGradId})`}
            stroke="#BE123C"
            strokeWidth="0.9"
          />
          <path
            d="M50 47 C47 34 45 22 48 13"
            stroke="#FDA4AF"
            strokeOpacity="0.45"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </g>
      ))}

      {/* Deep ruby core */}
      <circle cx="50" cy="50" r="8.5" fill={`url(#${centerGradId})`} />

      {/* Stamen stalk + golden pollen buds + crimson tips */}
      <path
        d="M50 50 Q42 36 33 25"
        stroke="#BE123C"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <circle cx="44" cy="40" r="2.7" fill="#FACC15" />
      <circle cx="48" cy="36" r="2.4" fill="#FDE047" />
      <circle cx="40" cy="34" r="2.6" fill="#FACC15" />
      <circle cx="44" cy="30" r="2.4" fill="#FDE047" />
      <circle cx="37" cy="29" r="2.2" fill="#FACC15" />
      <circle cx="31" cy="22" r="4.1" fill="#EF4444" stroke="#991B1B" strokeWidth="0.8" />
      <circle cx="38" cy="19" r="3.6" fill="#F43F5E" stroke="#991B1B" strokeWidth="0.8" />
      <circle cx="28" cy="29" r="3.4" fill="#EF4444" stroke="#991B1B" strokeWidth="0.8" />
    </svg>
  );
});

interface FallingFlowerSpec {
  id: number;
  leftPct: number;
  size: number;
  delayMs: number;
  durationMs: number;
  swayPx: number;
  rotStart: number;
  rotEnd: number;
}

interface BurstFlowerSpec {
  id: number;
  tx: number;
  ty: number;
  size: number;
  delayMs: number;
  rot: number;
}

interface SparkleSpec {
  id: number;
  leftPct: number;
  topPct: number;
  size: number;
  delayMs: number;
}

export const MaaTaraBlessingOverlay = memo(function MaaTaraBlessingOverlay() {
  const [burstId, setBurstId] = useState(0);
  const [visible, setVisible] = useState(false);
  const [closing, setClosing] = useState(false);
  const [tonePlaying, setTonePlaying] = useState(false);
  const [needsDirectTap, setNeedsDirectTap] = useState(false);
  const [videoFrameReady, setVideoFrameReady] = useState(false);

  const hideTimerRef = useRef<number | null>(null);
  const fadeTimerRef = useRef<number | null>(null);
  const playCheckTimerRef = useRef<number | null>(null);
  const videoWatchdogTimerRef = useRef<number | null>(null);
  const videoRetryCountRef = useRef<number>(0);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const ytReadyRef = useRef(false);
  const pendingPlayRef = useRef(false);
  const visibleRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const clearVideoWatchdog = useCallback(() => {
    if (videoWatchdogTimerRef.current !== null) {
      window.clearTimeout(videoWatchdogTimerRef.current);
      videoWatchdogTimerRef.current = null;
    }
  }, []);

  const attemptVideoPlay = useCallback((videoEl: HTMLVideoElement | null, resetToStart = false) => {
    if (!videoEl) return;
    try {
      videoEl.defaultMuted = true;
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.loop = true;
      videoEl.setAttribute('muted', '');
      videoEl.setAttribute('playsinline', '');
      videoEl.setAttribute('webkit-playsinline', '');

      // Only reload if the media element errored or has no source; NEVER abort an active fetch
      if (videoEl.error || videoEl.networkState === 3) {
        videoEl.src = MAA_TARA_VIDEO_MP4_SRC;
        videoEl.load();
      } else if (resetToStart && videoEl.readyState >= 1) {
        try {
          videoEl.currentTime = 0;
        } catch {
          // ignore seek errors while buffering on iOS
        }
      }

      const playPromise = videoEl.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Will retry on loadeddata/canplay or watchdog once buffered
        });
      }
    } catch {
      // ignore playback errors
    }
  }, []);

  const scheduleVideoWatchdog = useCallback(() => {
    clearVideoWatchdog();
    if (!visibleRef.current) return;
    videoWatchdogTimerRef.current = window.setTimeout(() => {
      videoWatchdogTimerRef.current = null;
      if (!visibleRef.current) return;
      const v = videoRef.current;
      if (!v) return;
      const hasLiveFrame = !v.paused && v.readyState >= 2 && v.videoWidth > 0;
      if (hasLiveFrame) {
        setVideoFrameReady(true);
        return;
      }
      if (videoRetryCountRef.current < 2) {
        videoRetryCountRef.current += 1;
        try {
          if (v.readyState < 2 || v.error) {
            v.src = `${MAA_TARA_VIDEO_MP4_SRC}?r=${Date.now()}`;
            v.load();
          }
          attemptVideoPlay(v, false);
        } catch {
          // ignore
        }
        scheduleVideoWatchdog();
      }
    }, 1400);
  }, [attemptVideoPlay, clearVideoWatchdog]);

  const clearHideTimers = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  }, []);

  const clearPlayCheckTimer = useCallback(() => {
    if (playCheckTimerRef.current !== null) {
      window.clearTimeout(playCheckTimerRef.current);
      playCheckTimerRef.current = null;
    }
  }, []);

  const dismissOverlaySmoothly = useCallback(() => {
    clearHideTimers();
    clearVideoWatchdog();
    if (!visibleRef.current) return;
    setClosing(true);
    fadeTimerRef.current = window.setTimeout(() => {
      fadeTimerRef.current = null;
      visibleRef.current = false;
      setVisible(false);
      setClosing(false);
    }, FADE_OUT_MS);
  }, [clearHideTimers, clearVideoWatchdog]);

  const scheduleFallbackHide = useCallback(
    (delayMs = FALLBACK_OVERLAY_DURATION_MS) => {
      clearHideTimers();
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        dismissOverlaySmoothly();
      }, delayMs);
    },
    [clearHideTimers, dismissOverlaySmoothly]
  );

  const stopTone = useCallback(() => {
    clearPlayCheckTimer();
    clearVideoWatchdog();
    pendingPlayRef.current = false;
    setTonePlaying(false);
    setNeedsDirectTap(false);
    try {
      videoRef.current?.pause();
    } catch {
      // ignore
    }
    try {
      ytPlayerRef.current?.stopVideo();
    } catch {
      // ignore
    }
    dismissOverlaySmoothly();
  }, [clearPlayCheckTimer, clearVideoWatchdog, dismissOverlaySmoothly]);

  const startTonePlayback = useCallback(() => {
    if (!isSoundEnabled()) {
      scheduleFallbackHide(FALLBACK_OVERLAY_DURATION_MS);
      return;
    }
    const player = ytPlayerRef.current;
    if (!player || !ytReadyRef.current) {
      pendingPlayRef.current = true;
      // Safety net in case YouTube IFrame API is blocked/offline
      scheduleFallbackHide(6500);
      return;
    }

    pendingPlayRef.current = false;
    setNeedsDirectTap(false);
    clearPlayCheckTimer();
    clearHideTimers();

    try {
      player.unMute();
      player.setVolume(100);
      player.seekTo(0, true);
      player.playVideo();
    } catch {
      AppSounds.maaTaraChime();
      scheduleFallbackHide(FALLBACK_OVERLAY_DURATION_MS);
      return;
    }

    // Verify playback actually started (some strict iOS Safari builds require a direct tap inside cross-origin iframe once)
    playCheckTimerRef.current = window.setTimeout(() => {
      playCheckTimerRef.current = null;
      try {
        const state = ytPlayerRef.current?.getPlayerState();
        // 1 = PLAYING, 3 = BUFFERING
        if (state !== 1 && state !== 3) {
          setNeedsDirectTap(true);
        }
      } catch {
        setNeedsDirectTap(true);
      }
    }, 1500);
  }, [clearHideTimers, clearPlayCheckTimer, scheduleFallbackHide]);

  // Pre-mount official YouTube IFrame Player once so Maa Tara tone starts instantly on tap
  useEffect(() => {
    let cancelled = false;

    loadYouTubeIframeApi()
      .then((YT) => {
        const container = ytContainerRef.current;
        if (cancelled || !container || ytPlayerRef.current) return;
        // CRITICAL: Never pass a React-rendered DOM node directly to YT.Player!
        // YouTube IFrame API calls parentNode.replaceChild(iframe, targetEl), which removes
        // React's node from the DOM and triggers Safari's "NotFoundError: The object can not
        // be found here" crash whenever sibling state (like needsDirectTap) re-renders.
        const mountEl = document.createElement('div');
        container.replaceChildren(mountEl);

        const player = new YT.Player(mountEl, {
          videoId: MAA_TARA_YT_VIDEO_ID,
          width: 220,
          height: 124,
          playerVars: {
            autoplay: 0,
            controls: 1,
            playsinline: 1,
            rel: 0,
            fs: 0,
            modestbranding: 1,
            enablejsapi: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              if (cancelled) return;
              ytReadyRef.current = true;
              if (pendingPlayRef.current) {
                startTonePlayback();
              }
            },
            onStateChange: (ev) => {
              if (cancelled) return;
              if (ev.data === 1 || ev.data === 3) {
                // PLAYING or BUFFERING — keep full-screen Joba Phul + Maa Tara video alive for the entire tone!
                clearHideTimers();
                if (ev.data === 1) {
                  clearPlayCheckTimer();
                  setNeedsDirectTap(false);
                  setTonePlaying(true);
                  if (!visibleRef.current) {
                    visibleRef.current = true;
                    videoRetryCountRef.current = 0;
                    setClosing(false);
                    setBurstId((prev) => prev + 1);
                    setVisible(true);
                    attemptVideoPlay(videoRef.current, true);
                    scheduleVideoWatchdog();
                  } else {
                    setClosing(false);
                    if (videoRef.current?.paused) {
                      attemptVideoPlay(videoRef.current, false);
                    }
                  }
                }
              } else if (ev.data === 0 || ev.data === 2) {
                // ENDED or PAUSED — gracefully end full-screen Joba Phul + Maa Tara video
                setTonePlaying(false);
                dismissOverlaySmoothly();
              }
            },
            onError: () => {
              if (cancelled) return;
              clearPlayCheckTimer();
              setTonePlaying(false);
              setNeedsDirectTap(false);
              // Offline fallback: play gentle auspicious temple bell chime and auto-close after 5.2s
              if (pendingPlayRef.current || visibleRef.current) {
                pendingPlayRef.current = false;
                AppSounds.maaTaraChime();
                scheduleFallbackHide(FALLBACK_OVERLAY_DURATION_MS);
              }
            },
          },
        });
        ytPlayerRef.current = player;
      })
      .catch(() => {
        // Offline / blocked YouTube script — fallback chime handles tap cleanly
      });

    return () => {
      cancelled = true;
      clearPlayCheckTimer();
      clearHideTimers();
      clearVideoWatchdog();
      ytReadyRef.current = false;
      try {
        ytPlayerRef.current?.destroy();
      } catch {
        // ignore
      }
      ytPlayerRef.current = null;
      try {
        ytContainerRef.current?.replaceChildren();
      } catch {
        // ignore
      }
    };
  }, [
    attemptVideoPlay,
    clearHideTimers,
    clearPlayCheckTimer,
    clearVideoWatchdog,
    dismissOverlaySmoothly,
    scheduleFallbackHide,
    scheduleVideoWatchdog,
    startTonePlayback,
  ]);

  useEffect(() => {
    const onTrigger = () => {
      clearHideTimers();
      clearVideoWatchdog();
      visibleRef.current = true;
      videoRetryCountRef.current = 0;
      setClosing(false);
      setBurstId((prev) => prev + 1);
      setVisible(true);
      // Start pre-mounted <video> synchronously INSIDE the click/tap gesture so iOS Safari
      // (even in Low Power Mode) grants autoplay immediately before YouTube takes media focus!
      attemptVideoPlay(videoRef.current, true);
      scheduleVideoWatchdog();
      startTonePlayback();
    };

    window.addEventListener(BLESSING_EVENT_NAME, onTrigger);
    return () => {
      window.removeEventListener(BLESSING_EVENT_NAME, onTrigger);
      clearHideTimers();
      clearVideoWatchdog();
    };
  }, [attemptVideoPlay, clearHideTimers, clearVideoWatchdog, scheduleVideoWatchdog, startTonePlayback]);

  // Keep video playback synced with overlay visibility & resume after mobile tab wake
  useEffect(() => {
    const videoEl = videoRef.current;
    if (visible && burstId > 0) {
      if (videoEl && (videoEl.paused || videoEl.readyState < 2)) {
        attemptVideoPlay(videoEl, false);
      }
      scheduleVideoWatchdog();
    } else if (videoEl) {
      clearVideoWatchdog();
      try {
        videoEl.pause();
      } catch {
        // ignore
      }
    }
  }, [visible, burstId, attemptVideoPlay, clearVideoWatchdog, scheduleVideoWatchdog]);

  useEffect(() => {
    const onVisChange = () => {
      if (document.visibilityState === 'visible' && visibleRef.current) {
        attemptVideoPlay(videoRef.current, false);
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, [attemptVideoPlay]);

  // Deterministic rich shower layout (38 full-screen continuously falling hibiscus flowers + 14 center mandala burst flowers)
  const fallingFlowers = useMemo<FallingFlowerSpec[]>(() => {
    const list: FallingFlowerSpec[] = [];
    const count = 38;
    for (let i = 0; i < count; i++) {
      const seed = (i * 37 + 13) % 100;
      const leftPct = ((i / count) * 96 + (seed % 7) * 0.6) % 98;
      const size = 30 + ((i * 11) % 34);
      const durationMs = 3600 + ((i * 197) % 2200);
      const delayMs = ((i * 211) % durationMs);
      const swayPx = (i % 2 === 0 ? 1 : -1) * (18 + (seed % 34));
      const rotStart = -35 + (seed % 70);
      const rotEnd = rotStart + (i % 2 === 0 ? 1 : -1) * (160 + (seed % 180));
      list.push({ id: i, leftPct, size, delayMs, durationMs, swayPx, rotStart, rotEnd });
    }
    return list;
  }, []);

  const burstFlowers = useMemo<BurstFlowerSpec[]>(() => {
    const list: BurstFlowerSpec[] = [];
    const count = 14;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const radius = i % 2 === 0 ? 175 : 138;
      list.push({
        id: i,
        tx: Math.round(Math.cos(angle) * radius),
        ty: Math.round(Math.sin(angle) * radius),
        size: i % 2 === 0 ? 44 : 34,
        delayMs: (i % 4) * 160,
        rot: Math.round((angle * 180) / Math.PI) + 90,
      });
    }
    return list;
  }, []);

  const sparkles = useMemo<SparkleSpec[]>(() => {
    const list: SparkleSpec[] = [];
    for (let i = 0; i < 18; i++) {
      list.push({
        id: i,
        leftPct: (i * 23 + 7) % 94,
        topPct: (i * 31 + 11) % 88,
        size: 6 + (i % 4) * 3,
        delayMs: (i % 6) * 200,
      });
    }
    return list;
  }, []);

  const overlayActive = visible && burstId > 0;

  return (
    <>
      {/* Persistent Pre-Loaded YouTube Audio Player Container
          - Invisible (opacity 0.001) during normal auto-play so UI stays 100% clean
          - Elevates into a compact tappable card ONLY if strict iOS Safari blocks cross-origin autoplay */}
      <div
        className={
          needsDirectTap
            ? 'fixed left-1/2 -translate-x-1/2 bottom-[calc(5.2rem+env(safe-area-inset-bottom))] lg:bottom-5 z-[125] bg-[#160812]/96 border border-amber-300/60 rounded-2xl p-2 shadow-2xl flex flex-col items-center gap-1.5'
            : 'fixed bottom-0 left-0 w-[220px] h-[124px] opacity-[0.001] pointer-events-none -z-10 overflow-hidden'
        }
      >
        {needsDirectTap && (
          <div className="w-full flex items-center justify-between gap-2 px-1">
            <span className="text-[11px] font-extrabold text-amber-200 flex items-center gap-1">
              <Volume2 className="w-3.5 h-3.5 text-rose-400" />
              <span>Tap Play · জয় মা তারা</span>
            </span>
            <button
              type="button"
              onClick={stopTone}
              aria-label="Close tone prompt"
              className="text-[11px] font-bold text-slate-300 hover:text-white px-1.5 py-0.5 rounded-md bg-white/10 cursor-pointer"
            >
              Close
            </button>
          </div>
        )}
        <div
          ref={ytContainerRef}
          className={needsDirectTap ? 'rounded-xl overflow-hidden w-[220px] h-[124px]' : 'w-[220px] h-[124px]'}
        />
      </div>

      {/* Compact Stop Pill while "Jay Tara Jay Maa Tara" tone & animation are active */}
      {(tonePlaying || visible) && !needsDirectTap && (
        <div className="fixed left-1/2 -translate-x-1/2 bottom-[calc(5.2rem+env(safe-area-inset-bottom))] lg:bottom-6 z-[126]">
          <button
            type="button"
            onClick={stopTone}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#240914]/95 border border-amber-300/65 text-amber-100 shadow-2xl text-xs font-extrabold cursor-pointer active:scale-95 transition-transform"
          >
            <HibiscusSvg size={18} />
            <span>জয় মা তারা</span>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-600/95 text-white text-[10px]">
              <VolumeX className="w-3 h-3" />
              <span>Stop</span>
            </span>
          </button>
        </div>
      )}

      {/* Full-screen GPU-Accelerated Hibiscus (🌺 জবা ফুল) Shower + Persistent Pre-Warmed Maa Tara Aarti Video */}
      <div
        aria-live="polite"
        aria-label="জয় মা তারা"
        aria-hidden={!overlayActive}
        className={
          overlayActive
            ? `kk-blessing-overlay ${closing ? 'kk-blessing-closing' : ''} fixed inset-0 z-[120] pointer-events-none overflow-hidden select-none`
            : 'fixed inset-0 -z-10 opacity-0 pointer-events-none overflow-hidden select-none'
        }
      >
        {overlayActive && (
          <div key={burstId} className="absolute inset-0">
            {/* Warm sacred crimson-gold glow backdrop */}
            <div className="kk-blessing-backdrop absolute inset-0" />

            {/* Golden divine sparkles across viewport */}
            {sparkles.map((sp) => (
              <span
                key={sp.id}
                className="kk-blessing-sparkle absolute rounded-full"
                style={{
                  left: `${sp.leftPct}%`,
                  top: `${sp.topPct}%`,
                  width: `${sp.size}px`,
                  height: `${sp.size}px`,
                  animationDelay: `${sp.delayMs}ms`,
                }}
              />
            ))}

            {/* Full-screen continuously cascading red Hibiscus (🌺 জবা ফুল) flower shower */}
            {fallingFlowers.map((fl) => (
              <div
                key={fl.id}
                className="kk-hibiscus-fall absolute -top-20"
                style={
                  {
                    left: `${fl.leftPct}%`,
                    animationDelay: `${fl.delayMs}ms`,
                    animationDuration: `${fl.durationMs}ms`,
                    '--hb-sway': `${fl.swayPx}px`,
                    '--hb-rot-start': `${fl.rotStart}deg`,
                    '--hb-rot-end': `${fl.rotEnd}deg`,
                  } as React.CSSProperties
                }
              >
                <HibiscusSvg size={fl.size} />
              </div>
            ))}
          </div>
        )}

        {/* Center Divine Maa Tara Aarti Video Card + Continuous Radial Hibiscus Mandala Burst */}
        <div className="absolute inset-0 flex items-center justify-center px-4">
          {overlayActive &&
            burstFlowers.map((bf) => (
              <div
                key={`${burstId}-${bf.id}`}
                className="kk-hibiscus-burst absolute"
                style={
                  {
                    animationDelay: `${bf.delayMs}ms`,
                    '--hb-tx': `${bf.tx}px`,
                    '--hb-ty': `${bf.ty}px`,
                    '--hb-rot': `${bf.rot}deg`,
                  } as React.CSSProperties
                }
              >
                <HibiscusSvg size={bf.size} />
              </div>
            ))}

          <div
            className={`${overlayActive ? 'kk-blessing-center' : ''} flex flex-col items-center justify-center text-center px-5 py-5 rounded-3xl`}
          >
            <div className="relative mb-3.5 isolate">
              {overlayActive && <span className="kk-kali-aura -inset-3 rounded-3xl" />}
              <div className="relative z-10 w-52 h-[17.5rem] sm:w-60 sm:h-[20.25rem] rounded-2xl overflow-hidden bg-[#240914] border-2 border-amber-300/90 shadow-[0_0_32px_rgba(251,191,36,0.55),0_12px_32px_rgba(159,18,57,0.65)]">
                {/* Always-visible crisp Maa Tara poster underneath so mobile Safari NEVER flashes a black box */}
                <img
                  src={MAA_TARA_VIDEO_POSTER_SRC}
                  alt="জয় মা তারা"
                  loading="eager"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="absolute inset-0 w-full h-full object-cover object-center"
                />
                <video
                  ref={videoRef}
                  src={MAA_TARA_VIDEO_MP4_SRC}
                  muted
                  loop
                  playsInline
                  preload="auto"
                  disablePictureInPicture
                  disableRemotePlayback
                  aria-label="জয় মা তারা"
                  onLoadedData={(e) => {
                    const v = e.currentTarget;
                    if (visibleRef.current && v.paused) {
                      attemptVideoPlay(v, false);
                    }
                  }}
                  onCanPlay={(e) => {
                    const v = e.currentTarget;
                    if (visibleRef.current && v.paused) {
                      attemptVideoPlay(v, false);
                    }
                  }}
                  onPlaying={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth > 0 && v.readyState >= 2) {
                      clearVideoWatchdog();
                      setVideoFrameReady(true);
                    }
                  }}
                  onTimeUpdate={(e) => {
                    const v = e.currentTarget;
                    if (!videoFrameReady && v.currentTime > 0.01 && v.videoWidth > 0 && v.readyState >= 2) {
                      clearVideoWatchdog();
                      setVideoFrameReady(true);
                    }
                  }}
                  onStalled={() => {
                    if (visibleRef.current) {
                      scheduleVideoWatchdog();
                    }
                  }}
                  onError={() => {
                    setVideoFrameReady(false);
                    if (visibleRef.current) {
                      scheduleVideoWatchdog();
                    }
                  }}
                  className={`relative z-10 block w-full h-full object-cover object-center bg-transparent transition-opacity duration-300 ${
                    videoFrameReady ? 'opacity-100' : 'opacity-0'
                  }`}
                />
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <HibiscusSvg size={30} />
              <span className="kk-joy-ma-tara-text text-3xl sm:text-4xl font-black tracking-wide leading-tight">
                জয় মা তারা
              </span>
              <HibiscusSvg size={30} />
            </div>
          </div>
        </div>
      </div>
    </>
  );
});
