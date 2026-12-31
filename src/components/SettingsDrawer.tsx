import {
  Activity,
  Check,
  IndianRupee,
  Pencil,
  RefreshCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  clearFirestoreConsoleCalibration,
  FirestoreDailyUsage,
  getFirestoreDailyUsage,
  getFirestoreQuotaResetInfo,
  subscribeFirestoreDailyUsage,
} from '../firebase';
import type { CloudQuotaUsageReport } from '../services/cloudSync';
import { AgencyConfig, AppState, DaySnapshot } from '../types/ledger';
import { AppSounds, setSoundEnabled, wakeSoundEngine } from '../utils/sound';

// Google Cloud Firestore Enterprise Edition (single-region baseline)
const FREE_READ_LIMIT = 50_000;
const FREE_WRITE_LIMIT = 40_000;
const BLAZE_READ_USD_PER_1M = 0.05;
const BLAZE_WRITE_USD_PER_1M = 0.26;
const USD_TO_INR = 85;
const BLAZE_CREDIT_STORAGE_KEY = 'kk_blaze_credit_meta_v1';

interface BlazeCreditMeta {
  creditBalanceInr: number;
  deductedBillInr: number;
  monthGrossCostInr: number;
  monthSavingsInr: number;
  updatedAt: number;
}

const DEFAULT_BLAZE_CREDIT_META: BlazeCreditMeta = {
  creditBalanceInr: 9500,
  deductedBillInr: 0,
  monthGrossCostInr: 0.61,
  monthSavingsInr: 0.61,
  updatedAt: 0,
};

function loadBlazeCreditMeta(): BlazeCreditMeta {
  try {
    const raw = window.localStorage.getItem(BLAZE_CREDIT_STORAGE_KEY);
    if (!raw) return DEFAULT_BLAZE_CREDIT_META;
    const parsed = JSON.parse(raw) as Partial<BlazeCreditMeta>;
    return {
      creditBalanceInr:
        typeof parsed.creditBalanceInr === 'number' && Number.isFinite(parsed.creditBalanceInr)
          ? Math.max(0, parsed.creditBalanceInr)
          : DEFAULT_BLAZE_CREDIT_META.creditBalanceInr,
      deductedBillInr:
        typeof parsed.deductedBillInr === 'number' && Number.isFinite(parsed.deductedBillInr)
          ? Math.max(0, parsed.deductedBillInr)
          : DEFAULT_BLAZE_CREDIT_META.deductedBillInr,
      monthGrossCostInr:
        typeof parsed.monthGrossCostInr === 'number' && Number.isFinite(parsed.monthGrossCostInr)
          ? Math.max(0, parsed.monthGrossCostInr)
          : DEFAULT_BLAZE_CREDIT_META.monthGrossCostInr,
      monthSavingsInr:
        typeof parsed.monthSavingsInr === 'number' && Number.isFinite(parsed.monthSavingsInr)
          ? Math.max(0, parsed.monthSavingsInr)
          : DEFAULT_BLAZE_CREDIT_META.monthSavingsInr,
      updatedAt:
        typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : 0,
    };
  } catch {
    return DEFAULT_BLAZE_CREDIT_META;
  }
}

