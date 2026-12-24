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

const LEADING_SILENCE_SEC = 0.006; // 6ms pure zero lead-in prevents DAC start pop
const TRAILING_SILENCE_SEC = 0.018; // 18ms pure zero tail prevents teardown pop
const SCHEDULE_LOOKAHEAD_SEC = 0.005; // 5ms cushion avoids UI jitter clicks while staying snappy
const MAX_PEAK_AMPLITUDE = 0.24; // Strict headroom ceiling prevents phone speaker clipping
const REBUILD_COOLDOWN_MS = 1800; // Prevent AudioContext handle thrashing while allowing clean recovery
const WAV_SAMPLE_RATE = 22050; // Crisp, ultra-compact PCM WAV for instant HTML5 fallback

let audioCtx: AudioContext | null = null;
let masterGainNode: GainNode | null = null;
let bufferCache = new Map<SoundName, AudioBuffer>();
let wavBlobUrlCache = new Map<SoundName, string>();
let htmlAudioBySound = new Map<SoundName, HTMLAudioElement>();
let unlockedOnce = false;
let listenersBound = false;
let lastRebuildMs = 0;
let consecutiveResumeFailures = 0;
let hasConfirmedClockTick = false;
let lastObservedCtxTime = 0;
let lastObservedPerfMs = 0;
let clockTickMonitorTimer: number | null = null;
let resumeWatchdogTimer: number | null = null;
let foregroundProbeTimer: number | null = null;
let hiddenAtMs = 0;
let needsFreshContextOnGesture = false;
let lastActivationGestureMs = 0;
let inActivationCallbackDepth = 0;

const WELCOME_VOICE_URL = '/assets/welcome-kk-agency-v2.wav';

let welcomeAudioEl: HTMLAudioElement | null = null;
let welcomeAudioPrepared = false;
let lastWelcomePlayedMs = 0;
let welcomeGestureArmed = false;

function isInsideRealUserGesture(): boolean {
  if (inActivationCallbackDepth > 0) return true;
  if (typeof performance !== 'undefined' && performance.now() - lastActivationGestureMs <= 220) {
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

function configureAudioSession() {
  try {
    const nav = navigator as unknown as {
      audioSession?: { type: string };
    };
    // Set iOS 17+/18+ AVAudioSession to 'playback' once.
    // NEVER toggle back to 'auto' mid-session — toggling interrupts and silences active CoreAudio on iOS!
    if (nav && nav.audioSession && nav.audioSession.type !== 'playback') {
      nav.audioSession.type = 'playback';
    }
  } catch {
    // Supported on iOS 17+ Safari; safe no-op elsewhere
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
 * Encodes Float32 PCM samples into a cached Blob Object URL (avoiding iOS data-URI decoder limits).
 */
function getWavObjectUrl(name: SoundName): string {
  const cached = wavBlobUrlCache.get(name);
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
    const clamped = Math.max(-1, Math.min(1, samples[i] * 0.9));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  let uri = '';
  try {
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const blob = new Blob([buffer], { type: 'audio/wav' });
      uri = URL.createObjectURL(blob);
    }
  } catch {
    uri = '';
  }

  if (!uri) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    uri = `data:audio/wav;base64,${btoa(binary)}`;
  }

  wavBlobUrlCache.set(name, uri);
  return uri;
}

function getDedicatedHtmlAudio(name: SoundName): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  const existing = htmlAudioBySound.get(name);
  if (existing) return existing;
  try {
    const el = new Audio(getWavObjectUrl(name));
    el.preload = 'auto';
    el.volume = 0.85;
    el.setAttribute('playsinline', 'true');
    htmlAudioBySound.set(name, el);
    return el;
  } catch {
    return null;
  }
}

function playViaHtmlAudioFallback(name: SoundName): boolean {
  if (!soundEnabled) return false;
  const el = getDedicatedHtmlAudio(name);
  if (!el) return false;
  try {
    el.muted = false;
    el.volume = 0.85;
    try {
      el.currentTime = 0;
    } catch {
      // ignore if metadata not yet loaded
    }
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        // Autoplay policy blocked outside gesture; Web Audio will resume on next tap
      });
    }
    return true;
  } catch {
    return false;
  }
}

