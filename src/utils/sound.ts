// Clean Click-Free Studio Sound Engine + Mobile Haptics
// - Uses pre-rendered native-rate AudioBuffers with raised-cosine fade-in/out & zero-padding
//   so phone speakers never crackle, pop, or clip.
// - Automatically recovers from iOS Home Screen / PWA background suspension ('interrupted'
//   or frozen AudioContext.currentTime) on the very next tap.
// - Supports instant user Sound ON / OFF toggle.

type SoundName =
  | 'tap'
  | 'add'
  | 'success'
  | 'warning'
  | 'limitAlert'
  | 'prizeReveal'
  | 'remove'
  | 'maaTara';

interface CleanVoiceSpec {
  freq: number;
  endFreq?: number;
  durationSec: number;
  gainPeak: number;
  delaySec?: number;
  attackSec?: number;
  octaveGain?: number;
}

const SOUND_PRIORITY: Record<SoundName, number> = {
  tap: 0,
  add: 1,
  remove: 1,
  warning: 1,
  success: 2,
  limitAlert: 2,
  prizeReveal: 2,
  maaTara: 3,
};

export type SoundStyleId = 'studio' | 'crisp' | 'chime' | 'classic';

export interface SoundStyleOption {
  id: SoundStyleId;
  label: string;
  desc: string;
}

export const SOUND_STYLES: SoundStyleOption[] = [
  { id: 'classic', label: 'Classic Click', desc: 'Snappy keypad' },
];

const SOUND_STYLE_STORAGE_KEY = 'kk-sound-style';

// Soft, warm pure-sine presets tuned for phone micro-speakers (zero harsh harmonics, zero clipping)
const STUDIO_PRESETS: Record<SoundName, CleanVoiceSpec[]> = {
  tap: [
    {
      freq: 760,
      endFreq: 540,
      durationSec: 0.036,
      gainPeak: 0.12,
      attackSec: 0.007,
      octaveGain: 0.08,
    },
  ],
  add: [
    {
      freq: 698.46,
      durationSec: 0.09,
      gainPeak: 0.13,
      delaySec: 0,
      attackSec: 0.009,
      octaveGain: 0.08,
    },
    {
      freq: 1046.5,
      durationSec: 0.14,
      gainPeak: 0.14,
      delaySec: 0.048,
      attackSec: 0.01,
      octaveGain: 0.07,
    },
  ],
  success: [
    {
      freq: 523.25,
      durationSec: 0.14,
      gainPeak: 0.11,
      delaySec: 0,
      attackSec: 0.01,
      octaveGain: 0.07,
    },
    {
      freq: 659.25,
      durationSec: 0.15,
      gainPeak: 0.12,
      delaySec: 0.048,
      attackSec: 0.01,
      octaveGain: 0.07,
    },
    {
      freq: 783.99,
      durationSec: 0.18,
      gainPeak: 0.12,
      delaySec: 0.096,
      attackSec: 0.01,
      octaveGain: 0.06,
    },
    {
      freq: 1046.5,
      durationSec: 0.24,
      gainPeak: 0.12,
      delaySec: 0.144,
      attackSec: 0.012,
      octaveGain: 0.05,
    },
  ],
  warning: [
    {
      freq: 587.33,
      durationSec: 0.09,
      gainPeak: 0.12,
      delaySec: 0,
      attackSec: 0.009,
      octaveGain: 0.05,
    },
    {
      freq: 466.16,
      durationSec: 0.12,
      gainPeak: 0.12,
      delaySec: 0.085,
      attackSec: 0.009,
      octaveGain: 0.05,
    },
  ],
  limitAlert: [
    {
      freq: 987.77,
      durationSec: 0.095,
      gainPeak: 0.13,
      delaySec: 0,
      attackSec: 0.009,
      octaveGain: 0.06,
    },
    {
      freq: 1318.51,
      durationSec: 0.12,
      gainPeak: 0.14,
      delaySec: 0.085,
      attackSec: 0.009,
      octaveGain: 0.06,
    },
    {
      freq: 987.77,
      durationSec: 0.14,
      gainPeak: 0.12,
      delaySec: 0.185,
      attackSec: 0.01,
      octaveGain: 0.05,
    },
  ],
  prizeReveal: [
    {
      freq: 587.33,
      durationSec: 0.13,
      gainPeak: 0.11,
      delaySec: 0,
      attackSec: 0.01,
      octaveGain: 0.07,
    },
    {
      freq: 739.99,
      durationSec: 0.14,
      gainPeak: 0.12,
      delaySec: 0.045,
      attackSec: 0.01,
      octaveGain: 0.07,
    },
    {
      freq: 880.0,
      durationSec: 0.17,
      gainPeak: 0.12,
      delaySec: 0.09,
      attackSec: 0.01,
      octaveGain: 0.06,
    },
    {
      freq: 1174.66,
      durationSec: 0.24,
      gainPeak: 0.12,
      delaySec: 0.135,
      attackSec: 0.012,
      octaveGain: 0.05,
    },
  ],
  remove: [
    {
      freq: 360,
      endFreq: 195,
      durationSec: 0.085,
      gainPeak: 0.13,
      delaySec: 0,
      attackSec: 0.009,
      octaveGain: 0.03,
    },
  ],
  maaTara: [
    { freq: 523.25, durationSec: 0.55, gainPeak: 0.12, delaySec: 0, attackSec: 0.012, octaveGain: 0.16 },
    { freq: 783.99, durationSec: 0.65, gainPeak: 0.12, delaySec: 0.08, attackSec: 0.012, octaveGain: 0.15 },
    { freq: 1046.5, durationSec: 0.85, gainPeak: 0.13, delaySec: 0.16, attackSec: 0.014, octaveGain: 0.14 },
    { freq: 1318.51, durationSec: 0.95, gainPeak: 0.10, delaySec: 0.28, attackSec: 0.016, octaveGain: 0.10 },
  ],
};

// Bright, airy iOS glass pop profile
const CRISP_PRESETS: Record<SoundName, CleanVoiceSpec[]> = {
  tap: [
    { freq: 1180, endFreq: 860, durationSec: 0.028, gainPeak: 0.12, attackSec: 0.004, octaveGain: 0.1 },
  ],
  add: [
    { freq: 880, durationSec: 0.075, gainPeak: 0.12, delaySec: 0, attackSec: 0.005, octaveGain: 0.11 },
    { freq: 1318.51, durationSec: 0.12, gainPeak: 0.13, delaySec: 0.04, attackSec: 0.006, octaveGain: 0.1 },
  ],
  success: [
    { freq: 783.99, durationSec: 0.11, gainPeak: 0.11, delaySec: 0, attackSec: 0.006, octaveGain: 0.1 },
    { freq: 987.77, durationSec: 0.12, gainPeak: 0.12, delaySec: 0.042, attackSec: 0.006, octaveGain: 0.1 },
    { freq: 1567.98, durationSec: 0.2, gainPeak: 0.12, delaySec: 0.084, attackSec: 0.007, octaveGain: 0.08 },
  ],
  warning: [
    { freq: 740, durationSec: 0.08, gainPeak: 0.12, delaySec: 0, attackSec: 0.006, octaveGain: 0.07 },
    { freq: 554.37, durationSec: 0.11, gainPeak: 0.12, delaySec: 0.078, attackSec: 0.006, octaveGain: 0.07 },
  ],
  limitAlert: [
    { freq: 1174.66, durationSec: 0.08, gainPeak: 0.13, delaySec: 0, attackSec: 0.005, octaveGain: 0.09 },
    { freq: 1567.98, durationSec: 0.11, gainPeak: 0.14, delaySec: 0.075, attackSec: 0.005, octaveGain: 0.09 },
    { freq: 1174.66, durationSec: 0.13, gainPeak: 0.12, delaySec: 0.16, attackSec: 0.006, octaveGain: 0.07 },
  ],
  prizeReveal: [
    { freq: 783.99, durationSec: 0.1, gainPeak: 0.11, delaySec: 0, attackSec: 0.006, octaveGain: 0.1 },
    { freq: 1046.5, durationSec: 0.12, gainPeak: 0.12, delaySec: 0.04, attackSec: 0.006, octaveGain: 0.1 },
    { freq: 1318.51, durationSec: 0.15, gainPeak: 0.12, delaySec: 0.08, attackSec: 0.006, octaveGain: 0.09 },
    { freq: 1567.98, durationSec: 0.22, gainPeak: 0.12, delaySec: 0.12, attackSec: 0.008, octaveGain: 0.08 },
  ],
  remove: [
    { freq: 490, endFreq: 250, durationSec: 0.07, gainPeak: 0.12, delaySec: 0, attackSec: 0.005, octaveGain: 0.05 },
  ],
  maaTara: [
    { freq: 523.25, durationSec: 0.55, gainPeak: 0.12, delaySec: 0, attackSec: 0.012, octaveGain: 0.16 },
    { freq: 783.99, durationSec: 0.65, gainPeak: 0.12, delaySec: 0.08, attackSec: 0.012, octaveGain: 0.15 },
    { freq: 1046.5, durationSec: 0.85, gainPeak: 0.13, delaySec: 0.16, attackSec: 0.014, octaveGain: 0.14 },
    { freq: 1318.51, durationSec: 0.95, gainPeak: 0.10, delaySec: 0.28, attackSec: 0.016, octaveGain: 0.10 },
  ],
};

