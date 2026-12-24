import {
  Activity,
  IndianRupee,
  RefreshCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  FirestoreDailyUsage,
  getFirestoreDailyUsage,
  getFirestoreQuotaResetInfo,
  subscribeFirestoreDailyUsage,
} from '../firebase';
import type { CloudQuotaUsageReport } from '../services/cloudSync';
import { AgencyConfig, AppState, DaySnapshot } from '../types/ledger';
import { AppSounds, setSoundEnabled, wakeSoundEngine } from '../utils/sound';

const FREE_READ_LIMIT = 50_000;
const WRITE_METER_LIMIT = 40_000;
const FIREBASE_FREE_WRITE_LIMIT = 20_000;
const BLAZE_READ_USD_PER_100K = 0.06;
const BLAZE_WRITE_USD_PER_100K = 0.18;
const USD_TO_INR = 85;

interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  state: AppState;
  onChangeBillingDate: (newDate: string) => void;
  onUpdateConfig: (patch: Partial<AgencyConfig>) => void;
  onRestoreSnapshot?: (snapshot: DaySnapshot) => void;
  onArchiveNow?: () => void;
  onOpenArchiveSheet?: () => void;
  cloudQuotaReports?: CloudQuotaUsageReport[];
  currentUid?: string;
  onRefreshQuotaSummary?: () => void;
}

