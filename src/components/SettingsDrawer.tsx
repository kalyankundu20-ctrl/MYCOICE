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

const READ_SOURCE_LABELS: Record<string, string> = {
  sheets: 'Sheets',
  agentSheets: 'Share Admin',
  agentSync: 'Preview Sync',
  archives: 'Archives',
  vault: 'Cloud Load',
  agency: 'Config/IDs',
  other: 'Other',
};

const WRITE_SOURCE_LABELS: Record<string, string> = {
  sheets: 'Sheets',
  agentSheets: 'Share Admin',
  agentSync: 'Preview Sync',
  archives: 'Archives',
  backup: 'Backup',
  agency: 'Config/IDs',
  config: 'Settings',
  presence: 'Login',
  other: 'Other',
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
    if (Date.now() - lastAutoProbeAtRef.current >= 60_000) {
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

  const totalLiveRows =
    (state.entries['1PM']?.length || 0) +
    (state.entries['6PM']?.length || 0) +
    (state.entries['8PM']?.length || 0);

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
  const combinedLastActivity = Math.max(usage.lastActivityAt || 0, combined.lastActivityAt || 0);

  let statusTone: 'safe' | 'warn' | 'full' | 'checking' = 'checking';
  let statusBadge = 'Checking...';
  let statusTitle = 'Live Firebase server check ho raha hai...';
  let statusSub = `Auto reset: ${resetInfo.nextResetIstLabel} (${resetInfo.hoursUntilReset}h ${resetInfo.minutesUntilReset}m baaki)`;

  if (effectiveStatus === 'live') {
    if (criticalUsageWarn) {
      statusTone = 'warn';
      statusBadge = 'Limit High!';
      statusTitle = 'Sabhi Phones Milkar 90% Limit Cross Ho Gaya!';
      statusSub = `Live update: ${formatTimeAgoShort(combinedLastActivity, nowTick)} · Reset ${resetInfo.nextResetIstLabel}`;
    } else if (highUsageWarn) {
      statusTone = 'warn';
      statusBadge = '75%+ Used';
      statusTitle = 'Sabhi Phones Milkar 75%+ Daily Limit Kharch Ho Gaya';
      statusSub = `Live update: ${formatTimeAgoShort(combinedLastActivity, nowTick)} · Reset ${resetInfo.nextResetIstLabel}`;
    } else {
      statusTone = 'safe';
      statusBadge = 'Live & Active';
      statusTitle = 'Sabhi Phones Live Connected · Server Sahi Chal Raha Hai';
      statusSub = `Live update: ${formatTimeAgoShort(combinedLastActivity, nowTick)} · Reset ${resetInfo.nextResetIstLabel}`;
    }
  } else if (effectiveStatus === 'read-full') {
    statusTone = 'full';
    statusBadge = 'Read Limit Full';
    statusTitle = 'Firebase Daily Read Limit (50,000/day) poora ho gaya';
    statusSub = `Auto reset: ${resetInfo.nextResetIstLabel} (${resetInfo.hoursUntilReset}h ${resetInfo.minutesUntilReset}m baaki)`;
  } else if (effectiveStatus === 'write-full') {
    statusTone = 'full';
    statusBadge = 'Write Limit Full';
    statusTitle = 'Firebase Daily Write Limit (40,000/day) poora ho gaya';
    statusSub = `Auto reset: ${resetInfo.nextResetIstLabel} (${resetInfo.hoursUntilReset}h ${resetInfo.minutesUntilReset}m baaki)`;
  } else if (effectiveStatus === 'quota-full') {
    statusTone = 'full';
    statusBadge = 'Limit Full';
    statusTitle = 'Firebase Daily Free Limit poora ho gaya';
    statusSub = `Auto reset: ${resetInfo.nextResetIstLabel} (${resetInfo.hoursUntilReset}h ${resetInfo.minutesUntilReset}m baaki)`;
  } else if (effectiveStatus === 'offline') {
    statusTone = 'warn';
    statusBadge = 'Offline';
    statusTitle = 'Internet offline ya server response slow hai';
    statusSub = 'Network check karke Refresh button se live status check karein';
  } else if (effectiveStatus === 'error') {
    statusTone = 'warn';
    statusBadge = 'Check Again';
    statusTitle = 'Live server status verify nahi ho saka';
    statusSub = 'Refresh button dabakar dubara live check karein';
  }

  const readStatusLabel =
    effectiveStatus === 'checking'
      ? 'Checking...'
      : effectiveStatus === 'read-full' || effectiveStatus === 'quota-full'
        ? 'Limit Full'
        : effectiveStatus === 'offline' || effectiveStatus === 'error'
          ? 'Not Verified'
          : readPct >= 90
            ? 'Almost Full'
            : readPct >= 75
              ? 'High'
              : 'OK';

  const writeStatusLabel =
    effectiveStatus === 'checking'
      ? 'Checking...'
      : effectiveStatus === 'write-full' || effectiveStatus === 'quota-full'
        ? 'Limit Full'
        : effectiveStatus === 'read-full'
          ? 'Blocked'
          : effectiveStatus === 'offline' || effectiveStatus === 'error'
            ? 'Not Verified'
            : writePct >= 90
              ? 'Almost Full'
              : writePct >= 75
                ? 'High'
                : 'OK';
  const writeStatusIsBad =
    effectiveStatus === 'write-full' ||
    effectiveStatus === 'quota-full' ||
    effectiveStatus === 'read-full';

  const recentReadFlash =
    Boolean(usage.lastReadAt && usage.lastReadDelta && nowTick - usage.lastReadAt < 12_000);
  const recentWriteFlash =
    Boolean(usage.lastWriteAt && usage.lastWriteDelta && nowTick - usage.lastWriteAt < 12_000);

  const topReadSources = Object.entries(usage.readsBySource || {})
    .filter(([, v]) => (v || 0) > 0)
    .sort((a, b) => (b[1] || 0) - (a[1] || 0))
    .slice(0, 3);
  const topWriteSources = Object.entries(usage.bySource || {})
    .filter(([, v]) => (v || 0) > 0)
    .sort((a, b) => (b[1] || 0) - (a[1] || 0))
    .slice(0, 3);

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
              {/* Admin Firebase Live Quota Status (Instant Real-Time Meter + Server Check) */}
              <section className="space-y-3 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-[var(--kk-tint)] border border-[var(--kk-tint-border)] text-[var(--kk-brand)] dark:text-teal-300 flex items-center justify-center">
                      <Database className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <span>Firebase Live Status</span>
                        <span className="inline-flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-wide text-emerald-600 dark:text-emerald-300">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                          Instant
                        </span>
                      </h3>
                      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Admin + Masters + Share Admin + Sellers (Eksath Live)
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-extrabold rounded-md border shrink-0 ${
                      statusTone === 'full'
                        ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-200 border-rose-200 dark:border-rose-500/40'
                        : statusTone === 'warn'
                          ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-500/40'
                          : statusTone === 'safe'
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-200 border-emerald-200 dark:border-emerald-500/40'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {statusBadge}
                  </span>
                </div>

                <div
                  className={`rounded-xl border p-3.5 space-y-3 ${
                    statusTone === 'full'
                      ? 'bg-rose-50/70 dark:bg-rose-950/35 border-rose-200 dark:border-rose-500/40'
                      : statusTone === 'warn'
                        ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-500/40'
                        : statusTone === 'safe'
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-200/90 dark:border-emerald-500/35'
                          : 'bg-slate-50/80 dark:bg-slate-900/65 border-slate-200/90 dark:border-slate-700/70'
                  }`}
                >
                  {/* Real Live Server Verdict */}
                  <div className="space-y-1">
                    <div
                      className={`text-sm font-extrabold leading-snug flex items-start gap-1.5 ${
                        statusTone === 'full'
                          ? 'text-rose-800 dark:text-rose-200'
                          : statusTone === 'warn'
                            ? 'text-amber-900 dark:text-amber-200'
                            : statusTone === 'safe'
                              ? 'text-emerald-800 dark:text-emerald-300'
                              : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {statusTone === 'safe' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : statusTone === 'full' || highUsageWarn ? (
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : effectiveStatus === 'offline' ? (
                        <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : (
                        <RefreshCw
                          className={`w-4 h-4 shrink-0 mt-0.5 ${checkingLive ? 'animate-spin' : ''}`}
                        />
                      )}
                      <span>{statusTitle}</span>
                    </div>
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                      <Clock className="w-3 h-3 shrink-0 opacity-80" />
                      <span>{statusSub}</span>
                    </div>
                  </div>

                  {/* Live Daily Read & Write Limit Usage Meters (50K Reads / 40K Writes) */}
                  <div className="space-y-2">
                    <div className="rounded-lg bg-white/90 dark:bg-slate-950/65 border border-slate-200/80 dark:border-slate-700/60 px-3 py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                          <span>Daily Read Limit (50K/day)</span>
                          {recentReadFlash && (
                            <span className="text-[9px] font-extrabold font-mono-tabular px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300">
                              +{usage.lastReadDelta?.toLocaleString()} abhi
                            </span>
                          )}
                        </span>
                        <span
                          className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded ${
                            readStatusIsBad || readPct >= 90
                              ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                              : readPct >= 75
                                ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300'
                                : effectiveStatus === 'live' || effectiveStatus === 'write-full'
                                  ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {readStatusLabel}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="text-sm font-extrabold font-mono-tabular text-slate-900 dark:text-white">
                          {displayReadUnits.toLocaleString()}
                          <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                            {' '}
                            / {FIRESTORE_FREE_DAILY_READ_LIMIT.toLocaleString()}
                          </span>
                        </div>
                        <span
                          className={`text-[11px] font-extrabold font-mono-tabular ${
                            readStatusIsBad || readPct >= 90
                              ? 'text-rose-600 dark:text-rose-300'
                              : readPct >= 70
                                ? 'text-amber-600 dark:text-amber-300'
                                : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {readPct}% kharch
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-200/90 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            readStatusIsBad || readPct >= 90
                              ? 'bg-rose-500'
                              : readPct >= 70
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${Math.max(displayReadUnits > 0 ? 2 : 0, readPct)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        <span>
                          {combined.totalReadOps.toLocaleString()} reads · {combined.reportingDeviceCount} phone{combined.reportingDeviceCount > 1 ? 's' : ''} live
                        </span>
                        <span className="font-mono-tabular text-slate-700 dark:text-slate-300">
                          Baaki: {readRemaining.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-slate-200/70 dark:border-slate-800/80 text-[9px] font-semibold text-slate-500 dark:text-slate-400">
                        <span>Sabhi Eksath:</span>
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-mono-tabular">
                          Admin {combined.byRole.admin.readUnits.toLocaleString()}
                        </span>
                        {(combined.byRole.master.count > 0 || combined.byRole.master.readUnits > 0) && (
                          <span className="px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950/70 text-teal-700 dark:text-teal-300 font-mono-tabular">
                            Masters {combined.byRole.master.readUnits.toLocaleString()}
                          </span>
                        )}
                        {(combined.byRole.agent.count > 0 || combined.byRole.agent.readUnits > 0) && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 font-mono-tabular">
                            Share Admin {combined.byRole.agent.readUnits.toLocaleString()}
                          </span>
                        )}
                        {(combined.byRole.client.count > 0 || combined.byRole.client.readUnits > 0) && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono-tabular">
                            Sellers {combined.byRole.client.readUnits.toLocaleString()}
                          </span>
                        )}
                      </div>
                      {topReadSources.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 text-[9px] font-semibold text-slate-500 dark:text-slate-400">
                          <span>Admin phone:</span>
                          {topReadSources.map(([src, units]) => (
                            <span
                              key={src}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-300 font-mono-tabular"
                            >
                              {READ_SOURCE_LABELS[src] || src} {Number(units).toLocaleString()}
                            </span>
                          ))}
                        </div>
                      )}
                      {readStatusIsBad && combined.totalReadUnits < FIRESTORE_FREE_DAILY_READ_LIMIT && (
                        <p className="text-[10px] leading-snug font-medium text-rose-700/90 dark:text-rose-200/90 pt-1">
                          Live phones par {combined.totalReadUnits.toLocaleString()} reads record hue — baaki reads purane open tabs ya server rules me kharch hue (50,000 limit sabhi phones par milkar lagti hai).
                        </p>
                      )}
                    </div>

                    <div className="rounded-lg bg-white/90 dark:bg-slate-950/65 border border-slate-200/80 dark:border-slate-700/60 px-3 py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                          <span>Daily Write Limit (40K/day)</span>
                          {recentWriteFlash && (
                            <span className="text-[9px] font-extrabold font-mono-tabular px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300">
                              +{usage.lastWriteDelta?.toLocaleString()} abhi
                            </span>
                          )}
                        </span>
                        <span
                          className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded ${
                            writeStatusIsBad || writePct >= 90
                              ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                              : writePct >= 75
                                ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300'
                                : effectiveStatus === 'live'
                                  ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {writeStatusLabel}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="text-sm font-extrabold font-mono-tabular text-slate-900 dark:text-white">
                          {displayWriteUnits.toLocaleString()}
                          <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                            {' '}
                            / {FIRESTORE_FREE_DAILY_WRITE_LIMIT.toLocaleString()}
                          </span>
                        </div>
                        <span
                          className={`text-[11px] font-extrabold font-mono-tabular ${
                            writeHardFull || writePct >= 90
                              ? 'text-rose-600 dark:text-rose-300'
                              : writePct >= 70
                                ? 'text-amber-600 dark:text-amber-300'
                                : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {writePct}% kharch
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-200/90 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            writeHardFull || writePct >= 90
                              ? 'bg-rose-500'
                              : writePct >= 70
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${Math.max(displayWriteUnits > 0 ? 2 : 0, writePct)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        <span>{combined.totalWriteOps.toLocaleString()} saves aaj</span>
                        <span className="font-mono-tabular text-slate-700 dark:text-slate-300">
                          Baaki: {writeRemaining.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-slate-200/70 dark:border-slate-800/80 text-[9px] font-semibold text-slate-500 dark:text-slate-400">
                        <span>Sabhi Eksath:</span>
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-mono-tabular">
                          Admin {combined.byRole.admin.writeUnits.toLocaleString()}
                        </span>
                        {(combined.byRole.master.count > 0 || combined.byRole.master.writeUnits > 0) && (
                          <span className="px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950/70 text-teal-700 dark:text-teal-300 font-mono-tabular">
                            Masters {combined.byRole.master.writeUnits.toLocaleString()}
                          </span>
                        )}
                        {(combined.byRole.agent.count > 0 || combined.byRole.agent.writeUnits > 0) && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 font-mono-tabular">
                            Share Admin {combined.byRole.agent.writeUnits.toLocaleString()}
                          </span>
                        )}
                        {(combined.byRole.client.count > 0 || combined.byRole.client.writeUnits > 0) && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono-tabular">
                            Sellers {combined.byRole.client.writeUnits.toLocaleString()}
                          </span>
                        )}
                      </div>
                      {topWriteSources.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 text-[9px] font-semibold text-slate-500 dark:text-slate-400">
                          <span>Admin phone:</span>
                          {topWriteSources.map(([src, units]) => (
                            <span
                              key={src}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-300 font-mono-tabular"
                            >
                              {WRITE_SOURCE_LABELS[src] || src} {Number(units).toLocaleString()}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Live Per-Device Breakdown: Admin + Masters + Share Admin + Sellers */}
                    <div className="rounded-lg bg-white/90 dark:bg-slate-950/65 border border-slate-200/80 dark:border-slate-700/60 px-3 py-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-800 dark:text-slate-100">
                          Sabhi Phones Live Usage (Eksath)
                        </span>
                        <span className="text-[10px] font-extrabold font-mono-tabular text-emerald-700 dark:text-emerald-300">
                          {combined.reportingDeviceCount} / {Math.max(combined.reportingDeviceCount, activePhonesCount + 1)} live
                        </span>
                      </div>
                      <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                        {combined.devices.map((dev) => {
                          const roleMeta = ROLE_BADGE_META[dev.role];
                          const devReadPct = Math.min(
                            100,
                            Math.round((dev.readUnits / FIRESTORE_FREE_DAILY_READ_LIMIT) * 100)
                          );
                          return (
                            <div
                              key={dev.uid}
                              className="rounded-md bg-slate-50/90 dark:bg-slate-900/75 border border-slate-200/70 dark:border-slate-800 px-2 py-1.5 space-y-1"
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-[11px] font-bold text-slate-900 dark:text-white truncate">
                                    {dev.label}
                                  </span>
                                  <span
                                    className={`px-1 py-0.5 rounded text-[8px] font-extrabold uppercase tracking-wide shrink-0 ${roleMeta.badgeClass}`}
                                  >
                                    {roleMeta.label}
                                  </span>
                                </div>
                                <span className="text-[9px] font-semibold text-slate-400 dark:text-slate-500 shrink-0">
                                  {formatTimeAgoShort(dev.updatedAtMs, nowTick)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 text-[10px] font-mono-tabular">
                                <span className="font-bold text-slate-700 dark:text-slate-200">
                                  Reads: {dev.readUnits.toLocaleString()}{' '}
                                  <span className="text-slate-400 font-semibold">({devReadPct}%)</span>
                                </span>
                                <span className="font-semibold text-slate-500 dark:text-slate-400">
                                  Writes: {dev.writeUnits.toLocaleString()}
                                </span>
                              </div>
                              <div className="h-1 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all duration-300 ${
                                    devReadPct >= 40
                                      ? 'bg-rose-500'
                                      : devReadPct >= 20
                                        ? 'bg-amber-500'
                                        : 'bg-emerald-500'
                                  }`}
                                  style={{ width: `${Math.max(dev.readUnits > 0 ? 3 : 0, devReadPct)}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {combined.reportingDeviceCount <= 1 && activePhonesCount > 0 && (
                        <p className="text-[10px] leading-snug text-slate-500 dark:text-slate-400">
                          Masters, Share Admin aur Sellers jaise hi apna phone kholenge ya refresh karenge, unka live read/write meter yahan turant jud kar dikhne lagega.
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Quick Real Stats Grid */}
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-lg bg-white/85 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-700/60 px-2 py-1.5 text-center">
                      <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        Reset In
                      </div>
                      <div className="text-xs font-extrabold font-mono-tabular text-slate-900 dark:text-white">
                        {resetInfo.hoursUntilReset}h {resetInfo.minutesUntilReset}m
                      </div>
                    </div>
                    <div className="rounded-lg bg-white/85 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-700/60 px-2 py-1.5 text-center">
                      <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        Live Rows
                      </div>
                      <div className="text-xs font-extrabold font-mono-tabular text-slate-900 dark:text-white">
                        {totalLiveRows.toLocaleString()}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white/85 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-700/60 px-2 py-1.5 text-center">
                      <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        Active IDs
                      </div>
                      <div className="text-xs font-extrabold font-mono-tabular text-slate-900 dark:text-white">
                        {activePhonesCount}
                      </div>
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      disabled={checkingLive}
                      onClick={() => {
                        AppSounds.tap();
                        void runLiveQuotaCheck();
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-bold rounded-lg bg-slate-900 dark:bg-teal-600 text-white hover:bg-slate-800 dark:hover:bg-teal-500 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingLive ? 'animate-spin' : ''}`} />
                      <span>{checkingLive ? 'Checking Server...' : 'Refresh Live Limit'}</span>
                    </button>
                    <a
                      href={FIREBASE_FIRESTORE_UPGRADE_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-bold rounded-lg bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Upgrade</span>
                    </a>
                  </div>

                  <p className="text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
                    Admin, Masters, Share Admin aur Sellers sabhi phones ka read/write live eksath judta hai (1:30 PM IST par daily reset). 75% cross hote hi Settings icon par warning dikh jayegi taaki limit achanak full na ho.
                  </p>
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