// Melodic bell / royal chime profile
const CHIME_PRESETS: Record<SoundName, CleanVoiceSpec[]> = {
  tap: [
    { freq: 920, endFreq: 880, durationSec: 0.055, gainPeak: 0.11, attackSec: 0.006, octaveGain: 0.14 },
  ],
  add: [
    { freq: 659.25, durationSec: 0.13, gainPeak: 0.12, delaySec: 0, attackSec: 0.008, octaveGain: 0.15 },
    { freq: 987.77, durationSec: 0.19, gainPeak: 0.13, delaySec: 0.052, attackSec: 0.008, octaveGain: 0.14 },
  ],
  success: [
    { freq: 587.33, durationSec: 0.18, gainPeak: 0.11, delaySec: 0, attackSec: 0.009, octaveGain: 0.14 },
    { freq: 880.0, durationSec: 0.2, gainPeak: 0.12, delaySec: 0.055, attackSec: 0.009, octaveGain: 0.14 },
    { freq: 1174.66, durationSec: 0.26, gainPeak: 0.12, delaySec: 0.11, attackSec: 0.01, octaveGain: 0.12 },
  ],
  warning: [
    { freq: 523.25, durationSec: 0.12, gainPeak: 0.12, delaySec: 0, attackSec: 0.009, octaveGain: 0.1 },
    { freq: 440.0, durationSec: 0.16, gainPeak: 0.12, delaySec: 0.095, attackSec: 0.009, octaveGain: 0.1 },
  ],
  limitAlert: [
    { freq: 880, durationSec: 0.13, gainPeak: 0.13, delaySec: 0, attackSec: 0.008, octaveGain: 0.15 },
    { freq: 1174.66, durationSec: 0.16, gainPeak: 0.13, delaySec: 0.09, attackSec: 0.008, octaveGain: 0.15 },
    { freq: 1318.51, durationSec: 0.2, gainPeak: 0.12, delaySec: 0.18, attackSec: 0.009, octaveGain: 0.13 },
  ],
  prizeReveal: [
    { freq: 523.25, durationSec: 0.16, gainPeak: 0.11, delaySec: 0, attackSec: 0.009, octaveGain: 0.14 },
    { freq: 659.25, durationSec: 0.18, gainPeak: 0.12, delaySec: 0.05, attackSec: 0.009, octaveGain: 0.14 },
    { freq: 783.99, durationSec: 0.22, gainPeak: 0.12, delaySec: 0.1, attackSec: 0.009, octaveGain: 0.13 },
    { freq: 1046.5, durationSec: 0.28, gainPeak: 0.12, delaySec: 0.15, attackSec: 0.01, octaveGain: 0.12 },
  ],
  remove: [
    { freq: 440, endFreq: 260, durationSec: 0.11, gainPeak: 0.12, delaySec: 0, attackSec: 0.009, octaveGain: 0.08 },
  ],
  maaTara: [
    { freq: 523.25, durationSec: 0.55, gainPeak: 0.12, delaySec: 0, attackSec: 0.012, octaveGain: 0.16 },
    { freq: 783.99, durationSec: 0.65, gainPeak: 0.12, delaySec: 0.08, attackSec: 0.012, octaveGain: 0.15 },
    { freq: 1046.5, durationSec: 0.85, gainPeak: 0.13, delaySec: 0.16, attackSec: 0.014, octaveGain: 0.14 },
    { freq: 1318.51, durationSec: 0.95, gainPeak: 0.10, delaySec: 0.28, attackSec: 0.016, octaveGain: 0.10 },
  ],
};

// Short, snappy calculator/keypad click profile
const CLASSIC_PRESETS: Record<SoundName, CleanVoiceSpec[]> = {
  tap: [
    { freq: 520, endFreq: 310, durationSec: 0.022, gainPeak: 0.14, attackSec: 0.003, octaveGain: 0.04 },
  ],
  add: [
    { freq: 620, durationSec: 0.055, gainPeak: 0.13, delaySec: 0, attackSec: 0.004, octaveGain: 0.04 },
    { freq: 920, durationSec: 0.08, gainPeak: 0.14, delaySec: 0.036, attackSec: 0.004, octaveGain: 0.04 },
  ],
  success: [
    { freq: 660, durationSec: 0.075, gainPeak: 0.12, delaySec: 0, attackSec: 0.004, octaveGain: 0.04 },
    { freq: 880, durationSec: 0.09, gainPeak: 0.13, delaySec: 0.045, attackSec: 0.004, octaveGain: 0.04 },
    { freq: 1100, durationSec: 0.13, gainPeak: 0.13, delaySec: 0.09, attackSec: 0.005, octaveGain: 0.04 },
  ],
  warning: [
    { freq: 480, durationSec: 0.065, gainPeak: 0.13, delaySec: 0, attackSec: 0.004, octaveGain: 0.03 },
    { freq: 380, durationSec: 0.085, gainPeak: 0.13, delaySec: 0.068, attackSec: 0.004, octaveGain: 0.03 },
  ],
  limitAlert: [
    { freq: 900, durationSec: 0.07, gainPeak: 0.14, delaySec: 0, attackSec: 0.004, octaveGain: 0.05 },
    { freq: 1200, durationSec: 0.085, gainPeak: 0.14, delaySec: 0.07, attackSec: 0.004, octaveGain: 0.05 },
    { freq: 900, durationSec: 0.095, gainPeak: 0.13, delaySec: 0.145, attackSec: 0.004, octaveGain: 0.04 },
  ],
  prizeReveal: [
    { freq: 600, durationSec: 0.08, gainPeak: 0.12, delaySec: 0, attackSec: 0.004, octaveGain: 0.05 },
    { freq: 800, durationSec: 0.09, gainPeak: 0.13, delaySec: 0.042, attackSec: 0.004, octaveGain: 0.05 },
    { freq: 1000, durationSec: 0.11, gainPeak: 0.13, delaySec: 0.084, attackSec: 0.004, octaveGain: 0.05 },
    { freq: 1200, durationSec: 0.16, gainPeak: 0.13, delaySec: 0.126, attackSec: 0.005, octaveGain: 0.04 },
  ],
  remove: [
    { freq: 320, endFreq: 170, durationSec: 0.055, gainPeak: 0.14, delaySec: 0, attackSec: 0.003, octaveGain: 0.02 },
  ],
  maaTara: [
    { freq: 523.25, durationSec: 0.55, gainPeak: 0.13, delaySec: 0, attackSec: 0.012, octaveGain: 0.16 },
    { freq: 783.99, durationSec: 0.65, gainPeak: 0.13, delaySec: 0.08, attackSec: 0.012, octaveGain: 0.15 },
    { freq: 1046.5, durationSec: 0.85, gainPeak: 0.14, delaySec: 0.16, attackSec: 0.014, octaveGain: 0.14 },
    { freq: 1318.51, durationSec: 0.95, gainPeak: 0.11, delaySec: 0.28, attackSec: 0.016, octaveGain: 0.10 },
  ],
};

