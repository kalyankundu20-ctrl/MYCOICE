import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AppSounds } from '../utils/sound';

const BLESSING_EVENT_NAME = 'kk-maa-tara-blessing';
const OVERLAY_DURATION_MS = 3900;

/**
 * Triggers the full-screen Hibiscus (🌺) flower shower + Bengali "জয় মা তারা" voice & temple chime.
 * Must be called directly inside a user tap/click handler so mobile iOS/Android audio plays instantly.
 */
export function triggerMaaTaraBlessing() {
  AppSounds.maaTaraBlessing();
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
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onTrigger = () => {
      setBurstId((prev) => prev + 1);
      setVisible(true);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        setVisible(false);
      }, OVERLAY_DURATION_MS);
    };

    window.addEventListener(BLESSING_EVENT_NAME, onTrigger);
    return () => {
      window.removeEventListener(BLESSING_EVENT_NAME, onTrigger);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  // Deterministic rich shower layout (36 full-screen falling hibiscus flowers + 14 center mandala burst flowers)
  const fallingFlowers = useMemo<FallingFlowerSpec[]>(() => {
    const list: FallingFlowerSpec[] = [];
    const count = 36;
    for (let i = 0; i < count; i++) {
      const seed = (i * 37 + 13) % 100;
      const leftPct = ((i / count) * 96 + (seed % 7) * 0.6) % 98;
      const size = 28 + ((i * 11) % 34); // 28px .. 61px
      const delayMs = (i % 9) * 140 + ((i * 29) % 180);
      const durationMs = 2300 + ((i * 173) % 1300);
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
      const radius = i % 2 === 0 ? 148 : 112;
      list.push({
        id: i,
        tx: Math.round(Math.cos(angle) * radius),
        ty: Math.round(Math.sin(angle) * radius),
        size: i % 2 === 0 ? 44 : 34,
        delayMs: (i % 4) * 55,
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
        delayMs: (i % 6) * 180,
      });
    }
    return list;
  }, []);

  if (!visible || burstId === 0) return null;

  return (
    <div
      key={burstId}
      aria-live="polite"
      aria-label="জয় মা তারা"
      style={{ contain: 'strict' }}
      className="fixed inset-0 z-[120] pointer-events-none overflow-hidden select-none"
    >
      {/* Warm sacred crimson-gold glow backdrop (GPU opacity only, zero heavy blur) */}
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

      {/* Full-screen cascading red Hibiscus (🌺 জবা ফুল) flower shower */}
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

      {/* Center Divine Maa Tara Medallion + Radial Hibiscus Mandala Burst */}
      <div className="absolute inset-0 flex items-center justify-center">
        {/* Radial burst hibiscus flowers */}
        {burstFlowers.map((bf) => (
          <div
            key={bf.id}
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

        {/* Sacred Glowing Maa Tara + "জয় মা তারা" Blessing Card */}
        <div className="kk-blessing-center flex flex-col items-center justify-center text-center px-6 py-5 rounded-3xl">
          <div className="relative kk-kali-emblem w-24 h-24 sm:w-28 sm:h-28 mb-2.5">
            <span className="kk-kali-aura" />
            <span className="kk-kali-rays" />
            <img
              src="/maa-kali-face.png"
              alt="জয় মা তারা"
              className="kk-kali-img"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <HibiscusSvg size={28} />
            <span className="kk-joy-ma-tara-text text-3xl sm:text-4xl font-black tracking-wide leading-tight">
              জয় মা তারা
            </span>
            <HibiscusSvg size={28} />
          </div>
        </div>
      </div>
    </div>
  );
});