function isAudioClockFrozen(ctx: AudioContext): boolean {
  const state = ctx.state as string;
  if (state === 'closed') return true;
  if (state !== 'running') return false;

  if (ctx.currentTime > lastObservedCtxTime + 0.005) {
    hasConfirmedClockTick = true;
    lastObservedCtxTime = ctx.currentTime;
    lastObservedPerfMs = performance.now();
    return false;
  }

  // Only treat as frozen when visible and stuck for > 3 seconds after previously ticking
  if (
    hasConfirmedClockTick &&
    lastObservedPerfMs > 0 &&
    (typeof document === 'undefined' || document.visibilityState === 'visible')
  ) {
    const wallDeltaMs = performance.now() - lastObservedPerfMs;
    if (wallDeltaMs > 3000 && ctx.currentTime <= lastObservedCtxTime + 0.001) {
      return true;
    }
  }
  return false;
}

function teardownAudioContext() {
  const oldCtx = audioCtx;
  audioCtx = null;
  masterGainNode = null;
  bufferCache = new Map<SoundName, AudioBuffer>();
  unlockedOnce = false;
  hasConfirmedClockTick = false;
  lastObservedCtxTime = 0;
  lastObservedPerfMs = 0;
  consecutiveResumeFailures = 0;
  needsFreshContextOnGesture = false;
  if (clockTickMonitorTimer !== null) {
    window.clearTimeout(clockTickMonitorTimer);
    clockTickMonitorTimer = null;
  }
  if (resumeWatchdogTimer !== null) {
    window.clearTimeout(resumeWatchdogTimer);
    resumeWatchdogTimer = null;
  }
  if (foregroundProbeTimer !== null) {
    window.clearTimeout(foregroundProbeTimer);
    foregroundProbeTimer = null;
  }
  if (oldCtx && oldCtx.state !== 'closed') {
    try {
      oldCtx.onstatechange = null;
      void oldCtx.close();
    } catch {
      // ignore
    }
  }
}

function createFreshAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;

  configureAudioSession();
  try {
    const ctx = new Ctor();
    const gain = ctx.createGain();
    gain.gain.value = 0.85;
    gain.connect(ctx.destination);

    ctx.onstatechange = () => {
      if (ctx !== audioCtx) return;
      const s = ctx.state as string;
      if (s === 'running') {
        consecutiveResumeFailures = 0;
        needsFreshContextOnGesture = false;
        if (resumeWatchdogTimer !== null) {
          window.clearTimeout(resumeWatchdogTimer);
          resumeWatchdogTimer = null;
        }
        if (ctx.currentTime > 0) {
          hasConfirmedClockTick = true;
          lastObservedCtxTime = ctx.currentTime;
          lastObservedPerfMs = performance.now();
        }
      } else if (s === 'interrupted') {
        // iOS Safari / PWA WebKit enters 'interrupted' on phone calls, WhatsApp switch, or screen lock.
        needsFreshContextOnGesture = true;
      }
    };

    audioCtx = ctx;
    masterGainNode = gain;
    bufferCache = new Map<SoundName, AudioBuffer>();
    unlockedOnce = false;
    hasConfirmedClockTick = false;
    lastObservedCtxTime = ctx.currentTime;
    lastObservedPerfMs = performance.now();
    lastRebuildMs = performance.now();
    consecutiveResumeFailures = 0;
    needsFreshContextOnGesture = false;
    return ctx;
  } catch {
    audioCtx = null;
    masterGainNode = null;
    return null;
  }
}

function canRebuildNow(): boolean {
  return performance.now() - lastRebuildMs >= REBUILD_COOLDOWN_MS;
}