const SOUND_PROFILES: Record<SoundStyleId, Record<SoundName, CleanVoiceSpec[]>> = {
  studio: STUDIO_PRESETS,
  crisp: CRISP_PRESETS,
  chime: CHIME_PRESETS,
  classic: CLASSIC_PRESETS,
};

const PERMANENT_SOUND_STYLE: SoundStyleId = 'classic';

function ensurePermanentSoundStyle(): SoundStyleId {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SOUND_STYLE_STORAGE_KEY, PERMANENT_SOUND_STYLE);
    } catch {
      // ignore storage errors
    }
  }
  return PERMANENT_SOUND_STYLE;
}

let soundEnabled = true;
const activeSoundStyle: SoundStyleId = ensurePermanentSoundStyle();

export function setSoundEnabled(enabled: boolean) {
  soundEnabled = Boolean(enabled);
}

export function isSoundEnabled(): boolean {
  return soundEnabled;
}

export function getSoundStyle(): SoundStyleId {
  return activeSoundStyle;
}

export function setSoundStyle(_style: SoundStyleId) {
  ensurePermanentSoundStyle();
}

export function previewSoundStyle(_style: SoundStyleId) {
  ensurePermanentSoundStyle();
  const wasEnabled = soundEnabled;
  soundEnabled = true;
  lastSoundName = null;
  playSound('success');
  soundEnabled = wasEnabled;
}

function pulseHaptic(ms: number | number[]) {
  if (!soundEnabled) return;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // Ignore unsupported environments
  }
}

// =============================================================================
// UNIFIED ZERO-POP WEB AUDIO ENGINE + BLOB WAV FALLBACK & iOS PWA RECOVERY
// =============================================================================

const LEADING_SILENCE_SEC = 0.002; // 2ms zero lead-in prevents DAC start pop with instant attack
const TRAILING_SILENCE_SEC = 0.012; // 12ms zero tail prevents teardown pop
const SCHEDULE_LOOKAHEAD_SEC = 0.001; // 1ms lookahead for instant button click response
const MAX_PEAK_AMPLITUDE = 0.24; // Strict headroom ceiling prevents phone speaker clipping
const WAV_SAMPLE_RATE = 22050; // Crisp, ultra-compact PCM WAV for instant HTML5 fallback
const GESTURE_UNLOCK_DEBOUNCE_MS = 80; // Collapse touchend + click burst on iPhone into one wake when already running
const GESTURE_FRESHNESS_WINDOW_MS = 650; // Covers iOS synthetic click & React commit latency after touch
const CTX_REBUILD_COOLDOWN_MS = 2500; // Prevent CoreAudio spam while allowing prompt recovery
const CTX_IDLE_CHECK_MS = 10000; // Re-verify AudioContext clock progress after idle
const IDLE_WAKE_FALLBACK_MS = 8000; // After 8s silence on iOS, use native AVPlayer cue to reactivate hardware amp
const IDLE_SESSION_RESYNC_MS = 25000; // After 25s silence on iOS, re-sync GPUProcess audioSession cleanly
const STUCK_INTERRUPTED_REBUILD_MS = 280; // Rebuild iOS 'interrupted' context if resume fails across taps
const STUCK_SUSPENDED_REBUILD_MS = 450; // Rebuild iOS 'suspended' context if resume fails across taps
const MAX_CONSECUTIVE_REBUILDS = 3; // Fall back to HTMLAudio temporarily if iOS GPUProcess refuses WebAudio
const HTML_FALLBACK_HOLD_MS = 20000;

const SOUND_POOL_SIZES: Record<SoundName, number> = {
  tap: 3,
  add: 2,
  success: 1,
  warning: 1,
  limitAlert: 1,
  prizeReveal: 1,
  remove: 1,
  maaTara: 1,
};

interface HtmlAudioPoolEntry {
  elements: HTMLAudioElement[];
  nextIndex: number;
}

let audioCtx: AudioContext | null = null;
let masterGainNode: GainNode | null = null;
let bufferCache = new Map<SoundName, AudioBuffer>();
let wavDataUriCache = new Map<SoundName, string>();
const htmlAudioPools = new Map<SoundName, HtmlAudioPoolEntry>();
const primedElements = new WeakSet<HTMLAudioElement>();
const primingElements = new WeakSet<HTMLAudioElement>();
let htmlAudioPoolPrimed = false;
let unlockedOnce = false;
let listenersBound = false;
let audioSessionListenerBound = false;
let audioSessionRecovering = false;
let lastAudioSessionRecoverMs = 0;
let lastUnlockMs = 0;
let lastResumeAttemptMs = 0;
let lastActivationGestureMs = 0;
let inActivationCallbackDepth = 0;
let lastObservedCtxTime = 0;
let lastObservedWallMs = 0;
let lastHealthyCtxWallMs = 0;
let lastPlayAttemptCtxTime = 0;
let lastPlayAttemptWallMs = 0;
let lastAudibleWallMs = 0;
let nonRunningGestureSinceMs = 0;
let lastCtxRebuildMs = 0;
let consecutiveStalledRebuilds = 0;
let htmlFallbackOnlyUntilMs = 0;
let needsForegroundAudioWake = false;
let iosAudioCtxStalled = false;
let audioCtxNeedsRebuild = false;
let livenessCheckTimer: number | null = null;

function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  // iPadOS 13+ reports Macintosh with touch points
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
}

const WELCOME_VOICE_URL = '/assets/welcome-kk-agency-v2.wav';

let welcomeAudioEl: HTMLAudioElement | null = null;
let welcomeAudioPrepared = false;
let lastWelcomePlayedMs = 0;
let welcomeGestureArmed = false;

function isInsideRealUserGesture(): boolean {
  if (inActivationCallbackDepth > 0) return true;
  if (
    typeof performance !== 'undefined' &&
    performance.now() - lastActivationGestureMs <= GESTURE_FRESHNESS_WINDOW_MS
  ) {
    return true;
  }
  try {
    const nav = navigator as unknown as {
      userActivation?: { isActive?: boolean };
    };
    if (nav?.userActivation?.isActive) {
      return true;
    }
  } catch {
    // Ignore unsupported environments
  }
  return false;
}

function ensureWelcomeAudioElement(): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  if (!welcomeAudioEl) {
    try {
      const el = new Audio(WELCOME_VOICE_URL);
      el.preload = 'auto';
      el.volume = 1.0;
      el.setAttribute('playsinline', 'true');
      try {
        el.load();
      } catch {
        // Ignore eager load error
      }
      welcomeAudioEl = el;
    } catch {
      return null;
    }
  }
  return welcomeAudioEl;
}

