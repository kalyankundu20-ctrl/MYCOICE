import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  Palette,
  RefreshCw,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  checkLiveFirestoreQuotaStatus,
  detectFirestoreQuotaType,
  FIREBASE_FIRESTORE_UPGRADE_URL,
  FIRESTORE_FREE_DAILY_READ_LIMIT,
  FIRESTORE_FREE_DAILY_WRITE_LIMIT,
  type FirestoreDailyUsage,
  getFirestoreDailyUsage,
  getFirestoreQuotaResetInfo,
  isFirestoreQuotaCooldownActive,
  isFirestoreQuotaExceededError,
  type LiveFirestoreQuotaProbe,
  subscribeFirestoreDailyUsage,
} from '../firebase';
import {
  aggregateAgencyQuotaUsage,
  type CloudQuotaUsageReport,
} from '../services/cloudSync';
import { AgencyConfig, AppState, DaySnapshot } from '../types/ledger';
import { AppSounds, setSoundEnabled } from '../utils/sound';
import { APP_THEMES, applyDocumentTheme, AppThemeId, resolveThemeOption } from '../utils/theme';

export interface QuotaDirectoryEntry {
  partyId: string;
  uid?: string;
  role: 'master' | 'agent' | 'client';
  label: string;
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
  activePhonesCount?: number;
  quotaReports?: CloudQuotaUsageReport[];
  quotaDirectory?: QuotaDirectoryEntry[];
  onRefreshQuota?: () => void;
  currentUid?: string;
  cloudError?: string;
}

const ROLE_BADGE_META: Record<
  'admin' | 'master' | 'agent' | 'client',
  { label: string; badgeClass: string }
> = {
  admin: {
    label: 'Admin',
    badgeClass: 'bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300',
  },
  master: {
    label: 'Master',
    badgeClass: 'bg-teal-100 dark:bg-teal-950/80 text-teal-700 dark:text-teal-300',
  },
  agent: {
    label: 'Share Admin',
    badgeClass: 'bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300',
  },
  client: {
    label: 'Seller',
    badgeClass: 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
  },
};

