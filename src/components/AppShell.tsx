import {
  Archive,
  Award,
  Calendar,
  ChevronDown,
  Clock,
  FileSpreadsheet,
  Megaphone,
  SlidersHorizontal,
  Smartphone,
  Trophy,
} from 'lucide-react';
import { memo, ReactNode, useEffect, useRef } from 'react';
import { formatDateDDMMYYYY } from '../engine/calculations';
import { SheetTab } from '../types/ledger';
import { AppSounds } from '../utils/sound';
import { AuroraLiveBackdrop } from './AuroraLiveBackdrop';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function formatProHeaderDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((isoDate || '').trim());
  if (!m) return formatDateDDMMYYYY(isoDate);
  const monthIdx = Number(m[2]) - 1;
  const monthName = SHORT_MONTHS[monthIdx];
  if (!monthName) return formatDateDDMMYYYY(isoDate);
  return `${m[3]} ${monthName} ${m[1]}`;
}

function formatProHeaderWeekday(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((isoDate || '').trim());
  if (!m) return 'Billing Date';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const day = FULL_WEEKDAYS[dt.getDay()];
  return day || 'Billing Date';
}

interface AppShellProps {
  activeTab: SheetTab;
  onSelectTab: (tab: SheetTab) => void;
  billingDate: string;
  onChangeBillingDate: (newDate: string) => void;
  onOpenSettings: () => void;
  onOpenSellerIds: () => void;
  onOpenAnnouncement?: () => void;
  announcementActive?: boolean;
  cloudConnected: boolean;
  quotaAlertPct?: number;
  soundEnabled: boolean;
  onToggleSound: () => void;
  counts: {
    sellers: number;
    overLimit1PM: number;
    overLimit6PM: number;
    overLimit8PM: number;
    prizes: number;
    limitPrizes: number;
    archives: number;
  };
  children: ReactNode;
}

interface NavItemDef {
  id: SheetTab;
  label: string;
  shortLabel: string;
  icon: typeof FileSpreadsheet;
}

const NAV_ITEMS: NavItemDef[] = [
  { id: 'Seller Bill', label: 'Seller Bill', shortLabel: 'Bill', icon: FileSpreadsheet },
  { id: '1PM', label: '1PM Morning', shortLabel: '1PM', icon: Clock },
  { id: '6PM', label: '6PM Day', shortLabel: '6PM', icon: Clock },
  { id: '8PM', label: '8PM Evening', shortLabel: '8PM', icon: Clock },
  { id: 'Winning Number', label: 'Winning Number', shortLabel: 'Win', icon: Trophy },
  { id: 'Prize List', label: 'Prize & Limit', shortLabel: 'Prize', icon: Award },
  { id: 'Archive', label: 'Archive', shortLabel: 'Archive', icon: Archive },
];