function speakWelcomeFallback() {
  try {
    if (typeof window === 'undefined' || typeof window.speechSynthesis === 'undefined') return;
    const synth = window.speechSynthesis;
    synth.cancel();
    const utter = new SpeechSynthesisUtterance('Welcome to KK Agency');
    utter.lang = 'en-IN';
    utter.rate = 0.88;
    utter.pitch = 0.82;
    utter.volume = 1.0;
    const voices = synth.getVoices();
    const preferredMale =
      voices.find((v) =>
        /rishi|daniel|alex|aaron|oliver|arthur|david|guy|google uk english male|male/i.test(
          `${v.name} ${v.voiceURI}`
        )
      ) || voices.find((v) => /^en/i.test(v.lang));
    if (preferredMale) utter.voice = preferredMale;
    synth.speak(utter);
  } catch {
    // Ignore unsupported browsers
  }
}

function armWelcomeOnFirstGesture() {
  if (typeof window === 'undefined' || welcomeGestureArmed || !soundEnabled) return;
  welcomeGestureArmed = true;

  const events: Array<keyof WindowEventMap> = ['touchend', 'click', 'keydown'];
  const cleanup = () => {
    welcomeGestureArmed = false;
    for (const evt of events) {
      window.removeEventListener(evt, triggerOnce, true);
    }
  };
  const triggerOnce = () => {
    cleanup();
    if (!soundEnabled) return;
    lastWelcomePlayedMs = 0;
    AppSounds.welcomeMaster({ fallbackToFirstGesture: false });
  };

  for (const evt of events) {
    window.addEventListener(evt, triggerOnce, { capture: true, passive: true });
  }
}

function isAudioSessionInactive(): boolean {
  try {
    const nav = navigator as unknown as {
      audioSession?: { state?: string };
    };
    return nav?.audioSession?.state === 'inactive';
  } catch {
    return false;
  }
}

function configureAudioSession() {
  if (audioSessionRecovering) return;
  try {
    const nav = navigator as unknown as {
      audioSession?: { type: string; state?: string };
    };
    // Set iOS 17+/18+ AVAudioSession to 'playback' once during normal operation.
    if (nav && nav.audioSession && nav.audioSession.type !== 'playback') {
      nav.audioSession.type = 'playback';
    }
  } catch {
    // Supported on iOS 17+ Safari; safe no-op elsewhere
  }
}

/**
 * Workaround for iOS 18+ WebKit Bug #323104:
 * When WebProcess's cached audioSession category desyncs from the GPUProcess, reassigning 'playback'
 * synchronously is short-circuited. Cycling 'ambient' -> setTimeout(0) -> 'playback' forces WebKit
 * IPC to re-evaluate the CoreAudio hardware route across a fresh event-loop turn.
 */
function recoverAudioSessionAsync(force = false) {
  if (typeof window === 'undefined') return;
  try {
    const nav = navigator as unknown as {
      audioSession?: { type: string; state?: string };
    };
    if (!nav?.audioSession || audioSessionRecovering) return;
    const now = performance.now();
    if (!force && now - lastAudioSessionRecoverMs < 1500) return;
    lastAudioSessionRecoverMs = now;
    audioSessionRecovering = true;
    if (nav.audioSession.type === 'playback') {
      nav.audioSession.type = 'ambient';
    }
    window.setTimeout(() => {
      audioSessionRecovering = false;
      try {
        if (nav.audioSession && soundEnabled) {
          nav.audioSession.type = 'playback';
        }
      } catch {
        // ignore
      }
    }, 0);
  } catch {
    audioSessionRecovering = false;
  }
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

/**
 * Generates clean, click-free mono Float32 PCM samples for a sound preset.
 * Shared by both Web Audio AudioBuffers and the HTML5 WAV fallback so both sound identical.
 */
function synthesizePcmSamples(name: SoundName, sampleRate: number): Float32Array {
  const voices = SOUND_PROFILES[activeSoundStyle][name];

  let activeDurationSec = 0;
  for (const v of voices) {
    const end = (v.delaySec ?? 0) + v.durationSec;
    if (end > activeDurationSec) activeDurationSec = end;
  }

  const totalSec = LEADING_SILENCE_SEC + activeDurationSec + TRAILING_SILENCE_SEC;
  const totalSamples = Math.max(1, Math.ceil(totalSec * sampleRate));
  const data = new Float32Array(totalSamples);

  const leadSamples = Math.floor(LEADING_SILENCE_SEC * sampleRate);
  const activeEndSample = Math.min(
    totalSamples,
    leadSamples + Math.ceil(activeDurationSec * sampleRate)
  );

  for (const v of voices) {
    const startSample = leadSamples + Math.floor((v.delaySec ?? 0) * sampleRate);
    const lenSamples = Math.max(1, Math.floor(v.durationSec * sampleRate));
    const endSample = Math.min(totalSamples - 1, startSample + lenSamples);

    const startFreq = v.freq;
    const endFreq = v.endFreq ?? v.freq;
    const attackSec = Math.min(v.attackSec ?? 0.008, v.durationSec * 0.4);
    const releaseSec = Math.min(0.016, v.durationSec * 0.45);
    const octGain = v.octaveGain ?? 0.06;

    let phase1 = 0;
    let phase2 = 0;

    for (let i = startSample; i < endSample; i++) {
      const localIdx = i - startSample;
      const t = localIdx / sampleRate;
      const progress = localIdx / lenSamples;

      const instFreq =
        endFreq !== startFreq
          ? startFreq * Math.pow(endFreq / startFreq, progress)
          : startFreq;

      // Raised-cosine (Hann) attack: zero slope at t = 0
      const attackEnv =
        t < attackSec
          ? 0.5 * (1 - Math.cos((Math.PI * t) / attackSec))
          : 1;

      // Smooth exponential body decay
      const decayProgress = Math.max(
        0,
        (t - attackSec) / Math.max(0.001, v.durationSec - attackSec)
      );
      const decayEnv = Math.exp(-3.6 * decayProgress);

      // Raised-cosine tail fade-out to exact 0.0 before note end
      const timeRemaining = v.durationSec - t;
      const releaseEnv =
        timeRemaining < releaseSec
          ? 0.5 * (1 - Math.cos((Math.PI * Math.max(0, timeRemaining)) / releaseSec))
          : 1;

      const env = attackEnv * decayEnv * releaseEnv * v.gainPeak;

      const dPhase = (2 * Math.PI * instFreq) / sampleRate;
      phase1 += dPhase;
      phase2 += dPhase * 2;

      const sample = Math.sin(phase1) + Math.sin(phase2) * octGain;
      data[i] += sample * env;
    }
  }

  // Remove any tiny DC offset across the active region and enforce strict peak ceiling
  let sum = 0;
  const activeCount = Math.max(1, activeEndSample - leadSamples);
  for (let i = leadSamples; i < activeEndSample; i++) {
    sum += data[i];
  }
  const dcMean = sum / activeCount;

  let peak = 0;
  for (let i = leadSamples; i < activeEndSample; i++) {
    const distFromEdge = Math.min(i - leadSamples, activeEndSample - 1 - i);
    const edgeFade = distFromEdge < 64 ? distFromEdge / 64 : 1;
    data[i] -= dcMean * edgeFade;
    const abs = Math.abs(data[i]);
    if (abs > peak) peak = abs;
  }

  if (peak > MAX_PEAK_AMPLITUDE) {
    const scale = MAX_PEAK_AMPLITUDE / peak;
    for (let i = leadSamples; i < activeEndSample; i++) {
      data[i] *= scale;
    }
  }

  // Guarantee exact zero samples in leading and trailing silence pads
  for (let i = 0; i < leadSamples; i++) data[i] = 0;
  for (let i = activeEndSample; i < totalSamples; i++) data[i] = 0;

  return data;
}

/**
 * Encodes Float32 PCM samples into a cached base64 data:audio/wav URI.
 * Pure in-memory data URIs never expire or get evicted by iOS MediaServerD after backgrounding.
 */
function getWavDataUri(name: SoundName): string {
  const cached = wavDataUriCache.get(name);
  if (cached) return cached;

  const samples = synthesizePcmSamples(name, WAV_SAMPLE_RATE);
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, WAV_SAMPLE_RATE, true);
  view.setUint32(28, WAV_SAMPLE_RATE * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    // Slight headroom boost for HTML5 AVPlayer so ultra-short taps stay clearly audible on iOS
    const clamped = Math.max(-0.85, Math.min(0.85, samples[i] * 1.45));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const uri = `data:audio/wav;base64,${btoa(binary)}`;

  wavDataUriCache.set(name, uri);
  return uri;
}

function createHtmlAudioVoice(name: SoundName): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  try {
    const el = new Audio(getWavDataUri(name));
    el.preload = 'auto';
    el.volume = 0.95;
    el.setAttribute('playsinline', 'true');
    el.setAttribute('webkit-playsinline', 'true');
    return el;
  } catch {
    return null;
  }
}

