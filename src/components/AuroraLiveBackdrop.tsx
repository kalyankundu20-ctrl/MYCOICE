import { memo, useEffect, useState } from 'react';
import { AppThemeId, getActiveDocumentThemeId, subscribeThemeChange } from '../utils/theme';

interface ParticleSpec {
  id: number;
  left: string;
  top: string;
  size: number;
  color: string;
  duration: string;
  delay: string;
  driftClass: string;
}

const PARTICLES: ParticleSpec[] = [
  { id: 1, left: '8%', top: '18%', size: 12, color: '#34F5C5', duration: '9s', delay: '0s', driftClass: 'kk-particle-a' },
  { id: 2, left: '19%', top: '72%', size: 16, color: '#38BDF8', duration: '12s', delay: '-2s', driftClass: 'kk-particle-b' },
  { id: 3, left: '34%', top: '34%', size: 10, color: '#A78BFA', duration: '10s', delay: '-4s', driftClass: 'kk-particle-a' },
  { id: 4, left: '46%', top: '82%', size: 14, color: '#2DD4BF', duration: '13s', delay: '-1s', driftClass: 'kk-particle-c' },
  { id: 5, left: '62%', top: '24%', size: 12, color: '#60A5FA', duration: '11s', delay: '-5s', driftClass: 'kk-particle-b' },
  { id: 6, left: '74%', top: '62%', size: 16, color: '#34F5C5', duration: '14s', delay: '-3s', driftClass: 'kk-particle-a' },
  { id: 7, left: '86%', top: '28%', size: 13, color: '#818CF8', duration: '10.5s', delay: '-6s', driftClass: 'kk-particle-c' },
  { id: 8, left: '90%', top: '78%', size: 15, color: '#22D3EE', duration: '12.5s', delay: '-2.5s', driftClass: 'kk-particle-b' },
];

/**
 * GPU-only animated aurora ribbons + floating luminous cyan/violet particles.
 * Mounts strictly when the "Neon Aurora Live" theme is active (zero cost on all other themes).
 */
export const AuroraLiveBackdrop = memo(function AuroraLiveBackdrop() {
  const [themeId, setThemeId] = useState<AppThemeId>(() => getActiveDocumentThemeId());

  useEffect(() => {
    setThemeId(getActiveDocumentThemeId());
    return subscribeThemeChange(setThemeId);
  }, []);

  if (themeId !== 'aurora-live') return null;

  return (
    <div
      aria-hidden="true"
      style={{ contain: 'strict' }}
      className="fixed inset-0 z-0 overflow-hidden pointer-events-none select-none"
    >
      {/* Flowing Liquid Aurora Ribbons (GPU transform + opacity only, zero blur filter) */}
      <div className="kk-aurora-ribbon kk-aurora-ribbon-1" />
      <div className="kk-aurora-ribbon kk-aurora-ribbon-2" />
      <div className="kk-aurora-ribbon kk-aurora-ribbon-3" />

      {/* Drifting Luminous Cyan / Mint / Violet Starlight Particles (pure radial-gradient, zero box-shadow) */}
      {PARTICLES.map((p) => (
        <span
          key={p.id}
          className={`kk-aurora-particle ${p.driftClass}`}
          style={{
            left: p.left,
            top: p.top,
            width: `${p.size}px`,
            height: `${p.size}px`,
            background: `radial-gradient(circle, ${p.color} 0%, ${p.color}88 32%, transparent 72%)`,
            animationDuration: p.duration,
            animationDelay: p.delay,
          }}
        />
      ))}
    </div>
  );
});