function saveBlazeCreditMeta(meta: BlazeCreditMeta) {
  try {
    window.localStorage.setItem(BLAZE_CREDIT_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage quota errors
  }
}

function formatInr(value: number): string {
  return value.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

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
  const [creditMeta, setCreditMeta] = useState<BlazeCreditMeta>(() => loadBlazeCreditMeta());
  const [editingCredit, setEditingCredit] = useState(false);
  const [draftCredit, setDraftCredit] = useState('');
  const [draftDeducted, setDraftDeducted] = useState('');
  const [draftMonthCost, setDraftMonthCost] = useState('');
  const [draftMonthSavings, setDraftMonthSavings] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    // Always display pure live tracked usage (clear any legacy manual match offset)
    clearFirestoreConsoleCalibration();
    setLocalUsage(getFirestoreDailyUsage());
    setCreditMeta(loadBlazeCreditMeta());
    setEditingCredit(false);
    onRefreshQuotaSummary?.();
    const unsubUsage = subscribeFirestoreDailyUsage((next) => {
      setLocalUsage(next);
    });
    return () => {
      unsubUsage();
    };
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

    let trackedReads = 0;
    let trackedWrites = 0;
    const deviceRows: Array<{ label: string; readUnits: number; writeUnits: number }> = [];
    for (const entry of byDevice.values()) {
      trackedReads += entry.readUnits;
      trackedWrites += entry.writeUnits;
      deviceRows.push(entry);
    }

    const totalReads = trackedReads;
    const totalWrites = trackedWrites;

    // Gross usage value (before Free Tier Savings — matches Google Cloud "Cost" line)
    const grossReadUsd = (totalReads / 1_000_000) * BLAZE_READ_USD_PER_1M;
    const grossWriteUsd = (totalWrites / 1_000_000) * BLAZE_WRITE_USD_PER_1M;
    const grossCostInr = (grossReadUsd + grossWriteUsd) * USD_TO_INR;

    // Net Blaze Payable (strictly usage ABOVE daily Free 50K Read & 40K Write allowance)
    const billableReads = Math.max(0, totalReads - FREE_READ_LIMIT);
    const billableWrites = Math.max(0, totalWrites - FREE_WRITE_LIMIT);
    const netReadUsd = (billableReads / 1_000_000) * BLAZE_READ_USD_PER_1M;
    const netWriteUsd = (billableWrites / 1_000_000) * BLAZE_WRITE_USD_PER_1M;
    const netCostUsd = netReadUsd + netWriteUsd;
    const netReadCostInr = netReadUsd * USD_TO_INR;
    const netWriteCostInr = netWriteUsd * USD_TO_INR;
    const netCostInr = netCostUsd * USD_TO_INR;
    const freeSavingsInr = Math.max(0, grossCostInr - netCostInr);
    const projectedMonthlyInr = netCostInr * 30;

    return {
      totalReads,
      totalWrites,
      grossCostInr,
      freeSavingsInr,
      netReadCostInr,
      netWriteCostInr,
      netCostUsd,
      netCostInr,
      projectedMonthlyInr,
      activeDevicesCount: Math.max(1, byDevice.size),
      deviceRows: deviceRows.sort((a, b) => b.readUnits + b.writeUnits - (a.readUnits + a.writeUnits)),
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
    setCreditMeta(loadBlazeCreditMeta());
    onRefreshQuotaSummary?.();
    window.setTimeout(() => setRefreshingMeter(false), 450);
  };

  const handleOpenCreditEdit = () => {
    AppSounds.tap();
    setDraftCredit(creditMeta.creditBalanceInr.toFixed(2));
    setDraftDeducted(creditMeta.deductedBillInr.toFixed(2));
    setDraftMonthCost(creditMeta.monthGrossCostInr.toFixed(2));
    setDraftMonthSavings(creditMeta.monthSavingsInr.toFixed(2));
    setEditingCredit(true);
  };

  const handleSaveCreditEdit = () => {
    const parseNonNeg = (raw: string, fallback: number) => {
      const cleaned = raw.replace(/[,₹\s]/g, '').trim();
      if (!cleaned) return 0;
      const num = Number(cleaned);
      return Number.isFinite(num) ? Math.max(0, num) : fallback;
    };
    const next: BlazeCreditMeta = {
      creditBalanceInr: parseNonNeg(draftCredit, creditMeta.creditBalanceInr),
      deductedBillInr: parseNonNeg(draftDeducted, creditMeta.deductedBillInr),
      monthGrossCostInr: parseNonNeg(draftMonthCost, creditMeta.monthGrossCostInr),
      monthSavingsInr: parseNonNeg(draftMonthSavings, creditMeta.monthSavingsInr),
      updatedAt: Date.now(),
    };
    saveBlazeCreditMeta(next);
    setCreditMeta(next);
    setEditingCredit(false);
    AppSounds.success();
  };

  const totalDeductedBillInr = Math.max(0, creditMeta.deductedBillInr) + quotaStats.netCostInr;
  const remainingCreditInr = creditMeta.creditBalanceInr - totalDeductedBillInr;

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
                    Blaze Plan Billing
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

            <div className="rounded-2xl border border-slate-200/90 dark:border-slate-700/70 bg-slate-50/75 dark:bg-slate-900/60 p-3 space-y-3">
              {/* Blaze Plan Billing Box (Credit Balance, Total Bill Deducted, Month Cost/Savings & Today's Est. Usage) */}
              <div className="rounded-xl bg-[#0B1E47] text-white p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <IndianRupee className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                    <span className="text-[11px] font-bold tracking-wide text-slate-200 truncate">
                      Blaze Plan · Credit &amp; Bill
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={editingCredit ? () => setEditingCredit(false) : handleOpenCreditEdit}
                    aria-label={editingCredit ? 'Cancel credit edit' : 'Edit credit balance'}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/15 border border-white/15 text-[10px] font-bold text-sky-100 cursor-pointer transition-colors shrink-0"
                  >
                    {editingCredit ? (
                      <>
                        <X className="w-3 h-3" />
                        <span>Close</span>
                      </>
                    ) : (
                      <>
                        <Pencil className="w-3 h-3" />
                        <span>Edit</span>
                      </>
                    )}
                  </button>
                </div>

                {editingCredit ? (
                  <div className="space-y-2 rounded-lg bg-white/8 p-2.5 border border-white/10">
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold text-slate-300">
                          Credit Balance (₹)
                        </span>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0"
                          value={draftCredit}
                          onChange={(e) => setDraftCredit(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-md bg-[#071535] border border-white/20 text-xs font-mono-tabular font-bold text-white focus:outline-none focus:ring-1 focus:ring-sky-400"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold text-slate-300">
                          Total Bill Minus (₹)
                        </span>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0"
                          value={draftDeducted}
                          onChange={(e) => setDraftDeducted(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-md bg-[#071535] border border-white/20 text-xs font-mono-tabular font-bold text-amber-200 focus:outline-none focus:ring-1 focus:ring-sky-400"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold text-slate-300">
                          Month Cost (₹)
                        </span>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0"
                          value={draftMonthCost}
                          onChange={(e) => setDraftMonthCost(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-md bg-[#071535] border border-white/20 text-xs font-mono-tabular font-bold text-white focus:outline-none focus:ring-1 focus:ring-sky-400"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold text-slate-300">
                          Month Savings (₹)
                        </span>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0"
                          value={draftMonthSavings}
                          onChange={(e) => setDraftMonthSavings(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-md bg-[#071535] border border-white/20 text-xs font-mono-tabular font-bold text-emerald-300 focus:outline-none focus:ring-1 focus:ring-sky-400"
                        />
                      </label>
                    </div>
                    <div className="flex items-center justify-end gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => setEditingCredit(false)}
                        className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/15 text-[10.5px] font-semibold text-slate-200 cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveCreditEdit}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-[10.5px] font-bold text-slate-950 cursor-pointer transition-colors"
                      >
                        <Check className="w-3 h-3" />
                        <span>Save</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-end justify-between gap-3 pt-0.5">
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                          Remaining Credit
                        </div>
                        <div
                          className={`text-xl leading-tight font-extrabold font-mono-tabular ${
                            remainingCreditInr < 0 ? 'text-rose-300' : 'text-emerald-300'
                          }`}
                        >
                          {remainingCreditInr < 0 ? '-' : ''}₹{formatInr(Math.abs(remainingCreditInr))}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                          Total Bill (-)
                        </div>
                        <div
                          className={`text-sm font-extrabold font-mono-tabular ${
                            totalDeductedBillInr > 0 ? 'text-amber-300' : 'text-slate-100'
                          }`}
                        >
                          -₹{formatInr(totalDeductedBillInr)}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-white/8 px-2.5 py-2 text-[10.5px]">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-300">Credit Balance</span>
                        <span className="font-mono-tabular font-bold text-white">
                          ₹{formatInr(creditMeta.creditBalanceInr)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-300">Bill Minus</span>
                        <span
                          className={`font-mono-tabular font-bold ${
                            totalDeductedBillInr > 0 ? 'text-amber-300' : 'text-emerald-300'
                          }`}
                        >
                          -₹{formatInr(totalDeductedBillInr)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-300">Month Cost</span>
                        <span className="font-mono-tabular font-bold text-white">
                          ₹{formatInr(creditMeta.monthGrossCostInr)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-300">Free Savings</span>
                        <span className="font-mono-tabular font-bold text-emerald-300">
                          -₹{formatInr(creditMeta.monthSavingsInr)}
                        </span>
                      </div>
                    </div>
                  </>
                )}

                <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-300 font-medium pt-0.5 border-t border-white/10">
                  <span className="truncate">
                    Aaj Est: ₹{quotaStats.grossCostInr.toFixed(2)} · Saved -₹
                    {quotaStats.freeSavingsInr.toFixed(2)} · Net ₹{quotaStats.netCostInr.toFixed(2)}
                  </span>
                  <span className="font-mono-tabular font-bold text-sky-200 shrink-0">
                    ~₹{Math.round(quotaStats.projectedMonthlyInr)}/mo
                  </span>
                </div>
                <p className="text-[10px] text-slate-400 leading-tight">
                  Credit &amp; Total Bill Google Cloud Console ka manual reference hai (live
                  auto-sync unavailable). Recharge ya bill update hone par Edit se badlein.
                </p>
              </div>

              {quotaStats.deviceRows.length > 1 && (
                <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/70 space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Connected Devices Today
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {quotaStats.deviceRows.slice(0, 8).map((d, i) => (
                      <span
                        key={`${d.label}-${i}`}
                        className="text-[10px] font-semibold font-mono-tabular px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                      >
                        {d.label}: {d.readUnits.toLocaleString('en-IN')}R · {d.writeUnits.toLocaleString('en-IN')}W
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}