function ensureHtmlAudioPool(name: SoundName): HtmlAudioPoolEntry | null {
  if (typeof Audio === 'undefined') return null;
  let pool = htmlAudioPools.get(name);
  if (!pool) {
    const size = SOUND_POOL_SIZES[name];
    const elements: HTMLAudioElement[] = [];
    for (let i = 0; i < size; i++) {
      const el = createHtmlAudioVoice(name);
      if (el) elements.push(el);
    }
    if (elements.length === 0) return null;
    pool = { elements, nextIndex: 0 };
    htmlAudioPools.set(name, pool);
    return pool;
  }

  // Self-heal any slot whose media decoder errored, lost its source, or failed network init
  for (let i = 0; i < pool.elements.length; i++) {
    const el = pool.elements[i];
    if (el.error || !el.src || el.networkState === 3) {
      const fresh = createHtmlAudioVoice(name);
      if (fresh) {
        pool.elements[i] = fresh;
        htmlAudioPoolPrimed = false;
      }
    }
  }
  return pool;
}

function hasPrimedHtmlVoice(name: SoundName): boolean {
  const pool = htmlAudioPools.get(name);
  if (!pool) return false;
  return pool.elements.some((el) => primedElements.has(el) && !el.error && Boolean(el.src));
}

function playViaHtmlAudioPool(name: SoundName, fromRealGesture: boolean): boolean {
  if (!soundEnabled) return false;
  const pool = ensureHtmlAudioPool(name);
  if (!pool || pool.elements.length === 0) return false;

  // Prefer a voice that is not actively playing an unmuted sound; otherwise advance round-robin
  const count = pool.elements.length;
  let chosenIdx = pool.nextIndex % count;
  for (let offset = 0; offset < count; offset++) {
    const idx = (pool.nextIndex + offset) % count;
    const candidate = pool.elements[idx];
    if (candidate.paused || candidate.ended || primingElements.has(candidate)) {
      chosenIdx = idx;
      break;
    }
  }
  pool.nextIndex = (chosenIdx + 1) % count;

  let el = pool.elements[chosenIdx];
  // On iOS, seeking currentTime = 0 on an already-played short WAV frequently clips the entire 25ms tone.
  // Re-instantiating from the cached base64 data URI inside a gesture avoids seeking and starts at sample 0.
  const needsFreshForZeroSeek =
    fromRealGesture && isIosDevice() && (el.ended || el.currentTime > 0);
  if (el.error || !el.src || el.networkState === 3 || needsFreshForZeroSeek) {
    const fresh = createHtmlAudioVoice(name);
    if (fresh) {
      pool.elements[chosenIdx] = fresh;
      el = fresh;
    } else if (el.error || !el.src) {
      return false;
    }
  }

  try {
    primingElements.delete(el);
    if (!el.paused && !el.ended) {
      try {
        el.pause();
      } catch {
        // ignore
      }
    }
    el.muted = false;
    el.volume = 0.95;
    if (!needsFreshForZeroSeek && el.currentTime > 0 && el.readyState >= 1) {
      try {
        el.currentTime = 0;
      } catch {
        // ignore if seekable range is unavailable
      }
    }
    const p = el.play();
    lastAudibleWallMs = performance.now();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        primedElements.add(el);
        htmlAudioPoolPrimed = true;
      }).catch((err) => {
        const errName = err instanceof Error ? err.name : '';
        if (errName === 'AbortError') {
          return;
        }
        if (errName === 'NotAllowedError') {
          htmlAudioPoolPrimed = false;
        } else {
          const fresh = createHtmlAudioVoice(name);
          if (fresh) {
            pool.elements[chosenIdx] = fresh;
            htmlAudioPoolPrimed = false;
          }
        }
        // Best-effort Web Audio safety net if an async cue was blocked on this HTMLAudioElement
        if (soundEnabled && audioCtx && (audioCtx.state as string) === 'running' && !iosAudioCtxStalled) {
          playBufferOnContext(audioCtx, name);
        }
      });
    }
    return true;
  } catch {
    return false;
  }
}

function clearLivenessCheckTimer() {
  if (livenessCheckTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(livenessCheckTimer);
    livenessCheckTimer = null;
  }
}

function isHardwareOutputDetached(ctx: AudioContext): boolean {
  try {
    const maybeCtx = ctx as AudioContext & {
      getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number };
    };
    if (typeof maybeCtx.getOutputTimestamp !== 'function') return false;
    if (ctx.currentTime < 0.45) return false;
    const ts = maybeCtx.getOutputTimestamp();
    if (ts && typeof ts.contextTime === 'number') {
      if (ts.contextTime === 0 || ctx.currentTime - ts.contextTime > 0.65) {
        return true;
      }
    }
  } catch {
    // Ignore unsupported getOutputTimestamp
  }
  return false;
}

function scheduleCtxLivenessCheck(ctx: AudioContext, force = false) {
  if (typeof window === 'undefined' || !isIosDevice()) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (force) {
    clearLivenessCheckTimer();
  } else if (livenessCheckTimer !== null) {
    return;
  }
  const startCtxTime = ctx.currentTime;
  const startWallMs = performance.now();
  livenessCheckTimer = window.setTimeout(() => {
    livenessCheckTimer = null;
    if (audioCtx !== ctx) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const state = ctx.state as string;
    if (state === 'closed') {
      iosAudioCtxStalled = true;
      audioCtxNeedsRebuild = true;
      return;
    }
    if (state !== 'running') {
      return;
    }
    const elapsedWallSec = (performance.now() - startWallMs) / 1000;
    const advancedCtxSec = ctx.currentTime - startCtxTime;
    // If iOS silently detached AURemoteIO, currentTime freezes OR hardware output timestamp diverges.
    if ((elapsedWallSec >= 0.14 && advancedCtxSec < 0.025) || isHardwareOutputDetached(ctx)) {
      iosAudioCtxStalled = true;
      audioCtxNeedsRebuild = true;
    } else {
      iosAudioCtxStalled = false;
      audioCtxNeedsRebuild = false;
      consecutiveStalledRebuilds = 0;
      lastObservedCtxTime = ctx.currentTime;
      lastObservedWallMs = performance.now();
      lastHealthyCtxWallMs = lastObservedWallMs;
    }
  }, 180);
}

function createPersistentAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;

  configureAudioSession();
  try {
    const ctx = new Ctor();
    const gain = ctx.createGain();
    gain.gain.value = 0.85;
    gain.connect(ctx.destination);

    try {
      ctx.onstatechange = () => {
        if (audioCtx !== ctx) return;
        const nextState = ctx.state as string;
        if (nextState === 'running') {
          nonRunningGestureSinceMs = 0;
          audioCtxNeedsRebuild = false;
          lastObservedCtxTime = ctx.currentTime;
          lastObservedWallMs = performance.now();
          lastPlayAttemptWallMs = 0;
          scheduleCtxLivenessCheck(ctx, true);
        } else if (nextState === 'interrupted' || nextState === 'suspended') {
          clearLivenessCheckTimer();
          lastObservedWallMs = 0;
          lastPlayAttemptWallMs = 0;
          lastHealthyCtxWallMs = 0;
        } else if (nextState === 'closed') {
          clearLivenessCheckTimer();
          iosAudioCtxStalled = true;
          audioCtxNeedsRebuild = true;
        }
      };
    } catch {
      // Ignore unsupported onstatechange
    }

    audioCtx = ctx;
    masterGainNode = gain;
    bufferCache = new Map<SoundName, AudioBuffer>();
    unlockedOnce = false;
    iosAudioCtxStalled = false;
    audioCtxNeedsRebuild = false;
    nonRunningGestureSinceMs = 0;
    lastObservedCtxTime = ctx.currentTime;
    lastObservedWallMs = performance.now();
    lastHealthyCtxWallMs = 0;
    lastPlayAttemptCtxTime = 0;
    lastPlayAttemptWallMs = 0;
    return ctx;
  } catch {
    audioCtx = null;
    masterGainNode = null;
    return null;
  }
}

function rebuildStalledAudioContext(forceBypassCooldown = false): AudioContext | null {
  const now = performance.now();
  if (!forceBypassCooldown && now < htmlFallbackOnlyUntilMs) {
    return null;
  }
  if (!forceBypassCooldown && now - lastCtxRebuildMs < CTX_REBUILD_COOLDOWN_MS) {
    return audioCtx && (audioCtx.state as string) !== 'closed' ? audioCtx : null;
  }
  lastCtxRebuildMs = now;
  if (!forceBypassCooldown) {
    consecutiveStalledRebuilds += 1;
    if (consecutiveStalledRebuilds > MAX_CONSECUTIVE_REBUILDS) {
      htmlFallbackOnlyUntilMs = now + HTML_FALLBACK_HOLD_MS;
      clearLivenessCheckTimer();
      return null;
    }
  } else {
    consecutiveStalledRebuilds = 0;
    htmlFallbackOnlyUntilMs = 0;
  }

  clearLivenessCheckTimer();
  recoverAudioSessionAsync(forceBypassCooldown);

  const oldCtx = audioCtx;
  const oldGain = masterGainNode;
  audioCtx = null;
  masterGainNode = null;
  bufferCache = new Map<SoundName, AudioBuffer>();
  unlockedOnce = false;
  iosAudioCtxStalled = false;
  audioCtxNeedsRebuild = false;
  nonRunningGestureSinceMs = 0;
  lastPlayAttemptCtxTime = 0;
  lastPlayAttemptWallMs = 0;

  // Create & resume new AudioContext BEFORE closing the old one (delayed 400ms) so iOS CoreAudio's
  // active-session refcount never drops to 0 and tears down RemoteAudioSession mid-swap.
  const nextCtx = createPersistentAudioContext();
  if (oldCtx) {
    try {
      oldCtx.onstatechange = null;
    } catch {
      // ignore
    }
    if (oldGain) {
      try {
        oldGain.disconnect();
      } catch {
        // ignore
      }
    }
    if ((oldCtx.state as string) !== 'closed') {
      window.setTimeout(() => {
        try {
          const p = oldCtx.close();
          if (p && typeof p.catch === 'function') {
            p.catch(() => {});
          }
        } catch {
          // Ignore close failures
        }
      }, 400);
    }
  }
  return nextCtx;
}

function isAudioContextClockFrozen(ctx: AudioContext): boolean {
  if (!isIosDevice()) return false;
  if (iosAudioCtxStalled || audioCtxNeedsRebuild) return true;
  if ((ctx.state as string) !== 'running') return false;
  if (isHardwareOutputDetached(ctx)) {
    iosAudioCtxStalled = true;
    audioCtxNeedsRebuild = true;
    return true;
  }
  const now = performance.now();

  // Fast freeze check between consecutive sound plays when CoreAudio silently stalled mid-session
  if (lastPlayAttemptWallMs > 0 && now - lastPlayAttemptWallMs >= 220) {
    const playAdvanced = ctx.currentTime - lastPlayAttemptCtxTime;
    if (playAdvanced < 0.015) {
      iosAudioCtxStalled = true;
      audioCtxNeedsRebuild = true;
      return true;
    }
    consecutiveStalledRebuilds = 0;
    lastHealthyCtxWallMs = now;
  }

  if (lastObservedWallMs > 0 && now - lastObservedWallMs >= 800) {
    const advanced = ctx.currentTime - lastObservedCtxTime;
    if (advanced < 0.02) {
      iosAudioCtxStalled = true;
      audioCtxNeedsRebuild = true;
      return true;
    }
    consecutiveStalledRebuilds = 0;
    lastObservedCtxTime = ctx.currentTime;
    lastObservedWallMs = now;
    lastHealthyCtxWallMs = now;
  }
  return false;
}

function getOrCreateAudioContext(fromRealGesture: boolean): AudioContext | null {
  if (fromRealGesture && performance.now() < htmlFallbackOnlyUntilMs) {
    return null;
  }
  if (audioCtx && (audioCtx.state as string) !== 'closed') {
    const state = audioCtx.state as string;
    if (fromRealGesture) {
      if (isAudioSessionInactive() && lastPlayAttemptWallMs > 0) {
        recoverAudioSessionAsync();
        audioCtxNeedsRebuild = true;
      }
      if (isAudioContextClockFrozen(audioCtx)) {
        return rebuildStalledAudioContext();
      }
      // On iOS Safari/PWA, an 'interrupted' (or stuck 'suspended') AudioContext often hangs resume()
      // forever; if a prior user-gesture resume failed to restore 'running', rebuild cleanly now.
      if (state !== 'running') {
        const now = performance.now();
        if (nonRunningGestureSinceMs === 0) {
          nonRunningGestureSinceMs = now;
        } else {
          const thresholdMs = state === 'interrupted' ? STUCK_INTERRUPTED_REBUILD_MS : STUCK_SUSPENDED_REBUILD_MS;
          if (now - nonRunningGestureSinceMs >= thresholdMs) {
            return rebuildStalledAudioContext();
          }
        }
      } else {
        nonRunningGestureSinceMs = 0;
      }
    }
    return audioCtx;
  }

  if (audioCtx && (audioCtx.state as string) === 'closed') {
    clearLivenessCheckTimer();
    audioCtx = null;
    masterGainNode = null;
    bufferCache = new Map<SoundName, AudioBuffer>();
    unlockedOnce = false;
    iosAudioCtxStalled = false;
    audioCtxNeedsRebuild = false;
    nonRunningGestureSinceMs = 0;
  }

  if (!fromRealGesture) {
    return null;
  }
  return createPersistentAudioContext();
}

function renderCleanBuffer(ctx: AudioContext, name: SoundName): AudioBuffer {
  const cached = bufferCache.get(name);
  if (cached) return cached;

  const sampleRate = ctx.sampleRate || 44100;
  const samples = synthesizePcmSamples(name, sampleRate);
  const buffer = ctx.createBuffer(1, samples.length, sampleRate);
  buffer.getChannelData(0).set(samples);

  bufferCache.set(name, buffer);
  return buffer;
}