export const AppShell = memo(function AppShell({
  activeTab,
  onSelectTab,
  billingDate,
  onChangeBillingDate,
  onOpenSettings,
  onOpenSellerIds,
  onOpenAnnouncement,
  announcementActive = false,
  cloudConnected,
  quotaAlertPct = 0,
  counts,
  children,
}: AppShellProps) {
  const getCountLabel = (tab: SheetTab): string | null => {
    if (tab === 'Seller Bill') return String(counts.sellers);
    if (tab === '1PM' && counts.overLimit1PM > 0) return `L:${counts.overLimit1PM}`;
    if (tab === '6PM' && counts.overLimit6PM > 0) return `L:${counts.overLimit6PM}`;
    if (tab === '8PM' && counts.overLimit8PM > 0) return `L:${counts.overLimit8PM}`;
    if (tab === 'Prize List' && counts.prizes + counts.limitPrizes > 0) {
      return counts.limitPrizes > 0
        ? `${counts.prizes}·L${counts.limitPrizes}`
        : String(counts.prizes);
    }
    if (tab === 'Archive' && counts.archives > 0) return String(counts.archives);
    return null;
  };

  const scrollRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  const handleNavClick = (tab: SheetTab) => {
    if (tab === activeTab) return;
    AppSounds.tap();
    onSelectTab(tab);
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[var(--kk-canvas)] kk-app-canvas text-slate-950 dark:text-slate-100 flex">
      <AuroraLiveBackdrop />
      {/* Desktop Left Sidebar */}
      <aside className="relative z-10 hidden lg:flex lg:flex-col w-60 shrink-0 kk-brand-gradient kk-header-bar text-white border-r border-black/15 dark:border-slate-700/40 h-full">
        <div className="px-4 h-16 flex items-center justify-between gap-2 border-b border-white/12">
          <button
            type="button"
            onClick={() => handleNavClick('Seller Bill')}
            className="flex items-center gap-2.5 text-left cursor-pointer group min-w-0"
          >
            <span className="kk-logo-emblem relative w-9 h-9 rounded-xl overflow-hidden shadow-md ring-1 ring-amber-300/45 shrink-0">
              <img
                src="/kk-logo.png"
                alt="KK Agency"
                referrerPolicy="no-referrer"
                decoding="async"
                className="kk-logo-img w-full h-full object-cover"
              />
              <span aria-hidden="true" className="kk-logo-shimmer" />
            </span>
            <div className="kk-logo-wordmark text-lg font-black tracking-tight truncate group-hover:opacity-90">
              KK Agency
            </div>
          </button>
        </div>

        <nav aria-label="Main navigation" className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const badge = getCountLabel(item.id);
            const isLimitAlert =
              (item.id === '1PM' && counts.overLimit1PM > 0) ||
              (item.id === '6PM' && counts.overLimit6PM > 0) ||
              (item.id === '8PM' && counts.overLimit8PM > 0);

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`relative w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-semibold rounded-xl transition-colors duration-100 cursor-pointer ${
                  isActive
                    ? 'bg-white text-[var(--kk-brand)] shadow-sm'
                    : 'text-white/85 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive ? 'text-[var(--kk-brand)]' : 'text-white/75'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {badge && (
                  <span
                    className={`text-xs font-mono-tabular shrink-0 ${
                      isLimitAlert
                        ? isActive
                          ? 'text-red-700 font-bold'
                          : 'text-amber-300 font-bold'
                        : isActive
                          ? 'text-slate-600'
                          : 'text-white/75'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-white/10 space-y-2">
          <button
            type="button"
            onClick={() => {
              AppSounds.tap();
              onOpenSellerIds();
            }}
            className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-semibold text-white bg-white/12 hover:bg-white/20 rounded-xl transition-colors duration-100 cursor-pointer"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Seller IDs</span>
            </span>
            {cloudConnected && (
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
            )}
          </button>

          {onOpenAnnouncement && (
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                onOpenAnnouncement();
              }}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-semibold text-white bg-amber-400/18 hover:bg-amber-400/28 border border-amber-300/30 rounded-xl transition-colors duration-100 cursor-pointer"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Megaphone className="w-4 h-4 shrink-0 text-amber-300" aria-hidden="true" />
                <span className="truncate">Ad / Offer</span>
              </span>
              {announcementActive && (
                <span className="w-2 h-2 rounded-full bg-amber-300 shrink-0 animate-pulse" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              AppSounds.tap();
              onOpenSettings();
            }}
            className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-semibold text-white bg-white/12 hover:bg-white/20 rounded-xl transition-colors duration-100 cursor-pointer"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Agency Settings</span>
            </span>
            {quotaAlertPct >= 75 && (
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold font-mono-tabular shrink-0 ${
                  quotaAlertPct >= 90
                    ? 'bg-rose-500 text-white animate-pulse'
                    : 'bg-amber-400 text-slate-950'
                }`}
              >
                {quotaAlertPct >= 100 ? 'FULL' : `${quotaAlertPct}%`}
              </span>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="relative z-10 flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {/* Executive Full-App Top Bar */}
        <header className="shrink-0 z-30 kk-brand-gradient kk-header-bar text-white border-b border-black/15 dark:border-slate-700/40 pt-[env(safe-area-inset-top)]">
          <div className="min-h-[58px] sm:min-h-[64px] py-1.5 sm:py-2 px-2 min-[390px]:px-2.5 sm:px-6 flex items-center justify-between gap-1.5 min-[410px]:gap-2 sm:gap-2.5">
            {/* Left Brand Cluster: Animated KK Agency Crest + Expanding Billing Date (zero dead gap on mobile) */}
            <div className="flex-1 lg:flex-initial flex items-center gap-1.5 min-[410px]:gap-2 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => handleNavClick('Seller Bill')}
                className="lg:hidden kk-logo-pill inline-flex items-center gap-1.5 h-9 min-[390px]:h-9.5 sm:h-10 pl-1 pr-2 min-[410px]:pr-2.5 rounded-xl bg-slate-950/42 hover:bg-slate-950/60 border border-amber-300/40 shrink-0 cursor-pointer transition-colors"
                aria-label="KK Agency Home"
              >
                <span className="kk-logo-emblem relative w-7 h-7 min-[390px]:w-7.5 min-[390px]:h-7.5 sm:w-8 sm:h-8 rounded-lg overflow-hidden shrink-0 ring-1 ring-amber-300/45">
                  <img
                    src="/kk-logo.png"
                    alt="KK Agency"
                    referrerPolicy="no-referrer"
                    decoding="async"
                    className="kk-logo-img w-full h-full object-cover"
                  />
                  <span aria-hidden="true" className="kk-logo-shimmer" />
                </span>
                <span className="flex flex-col items-start justify-center leading-none">
                  <span className="kk-logo-wordmark text-[12px] min-[390px]:text-[13px] sm:text-[14px] font-black tracking-tight leading-none">
                    KK
                  </span>
                  <span className="mt-[1.5px] text-[7px] min-[390px]:text-[7.5px] sm:text-[8.5px] font-extrabold uppercase tracking-[0.11em] text-amber-200/90 leading-none">
                    AGENCY
                  </span>
                </span>
              </button>

              <div className="flex-1 lg:flex-initial flex items-center gap-2 sm:gap-3 min-w-0">
                <h1 className="hidden lg:block text-xl font-extrabold tracking-[-0.015em] text-white truncate min-w-0">
                  {activeTab === 'Prize List' || activeTab === 'Limit Prize'
                    ? 'Prize List & Limit Prize'
                    : activeTab}
                </h1>

                <span
                  aria-hidden="true"
                  className="hidden lg:inline-block h-4 w-px bg-white/25 shrink-0"
                />

                <label
                  title="Change billing date"
                  className="group relative flex-1 lg:flex-initial inline-flex items-center justify-center sm:justify-between lg:justify-start gap-1.5 sm:gap-2 h-9 min-[390px]:h-9.5 sm:h-10 px-2 sm:px-3 rounded-xl bg-slate-950/38 hover:bg-slate-950/55 border border-cyan-300/32 hover:border-cyan-300/65 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_2px_10px_-3px_rgba(0,0,0,0.4)] transition-colors cursor-pointer whitespace-nowrap min-w-0"
                >
                  <span className="inline-flex items-center gap-1.5 sm:gap-2 min-w-0">
                    <Calendar
                      className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 text-cyan-300"
                      aria-hidden="true"
                    />
                    <span className="flex flex-col justify-center leading-none min-w-0">
                      <span className="text-[8.5px] min-[390px]:text-[9.5px] sm:text-[10.5px] font-bold uppercase tracking-[0.06em] text-cyan-200/85 leading-none truncate">
                        {formatProHeaderWeekday(billingDate)}
                      </span>
                      <span className="mt-[1.5px] text-[11.5px] min-[390px]:text-[12.5px] sm:text-[15.5px] font-extrabold font-sans tabular-nums tracking-[0.005em] text-white leading-none">
                        {formatProHeaderDate(billingDate)}
                      </span>
                    </span>
                  </span>
                  <ChevronDown
                    className="hidden sm:block w-3.5 h-3.5 shrink-0 text-cyan-200/75 group-hover:text-white transition-colors"
                    aria-hidden="true"
                  />
                  <input
                    type="date"
                    aria-label="Customize billing date"
                    value={billingDate}
                    onChange={(e) => {
                      if (e.target.value) {
                        AppSounds.tap();
                        onChangeBillingDate(e.target.value);
                      }
                    }}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer text-base"
                  />
                </label>
              </div>
            </div>

            {/* Right Action Cluster: Ad · IDs · Settings (uniformly matched height & spacing) */}
            <div className="flex items-center justify-end gap-1.5 min-[390px]:gap-2 sm:gap-2 shrink-0">
              {onOpenAnnouncement && (
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    onOpenAnnouncement();
                  }}
                  aria-label="Advertisement & Urgent Message"
                  title="Advertisement, Offer & Urgent Message"
                  className="relative inline-flex items-center justify-center gap-1 w-9 min-[390px]:w-9.5 sm:w-auto h-9 min-[390px]:h-9.5 sm:h-10 sm:px-3 text-xs font-extrabold text-amber-200 bg-amber-400/16 hover:bg-amber-400/26 border border-amber-300/35 rounded-xl transition-colors duration-100 whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
                >
                  <Megaphone className="w-[16px] h-[16px] min-[390px]:w-[17px] min-[390px]:h-[17px] shrink-0 text-amber-300" aria-hidden="true" />
                  <span className="hidden sm:inline">Ad</span>
                  {announcementActive && (
                    <span
                      aria-hidden="true"
                      className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-300 animate-pulse"
                    />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  onOpenSellerIds();
                }}
                aria-label="Seller Mobile IDs"
                title="Seller Mobile IDs & Live Sync"
                className="relative inline-flex items-center justify-center gap-1 h-9 min-[390px]:h-9.5 sm:h-10 px-2 sm:px-3 text-xs font-extrabold text-white bg-white/14 hover:bg-white/24 border border-white/25 rounded-xl transition-colors duration-100 whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
              >
                <Smartphone className="w-3.5 h-3.5 min-[390px]:w-4 min-[390px]:h-4 shrink-0 text-white/95" aria-hidden="true" />
                <span>IDs</span>
                {cloudConnected && (
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full bg-emerald-300 shrink-0"
                  />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  onOpenSettings();
                }}
                aria-label="Agency Settings"
                title={
                  quotaAlertPct >= 75
                    ? `Firebase Daily Limit ${quotaAlertPct >= 100 ? 'Full' : `${quotaAlertPct}% used`}`
                    : 'Agency Settings'
                }
                className="relative inline-flex items-center justify-center gap-1.5 w-9 min-[390px]:w-9.5 sm:w-auto h-9 min-[390px]:h-9.5 sm:h-10 sm:px-3.5 text-xs sm:text-sm font-bold text-white bg-white/18 hover:bg-white/28 border border-white/30 rounded-xl transition-colors duration-100 whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
              >
                <SlidersHorizontal className="w-[16px] h-[16px] min-[390px]:w-[17px] min-[390px]:h-[17px] shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Settings</span>
                {quotaAlertPct >= 75 && (
                  <span
                    className={`absolute -top-1 -right-1 px-1 min-w-[18px] h-[15px] rounded-md text-[8px] leading-[15px] font-extrabold font-mono-tabular text-center shadow-sm ${
                      quotaAlertPct >= 90
                        ? 'bg-rose-500 text-white animate-pulse'
                        : 'bg-amber-400 text-slate-950'
                    }`}
                  >
                    {quotaAlertPct >= 100 ? '!' : `${quotaAlertPct}%`}
                  </span>
                )}
              </button>
            </div>
          </div>
        </header>

        {/* Internal Scroll Viewport so window never scrolls (eliminates iOS top blur & freezes sheet headers flush at top-0) */}
        <main
          ref={scrollRef}
          data-kk-scroll-root="true"
          className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain bg-transparent"
        >
          <div
            className={`px-2 sm:px-5 sm:pt-4 max-w-[1440px] w-full mx-auto ${
              activeTab === 'Seller Bill'
                ? 'min-h-full flex flex-col pt-1.5 pb-1.5 lg:pb-8'
                : activeTab === '1PM' || activeTab === '6PM' || activeTab === '8PM'
                  ? 'pt-2 pb-20 lg:pb-8'
                  : 'pt-2 pb-28 lg:pb-8'
            }`}
          >
            {children}
          </div>
        </main>

        {/* Executive Mobile Bottom App Navigation Bar */}
        <nav
          aria-label="Mobile app navigation"
          className="lg:hidden shrink-0 z-30 kk-bottom-nav bg-white border-t border-slate-200/90 shadow-[0_-4px_18px_rgba(15,36,96,0.08)] px-1.5 pt-1.5 pb-[max(0.65rem,env(safe-area-inset-bottom))] grid grid-cols-7 gap-1"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const isLimitAlert =
              (item.id === '1PM' && counts.overLimit1PM > 0) ||
              (item.id === '6PM' && counts.overLimit6PM > 0) ||
              (item.id === '8PM' && counts.overLimit8PM > 0);
            const hasPrizeDot = item.id === 'Prize List' && counts.prizes + counts.limitPrizes > 0;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`relative min-w-0 flex flex-col items-center justify-center py-2 px-0.5 rounded-2xl transition-colors duration-100 cursor-pointer ${
                  isActive
                    ? 'kk-brand-gradient kk-nav-active text-white shadow-[0_4px_14px_rgba(15,36,96,0.32)]'
                    : isLimitAlert
                      ? 'text-rose-700 bg-rose-50/70 hover:bg-rose-100/70 dark:text-rose-300 dark:bg-rose-500/14 dark:hover:bg-rose-500/22'
                      : 'text-slate-600 hover:bg-slate-100/90 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white'
                }`}
              >
                {(isLimitAlert || hasPrizeDot) && (
                  <span
                    aria-hidden="true"
                    className={`absolute top-1.5 right-1.5 z-20 w-2 h-2 rounded-full ring-2 ${
                      isActive ? 'ring-[var(--kk-brand)] dark:ring-[#1E3A8A]' : 'ring-white dark:ring-[#0B1324]'
                    } ${isLimitAlert ? 'bg-rose-500' : 'bg-emerald-500'}`}
                  />
                )}

                <Icon
                  className="w-[21px] h-[21px] shrink-0"
                  strokeWidth={isActive ? 2.35 : 1.95}
                  aria-hidden="true"
                />
                <span
                  className={`text-[11px] leading-none mt-1.5 whitespace-nowrap tracking-[-0.015em] ${
                    isActive ? 'font-extrabold text-white' : 'font-bold'
                  }`}
                >
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
});