export function SettingsDrawer({
  isOpen,
  onClose,
  state,
  onChangeBillingDate,
  onUpdateConfig,
  cloudQuotaReports = [],
  currentUid = '',
  onRefreshQuotaSummary,
}: SettingsDrawerProps) {
  const soundOn = state.config.soundEnabled !== false;
  const [localUsage, setLocalUsage] = useState<FirestoreDailyUsage>(() => getFirestoreDailyUsage());
  const [refreshingMeter, setRefreshingMeter] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setLocalUsage(getFirestoreDailyUsage());
    onRefreshQuotaSummary?.();
    const unsub = subscribeFirestoreDailyUsage((next) => {
      setLocalUsage(next);
    });
    return unsub;
  }, [isOpen, onRefreshQuotaSummary]);

  const quotaStats = useMemo(() => {
    const resetInfo = getFirestoreQuotaResetInfo();
    const todayPst = resetInfo.quotaDatePst;

    const byDevice = new Map<string, { readUnits: number; writeUnits: number; label: string }>();
    for (const r of cloudQuotaReports) {
      if (!r || (r.quotaDatePst && r.quotaDatePst !== todayPst)) continue;
      const key = r.uid || `${r.role}:${r.partyId}`;
      if (!key) continue;
      byDevice.set(key, {
        readUnits: Math.max(0, Math.round(Number(r.readUnits) || 0)),
        writeUnits: Math.max(0, Math.round(Number(r.writeUnits) || 0)),
        label: r.label || r.role || 'Device',
      });
    }

    // Ensure current Admin device's real-time local counter is always freshest (never double-counted)
    const selfKey = currentUid || 'admin:self';
    const prevSelf = byDevice.get(selfKey);
    const localReads =
      localUsage.quotaDatePst === todayPst ? Math.max(0, Math.round(localUsage.readUnits || 0)) : 0;
    const localWrites =
      localUsage.quotaDatePst === todayPst ? Math.max(0, Math.round(localUsage.writeUnits || 0)) : 0;
    byDevice.set(selfKey, {
      readUnits: Math.max(localReads, prevSelf?.readUnits || 0),
      writeUnits: Math.max(localWrites, prevSelf?.writeUnits || 0),
      label: 'Admin',
    });

    let totalReads = 0;
    let totalWrites = 0;
    for (const entry of byDevice.values()) {
      totalReads += entry.readUnits;
      totalWrites += entry.writeUnits;
    }

    const readPct = Math.min(100, Math.round((totalReads / FREE_READ_LIMIT) * 100));
    const writePct = Math.min(100, Math.round((totalWrites / WRITE_METER_LIMIT) * 100));

    const billableReads = Math.max(0, totalReads - FREE_READ_LIMIT);
    const billableWrites = Math.max(0, totalWrites - FIREBASE_FREE_WRITE_LIMIT);
    const readCostUsd = (billableReads / 100_000) * BLAZE_READ_USD_PER_100K;
    const writeCostUsd = (billableWrites / 100_000) * BLAZE_WRITE_USD_PER_100K;
    const totalCostUsd = readCostUsd + writeCostUsd;
    const readCostInr = readCostUsd * USD_TO_INR;
    const writeCostInr = writeCostUsd * USD_TO_INR;
    const totalCostInr = totalCostUsd * USD_TO_INR;
    const projectedMonthlyInr = totalCostInr * 30;

    return {
      totalReads,
      totalWrites,
      readPct,
      writePct,
      freeReadsLeft: Math.max(0, FREE_READ_LIMIT - totalReads),
      writesLeftIn40k: Math.max(0, WRITE_METER_LIMIT - totalWrites),
      extraReadsOver50k: billableReads,
      extraWritesOver40k: Math.max(0, totalWrites - WRITE_METER_LIMIT),
      billableWrites,
      readCostInr,
      writeCostInr,
      totalCostUsd,
      totalCostInr,
      projectedMonthlyInr,
      activeDevicesCount: Math.max(1, byDevice.size),
      nextResetIstLabel: resetInfo.nextResetIstLabel,
    };
  }, [cloudQuotaReports, currentUid, localUsage]);

  const handleToggleSound = () => {
    const next = !soundOn;
    setSoundEnabled(next);
    onUpdateConfig({ soundEnabled: next });
    if (next) {
      wakeSoundEngine();
      AppSounds.success();
    }
  };

  const handleRefreshMeter = () => {
    AppSounds.tap();
    setRefreshingMeter(true);
    setLocalUsage(getFirestoreDailyUsage());
    onRefreshQuotaSummary?.();
    window.setTimeout(() => setRefreshingMeter(false), 450);
  };

  const getBarColor = (pct: number) => {
    if (pct >= 95) return 'bg-rose-500';
    if (pct >= 75) return 'bg-amber-500';
    return 'bg-emerald-500';
  };

  if (!isOpen) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/45"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="kk-drawer-in w-full max-w-md bg-white dark:bg-[#0D1629] text-slate-900 dark:text-slate-100 h-full overflow-y-auto overscroll-y-contain border-l border-slate-200 dark:border-slate-700/60 shadow-2xl flex flex-col"
      >
        <div className="kk-brand-gradient kk-header-bar text-white sticky top-0 z-10 pt-[env(safe-area-inset-top)] transition-colors">
          <div className="px-5 py-3.5 flex items-center justify-between gap-2">
            <h2 id="settings-title" className="text-sm font-bold">
              Agency Settings
            </h2>
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                onClose();
              }}
              aria-label="Close settings"
              className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 pb-[max(2.25rem,env(safe-area-inset-bottom))] space-y-6 flex-1 min-w-0">
          {/* Date & Agency Config */}
          <section className="space-y-3 min-w-0">
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              Date &amp; Agency Configuration
            </h3>
            <label className="block space-y-1 min-w-0">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Active Billing Date (Customize Date)
              </span>
              <input
                type="date"
                value={state.date}
                onChange={(e) => {
                  if (e.target.value) onChangeBillingDate(e.target.value);
                }}
                className="block w-full min-w-0 max-w-full box-border px-3 py-2 text-sm font-mono-tabular font-bold bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700 text-slate-950 dark:text-white rounded-xl focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Agency WhatsApp Number (for Send limit, Limit Bill &amp; Send prize)
              </span>
              <input
                type="text"
                value={state.config.whatsappNumber}
                placeholder="e.g. 918918692554"
                onChange={(e) =>
                  onUpdateConfig({
                    whatsappNumber: e.target.value.replace(/\D/g, ''),
                    whatsappVersion: 1,
                  })
                }
                className="w-full px-3 py-2 text-sm font-mono-tabular bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700 text-slate-950 dark:text-white rounded-xl focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
              />
            </label>

            <div className="space-y-3 rounded-xl border border-slate-200/90 dark:border-slate-700/70 bg-slate-50/60 dark:bg-slate-900/55 p-3">
              <div className="space-y-1.5">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Admin Limit Threshold (per ticket number)
                  </span>
                  <input
                    type="number"
                    min={1}
                    value={state.config.limitThreshold}
                    onChange={(e) =>
                      onUpdateConfig({ limitThreshold: Math.max(1, Number(e.target.value) || 10) })
                    }
                    className="w-full px-3 py-2 text-sm font-mono-tabular bg-white dark:bg-slate-950/80 border border-slate-200 dark:border-slate-700 text-slate-950 dark:text-white rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
                  />
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Quick set:</span>
                  {[5, 10, 15, 20].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        onUpdateConfig({ limitThreshold: val });
                      }}
                      className={`px-2.5 py-0.5 text-[11px] font-bold font-mono-tabular rounded-lg border cursor-pointer transition-colors ${
                        state.config.limitThreshold === val
                          ? 'bg-[var(--kk-brand)] dark:bg-sky-600 text-white border-[var(--kk-brand)] dark:border-sky-400'
                          : 'bg-white dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                      }`}
                    >
                      {val}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/70 space-y-1.5">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Seller &amp; Sub-Seller Limit Threshold (per ticket number)
                  </span>
                  <input
                    type="number"
                    min={1}
                    value={state.config.sellerLimitThreshold ?? 20}
                    onChange={(e) =>
                      onUpdateConfig({
                        sellerLimitThreshold: Math.max(1, Number(e.target.value) || 20),
                      })
                    }
                    className="w-full px-3 py-2 text-sm font-mono-tabular bg-white dark:bg-slate-950/80 border border-slate-200 dark:border-slate-700 text-slate-950 dark:text-white rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
                  />
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Quick set:</span>
                  {[5, 10, 15, 20].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        onUpdateConfig({ sellerLimitThreshold: val });
                      }}
                      className={`px-2.5 py-0.5 text-[11px] font-bold font-mono-tabular rounded-lg border cursor-pointer transition-colors ${
                        (state.config.sellerLimitThreshold ?? 20) === val
                          ? 'bg-[var(--kk-brand)] dark:bg-sky-600 text-white border-[var(--kk-brand)] dark:border-sky-400'
                          : 'bg-white dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                      }`}
                    >
                      {val}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <hr className="border-slate-200 dark:border-slate-700/70" />

          {/* App Sound Control */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[var(--kk-tint)] border border-[var(--kk-tint-border)] text-[var(--kk-brand)] dark:text-teal-300 flex items-center justify-center">
                  {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                </div>
                <div>
                  <h3 className="text-xs font-bold text-slate-900 dark:text-white">App Sound</h3>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Classic Click · Snappy keypad
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleToggleSound}
                aria-pressed={soundOn}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold rounded-lg border transition-colors cursor-pointer ${
                  soundOn
                    ? 'bg-[var(--kk-brand)] dark:bg-sky-600 text-white border-[var(--kk-brand)] dark:border-sky-400'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {soundOn ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
                <span>{soundOn ? 'Sound ON' : 'Muted'}</span>
              </button>
            </div>
          </section>

          <hr className="border-slate-200 dark:border-slate-700/70" />

          {/* Daily Read / Write Limit Meter + Blaze Plan Live Bill */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-sky-50 dark:bg-sky-500/15 border border-sky-200 dark:border-sky-500/30 text-sky-700 dark:text-sky-300 flex items-center justify-center">
                  <Activity className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                    Daily Read / Write Meter &amp; Blaze Bill
                  </h3>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Reset: {quotaStats.nextResetIstLabel} · {quotaStats.activeDevicesCount}{' '}
                    {quotaStats.activeDevicesCount === 1 ? 'device' : 'devices'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleRefreshMeter}
                aria-label="Refresh meter"
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingMeter ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="rounded-2xl border border-slate-200/90 dark:border-slate-700/70 bg-slate-50/75 dark:bg-slate-900/60 p-3.5 space-y-3.5">
              {/* 50K Free Read Limit Meter */}
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                    Free Read Limit (50K)
                  </span>
                  <span className="text-xs font-extrabold font-mono-tabular text-slate-950 dark:text-white">
                    {quotaStats.totalReads.toLocaleString('en-IN')}{' '}
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      / 50,000
                    </span>
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-slate-200/90 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${getBarColor(quotaStats.readPct)}`}
                    style={{ width: `${Math.max(quotaStats.totalReads > 0 ? 2 : 0, quotaStats.readPct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10.5px] font-semibold">
                  {quotaStats.extraReadsOver50k > 0 ? (
                    <span className="text-rose-600 dark:text-rose-400">
                      Blaze Paid Reads: +{quotaStats.extraReadsOver50k.toLocaleString('en-IN')}
                    </span>
                  ) : (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      Free bache: {quotaStats.freeReadsLeft.toLocaleString('en-IN')}
                    </span>
                  )}
                  <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
                    {quotaStats.readPct}%
                  </span>
                </div>
              </div>

              {/* 40K Write Limit Meter */}
              <div className="space-y-1.5 pt-2.5 border-t border-slate-200/80 dark:border-slate-700/70">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                    Write Limit Meter (40K)
                  </span>
                  <span className="text-xs font-extrabold font-mono-tabular text-slate-950 dark:text-white">
                    {quotaStats.totalWrites.toLocaleString('en-IN')}{' '}
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      / 40,000
                    </span>
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-slate-200/90 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${getBarColor(quotaStats.writePct)}`}
                    style={{ width: `${Math.max(quotaStats.totalWrites > 0 ? 2 : 0, quotaStats.writePct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10.5px] font-semibold">
                  {quotaStats.extraWritesOver40k > 0 ? (
                    <span className="text-rose-600 dark:text-rose-400">
                      40K ke upar: +{quotaStats.extraWritesOver40k.toLocaleString('en-IN')}
                    </span>
                  ) : quotaStats.billableWrites > 0 ? (
                    <span className="text-amber-700 dark:text-amber-300">
                      20K free ke upar: +{quotaStats.billableWrites.toLocaleString('en-IN')} (Blaze)
                    </span>
                  ) : (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      Bache: {quotaStats.writesLeftIn40k.toLocaleString('en-IN')} (20K free/day)
                    </span>
                  )}
                  <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
                    {quotaStats.writePct}%
                  </span>
                </div>
              </div>

              {/* Blaze Plan Live Bill Box */}
              <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-700/70">
                <div className="rounded-xl bg-[#0B1E47] text-white p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <IndianRupee className="w-3.5 h-3.5 text-emerald-300" />
                      <span className="text-[11px] font-bold tracking-wide text-slate-200">
                        Blaze Plan · Aaj ka Bill
                      </span>
                    </div>
                    <span
                      className={`text-base font-extrabold font-mono-tabular ${
                        quotaStats.totalCostInr > 0 ? 'text-amber-300' : 'text-emerald-300'
                      }`}
                    >
                      ₹{quotaStats.totalCostInr.toFixed(2)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[10.5px] text-slate-300 font-medium">
                    <span>
                      {quotaStats.totalCostInr > 0
                        ? `Reads ₹${quotaStats.readCostInr.toFixed(2)} + Writes ₹${quotaStats.writeCostInr.toFixed(2)} ($${quotaStats.totalCostUsd.toFixed(4)})`
                        : 'Abhi Free Limit ke andar hai (₹0 bill)'}
                    </span>
                    <span className="font-mono-tabular font-bold text-sky-200">
                      ~₹{Math.round(quotaStats.projectedMonthlyInr)}/mo
                    </span>
                  </div>

                  <p className="text-[10px] text-slate-400 leading-snug">
                    Blaze rate: 50K reads &amp; 20K writes/day free · uske upar ₹5.10 / 1 Lakh reads, ₹15.30 / 1 Lakh writes (approx.).
                  </p>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