function playBufferOnContext(ctx: AudioContext, name: SoundName): boolean {
  try {
    const buffer = renderCleanBuffer(ctx, name);
    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const dest = masterGainNode && ctx === audioCtx ? masterGainNode : ctx.destination;
    source.connect(dest);
    source.onended = () => {
      try {
        source.disconnect();
      } catch {
        // ignore
      }
    };

    const startAt = ctx.currentTime > 0 ? ctx.currentTime + SCHEDULE_LOOKAHEAD_SEC : 0;
    source.start(startAt);
    const now = performance.now();
    lastAudibleWallMs = now;
    if (ctx === audioCtx && (ctx.state as string) === 'running') {
      lastPlayAttemptCtxTime = ctx.currentTime;
      lastPlayAttemptWallMs = now;
    }
    return true;
  } catch {
    return false;
  }
}

function resumeContextSafely(ctx: AudioContext, force = false): void {
  const state = ctx.state as string;
  if (state === 'closed' || state === 'running') return;
  const now = performance.now();
  if (!force && now - lastResumeAttemptMs < 120) return;
  lastResumeAttemptMs = now;
  if (force && nonRunningGestureSinceMs === 0) {
    nonRunningGestureSinceMs = now;
  }
  try {
    const p = ctx.resume();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (audioCtx !== ctx) return;
        const resolvedState = ctx.state as string;
        if (resolvedState === 'running') {
          nonRunningGestureSinceMs = 0;
          audioCtxNeedsRebuild = false;
          lastObservedCtxTime = ctx.currentTime;
          lastObservedWallMs = performance.now();
          scheduleCtxLivenessCheck(ctx, true);
        } else if (force) {
          // WebKit resolved resume() while context stayed wedged in 'interrupted'/'suspended'
          audioCtxNeedsRebuild = true;
        }
      }).catch(() => {
        if (force && audioCtx === ctx) {
          audioCtxNeedsRebuild = true;
        }
      });
    }
  } catch {
    if (force && audioCtx === ctx) {
      audioCtxNeedsRebuild = true;
    }
  }
}

function unlockAudioContextInGesture(ctx: AudioContext): void {
  if ((ctx.state as string) !== 'running') {
    if (isAudioSessionInactive()) {
      recoverAudioSessionAsync();
    }
    resumeContextSafely(ctx, true);
  }
  if (!unlockedOnce) {
    unlockedOnce = true;
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Ignore
    }
  }
  const now = performance.now();
  if (
    isIosDevice() &&
    (ctx.state as string) === 'running' &&
    (lastHealthyCtxWallMs === 0 || now - lastHealthyCtxWallMs >= CTX_IDLE_CHECK_MS)
  ) {
    scheduleCtxLivenessCheck(ctx);
  }
}

function unlockOnActivationGesture() {
  if (!soundEnabled) return;
  const now = performance.now();
  lastActivationGestureMs = now;

  // Only coalesce burst events (touchend/click) when the AudioContext is ALREADY running cleanly.
  // If suspended/interrupted/stalled, every activation event gets a chance to wake or rebuild it.
  const isHealthyRunning =
    audioCtx !== null &&
    (audioCtx.state as string) === 'running' &&
    !iosAudioCtxStalled &&
    !audioCtxNeedsRebuild &&
    !isAudioSessionInactive();
  if (isHealthyRunning && now - lastUnlockMs < GESTURE_UNLOCK_DEBOUNCE_MS) return;
  lastUnlockMs = now;

  inActivationCallbackDepth += 1;
  try {
    configureAudioSession();
    if (isAudioSessionInactive()) {
      recoverAudioSessionAsync();
    }

    const ctx = getOrCreateAudioContext(true);
    if (!ctx) return;

    unlockAudioContextInGesture(ctx);
  } finally {
    inActivationCallbackDepth = Math.max(0, inActivationCallbackDepth - 1);
  }
}

/**
 * Gently wakes and force-rebuilds the audio engine on explicit user gesture (e.g. toggling Sound ON).
 */
export function wakeSoundEngine() {
  if (!soundEnabled) return;
  lastActivationGestureMs = performance.now();
  lastUnlockMs = 0;
  needsForegroundAudioWake = true;
  recoverAudioSessionAsync(true);
  const ctx = rebuildStalledAudioContext(true) || getOrCreateAudioContext(true);
  if (!ctx) return;
  resumeContextSafely(ctx, true);
  unlockedOnce = false;
  unlockAudioContextInGesture(ctx);
}

function handleForegroundReturn() {
  if (!soundEnabled) return;
  lastResumeAttemptMs = 0;
  lastHealthyCtxWallMs = 0;
  lastPlayAttemptWallMs = 0;
  htmlFallbackOnlyUntilMs = 0;
  consecutiveStalledRebuilds = 0;
  needsForegroundAudioWake = true;
  if (isIosDevice()) {
    // Re-sync iOS GPUProcess audioSession across an async tick before the user taps again
    recoverAudioSessionAsync();
  } else {
    configureAudioSession();
  }
  if (audioCtx && (audioCtx.state as string) !== 'closed') {
    const state = audioCtx.state as string;
    if (state !== 'running') {
      resumeContextSafely(audioCtx, false);
    } else {
      lastObservedCtxTime = audioCtx.currentTime;
      lastObservedWallMs = performance.now();
      scheduleCtxLivenessCheck(audioCtx, true);
    }
  }
}

function bindAudioSessionListener() {
  if (audioSessionListenerBound || typeof navigator === 'undefined') return;
  try {
    const nav = navigator as unknown as {
      audioSession?: EventTarget & { state?: string; type?: string };
    };
    if (nav?.audioSession && typeof nav.audioSession.addEventListener === 'function') {
      audioSessionListenerBound = true;
      nav.audioSession.addEventListener('statechange', () => {
        if (!soundEnabled) return;
        const sessionState = nav.audioSession?.state;
        if (sessionState === 'inactive') {
          clearLivenessCheckTimer();
          lastPlayAttemptWallMs = 0;
          lastObservedWallMs = 0;
          needsForegroundAudioWake = true;
        } else if (sessionState === 'active') {
          handleForegroundReturn();
        }
      });
    }
  } catch {
    // Ignore unsupported audioSession event listeners
  }
}

export function initSoundEngine() {
  if (typeof window === 'undefined' || listenersBound) return;
  listenersBound = true;

  // Set iOS AVAudioSession once at init (never toggle mid-session unless recovering from inactive).
  configureAudioSession();
  bindAudioSessionListener();

  // Pre-build tiny base64 WAV URI for instant fallback — NO eager multi-element play() storm on iOS.
  if (isIosDevice()) {
    try {
      getWavDataUri('tap');
    } catch {
      // Ignore
    }
  }

  // Bind ONLY to genuine WebKit user-activation events (never touchstart — touchstart is NOT a user
  // activation token on iOS Safari/PWA and causes ctx.resume() / rebuilds to fail silently).
  const handleActivationGesture = () => {
    unlockOnActivationGesture();
  };

  window.addEventListener('touchend', handleActivationGesture, { passive: true, capture: true });
  window.addEventListener('click', handleActivationGesture, { passive: true, capture: true });
  window.addEventListener('keydown', handleActivationGesture, { passive: true, capture: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      clearLivenessCheckTimer();
      lastObservedWallMs = 0;
      lastPlayAttemptWallMs = 0;
      lastHealthyCtxWallMs = 0;
      needsForegroundAudioWake = true;
    } else if (document.visibilityState === 'visible') {
      handleForegroundReturn();
    }
  });

  window.addEventListener('pageshow', handleForegroundReturn);
  window.addEventListener('focus', handleForegroundReturn);
  window.addEventListener('blur', () => {
    clearLivenessCheckTimer();
    needsForegroundAudioWake = true;
  });
}

// =============================================================================
// GLOBAL ANTI-DOUBLE-SOUND DEDUPLICATION GATE
// =============================================================================

let lastSoundName: SoundName | null = null;
let lastSoundTimeMs = 0;