function ensureHealthyAudioContext(fromRealGesture = false): AudioContext | null {
  if (audioCtx) {
    const state = audioCtx.state as string;
    const frozen = isAudioClockFrozen(audioCtx);

    if (state === 'closed') {
      teardownAudioContext();
      return fromRealGesture ? createFreshAudioContext() : null;
    }

    // NEVER tear down or recreate AudioContext outside a real user activation gesture!
    // Doing so inside pointerdown/touchstart or async timers locks AudioContext on iOS Safari.
    const shouldRebuild =
      fromRealGesture &&
      canRebuildNow() &&
      (state === 'interrupted' ||
        needsFreshContextOnGesture ||
        frozen ||
        consecutiveResumeFailures >= 2);

    if (shouldRebuild) {
      teardownAudioContext();
      return createFreshAudioContext();
    }

    return audioCtx;
  }

  // Only create a brand-new AudioContext inside a genuine user gesture (or non-iOS browsers)
  if (!fromRealGesture) {
    return null;
  }
  return createFreshAudioContext();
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

function scheduleClockHealthCheck(ctx: AudioContext, timeAtStart: number) {
  if (clockTickMonitorTimer !== null) return;
  clockTickMonitorTimer = window.setTimeout(() => {
    clockTickMonitorTimer = null;
    if (ctx !== audioCtx) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if ((ctx.state as string) !== 'running') return;
    if (ctx.currentTime > timeAtStart + 0.002) {
      hasConfirmedClockTick = true;
      lastObservedCtxTime = ctx.currentTime;
      lastObservedPerfMs = performance.now();
      consecutiveResumeFailures = 0;
    } else {
      // Hardware audio thread did NOT advance even 2ms over 500ms while visible — genuinely wedged iOS context!
      consecutiveResumeFailures += 1;
      if (consecutiveResumeFailures >= 2) {
        needsFreshContextOnGesture = true;
      }
    }
  }, 500);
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

    const startTime = ctx.currentTime;
    if (startTime > lastObservedCtxTime + 0.005) {
      hasConfirmedClockTick = true;
      lastObservedCtxTime = startTime;
      lastObservedPerfMs = performance.now();
    }

    source.start(startTime + SCHEDULE_LOOKAHEAD_SEC);
    scheduleClockHealthCheck(ctx, startTime);
    return true;
  } catch {
    consecutiveResumeFailures += 1;
    needsFreshContextOnGesture = true;
    return false;
  }
}

function attemptGentleResume(ctx: AudioContext, onRunning?: () => void): void {
  const state = ctx.state as string;
  if (state === 'closed') return;
  if (state === 'running') {
    onRunning?.();
    return;
  }

  if (resumeWatchdogTimer !== null) {
    window.clearTimeout(resumeWatchdogTimer);
  }
  resumeWatchdogTimer = window.setTimeout(() => {
    resumeWatchdogTimer = null;
    if (ctx === audioCtx && (ctx.state as string) !== 'running') {
      consecutiveResumeFailures += 1;
      if (consecutiveResumeFailures >= 2) {
        needsFreshContextOnGesture = true;
      }
    }
  }, 500);

  try {
    const p = ctx.resume();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (resumeWatchdogTimer !== null) {
          window.clearTimeout(resumeWatchdogTimer);
          resumeWatchdogTimer = null;
        }
        if (ctx === audioCtx && (ctx.state as string) === 'running') {
          consecutiveResumeFailures = 0;
          needsFreshContextOnGesture = false;
          lastObservedCtxTime = ctx.currentTime;
          lastObservedPerfMs = performance.now();
          onRunning?.();
        }
      }).catch(() => {
        if (resumeWatchdogTimer !== null) {
          window.clearTimeout(resumeWatchdogTimer);
          resumeWatchdogTimer = null;
        }
        consecutiveResumeFailures += 1;
        if (consecutiveResumeFailures >= 2) {
          needsFreshContextOnGesture = true;
        }
      });
    }
  } catch {
    consecutiveResumeFailures += 1;
    needsFreshContextOnGesture = true;
  }
}