function formatTimeAgoShort(ts: number | undefined, nowMs: number): string {
  if (!ts || ts <= 0) return 'Abhi koi activity nahi';
  const sec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (sec <= 3) return 'Abhi (Live)';
  if (sec < 60) return `${sec}s pehle`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m pehle`;
  const hr = Math.floor(min / 60);
  return `${hr}h pehle`;
}

export function SettingsDrawer({
  isOpen,
  onClose,
  state,
  onChangeBillingDate,
  onUpdateConfig,
  activePhonesCount = 0,
  quotaReports = [],
  quotaDirectory = [],
  onRefreshQuota,
  currentUid = '',
  cloudError = '',
}: SettingsDrawerProps) {
  const activeTheme = resolveThemeOption(state.config.theme).id;
  const soundOn = state.config.soundEnabled !== false;
  const [usage, setUsage] = useState<FirestoreDailyUsage>(() => getFirestoreDailyUsage());
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [liveProbe, setLiveProbe] = useState<LiveFirestoreQuotaProbe | null>(null);
  const [checkingLive, setCheckingLive] = useState(false);
  const lastAutoProbeAtRef = useRef<number>(0);

  const runLiveQuotaCheck = useCallback(async () => {
    setCheckingLive(true);
    try {
      const result = await checkLiveFirestoreQuotaStatus();
      lastAutoProbeAtRef.current = Date.now();
      setLiveProbe(result);
      setUsage(getFirestoreDailyUsage());
      setNowTick(Date.now());
    } finally {
      setCheckingLive(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const unsub = subscribeFirestoreDailyUsage((next) => {
      setUsage(next);
      setNowTick(Date.now());
    });
    setNowTick(Date.now());
    if (Date.now() - lastAutoProbeAtRef.current >= 5 * 60_000) {
      void runLiveQuotaCheck();
    }
    const timer = window.setInterval(() => setNowTick(Date.now()), 2_000);
    return () => {
      unsub();
      window.clearInterval(timer);
    };
  }, [isOpen, runLiveQuotaCheck]);

  const handleSelectTheme = (themeId: AppThemeId) => {
    applyDocumentTheme(themeId);
    onUpdateConfig({ theme: themeId, themeVersion: 4 });
    AppSounds.tap();
  };

  const handleToggleSound = () => {
    const next = !soundOn;
    setSoundEnabled(next);
    onUpdateConfig({ soundEnabled: next });
    if (next) {
      AppSounds.success();
    }
  };

  if (!isOpen) return null;

  const resetInfo = getFirestoreQuotaResetInfo(nowTick);
  const cachedQuotaExhausted =
    usage.quotaExhausted ||
    isFirestoreQuotaCooldownActive() ||
    Boolean(cloudError && isFirestoreQuotaExceededError(cloudError));
  const cachedQuotaReason =
    usage.quotaExhaustedReason && usage.quotaExhaustedReason !== 'unknown'
      ? usage.quotaExhaustedReason
      : cloudError
        ? detectFirestoreQuotaType(cloudError)
        : 'unknown';

  const effectiveStatus: 'checking' | 'live' | 'read-full' | 'write-full' | 'quota-full' | 'offline' | 'error' =
    checkingLive && !liveProbe
      ? 'checking'
      : liveProbe
        ? liveProbe.status === 'live' && cachedQuotaExhausted && cachedQuotaReason === 'write'
          ? 'write-full'
          : liveProbe.status
        : cachedQuotaExhausted
          ? cachedQuotaReason === 'read'
            ? 'read-full'
            : cachedQuotaReason === 'write'
              ? 'write-full'
              : 'quota-full'
          : 'checking';

  const combined = aggregateAgencyQuotaUsage(usage, currentUid, quotaReports);

  const readStatusIsBad = effectiveStatus === 'read-full' || effectiveStatus === 'quota-full';
  const writeHardFull = effectiveStatus === 'write-full' || effectiveStatus === 'quota-full';

  const displayReadUnits = readStatusIsBad
    ? FIRESTORE_FREE_DAILY_READ_LIMIT
    : Math.min(FIRESTORE_FREE_DAILY_READ_LIMIT, Math.max(0, combined.totalReadUnits));
  const readRemaining = Math.max(0, FIRESTORE_FREE_DAILY_READ_LIMIT - displayReadUnits);
  const readPct = Math.min(
    100,
    Math.round((displayReadUnits / FIRESTORE_FREE_DAILY_READ_LIMIT) * 100)
  );

  const displayWriteUnits = writeHardFull
    ? FIRESTORE_FREE_DAILY_WRITE_LIMIT
    : Math.min(FIRESTORE_FREE_DAILY_WRITE_LIMIT, Math.max(0, combined.totalWriteUnits));
  const writeRemaining = Math.max(0, FIRESTORE_FREE_DAILY_WRITE_LIMIT - displayWriteUnits);
  const writePct = Math.min(
    100,
    Math.round((displayWriteUnits / FIRESTORE_FREE_DAILY_WRITE_LIMIT) * 100)
  );

  const highUsageWarn = effectiveStatus === 'live' && (readPct >= 75 || writePct >= 75);
  const criticalUsageWarn = effectiveStatus === 'live' && (readPct >= 90 || writePct >= 90);

  let statusTone: 'safe' | 'warn' | 'full' | 'checking' = 'checking';
  let statusBadge = 'Checking...';
  let statusSub = `Reset: ${resetInfo.nextResetIstLabel} (${resetInfo.hoursUntilReset}h ${resetInfo.minutesUntilReset}m baaki)`;

  if (effectiveStatus === 'live') {
    if (criticalUsageWarn) {
      statusTone = 'warn';
      statusBadge = 'Limit High';
    } else if (highUsageWarn) {
      statusTone = 'warn';
      statusBadge = '75%+ Used';
    } else {
      statusTone = 'safe';
      statusBadge = 'Live';
    }
  } else if (effectiveStatus === 'read-full') {
    statusTone = 'full';
    statusBadge = 'Read Full';
  } else if (effectiveStatus === 'write-full') {
    statusTone = 'full';
    statusBadge = 'Write Full';
  } else if (effectiveStatus === 'quota-full') {
    statusTone = 'full';
    statusBadge = 'Limit Full';
  } else if (effectiveStatus === 'offline') {
    statusTone = 'warn';
    statusBadge = 'Offline';
  } else if (effectiveStatus === 'error') {
    statusTone = 'warn';
    statusBadge = 'Check Again';
  }

  const writeStatusIsBad =
    effectiveStatus === 'write-full' ||
    effectiveStatus === 'quota-full' ||
    effectiveStatus === 'read-full';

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
              {/* Compact Admin Live Limit Status — Remaining + Who Uses How Much */}
              <section className="space-y-2.5 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-[var(--kk-tint)] border border-[var(--kk-tint-border)] text-[var(--kk-brand)] dark:text-teal-300 flex items-center justify-center">
                      <Database className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <span>Daily Limit Status</span>
                        <span className="inline-flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-wide text-emerald-600 dark:text-emerald-300">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                          Live
                        </span>
                      </h3>
                      <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <Clock className="w-2.5 h-2.5 shrink-0" />
                        <span>{statusSub}</span>
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-extrabold rounded-md border shrink-0 inline-flex items-center gap-1 ${
                      statusTone === 'full'
                        ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-200 border-rose-200 dark:border-rose-500/40'
                        : statusTone === 'warn'
                          ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-500/40'
                          : statusTone === 'safe'
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-200 border-emerald-200 dark:border-emerald-500/40'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {statusTone === 'safe' ? (
                      <CheckCircle2 className="w-3 h-3" />
                    ) : statusTone === 'full' || highUsageWarn ? (
                      <AlertTriangle className="w-3 h-3" />
                    ) : effectiveStatus === 'offline' ? (
                      <WifiOff className="w-3 h-3" />
                    ) : null}
                    {statusBadge}
                  </span>
                </div>

                <div
                  className={`rounded-xl border p-3 space-y-2.5 ${
                    statusTone === 'full'
                      ? 'bg-rose-50/70 dark:bg-rose-950/35 border-rose-200 dark:border-rose-500/40'
                      : statusTone === 'warn'
                        ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-500/40'
                        : statusTone === 'safe'
                          ? 'bg-emerald-50/55 dark:bg-emerald-950/25 border-emerald-200/90 dark:border-emerald-500/35'
                          : 'bg-slate-50/80 dark:bg-slate-900/65 border-slate-200/90 dark:border-slate-700/70'
                  }`}
                >
                  {/* Remaining Read & Write Limits */}
                  <div className="rounded-lg bg-white/95 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-700/60 px-3 py-2.5 space-y-2.5">
                    {/* Read Limit */}
                    <div className="space-y-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                          Read Bacha Hai
                        </span>
                        <span
                          className={`text-sm font-extrabold font-mono-tabular ${
                            readStatusIsBad || readPct >= 90
                              ? 'text-rose-600 dark:text-rose-300'
                              : readPct >= 75
                                ? 'text-amber-600 dark:text-amber-300'
                                : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {readRemaining.toLocaleString()}
                          <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500">
                            {' '}
                            / 50,000
                          </span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-200/90 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            readStatusIsBad || readPct >= 90
                              ? 'bg-rose-500'
                              : readPct >= 75
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${Math.max(displayReadUnits > 0 ? 2 : 0, readPct)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-semibold text-slate-500 dark:text-slate-400 font-mono-tabular">
                        <span>Kharch: {displayReadUnits.toLocaleString()}</span>
                        <span>{readPct}% used</span>
                      </div>
                    </div>

                    <div className="border-t border-slate-200/70 dark:border-slate-800" />

                    {/* Write Limit */}
                    <div className="space-y-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                          Write Bacha Hai
                        </span>
                        <span
                          className={`text-sm font-extrabold font-mono-tabular ${
                            writeStatusIsBad || writePct >= 90
                              ? 'text-rose-600 dark:text-rose-300'
                              : writePct >= 75
                                ? 'text-amber-600 dark:text-amber-300'
                                : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {writeRemaining.toLocaleString()}
                          <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500">
                            {' '}
                            / 40,000
                          </span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-200/90 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            writeHardFull || writePct >= 90
                              ? 'bg-rose-500'
                              : writePct >= 75
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${Math.max(displayWriteUnits > 0 ? 2 : 0, writePct)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-semibold text-slate-500 dark:text-slate-400 font-mono-tabular">
                        <span>Kharch: {displayWriteUnits.toLocaleString()}</span>
                        <span>{writePct}% used</span>
                      </div>
                    </div>
                  </div>

                  {/* Who Is Using How Much (All IDs: Live + Waiting, strictly one row per name) */}
                  {(() => {
                    const normKey = (role: string, label: string) =>
                      `${role}:${(label || '').trim().replace(/\s+/g, ' ').toUpperCase()}`;
                    const reportedUids = new Set(combined.devices.map((d) => d.uid));
                    const reportedPartyIds = new Set(
                      combined.devices.map((d) => d.partyId).filter(Boolean)
                    );
                    const reportedNameKeys = new Set(
                      combined.devices.map((d) => normKey(d.role, d.label))
                    );
                    const seenWaitingKeys = new Set<string>();
                    const waitingRows = quotaDirectory.filter((entry) => {
                      const key = normKey(entry.role, entry.label);
                      if (
                        (entry.uid && reportedUids.has(entry.uid)) ||
                        reportedPartyIds.has(entry.partyId) ||
                        reportedNameKeys.has(key) ||
                        seenWaitingKeys.has(key)
                      ) {
                        return false;
                      }
                      seenWaitingKeys.add(key);
                      return true;
                    });
                    const totalExpected = Math.max(
                      combined.devices.length + waitingRows.length,
                      combined.reportingDeviceCount
                    );
                    return (
                      <div className="rounded-lg bg-white/95 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-700/60 px-3 py-2 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-slate-800 dark:text-slate-100">
                            Kon Kitna Use Kar Raha Hai
                          </span>
                          <span className="text-[10px] font-bold font-mono-tabular text-slate-500 dark:text-slate-400">
                            {combined.reportingDeviceCount} / {totalExpected} live
                          </span>
                        </div>
                        <div className="divide-y divide-slate-200/70 dark:divide-slate-800 max-h-56 overflow-y-auto">
                          {combined.devices.map((dev) => {
                            const roleMeta = ROLE_BADGE_META[dev.role];
                            const devReadPct = Math.min(
                              100,
                              Math.round((dev.readUnits / FIRESTORE_FREE_DAILY_READ_LIMIT) * 100)
                            );
                            return (
                              <div key={dev.uid} className="py-1.5 first:pt-0.5 last:pb-0.5 space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-[11px] font-bold text-slate-900 dark:text-white truncate">
                                      {dev.label}
                                    </span>
                                    <span
                                      className={`px-1 py-0.5 rounded text-[8px] font-extrabold uppercase shrink-0 ${roleMeta.badgeClass}`}
                                    >
                                      {roleMeta.label}
                                    </span>
                                  </div>
                                  <div className="text-[10px] font-bold font-mono-tabular text-slate-700 dark:text-slate-200 shrink-0">
                                    R {dev.readUnits.toLocaleString()} · W {dev.writeUnits.toLocaleString()}
                                  </div>
                                </div>
                                <div className="flex items-center gap-2">
                                  <div className="h-1 flex-1 rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                                    <div
                                      className={`h-full rounded-full ${
                                        devReadPct >= 40
                                          ? 'bg-rose-500'
                                          : devReadPct >= 20
                                            ? 'bg-amber-500'
                                            : 'bg-emerald-500'
                                      }`}
                                      style={{ width: `${Math.max(dev.readUnits > 0 ? 3 : 0, devReadPct)}%` }}
                                    />
                                  </div>
                                  <span className="text-[9px] font-semibold text-slate-400 dark:text-slate-500 font-mono-tabular shrink-0">
                                    {formatTimeAgoShort(dev.updatedAtMs, nowTick)}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                          {waitingRows.map((entry) => {
                            const roleMeta = ROLE_BADGE_META[entry.role];
                            return (
                              <div
                                key={entry.partyId}
                                className="py-1.5 last:pb-0.5 flex items-center justify-between gap-2 opacity-70"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 truncate">
                                    {entry.label}
                                  </span>
                                  <span
                                    className={`px-1 py-0.5 rounded text-[8px] font-extrabold uppercase shrink-0 ${roleMeta.badgeClass}`}
                                  >
                                    {roleMeta.label}
                                  </span>
                                </div>
                                <span className="text-[9px] font-semibold text-slate-400 dark:text-slate-500 shrink-0">
                                  {readStatusIsBad ? 'Reset ke baad live hoga' : 'Refresh baaki'}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Compact Action Row */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={checkingLive}
                      onClick={() => {
                        AppSounds.tap();
                        onRefreshQuota?.();
                        void runLiveQuotaCheck();
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-bold rounded-lg bg-slate-900 dark:bg-teal-600 text-white hover:bg-slate-800 dark:hover:bg-teal-500 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingLive ? 'animate-spin' : ''}`} />
                      <span>{checkingLive ? 'Checking...' : 'Refresh'}</span>
                    </button>
                    <a
                      href={FIREBASE_FIRESTORE_UPGRADE_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1 px-3 py-1.5 text-[11px] font-bold rounded-lg bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Upgrade</span>
                    </a>
                  </div>
                </div>
              </section>

              <hr className="border-slate-200 dark:border-slate-700/70" />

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

              {/* App Theme Selector */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-[var(--kk-tint)] border border-[var(--kk-tint-border)] text-[var(--kk-brand)] dark:text-teal-300 flex items-center justify-center">
                      <Palette className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-xs font-bold text-slate-900 dark:text-white">App Theme</h3>
                      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Default theme for Admin &amp; Sellers (Sellers can switch themes too)
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  {APP_THEMES.map((theme) => {
                    const isSelected = activeTheme === theme.id;
                    const isFeatured = theme.id === 'aurora-live';
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => handleSelectTheme(theme.id)}
                        className={`group relative text-left rounded-xl p-2.5 border transition-all cursor-pointer ${
                          isFeatured ? 'col-span-2' : ''
                        } ${
                          isSelected
                            ? 'border-[var(--kk-brand)] dark:border-teal-400 bg-[var(--kk-tint)] shadow-xs ring-1 ring-[var(--kk-brand)]/25 dark:ring-teal-400/35'
                            : 'border-slate-200 dark:border-slate-700/75 bg-white dark:bg-slate-900/75 hover:border-slate-300 dark:hover:border-slate-600 hover:bg-slate-50/70 dark:hover:bg-slate-800/80'
                        }`}
                      >
                        <div
                          className="relative overflow-hidden h-9 rounded-lg mb-2 flex items-center justify-between px-2.5 shadow-inner border border-white/15"
                          style={{
                            backgroundImage:
                              theme.id === 'aurora-live'
                                ? 'radial-gradient(circle at 22% 72%, rgba(168,85,247,0.58) 0%, transparent 48%), radial-gradient(circle at 82% 24%, rgba(52,245,197,0.68) 0%, transparent 46%), linear-gradient(135deg, #061329 0%, #1D3B8A 48%, #0F766E 100%)'
                                : `linear-gradient(135deg, ${theme.brand} 0%, ${theme.brandMid} 55%, ${theme.brandEnd} 100%)`,
                          }}
                        >
                          <span className="flex items-center gap-1.5">
                            <span
                              className={`w-2.5 h-2.5 rounded-full ring-2 ring-white/30 ${
                                theme.id === 'aurora-live' ? 'animate-pulse' : ''
                              }`}
                              style={{ backgroundColor: theme.accentDot }}
                            />
                            {theme.id === 'aurora-live' && (
                              <span className="text-[9px] font-black tracking-wider uppercase text-teal-100">
                                LIVE
                              </span>
                            )}
                          </span>
                          {isSelected && (
                            <span className="w-5 h-5 rounded-full bg-white text-slate-900 flex items-center justify-center shadow-xs">
                              <Check className="w-3 h-3 stroke-[3]" />
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-bold text-slate-900 dark:text-white leading-tight">
                          {theme.name}
                        </div>
                        <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                          {theme.tagline}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              <hr className="border-slate-200 dark:border-slate-700/70" />

              {/* App Sound Control (Classic Click permanently active) */}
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
            </div>
      </div>
    </div>
  );
}