function shouldSkipDuplicateSound(name: SoundName): boolean {
  const now = performance.now();
  const elapsed = now - lastSoundTimeMs;

  if (lastSoundName === null) {
    lastSoundName = name;
    lastSoundTimeMs = now;
    return false;
  }

  // Never play the exact same sound twice inside 60ms
  if (name === lastSoundName && elapsed < 60) {
    return true;
  }

  // Never let a low-priority tap echo right after any recent sound (within 85ms)
  if (name === 'tap' && elapsed < 85) {
    return true;
  }

  // Prevent same-priority or lower-priority rapid stacking inside 50ms
  if (SOUND_PRIORITY[name] <= SOUND_PRIORITY[lastSoundName] && elapsed < 50) {
    return true;
  }

  lastSoundName = name;
  lastSoundTimeMs = now;
  return false;
}

function playSound(name: SoundName): boolean {
  if (!soundEnabled) {
    return false;
  }

  if (shouldSkipDuplicateSound(name)) {
    return false;
  }

  initSoundEngine();

  const now = performance.now();
  const idleGapMs = lastAudibleWallMs > 0 ? now - lastAudibleWallMs : 0;
  const fromRealGesture = isInsideRealUserGesture();

  if (fromRealGesture && now < htmlFallbackOnlyUntilMs) {
    return playViaHtmlAudioPool(name, true);
  }

  // On iOS, after background return, audioSession deactivation, or 15s+ idle silence, play the
  // wake tap via native HTMLAudioElement (which calls AVAudioSession setActive:YES) while
  // verifying/resuming WebAudio in parallel so subsequent rapid taps stay at <5ms latency.
  const shouldUseIosWakeAudio =
    fromRealGesture &&
    isIosDevice() &&
    (needsForegroundAudioWake ||
      isAudioSessionInactive() ||
      idleGapMs >= IDLE_WAKE_FALLBACK_MS);

  const ctx = getOrCreateAudioContext(fromRealGesture);
  if (!ctx) {
    if (fromRealGesture) return playViaHtmlAudioPool(name, true);
    return hasPrimedHtmlVoice(name) ? playViaHtmlAudioPool(name, false) : false;
  }

  if (shouldUseIosWakeAudio) {
    needsForegroundAudioWake = false;
    const played = playViaHtmlAudioPool(name, true);
    if (isAudioSessionInactive() || idleGapMs >= IDLE_SESSION_RESYNC_MS) {
      window.setTimeout(() => {
        recoverAudioSessionAsync();
      }, 110);
    }
    unlockAudioContextInGesture(ctx);
    if ((ctx.state as string) === 'running') {
      scheduleCtxLivenessCheck(ctx, true);
    }
    return played;
  }

  if ((ctx.state as string) === 'running' && !iosAudioCtxStalled && !audioCtxNeedsRebuild) {
    const ok = playBufferOnContext(ctx, name);
    if (ok) {
      if (isIosDevice() && (lastHealthyCtxWallMs === 0 || now - lastHealthyCtxWallMs >= CTX_IDLE_CHECK_MS)) {
        scheduleCtxLivenessCheck(ctx);
      }
      return true;
    }
    if (fromRealGesture) return playViaHtmlAudioPool(name, true);
    return hasPrimedHtmlVoice(name) ? playViaHtmlAudioPool(name, false) : false;
  }

  // Context is 'suspended', 'interrupted', or just rebuilt:
  // Resume synchronously inside the gesture AND emit one immediate fallback cue on this wake tap
  // so the very first tap after idle is audible while Web Audio stays <10ms for every tap after.
  resumeContextSafely(ctx, fromRealGesture);
  if (fromRealGesture) {
    unlockAudioContextInGesture(ctx);
    return playViaHtmlAudioPool(name, true);
  }
  return hasPrimedHtmlVoice(name) ? playViaHtmlAudioPool(name, false) : false;
}

export const AppSounds = {
  /** Soft, click-free tactile tap */
  tap() {
    if (playSound('tap')) pulseHaptic(4);
  },

  /** Clean rising fifth (F5 -> C6) */
  add() {
    if (playSound('add')) pulseHaptic(8);
  },

  /** Smooth major chord for save, copy, paste, WhatsApp send */
  success() {
    if (playSound('success')) pulseHaptic([8, 22, 12]);
  },

  /** Gentle two-tone caution cue */
  warning() {
    if (playSound('warning')) pulseHaptic([12, 20, 12]);
  },

  /** Crisp twin-bell alert when over-limit threshold is crossed */
  limitAlert() {
    if (playSound('limitAlert')) pulseHaptic([14, 24, 14]);
  },

  /** Ascending cascade when Prize List reveals winning matches */
  prizeReveal() {
    if (playSound('prizeReveal')) pulseHaptic([8, 18, 8, 18, 16]);
  },

  /** Soft damped drop for delete / clear */
  remove() {
    if (playSound('remove')) pulseHaptic(14);
  },

  /** Offline fallback temple chime when YouTube audio is unavailable */
  maaTaraChime() {
    if (!soundEnabled) return;
    lastSoundName = null;
    playSound('maaTara');
    pulseHaptic([12, 35, 16]);
  },

  /** Call synchronously inside Login button tap so iOS Safari unlocks async post-login voice playback */
  prepareWelcomeVoice() {
    if (!soundEnabled) return;
    wakeSoundEngine();
    const el = ensureWelcomeAudioElement();
    if (!el || welcomeAudioPrepared) return;
    try {
      el.muted = true;
      el.volume = 0;
      const p = el.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          // Only reset if welcomeMaster() hasn't just unmuted and started playing it
          if (el.muted) {
            el.pause();
            try {
              el.currentTime = 0;
            } catch {
              // ignore
            }
            el.muted = false;
            el.volume = 1.0;
          }
          welcomeAudioPrepared = true;
        }).catch(() => {
          if (el.muted) {
            el.muted = false;
            el.volume = 1.0;
          }
        });
      }
    } catch {
      el.muted = false;
      el.volume = 1.0;
    }
  },

  /**
   * Plays charismatic cinematic male welcome greeting ("Welcome to KK Agency")
   * on Master / Sub-Master login, shared link open, or installed app launch.
   */
  welcomeMaster(options?: { fallbackToFirstGesture?: boolean }) {
    if (!soundEnabled) return;
    const fallbackToFirstGesture = options?.fallbackToFirstGesture ?? true;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (lastWelcomePlayedMs > 0 && now - lastWelcomePlayedMs < 4000) return;
    lastWelcomePlayedMs = now;

    initSoundEngine();
    configureAudioSession();
    pulseHaptic([10, 24, 14]);

    const el = ensureWelcomeAudioElement();
    if (!el) {
      speakWelcomeFallback();
      return;
    }
    try {
      el.pause();
      el.muted = false;
      el.volume = 1.0;
      if (el.readyState >= 1) {
        try {
          el.currentTime = 0;
        } catch {
          // Ignore if duration metadata not ready yet
        }
      }
      const p = el.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          const errName = err instanceof Error ? err.name : '';
          const isAutoplayBlocked =
            errName === 'NotAllowedError' ||
            String(err || '').toLowerCase().includes('notallowed') ||
            String(err || '').toLowerCase().includes('gesture') ||
            String(err || '').toLowerCase().includes('interact');
          if (fallbackToFirstGesture && isAutoplayBlocked) {
            // Reset timestamp so the very first user touch plays the full studio WAV
            lastWelcomePlayedMs = 0;
            armWelcomeOnFirstGesture();
          } else {
            speakWelcomeFallback();
          }
        });
      }
    } catch {
      if (fallbackToFirstGesture) {
        lastWelcomePlayedMs = 0;
        armWelcomeOnFirstGesture();
      } else {
        speakWelcomeFallback();
      }
    }
  },
};