function unlockOnActivationGesture() {
  if (!soundEnabled) return;
  lastActivationGestureMs = performance.now();
  inActivationCallbackDepth += 1;
  try {
    configureAudioSession();
    const ctx = ensureHealthyAudioContext(true);
    if (!ctx) return;

    if ((ctx.state as string) !== 'running') {
      attemptGentleResume(ctx);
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
  } finally {
    inActivationCallbackDepth = Math.max(0, inActivationCallbackDepth - 1);
  }
}

/**
 * Forces healthy audio recovery on explicit user gesture (e.g. toggling Sound ON).
 */
export function wakeSoundEngine() {
  if (!soundEnabled) return;
  lastActivationGestureMs = performance.now();
  configureAudioSession();
  if (
    audioCtx &&
    ((audioCtx.state as string) !== 'running' ||
      isAudioClockFrozen(audioCtx) ||
      needsFreshContextOnGesture)
  ) {
    teardownAudioContext();
  }
  unlockOnActivationGesture();
}

export function initSoundEngine() {
  if (typeof window === 'undefined' || listenersBound) return;
  listenersBound = true;

  // Bind ONLY to genuine iOS Safari user-activation events (touchend / mouseup / click / keydown).
  // NEVER rebuild AudioContext on pointerdown/touchstart — iOS WebKit rejects unlock there!
  const handleActivationGesture = () => {
    unlockOnActivationGesture();
  };

  window.addEventListener('touchend', handleActivationGesture, { passive: true, capture: true });
  window.addEventListener('mouseup', handleActivationGesture, { passive: true, capture: true });
  window.addEventListener('click', handleActivationGesture, { passive: true, capture: true });
  window.addEventListener('keydown', handleActivationGesture, { passive: true, capture: true });

  const handleBackgroundLeave = () => {
    if (hiddenAtMs === 0) {
      hiddenAtMs = performance.now();
    }
  };

  const handleForegroundReturn = () => {
    if (!soundEnabled) return;
    const awayMs = hiddenAtMs > 0 ? performance.now() - hiddenAtMs : 0;
    hiddenAtMs = 0;

    configureAudioSession();

    if (!audioCtx || audioCtx.state === 'closed') return;
    const state = audioCtx.state as string;
    if (state === 'interrupted') {
      needsFreshContextOnGesture = true;
      return;
    }
    if (state !== 'running') {
      attemptGentleResume(audioCtx);
      return;
    }

    // After returning from WhatsApp / phone call (> 2s away), probe whether CoreAudio clock is ticking.
    const probeCtx = audioCtx;
    const probeTime = probeCtx.currentTime;
    lastObservedCtxTime = probeTime;
    lastObservedPerfMs = performance.now();
    if (awayMs >= 2000) {
      if (foregroundProbeTimer !== null) {
        window.clearTimeout(foregroundProbeTimer);
      }
      foregroundProbeTimer = window.setTimeout(() => {
        foregroundProbeTimer = null;
        if (probeCtx !== audioCtx) return;
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        if (
          (probeCtx.state as string) !== 'running' ||
          probeCtx.currentTime <= probeTime + 0.002
        ) {
          needsFreshContextOnGesture = true;
        }
      }, 350);
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      handleBackgroundLeave();
    } else if (document.visibilityState === 'visible') {
      handleForegroundReturn();
    }
  });

  window.addEventListener('pagehide', handleBackgroundLeave);
  window.addEventListener('pageshow', handleForegroundReturn);
  window.addEventListener('focus', handleForegroundReturn);

  // Pre-warm speechSynthesis & welcome voice asset so login greeting plays instantly
  try {
    ensureWelcomeAudioElement();
    if (typeof window.speechSynthesis !== 'undefined') {
      window.speechSynthesis.getVoices();
    }
  } catch {
    // Ignore unsupported browsers
  }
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

  // Never play the exact same sound twice inside 75ms
  if (name === lastSoundName && elapsed < 75) {
    return true;
  }

  // Never let a low-priority tap echo right after any recent sound (within 95ms)
  if (name === 'tap' && elapsed < 95) {
    return true;
  }

  // Prevent same-priority or lower-priority rapid stacking inside 55ms
  if (SOUND_PRIORITY[name] <= SOUND_PRIORITY[lastSoundName] && elapsed < 55) {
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
  configureAudioSession();

  const fromRealGesture = isInsideRealUserGesture();
  const ctx = ensureHealthyAudioContext(fromRealGesture);
  if (!ctx) {
    return fromRealGesture ? playViaHtmlAudioFallback(name) : false;
  }

  if (ctx.state === 'running' && !isAudioClockFrozen(ctx)) {
    const ok = playBufferOnContext(ctx, name);
    if (ok) return true;
    return fromRealGesture ? playViaHtmlAudioFallback(name) : false;
  }

  // Context is currently 'suspended' or 'interrupted':
  // Resume Web Audio cleanly first and play on Web Audio if it wakes within 75ms.
  // Only fall back to Blob-URL <audio> if Web Audio does NOT wake in 75ms (prevents <audio>
  // from cross-interrupting Web Audio on iOS Safari!).
  let played = false;
  const fallbackTimer = fromRealGesture
    ? window.setTimeout(() => {
        if (!played) {
          played = true;
          playViaHtmlAudioFallback(name);
        }
      }, 75)
    : null;

  attemptGentleResume(ctx, () => {
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
    }
    if (!played) {
      played = true;
      if (!playBufferOnContext(ctx, name) && fromRealGesture) {
        playViaHtmlAudioFallback(name);
      }
    }
  });
  return true;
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
      try {
        el.currentTime = 0;
      } catch {
        // Ignore if duration metadata not ready yet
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
