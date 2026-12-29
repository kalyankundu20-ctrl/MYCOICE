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
// CLEAN STANDARD WEB AUDIO ENGINE (iOS & ANDROID)
// =============================================================================

const LEADING_SILENCE_SEC = 0.002; // 2ms zero lead-in prevents DAC start pop with instant attack
const TRAILING_SILENCE_SEC = 0.012; // 12ms zero tail prevents teardown pop
const MAX_PEAK_AMPLITUDE = 0.24; // Strict headroom ceiling prevents phone speaker clipping
const GESTURE_FRESHNESS_WINDOW_MS = 600; // Covers iOS synthetic click & React commit latency after touch
const STUCK_CONTEXT_RESET_MS = 500; // Replace context only if resume() stays stuck across taps

let audioCtx: AudioContext | null = null;
let masterGainNode: GainNode | null = null;
let bufferCache = new Map<SoundName, AudioBuffer>();
let unlockedOnce = false;
let listenersBound = false;
let lastActivationGestureMs = 0;
let inActivationCallbackDepth = 0;
let nonRunningSinceMs = 0;
let contextNeedsReset = false;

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

function createCleanAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;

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
          nonRunningSinceMs = 0;
          contextNeedsReset = false;
        } else if (nextState === 'closed') {
          contextNeedsReset = true;
        }
      };
    } catch {
      // Ignore unsupported onstatechange
    }

    audioCtx = ctx;
    masterGainNode = gain;
    bufferCache = new Map<SoundName, AudioBuffer>();
    unlockedOnce = false;
    nonRunningSinceMs = 0;
    contextNeedsReset = false;
    return ctx;
  } catch {
    audioCtx = null;
    masterGainNode = null;
    return null;
  }
}

function resetAudioContext(): AudioContext | null {
  const oldCtx = audioCtx;
  const oldGain = masterGainNode;
  audioCtx = null;
  masterGainNode = null;
  bufferCache = new Map<SoundName, AudioBuffer>();
  unlockedOnce = false;
  nonRunningSinceMs = 0;
  contextNeedsReset = false;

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
      try {
        const p = oldCtx.close();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {});
        }
      } catch {
        // Ignore close errors
      }
    }
  }
  return createCleanAudioContext();
}

function getOrCreateAudioContext(fromRealGesture: boolean): AudioContext | null {
  if (audioCtx) {
    const state = audioCtx.state as string;
    if (state === 'closed' || (fromRealGesture && contextNeedsReset)) {
      return fromRealGesture ? resetAudioContext() : null;
    }
    if (fromRealGesture && state !== 'running') {
      const now = performance.now();
      if (nonRunningSinceMs === 0) {
        nonRunningSinceMs = now;
      } else if (now - nonRunningSinceMs >= STUCK_CONTEXT_RESET_MS) {
        return resetAudioContext();
      }
    }
    return audioCtx;
  }

  if (!fromRealGesture) return null;
  return createCleanAudioContext();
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

    source.start(0);
    return true;
  } catch {
    return false;
  }
}

function unlockContextInGesture(ctx: AudioContext) {
  if ((ctx.state as string) !== 'running') {
    if (nonRunningSinceMs === 0) {
      nonRunningSinceMs = performance.now();
    }
    try {
      const p = ctx.resume();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (audioCtx !== ctx) return;
          if ((ctx.state as string) === 'running') {
            nonRunningSinceMs = 0;
            contextNeedsReset = false;
          } else {
            contextNeedsReset = true;
          }
        }).catch(() => {
          if (audioCtx === ctx) {
            contextNeedsReset = true;
          }
        });
      }
    } catch {
      contextNeedsReset = true;
    }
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
}

function handleUserActivation() {
  if (!soundEnabled) return;
  lastActivationGestureMs = performance.now();
  inActivationCallbackDepth += 1;
  try {
    const ctx = getOrCreateAudioContext(true);
    if (ctx) {
      unlockContextInGesture(ctx);
    }
  } finally {
    inActivationCallbackDepth = Math.max(0, inActivationCallbackDepth - 1);
  }
}

/**
 * Gently wakes/rebuilds the audio engine on explicit user gesture (e.g. toggling Sound ON).
 */
export function wakeSoundEngine() {
  if (!soundEnabled) return;
  lastActivationGestureMs = performance.now();
  const ctx = resetAudioContext();
  if (!ctx) return;
  unlockContextInGesture(ctx);
}

function resumeOnForeground() {
  if (!soundEnabled || !audioCtx) return;
  const state = audioCtx.state as string;
  if (state === 'closed') {
    audioCtx = null;
    masterGainNode = null;
    return;
  }
  if (state !== 'running') {
    try {
      const p = audioCtx.resume();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    } catch {
      // Will resume on next tap
    }
  }
}

export function initSoundEngine() {
  if (typeof window === 'undefined' || listenersBound) return;
  listenersBound = true;

  window.addEventListener('touchend', handleUserActivation, { passive: true, capture: true });
  window.addEventListener('click', handleUserActivation, { passive: true, capture: true });
  window.addEventListener('keydown', handleUserActivation, { passive: true, capture: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      resumeOnForeground();
    }
  });
  window.addEventListener('pageshow', resumeOnForeground);
  window.addEventListener('focus', resumeOnForeground);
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
  if (!soundEnabled) return false;
  if (shouldSkipDuplicateSound(name)) return false;

  initSoundEngine();

  const fromRealGesture = isInsideRealUserGesture();
  const ctx = getOrCreateAudioContext(fromRealGesture);
  if (!ctx) return false;

  if ((ctx.state as string) === 'running') {
    return playBufferOnContext(ctx, name);
  }

  if (fromRealGesture) {
    if (nonRunningSinceMs === 0) {
      nonRunningSinceMs = performance.now();
    }
    try {
      const p = ctx.resume();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (audioCtx === ctx && (ctx.state as string) === 'running' && soundEnabled) {
            nonRunningSinceMs = 0;
            contextNeedsReset = false;
            playBufferOnContext(ctx, name);
          } else if (audioCtx === ctx) {
            contextNeedsReset = true;
          }
        }).catch(() => {
          if (audioCtx === ctx) {
            contextNeedsReset = true;
          }
        });
      }
      return true;
    } catch {
      contextNeedsReset = true;
      return false;
    }
  }

  try {
    const p = ctx.resume();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (audioCtx === ctx && (ctx.state as string) === 'running' && soundEnabled) {
          nonRunningSinceMs = 0;
          contextNeedsReset = false;
          playBufferOnContext(ctx, name);
        }
      }).catch(() => {});
    }
  } catch {
    // Ignore outside user gesture
  }
  return false;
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
