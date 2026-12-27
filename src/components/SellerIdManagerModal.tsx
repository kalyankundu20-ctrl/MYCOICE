import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  KeyRound,
  Link2,
  Lock,
  LogIn,
  LogOut,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Share2,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import {
  FIREBASE_AUTHORIZED_DOMAINS_URL,
  FIREBASE_FIRESTORE_UPGRADE_URL,
  FIREBASE_PRICING_URL,
  getAuthEnvironmentInfo,
  isFirestoreQuotaExceededError,
  isUnauthorizedDomainError,
} from '../firebase';
import {
  buildAgentInviteWhatsAppUrl,
  buildAgentPortalUrl,
  buildSellerInviteWhatsAppUrl,
  buildSellerPortalUrl,
  CloudAgentDoc,
  CloudAgentSheetDoc,
  CloudPartyDoc,
  CloudPartyPrivateDoc,
  CloudPartySheetDoc,
  formatAccountOpenStatus,
  getAgentEffectiveLastOpenMs,
  getPartyEffectiveLastOpenMs,
} from '../services/cloudSync';
import { Seller } from '../types/ledger';
import { AppSounds } from '../utils/sound';

interface SellerIdManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  isAdminSignedIn: boolean;
  adminEmail: string | null;
  cloudBusy: boolean;
  cloudError: string;
  sellers: Seller[];
  allCloudParties: CloudPartyDoc[];
  partiesBySellerId: Record<string, CloudPartyDoc>;
  privatesByPartyId: Record<string, CloudPartyPrivateDoc>;
  subSellersCountByMasterId: Record<string, number>;
  onAdminSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onSyncAllSellersNow: () => Promise<boolean | void>;
  onEnableChainAll: () => Promise<void>;
  onTogglePartyChainRole: (party: CloudPartyDoc, nextRole: 'master' | 'client') => Promise<void>;
  onTogglePartyActive?: (party: CloudPartyDoc, nextActive: boolean) => Promise<void>;
  onResetPartyKey: (party: CloudPartyDoc) => Promise<void>;
  onUpdatePartyCredentials: (
    party: CloudPartyDoc,
    loginId: string,
    loginPassword: string
  ) => Promise<void>;
  onCreateSubSellerForMaster: (
    parentMaster: CloudPartyDoc,
    subInput: { name: string; rate: number; mobile: string; allowChain: boolean }
  ) => Promise<void>;
  onDeleteSubParty: (subParty: CloudPartyDoc) => Promise<void>;
  onAddSeller: (seller: Omit<Seller, 'id'>) => void;
  onPreviewSeller: (party: CloudPartyDoc) => void;
  onOpenSellerLoginMode: () => void;
  cloudAgents?: CloudAgentDoc[];
  cloudSheets?: CloudPartySheetDoc[];
  cloudAgentSheets?: CloudAgentSheetDoc[];
  onCreateAgent?: (name: string) => Promise<void>;
  onToggleAgentActive?: (agent: CloudAgentDoc, nextActive: boolean) => Promise<void>;
  onResetAgentKey?: (agent: CloudAgentDoc) => Promise<void>;
  onDeleteAgent?: (agent: CloudAgentDoc) => Promise<void>;
  onPreviewAgent?: (agent: CloudAgentDoc) => void;
}

export function SellerIdManagerModal({
  isOpen,
  onClose,
  isAdminSignedIn,
  adminEmail,
  cloudBusy,
  cloudError,
  sellers,
  allCloudParties,
  partiesBySellerId,
  privatesByPartyId,
  subSellersCountByMasterId,
  onAdminSignIn,
  onSignOut,
  onSyncAllSellersNow,
  onEnableChainAll,
  onTogglePartyChainRole,
  onTogglePartyActive,
  onResetPartyKey,
  onUpdatePartyCredentials,
  onCreateSubSellerForMaster,
  onDeleteSubParty,
  onAddSeller,
  onPreviewSeller,
  onOpenSellerLoginMode,
  cloudAgents = [],
  cloudSheets = [],
  cloudAgentSheets = [],
  onCreateAgent,
  onToggleAgentActive,
  onResetAgentKey,
  onDeleteAgent,
  onPreviewAgent,
}: SellerIdManagerModalProps) {
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [busyPartyId, setBusyPartyId] = useState<string>('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRate, setNewRate] = useState('11');
  const [newMobile, setNewMobile] = useState('');
  const [expandedMasters, setExpandedMasters] = useState<Record<string, boolean>>({});
  const [assigningParentId, setAssigningParentId] = useState<string | null>(null);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());

  const sheetByPartyId: Record<string, CloudPartySheetDoc> = {};
  for (const sh of cloudSheets) {
    if (sh?.partyId) sheetByPartyId[sh.partyId] = sh;
  }
  const sheetByAgentId: Record<string, CloudAgentSheetDoc> = {};
  for (const sh of cloudAgentSheets) {
    if (sh?.agentId) sheetByAgentId[sh.agentId] = sh;
  }

  useEffect(() => {
    if (!isOpen) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [isOpen]);
  const [subName, setSubName] = useState('');
  const [subRate, setSubRate] = useState('11.5');
  const [subMobile, setSubMobile] = useState('');
  const [subAllowChain, setSubAllowChain] = useState(false);
  const [editingCredPartyId, setEditingCredPartyId] = useState<string | null>(null);
  const [editLoginId, setEditLoginId] = useState('');
  const [editLoginPass, setEditLoginPass] = useState('');
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [copiedAppUrl, setCopiedAppUrl] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [justSynced, setJustSynced] = useState(false);
  const [showAgentForm, setShowAgentForm] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [busyAgentId, setBusyAgentId] = useState('');

  const handleInstantSyncAll = async () => {
    if (syncingNow || cloudBusy) return;
    AppSounds.tap();
    setSyncingNow(true);
    setJustSynced(false);
    await new Promise((r) => window.setTimeout(r, 0));
    try {
      const ok = await onSyncAllSellersNow();
      if (ok !== false) {
        setJustSynced(true);
        window.setTimeout(() => setJustSynced(false), 2600);
      }
    } finally {
      setSyncingNow(false);
    }
  };

  const openEditCreds = (party: CloudPartyDoc, priv?: CloudPartyPrivateDoc) => {
    AppSounds.tap();
    if (editingCredPartyId === party.partyId) {
      setEditingCredPartyId(null);
      return;
    }
    setEditingCredPartyId(party.partyId);
    setEditLoginId(priv?.loginId || party.name.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 12));
    setEditLoginPass(priv?.loginPassword || '');
  };

  const handleSaveCreds = async (e: React.FormEvent, party: CloudPartyDoc) => {
    e.preventDefault();
    if (!editLoginId.trim() || !editLoginPass.trim()) return;
    setBusyPartyId(party.partyId);
    try {
      await onUpdatePartyCredentials(party, editLoginId.trim(), editLoginPass.trim());
      AppSounds.success();
      setEditingCredPartyId(null);
    } finally {
      setBusyPartyId('');
    }
  };

  const authEnv = getAuthEnvironmentInfo();
  const isQuotaErr = isFirestoreQuotaExceededError(cloudError);
  const isDomainErr = !isQuotaErr && isUnauthorizedDomainError(cloudError);
  const showDirectBrowserGuide =
    !isDomainErr &&
    (authEnv.isEmbeddedIframe || authEnv.isInAppBrowser || authEnv.isIOS || Boolean(cloudError));

  const childrenByParentId: Record<string, CloudPartyDoc[]> = {};
  for (const p of allCloudParties) {
    if (p.parentMasterId) {
      if (!childrenByParentId[p.parentMasterId]) {
        childrenByParentId[p.parentMasterId] = [];
      }
      childrenByParentId[p.parentMasterId].push(p);
    }
  }

  const countAllDescendants = (partyId: string, seen = new Set<string>()): number => {
    const kids = childrenByParentId[partyId] || [];
    let total = 0;
    for (const k of kids) {
      if (seen.has(k.partyId)) continue;
      seen.add(k.partyId);
      total += 1 + countAllDescendants(k.partyId, seen);
    }
    return total;
  };

  const openAssignSubForm = (parent: CloudPartyDoc) => {
    AppSounds.tap();
    setExpandedMasters((prev) => ({ ...prev, [parent.partyId]: true }));
    if (assigningParentId === parent.partyId) {
      setAssigningParentId(null);
      return;
    }
    setAssigningParentId(parent.partyId);
    setSubName('');
    setSubRate(String(Math.round(((parent.rate || 11) + 0.5) * 100) / 100));
    setSubMobile('');
    setSubAllowChain(false);
  };

  const handleAssignSubSubmit = async (e: React.FormEvent, parent: CloudPartyDoc) => {
    e.preventDefault();
    const cleaned = subName.trim().toUpperCase();
    if (!cleaned) return;
    const rateNum = Number(subRate);
    setBusyPartyId(parent.partyId);
    try {
      await onCreateSubSellerForMaster(parent, {
        name: cleaned,
        rate: Number.isFinite(rateNum) && rateNum >= 0 ? rateNum : parent.rate,
        mobile: subMobile.trim(),
        allowChain: subAllowChain,
      });
      AppSounds.success();
      setAssigningParentId(null);
      setSubName('');
      setSubMobile('');
      setSubAllowChain(false);
      setExpandedMasters((prev) => ({ ...prev, [parent.partyId]: true }));
    } finally {
      setBusyPartyId('');
    }
  };

  const handleQuickAddSeller = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedName = newName.trim().toUpperCase();
    if (!cleanedName) return;
    const rateNum = Number(newRate);
    AppSounds.add();
    onAddSeller({
      name: cleanedName,
      rate: Number.isFinite(rateNum) && rateNum >= 0 ? rateNum : 11,
      mobile: newMobile.trim(),
      due: 0,
      joma: 0,
    });
    setNewName('');
    setNewMobile('');
    setShowAddForm(false);
  };

  const copyText = async (text: string, token: string) => {
    AppSounds.tap();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedKey(token);
    window.setTimeout(() => {
      setCopiedKey((curr) => (curr === token ? '' : curr));
    }, 1800);
  };

  const partyList = Object.values(partiesBySellerId);
  const connectedCount = partyList.filter((p) => Boolean(p.assignedUid) && p.active).length;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="seller-id-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-0 pt-[env(safe-area-inset-top)] sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="seller-id-modal-title"
        >
          <motion.div
            key="seller-id-modal-card"
            initial={{ opacity: 0, y: 24, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 18, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-white dark:bg-[#0B1528] rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-teal-400/25 shadow-2xl overflow-hidden flex flex-col max-h-[92%]"
          >
            {/* Header */}
            <div className="kk-brand-gradient text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-10 h-10 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
                  <Smartphone className="w-5 h-5 text-white" />
                </span>
                <div className="min-w-0">
                  <h2 id="seller-id-modal-title" className="text-base font-black tracking-tight truncate">
                    Master &amp; Client Login IDs
                  </h2>
                  <p className="text-[11px] text-indigo-100 font-medium truncate">
                    Simple Login ID &amp; Password — bina Email/Google ke seedha phone par app khulega
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  onClose();
                }}
                aria-label="Close Seller IDs modal"
                className="p-2 rounded-xl hover:bg-white/15 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-4 sm:p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] overflow-y-auto space-y-4 flex-1 bg-slate-50/70 dark:bg-[#070E1E]">
              {cloudError && (
                <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/65 border border-rose-200 dark:border-rose-500/40 text-xs font-bold text-rose-900 dark:text-rose-100 space-y-2.5">
                  <div>{cloudError}</div>
                  {isQuotaErr && (
                    <div className="pt-2.5 border-t border-rose-200/90 dark:border-rose-500/30 space-y-2">
                      <div className="text-[11px] font-semibold text-rose-950 dark:text-rose-100 leading-relaxed">
                        Firebase Free Daily Read/Write limit aaj ke liye full ho gaya hai. Kal apne aap reset hoga, ya abhi chalu karne ke liye database upgrade karein:
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={FIREBASE_FIRESTORE_UPGRADE_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => AppSounds.tap()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-700 text-white text-xs font-extrabold hover:bg-rose-800 transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Upgrade Firestore</span>
                        </a>
                        <a
                          href={FIREBASE_PRICING_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => AppSounds.tap()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-500/40 text-rose-950 dark:text-rose-100 text-xs font-extrabold hover:bg-rose-100 dark:hover:bg-rose-900/50 transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Quota Details</span>
                        </a>
                      </div>
                    </div>
                  )}
                  {isDomainErr && authEnv.hostname && (
                    <div className="pt-2.5 border-t border-rose-200/90 dark:border-rose-500/30 space-y-2">
                      <div className="text-[11px] font-semibold text-rose-950 dark:text-rose-100 leading-relaxed">
                        <strong>10-Second Permanent Fix:</strong> Neeche <strong>Copy Domain</strong>{' '}
                        dabayein → <strong>Open Firebase Settings</strong> kholein →{' '}
                        <strong>Authorized domains</strong> → <strong>Add domain</strong> me paste
                        karke save kar dein.
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-500/40 font-mono-tabular text-[11px] text-slate-950 dark:text-white break-all">
                        {authEnv.hostname}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            AppSounds.tap();
                            void navigator.clipboard?.writeText(authEnv.hostname).then(() => {
                              setCopiedDomain(true);
                              window.setTimeout(() => setCopiedDomain(false), 2000);
                            });
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-500/40 text-rose-950 dark:text-rose-100 text-xs font-extrabold hover:bg-rose-100 dark:hover:bg-rose-900/50 cursor-pointer"
                        >
                          {copiedDomain ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>{copiedDomain ? 'Domain Copied!' : 'Copy Domain'}</span>
                        </button>
                        <a
                          href={FIREBASE_AUTHORIZED_DOMAINS_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => AppSounds.tap()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-700 text-white text-xs font-extrabold hover:bg-rose-800 transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Open Firebase Settings</span>
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {!isAdminSignedIn ? (
                <div className="space-y-4">
                  <div className="bg-white dark:bg-[#0F1D36] border border-slate-200/90 dark:border-slate-700/75 rounded-2xl p-5 shadow-xs space-y-4">
                    <div className="flex items-start gap-3">
                      <span className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-teal-500/15 border border-indigo-200 dark:border-teal-400/30 text-[var(--kk-brand)] dark:text-teal-300 flex items-center justify-center shrink-0">
                        <Cloud className="w-5 h-5" />
                      </span>
                      <div className="space-y-1">
                        <h3 className="text-sm font-extrabold text-slate-950 dark:text-white">
                          Step 1: Admin Cloud Sync On Karein
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          Apne Admin Google account se sign in karne ke baad har seller ka unique{' '}
                          <strong className="text-slate-900 dark:text-white">Seller ID</strong> aur{' '}
                          <strong className="text-slate-900 dark:text-white">WhatsApp Login Link</strong> generate ho jayega.
                          Sellers apne phone par 1PM / 6PM / 8PM ticket entry karenge aur aapke Winning Number daalte hi unki Prize List live khul jayegi.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={cloudBusy}
                      onClick={() => {
                        AppSounds.tap();
                        void onAdminSignIn();
                      }}
                      className="w-full py-3 px-4 rounded-xl kk-brand-gradient text-white text-sm font-extrabold flex items-center justify-center gap-2 shadow-md hover:opacity-95 disabled:opacity-60 transition-opacity cursor-pointer"
                    >
                      {cloudBusy ? (
                        <RefreshCw className="w-4 h-4 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-4 h-4" />
                      )}
                      <span>
                        {cloudBusy
                          ? 'Connecting Admin Cloud...'
                          : 'Admin Google Sign In (Auto-Login)'}
                      </span>
                    </button>

                    {showDirectBrowserGuide && authEnv.directUrl && (
                      <div className="rounded-xl border border-amber-200 dark:border-amber-500/35 bg-amber-50/85 dark:bg-amber-950/45 p-3 space-y-2.5">
                        <div className="text-[11px] font-bold text-amber-950 dark:text-amber-100 leading-relaxed">
                          iPhone / In-App Preview me agar{' '}
                          <span className="font-mono-tabular">&quot;The requested action is invalid&quot;</span>{' '}
                          aaye ya login bar-bar logout ho, to app ko direct{' '}
                          <strong>Safari / Chrome</strong> me khol kar 1 baar Google Sign In karein —
                          phir <strong>kabhi logout nahi hoga</strong>.
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={authEnv.directUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => AppSounds.tap()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-900 text-white text-xs font-extrabold hover:bg-amber-950 transition-colors"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Open Direct in Safari / Chrome</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => {
                              AppSounds.tap();
                              void navigator.clipboard?.writeText(authEnv.directUrl).then(() => {
                                setCopiedAppUrl(true);
                                window.setTimeout(() => setCopiedAppUrl(false), 2000);
                              });
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-500/40 text-amber-950 dark:text-amber-100 text-xs font-bold hover:bg-amber-100 dark:hover:bg-amber-900/40 cursor-pointer"
                          >
                            {copiedAppUrl ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedAppUrl ? 'Link Copied!' : 'Copy App Link'}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="bg-emerald-50/80 dark:bg-emerald-950/45 border-2 border-emerald-300 dark:border-emerald-500/40 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-black text-emerald-950 dark:text-emerald-100">
                        Master / Client Login (Direct ID &amp; Password)
                      </div>
                      <div className="text-[11px] font-semibold text-emerald-900 dark:text-emerald-300">
                        Koi Email ya Google nahi — seedha Login ID aur Password daal kar kholein
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        onClose();
                        onOpenSellerLoginMode();
                      }}
                      className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-extrabold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl cursor-pointer shadow-sm transition-colors"
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      <span>ID / Pass Login</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Connected Status Bar */}
                  <div className="bg-white dark:bg-[#0F1D36] border border-emerald-200 dark:border-emerald-500/35 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-500/20 border border-emerald-200 dark:border-emerald-400/35 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
                        <CheckCircle2 className="w-5 h-5" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-emerald-950 dark:text-emerald-100 flex items-center gap-1.5 flex-wrap">
                          <span>Live Cloud Sync Active</span>
                          <span className="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 font-mono-tabular text-[10px]">
                            {connectedCount}/{sellers.length} Phones Active
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-teal-500/20 border border-indigo-200 dark:border-teal-400/35 text-indigo-800 dark:text-teal-200 text-[10px] font-bold">
                            Auto-Login Saved
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                          Admin: {adminEmail || 'Connected'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                      {partyList.some((p) => p.role !== 'master') && (
                        <button
                          type="button"
                          disabled={cloudBusy}
                          onClick={() => {
                            AppSounds.tap();
                            void onEnableChainAll();
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-white kk-brand-gradient rounded-xl cursor-pointer disabled:opacity-50"
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>Enable Chain All</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={cloudBusy || syncingNow}
                        onClick={() => void handleInstantSyncAll()}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl cursor-pointer disabled:opacity-50 transition-colors ${
                          justSynced
                            ? 'text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-500/20 border border-emerald-200 dark:border-emerald-400/35'
                            : 'text-[var(--kk-brand)] dark:text-teal-200 bg-indigo-50 dark:bg-teal-500/15 hover:bg-indigo-100 dark:hover:bg-teal-500/25 border border-indigo-200 dark:border-teal-400/35'
                        }`}
                      >
                        {justSynced ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-300" />
                        ) : (
                          <RefreshCw className={`w-3.5 h-3.5 ${cloudBusy || syncingNow ? 'animate-spin' : ''}`} />
                        )}
                        <span>{syncingNow || cloudBusy ? 'Syncing...' : justSynced ? 'Synced ✓' : 'Sync IDs'}</span>
                      </button>
                      {!confirmSignOut ? (
                        <button
                          type="button"
                          onClick={() => {
                            AppSounds.tap();
                            setConfirmSignOut(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200 dark:hover:bg-slate-700 border border-transparent dark:border-slate-700 rounded-xl cursor-pointer"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>Sign Out</span>
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-500/40 rounded-xl p-1">
                          <button
                            type="button"
                            onClick={() => {
                              AppSounds.tap();
                              setConfirmSignOut(false);
                              void onSignOut();
                            }}
                            className="px-2 py-1 text-[11px] font-extrabold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer"
                          >
                            Confirm Logout
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              AppSounds.tap();
                              setConfirmSignOut(false);
                            }}
                            className="px-2 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Share Entry Agent Links (1PM / 6PM / 8PM Entry Only — Zero Financial Access) */}
                  {onCreateAgent && (
                    <div className="bg-white dark:bg-[#0F1D36] border border-teal-200/90 dark:border-teal-500/35 rounded-2xl p-3.5 shadow-xs space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-slate-950 dark:text-white flex items-center gap-1.5 flex-wrap">
                            <Share2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-300 shrink-0" />
                            <span>Share Entry Agent Links ({cloudAgents.length})</span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-300">
                            Staff / Agent sirf 1PM, 6PM, 8PM data entry &amp; copy-paste kar payega (No Bill/Due/Prize)
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            AppSounds.tap();
                            setShowAgentForm((v) => !v);
                          }}
                          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-extrabold shadow-xs cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{showAgentForm ? 'Close' : 'Add Agent'}</span>
                        </button>
                      </div>

                      {showAgentForm && (
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            const clean = newAgentName.trim().toUpperCase();
                            if (!clean || creatingAgent) return;
                            setCreatingAgent(true);
                            try {
                              await onCreateAgent(clean);
                              AppSounds.success();
                              setNewAgentName('');
                              setShowAgentForm(false);
                            } finally {
                              setCreatingAgent(false);
                            }
                          }}
                          className="pt-2 border-t border-slate-100 dark:border-slate-700/70 flex flex-wrap sm:flex-nowrap gap-2"
                        >
                          <input
                            type="text"
                            value={newAgentName}
                            onChange={(e) => setNewAgentName(e.target.value)}
                            placeholder="Agent / Staff Name (e.g. STAFF 1)"
                            required
                            className="flex-1 min-w-[160px] px-3 py-2 text-xs font-bold uppercase text-slate-950 dark:text-white placeholder:text-slate-400 bg-slate-50 dark:bg-[#091326] border border-slate-200 dark:border-slate-700 rounded-xl outline-none focus:border-teal-500"
                          />
                          <button
                            type="submit"
                            disabled={creatingAgent}
                            className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
                          >
                            {creatingAgent ? 'Creating...' : 'Create Share Link'}
                          </button>
                        </form>
                      )}

                      {cloudAgents.length > 0 && (
                        <div className="space-y-2 pt-1">
                          {cloudAgents.map((agent) => {
                            const agentUrl = buildAgentPortalUrl(agent.accessKey);
                            const { waUrl } = buildAgentInviteWhatsAppUrl(agent.name, agent.accessKey);
                            const isBusy = busyAgentId === agent.agentId;
                            const isBound = Boolean(agent.assignedUid);
                            const openStatus = formatAccountOpenStatus(
                              getAgentEffectiveLastOpenMs(agent, sheetByAgentId[agent.agentId]),
                              liveNowMs
                            );

                            return (
                              <div
                                key={agent.agentId}
                                className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/75 dark:bg-[#091326]/70 p-2.5 space-y-2"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                    <span className="text-xs font-black text-slate-950 dark:text-white">
                                      {agent.name}
                                    </span>
                                    {!agent.active ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-rose-100 dark:bg-rose-500/20 text-rose-800 dark:text-rose-200">
                                        Paused
                                      </span>
                                    ) : openStatus.isOpenNow ? (
                                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-100 dark:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-300/70 dark:ring-emerald-400/35">
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                        Open Now · {openStatus.timeText}
                                      </span>
                                    ) : openStatus.hasOpened ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-teal-50 dark:bg-teal-500/15 text-teal-800 dark:text-teal-200 border border-teal-200/80 dark:border-teal-400/30">
                                        Last open {openStatus.timeText}
                                      </span>
                                    ) : isBound ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200">
                                        Phone Connected
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-sky-100 dark:bg-sky-500/20 text-sky-800 dark:text-sky-200">
                                        Ready to Share
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1 flex-wrap">
                                    <button
                                      type="button"
                                      onClick={() => void copyText(agentUrl, `agent-url-${agent.agentId}`)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 text-[11px] font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-100 cursor-pointer"
                                    >
                                      {copiedKey === `agent-url-${agent.agentId}` ? (
                                        <Check className="w-3 h-3 text-emerald-600" />
                                      ) : (
                                        <Copy className="w-3 h-3" />
                                      )}
                                      <span>{copiedKey === `agent-url-${agent.agentId}` ? 'Copied' : 'Copy Link'}</span>
                                    </button>

                                    <a
                                      href={waUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={() => AppSounds.tap()}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold cursor-pointer"
                                    >
                                      <ExternalLink className="w-3 h-3" />
                                      <span>WhatsApp</span>
                                    </a>

                                    {onPreviewAgent && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          AppSounds.tap();
                                          onPreviewAgent(agent);
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/20 border border-indigo-200 dark:border-indigo-400/35 text-[11px] font-bold text-indigo-800 dark:text-indigo-200 cursor-pointer"
                                        title="Preview Entry Agent Screen"
                                      >
                                        <Eye className="w-3 h-3" />
                                        <span>Preview</span>
                                      </button>
                                    )}

                                    {onToggleAgentActive && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={async () => {
                                          AppSounds.tap();
                                          setBusyAgentId(agent.agentId);
                                          try {
                                            await onToggleAgentActive(agent, !agent.active);
                                          } finally {
                                            setBusyAgentId('');
                                          }
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 text-[11px] font-bold text-amber-800 dark:text-amber-200 cursor-pointer disabled:opacity-50"
                                      >
                                        {agent.active ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                                        <span>{agent.active ? 'Pause' : 'Resume'}</span>
                                      </button>
                                    )}

                                    {onResetAgentKey && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={async () => {
                                          AppSounds.tap();
                                          setBusyAgentId(agent.agentId);
                                          try {
                                            await onResetAgentKey(agent);
                                          } finally {
                                            setBusyAgentId('');
                                          }
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                                        title="Generate fresh link & disconnect old device"
                                      >
                                        <RefreshCw className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`} />
                                        <span>New Link</span>
                                      </button>
                                    )}

                                    {onDeleteAgent && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={async () => {
                                          AppSounds.tap();
                                          setBusyAgentId(agent.agentId);
                                          try {
                                            await onDeleteAgent(agent);
                                          } finally {
                                            setBusyAgentId('');
                                          }
                                        }}
                                        className="inline-flex items-center justify-center p-1.5 rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 cursor-pointer disabled:opacity-50"
                                        aria-label={`Delete ${agent.name}`}
                                        title="Delete Agent"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Quick Add New Seller Bar */}
                  <div className="bg-white dark:bg-[#0F1D36] border border-slate-200/90 dark:border-slate-700/75 rounded-2xl p-3.5 shadow-xs space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-slate-950 dark:text-white">
                          Naya Seller Add Karein ({sellers.length} Saved)
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-300">
                          Naam aur Rate daalte hi uska naya Seller ID &amp; WhatsApp Link ban jayega
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          AppSounds.tap();
                          setShowAddForm((v) => !v);
                        }}
                        className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl kk-brand-gradient text-white text-xs font-extrabold shadow-xs hover:opacity-95 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{showAddForm ? 'Close' : 'Add Seller'}</span>
                      </button>
                    </div>

                    {showAddForm && (
                      <form
                        onSubmit={handleQuickAddSeller}
                        className="pt-2 border-t border-slate-100 dark:border-slate-700/70 grid grid-cols-1 sm:grid-cols-12 gap-2"
                      >
                        <input
                          type="text"
                          value={newName}
                          onChange={(e) => setNewName(e.target.value)}
                          placeholder="Seller Name (e.g. RAHUL)"
                          required
                          className="sm:col-span-5 px-3 py-2 text-xs font-bold uppercase text-slate-950 dark:text-white placeholder:text-slate-400 bg-slate-50 dark:bg-[#091326] border border-slate-200 dark:border-slate-700 rounded-xl outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:bg-white dark:focus:bg-[#0B1730]"
                        />
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={newRate}
                          onChange={(e) => setNewRate(e.target.value)}
                          placeholder="Rate"
                          required
                          className="sm:col-span-2 px-3 py-2 text-xs font-bold font-mono-tabular text-slate-950 dark:text-white placeholder:text-slate-400 bg-slate-50 dark:bg-[#091326] border border-slate-200 dark:border-slate-700 rounded-xl outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:bg-white dark:focus:bg-[#0B1730]"
                        />
                        <input
                          type="tel"
                          value={newMobile}
                          onChange={(e) => setNewMobile(e.target.value)}
                          placeholder="Mobile (Optional)"
                          className="sm:col-span-3 px-3 py-2 text-xs font-bold font-mono-tabular text-slate-950 dark:text-white placeholder:text-slate-400 bg-slate-50 dark:bg-[#091326] border border-slate-200 dark:border-slate-700 rounded-xl outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:bg-white dark:focus:bg-[#0B1730]"
                        />
                        <button
                          type="submit"
                          className="sm:col-span-2 px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer transition-colors"
                        >
                          Save &amp; ID
                        </button>
                      </form>
                    )}
                  </div>

                  {/* Seller IDs List */}
                  <div className="space-y-2.5">
                    {sellers.length === 0 ? (
                      <div className="bg-white dark:bg-[#0F1D36] border border-slate-200 dark:border-slate-700/75 rounded-2xl p-6 text-center space-y-1.5">
                        <UserPlus className="w-6 h-6 text-slate-400 dark:text-slate-500 mx-auto" />
                        <div className="text-xs font-bold text-slate-800 dark:text-white">
                          Abhi koi seller add nahi hai
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-300">
                          Upar "+ Add Seller" dabakar naya seller add karein — ID apne aap ban jayega.
                        </div>
                      </div>
                    ) : (
                      sellers.map((seller) => {
                        const party = partiesBySellerId[seller.id];
                        const priv = party ? privatesByPartyId[party.partyId] : undefined;
                        const mobile = priv?.mobile || seller.mobile || '';
                        const isBusy = busyPartyId === party?.partyId;

                        if (!party) {
                          return (
                            <div
                              key={seller.id}
                              className="bg-white dark:bg-[#0F1D36] border border-slate-200 dark:border-slate-700/75 rounded-2xl p-3.5 flex items-center justify-between gap-3"
                            >
                              <div>
                                <div className="text-sm font-extrabold text-slate-950 dark:text-white">
                                  {seller.name || 'Unnamed Seller'}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-300">
                                  Rate {seller.rate} · ID sync pending...
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={cloudBusy || syncingNow}
                                onClick={() => void handleInstantSyncAll()}
                                className="px-3 py-1.5 text-xs font-bold text-white kk-brand-gradient rounded-xl cursor-pointer disabled:opacity-50"
                              >
                                {syncingNow ? 'Syncing...' : 'Generate ID'}
                              </button>
                            </div>
                          );
                        }

                        const loginId = priv?.loginId || '';
                        const loginPass = priv?.loginPassword || '';
                        const hasEasyCreds = Boolean(loginId && loginPass);
                        const inviteLink = hasEasyCreds
                          ? buildSellerPortalUrl(loginId, false)
                          : buildSellerPortalUrl(party.accessKey, true);
                        const { waUrl } = buildSellerInviteWhatsAppUrl(
                          party.name,
                          party.rate,
                          mobile,
                          hasEasyCreds ? loginId : party.accessKey,
                          loginPass
                        );
                        const copyCredsText = hasEasyCreds
                          ? `Login ID: ${loginId}\nPassword: ${loginPass}\nLink: ${inviteLink}`
                          : party.accessKey;
                        const isClaimed = Boolean(party.assignedUid);
                        const isPartyActive = party.active !== false;
                        const partyOpenStatus = formatAccountOpenStatus(
                          getPartyEffectiveLastOpenMs(party, sheetByPartyId[party.partyId]),
                          liveNowMs
                        );

                        return (
                          <div
                            key={seller.id}
                            className={`border rounded-2xl p-3.5 space-y-3 shadow-xs transition-colors ${
                              isPartyActive
                                ? 'bg-white dark:bg-[#0F1D36] border-slate-200/90 dark:border-slate-700/75'
                                : 'bg-rose-50/25 dark:bg-[#191426] border-rose-200/90 dark:border-rose-500/35'
                            }`}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-black text-slate-950 dark:text-white">
                                    {party.name}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 text-[11px] font-bold font-mono-tabular text-slate-800 dark:text-slate-200">
                                    Rate {party.rate}
                                  </span>
                                  {!isPartyActive ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-500/20 text-rose-800 dark:text-rose-200 text-[10.5px] font-extrabold">
                                      <Pause className="w-3 h-3" />
                                      Paused
                                    </span>
                                  ) : partyOpenStatus.isOpenNow ? (
                                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-300/70 dark:ring-emerald-400/35 text-[10.5px] font-extrabold">
                                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                      Open Now · {partyOpenStatus.timeText}
                                    </span>
                                  ) : partyOpenStatus.hasOpened ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-500/15 text-teal-800 dark:text-teal-200 border border-teal-200/80 dark:border-teal-400/30 text-[10.5px] font-extrabold">
                                      <Smartphone className="w-3 h-3" />
                                      Last open {partyOpenStatus.timeText}
                                    </span>
                                  ) : isClaimed ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 text-[10.5px] font-extrabold">
                                      <Smartphone className="w-3 h-3" />
                                      Phone Connected
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-500/20 text-amber-900 dark:text-amber-200 text-[10.5px] font-extrabold">
                                      <KeyRound className="w-3 h-3" />
                                      Ready to Login
                                    </span>
                                  )}
                                  {party.role === 'master' && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-teal-500/20 text-[var(--kk-brand)] dark:text-teal-200 text-[10.5px] font-extrabold">
                                      <Users className="w-3 h-3" />
                                      Chain ({subSellersCountByMasterId[party.partyId] || 0} Sub)
                                    </span>
                                  )}
                                </div>
                                {mobile && (
                                  <div className="text-[11px] font-mono-tabular text-slate-500 dark:text-slate-300 mt-0.5">
                                    Mob: {mobile}
                                  </div>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={async () => {
                                    AppSounds.tap();
                                    setBusyPartyId(party.partyId);
                                    try {
                                      await onTogglePartyChainRole(
                                        party,
                                        party.role === 'master' ? 'client' : 'master'
                                      );
                                    } finally {
                                      setBusyPartyId('');
                                    }
                                  }}
                                  title={
                                    party.role === 'master'
                                      ? 'Chain ON: Seller aage aur Sub-Sellers ko ID de sakta hai (Tap to turn OFF)'
                                      : 'Chain OFF: Tap karke is Seller ko Sub-Seller ID banane ka permission dein'
                                  }
                                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold rounded-xl border cursor-pointer transition-colors disabled:opacity-50 ${
                                    party.role === 'master'
                                      ? 'text-indigo-800 dark:text-teal-200 bg-indigo-50 dark:bg-teal-500/20 hover:bg-indigo-100 dark:hover:bg-teal-500/30 border-indigo-200 dark:border-teal-400/35'
                                      : 'text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700'
                                  }`}
                                >
                                  <Users className="w-3.5 h-3.5" />
                                  <span>{party.role === 'master' ? 'Chain ON' : 'Chain OFF'}</span>
                                </button>

                                {onTogglePartyActive && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={async () => {
                                      AppSounds.tap();
                                      setBusyPartyId(party.partyId);
                                      try {
                                        await onTogglePartyActive(party, !isPartyActive);
                                      } finally {
                                        setBusyPartyId('');
                                      }
                                    }}
                                    title={
                                      isPartyActive
                                        ? 'Is Master/Seller ka access turant Pause karein'
                                        : 'Is Master/Seller ka access dobara Resume karein'
                                    }
                                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold rounded-xl border cursor-pointer transition-colors disabled:opacity-50 ${
                                      isPartyActive
                                        ? 'bg-amber-50 dark:bg-amber-500/15 hover:bg-amber-100 dark:hover:bg-amber-500/25 border-amber-200 dark:border-amber-400/35 text-amber-800 dark:text-amber-200'
                                        : 'bg-emerald-50 dark:bg-emerald-500/20 hover:bg-emerald-100 dark:hover:bg-emerald-500/30 border-emerald-300 dark:border-emerald-400/40 text-emerald-800 dark:text-emerald-200'
                                    }`}
                                  >
                                    {isPartyActive ? (
                                      <Pause className="w-3.5 h-3.5" />
                                    ) : (
                                      <Play className="w-3.5 h-3.5" />
                                    )}
                                    <span>{isPartyActive ? 'Pause' : 'Resume'}</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={async () => {
                                    AppSounds.warning();
                                    setBusyPartyId(party.partyId);
                                    try {
                                      await onResetPartyKey(party);
                                    } finally {
                                      setBusyPartyId('');
                                    }
                                  }}
                                  title="Purane phone ko logout karein aur naya Password banayein"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl cursor-pointer transition-colors disabled:opacity-50"
                                >
                                  <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                                  <span>New Pass</span>
                                </button>
                              </div>
                            </div>

                            {/* Easy Login ID & Password Display + Share Actions */}
                            <div className="bg-slate-50 dark:bg-[#091326] border border-slate-200/90 dark:border-slate-700/75 rounded-xl px-3 py-2.5 space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                {hasEasyCreds ? (
                                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                                    <div className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#132340] border border-indigo-200/80 dark:border-teal-400/35">
                                      <div className="text-[9.5px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-300">
                                        Login ID
                                      </div>
                                      <div className="text-xs sm:text-sm font-black font-mono-tabular text-[var(--kk-brand)] dark:text-teal-200 select-all">
                                        {loginId}
                                      </div>
                                    </div>
                                    <div className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#102826] border border-emerald-200/80 dark:border-emerald-400/35">
                                      <div className="text-[9.5px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-300 flex items-center gap-1">
                                        <Lock className="w-2.5 h-2.5 text-emerald-700 dark:text-emerald-300" />
                                        <span>Password</span>
                                      </div>
                                      <div className="text-xs sm:text-sm font-black font-mono-tabular text-emerald-800 dark:text-emerald-300 select-all">
                                        {loginPass}
                                      </div>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="text-xs font-bold text-amber-800 dark:text-amber-300">
                                    Easy ID/Pass sync ho raha hai — &ldquo;Sync IDs&rdquo; dabayein
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
                                  <button
                                    type="button"
                                    onClick={() => openEditCreds(party, priv)}
                                    title="Apni pasand ka Login ID & Password set karein"
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-slate-800 dark:text-slate-100 bg-white dark:bg-[#152544] hover:bg-slate-100 dark:hover:bg-[#1C3056] border border-slate-200 dark:border-slate-600/70 rounded-lg cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    <span>Edit</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => void copyText(copyCredsText, `id-${party.partyId}`)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-slate-800 dark:text-slate-100 bg-white dark:bg-[#152544] hover:bg-slate-100 dark:hover:bg-[#1C3056] border border-slate-200 dark:border-slate-600/70 rounded-lg cursor-pointer"
                                  >
                                    {copiedKey === `id-${party.partyId}` ? (
                                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                    <span>
                                      {copiedKey === `id-${party.partyId}` ? 'Copied' : 'Copy ID/Pass'}
                                    </span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => void copyText(inviteLink, `link-${party.partyId}`)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-slate-800 dark:text-slate-100 bg-white dark:bg-[#152544] hover:bg-slate-100 dark:hover:bg-[#1C3056] border border-slate-200 dark:border-slate-600/70 rounded-lg cursor-pointer"
                                  >
                                    {copiedKey === `link-${party.partyId}` ? (
                                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                    ) : (
                                      <Link2 className="w-3.5 h-3.5" />
                                    )}
                                    <span>{copiedKey === `link-${party.partyId}` ? 'Copied' : 'Link'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      AppSounds.tap();
                                      onPreviewSeller(party);
                                    }}
                                    title="Preview how this Seller sees their mobile app"
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-[var(--kk-brand)] dark:text-teal-200 bg-indigo-50 dark:bg-teal-500/20 hover:bg-indigo-100 dark:hover:bg-teal-500/30 border border-indigo-200 dark:border-teal-400/35 rounded-lg cursor-pointer"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                    <span>Preview</span>
                                  </button>

                                  <a
                                    href={waUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => AppSounds.success()}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5" />
                                    <span>WhatsApp</span>
                                  </a>
                                </div>
                              </div>

                              {editingCredPartyId === party.partyId && (
                                <form
                                  onSubmit={(e) => void handleSaveCreds(e, party)}
                                  className="pt-2 border-t border-slate-200/80 dark:border-slate-700/70 grid grid-cols-1 sm:grid-cols-12 gap-2"
                                >
                                  <input
                                    type="text"
                                    required
                                    minLength={2}
                                    maxLength={32}
                                    value={editLoginId}
                                    onChange={(e) =>
                                      setEditLoginId(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
                                    }
                                    placeholder="Enter Login ID"
                                    className="sm:col-span-5 px-2.5 py-1.5 text-xs font-black font-mono-tabular uppercase bg-white dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-300 dark:border-slate-600 rounded-lg outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400"
                                  />
                                  <input
                                    type="text"
                                    required
                                    minLength={4}
                                    maxLength={32}
                                    value={editLoginPass}
                                    onChange={(e) => setEditLoginPass(e.target.value)}
                                    placeholder="Password (min 4 digits)"
                                    className="sm:col-span-4 px-2.5 py-1.5 text-xs font-black font-mono-tabular bg-white dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-300 dark:border-slate-600 rounded-lg outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400"
                                  />
                                  <div className="sm:col-span-3 flex items-center gap-1">
                                    <button
                                      type="submit"
                                      disabled={isBusy}
                                      className="flex-1 px-2.5 py-1.5 text-xs font-extrabold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer disabled:opacity-50"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingCredPartyId(null)}
                                      className="px-2 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-200 bg-slate-200/70 dark:bg-slate-800 rounded-lg cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </form>
                              )}
                            </div>

                            {/* Multi-Level Chain Bar & Expandable Sub-Seller Tree */}
                            {party.role === 'master' && (() => {
                              const totalSubs =
                                countAllDescendants(party.partyId) ||
                                subSellersCountByMasterId[party.partyId] ||
                                0;
                              const isExpanded = Boolean(expandedMasters[party.partyId]);
                              const directSubs = childrenByParentId[party.partyId] || [];

                              const renderSubNodes = (
                                nodes: CloudPartyDoc[],
                                level: number
                              ) => (
                                <div className="space-y-2">
                                  {nodes.map((sub) => {
                                    const subPriv = privatesByPartyId[sub.partyId];
                                    const subMob = subPriv?.mobile || '';
                                    const subLoginId = subPriv?.loginId || '';
                                    const subLoginPass = subPriv?.loginPassword || '';
                                    const subHasCreds = Boolean(subLoginId && subLoginPass);
                                    const subLink = subHasCreds
                                      ? buildSellerPortalUrl(subLoginId, false)
                                      : buildSellerPortalUrl(sub.accessKey, true);
                                    const { waUrl: subWa } = buildSellerInviteWhatsAppUrl(
                                      sub.name,
                                      sub.rate,
                                      subMob,
                                      subHasCreds ? subLoginId : sub.accessKey,
                                      subLoginPass
                                    );
                                    const subCopyText = subHasCreds
                                      ? `Login ID: ${subLoginId}\nPassword: ${subLoginPass}\nLink: ${subLink}`
                                      : sub.accessKey;
                                    const subKids = childrenByParentId[sub.partyId] || [];
                                    const subBusy = busyPartyId === sub.partyId;
                                    const isSubActive = sub.active !== false;
                                    const subOpenStatus = formatAccountOpenStatus(
                                      getPartyEffectiveLastOpenMs(sub, sheetByPartyId[sub.partyId]),
                                      liveNowMs
                                    );

                                    return (
                                      <div
                                        key={sub.partyId}
                                        className={`rounded-xl border p-2.5 space-y-2 ${
                                          isSubActive
                                            ? 'bg-indigo-50/45 dark:bg-[#0D1A33] border-indigo-200/80 dark:border-teal-400/25'
                                            : 'bg-rose-50/35 dark:bg-[#1A1426] border-rose-200/90 dark:border-rose-500/35'
                                        }`}
                                      >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                            <span className="px-1.5 py-0.5 rounded bg-[var(--kk-brand)] text-white text-[9.5px] font-black font-mono-tabular">
                                              L{level}
                                            </span>
                                            <span className="text-xs font-black text-slate-950 dark:text-white">
                                              {sub.name}
                                            </span>
                                            <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-bold font-mono-tabular text-slate-800 dark:text-slate-200">
                                              {sub.rate}
                                            </span>
                                            {!isSubActive ? (
                                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-500/20 text-rose-800 dark:text-rose-200 text-[10px] font-extrabold">
                                                <Pause className="w-2.5 h-2.5" />
                                                Paused
                                              </span>
                                            ) : subOpenStatus.isOpenNow ? (
                                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-300/70 dark:ring-emerald-400/35 text-[10px] font-extrabold">
                                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                                Open Now · {subOpenStatus.timeText}
                                              </span>
                                            ) : subOpenStatus.hasOpened ? (
                                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-500/15 text-teal-800 dark:text-teal-200 border border-teal-200/80 dark:border-teal-400/30 text-[10px] font-extrabold">
                                                Last open {subOpenStatus.timeText}
                                              </span>
                                            ) : sub.assignedUid ? (
                                              <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 text-[10px] font-extrabold">
                                                Phone Connected
                                              </span>
                                            ) : (
                                              <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 text-amber-900 dark:text-amber-200 text-[10px] font-extrabold">
                                                Ready
                                              </span>
                                            )}
                                            {sub.role === 'master' && (
                                              <span className="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-teal-500/20 text-[var(--kk-brand)] dark:text-teal-200 text-[10px] font-extrabold">
                                                Sub-Master ({subKids.length})
                                              </span>
                                            )}
                                          </div>

                                          <div className="flex items-center gap-1 flex-wrap">
                                            <button
                                              type="button"
                                              disabled={subBusy}
                                              onClick={async () => {
                                                AppSounds.tap();
                                                setBusyPartyId(sub.partyId);
                                                try {
                                                  await onTogglePartyChainRole(
                                                    sub,
                                                    sub.role === 'master' ? 'client' : 'master'
                                                  );
                                                } finally {
                                                  setBusyPartyId('');
                                                }
                                              }}
                                              className={`px-2 py-1 text-[10px] font-bold rounded-lg border cursor-pointer ${
                                                sub.role === 'master'
                                                  ? 'bg-indigo-100 dark:bg-teal-500/20 text-indigo-900 dark:text-teal-200 border-indigo-200 dark:border-teal-400/35'
                                                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                                              }`}
                                            >
                                              {sub.role === 'master' ? 'Chain ON' : 'Chain OFF'}
                                            </button>

                                            {onTogglePartyActive && (
                                              <button
                                                type="button"
                                                disabled={subBusy}
                                                onClick={async () => {
                                                  AppSounds.tap();
                                                  setBusyPartyId(sub.partyId);
                                                  try {
                                                    await onTogglePartyActive(sub, !isSubActive);
                                                  } finally {
                                                    setBusyPartyId('');
                                                  }
                                                }}
                                                title={
                                                  isSubActive
                                                    ? 'Is Sub-Master/Sub-Seller ka access Pause karein'
                                                    : 'Is Sub-Master/Sub-Seller ka access Resume karein'
                                                }
                                                className={`inline-flex items-center gap-0.5 px-2 py-1 text-[10px] font-bold rounded-lg border cursor-pointer disabled:opacity-50 ${
                                                  isSubActive
                                                    ? 'bg-amber-50 dark:bg-amber-500/15 hover:bg-amber-100 border-amber-200 dark:border-amber-400/35 text-amber-800 dark:text-amber-200'
                                                    : 'bg-emerald-50 dark:bg-emerald-500/20 hover:bg-emerald-100 border-emerald-300 dark:border-emerald-400/40 text-emerald-800 dark:text-emerald-200'
                                                }`}
                                              >
                                                {isSubActive ? (
                                                  <Pause className="w-3 h-3" />
                                                ) : (
                                                  <Play className="w-3 h-3" />
                                                )}
                                                <span>{isSubActive ? 'Pause' : 'Resume'}</span>
                                              </button>
                                            )}

                                            {sub.role === 'master' && level < 5 && (
                                              <button
                                                type="button"
                                                onClick={() => openAssignSubForm(sub)}
                                                className="inline-flex items-center gap-0.5 px-2 py-1 text-[10px] font-extrabold rounded-lg kk-brand-gradient text-white cursor-pointer"
                                              >
                                                <Plus className="w-3 h-3" />
                                                <span>L{level + 1} ID</span>
                                              </button>
                                            )}

                                            <button
                                              type="button"
                                              disabled={subBusy}
                                              onClick={async () => {
                                                AppSounds.warning();
                                                setBusyPartyId(sub.partyId);
                                                try {
                                                  await onResetPartyKey(sub);
                                                } finally {
                                                  setBusyPartyId('');
                                                }
                                              }}
                                              className="px-2 py-1 text-[10px] font-bold rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                                            >
                                              Reset
                                            </button>

                                            <button
                                              type="button"
                                              disabled={subBusy}
                                              onClick={async () => {
                                                AppSounds.warning();
                                                setBusyPartyId(sub.partyId);
                                                try {
                                                  await onDeleteSubParty(sub);
                                                } finally {
                                                  setBusyPartyId('');
                                                }
                                              }}
                                              aria-label={`Delete ${sub.name}`}
                                              className="p-1 rounded-lg bg-rose-50 dark:bg-rose-500/20 hover:bg-rose-100 dark:hover:bg-rose-500/30 border border-rose-200 dark:border-rose-400/35 text-rose-700 dark:text-rose-300 cursor-pointer"
                                            >
                                              <Trash2 className="w-3 h-3" />
                                            </button>
                                          </div>
                                        </div>

                                        <div className="bg-white/90 dark:bg-[#091326] border border-slate-200/80 dark:border-slate-700/75 rounded-lg px-2.5 py-1.5 space-y-2">
                                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                                            {subHasCreds ? (
                                              <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono-tabular">
                                                <span className="font-black text-[var(--kk-brand)] dark:text-teal-200 select-all">
                                                  ID: {subLoginId}
                                                </span>
                                                <span className="text-slate-300 dark:text-slate-600">|</span>
                                                <span className="font-black text-emerald-800 dark:text-emerald-300 select-all">
                                                  Pass: {subLoginPass}
                                                </span>
                                              </div>
                                            ) : (
                                              <span className="text-[10.5px] font-bold text-amber-800 dark:text-amber-300">
                                                Tap &ldquo;Sync IDs&rdquo; ya &ldquo;Edit&rdquo; for ID/Pass
                                              </span>
                                            )}
                                            <div className="flex items-center gap-1 shrink-0 flex-wrap">
                                              <button
                                                type="button"
                                                onClick={() => openEditCreds(sub, subPriv)}
                                                className="px-2 py-1 text-[10px] font-bold bg-slate-50 dark:bg-[#152544] hover:bg-slate-100 dark:hover:bg-[#1C3056] text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-600/70 rounded-md cursor-pointer"
                                              >
                                                Edit
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  void copyText(subCopyText, `id-${sub.partyId}`)
                                                }
                                                className="px-2 py-1 text-[10px] font-bold bg-slate-50 dark:bg-[#152544] hover:bg-slate-100 dark:hover:bg-[#1C3056] text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-600/70 rounded-md cursor-pointer"
                                              >
                                                {copiedKey === `id-${sub.partyId}` ? 'Copied' : 'ID/Pass'}
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  void copyText(subLink, `link-${sub.partyId}`)
                                                }
                                                className="px-2 py-1 text-[10px] font-bold bg-slate-50 dark:bg-[#152544] hover:bg-slate-100 dark:hover:bg-[#1C3056] text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-600/70 rounded-md cursor-pointer"
                                              >
                                                {copiedKey === `link-${sub.partyId}` ? 'Copied' : 'Link'}
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  AppSounds.tap();
                                                  onPreviewSeller(sub);
                                                }}
                                                className="px-2 py-1 text-[10px] font-bold text-[var(--kk-brand)] dark:text-teal-200 bg-indigo-50 dark:bg-teal-500/20 border border-indigo-200 dark:border-teal-400/35 rounded-md cursor-pointer"
                                              >
                                                Preview
                                              </button>
                                              <a
                                                href={subWa}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                onClick={() => AppSounds.success()}
                                                className="px-2 py-1 text-[10px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
                                              >
                                                WA
                                              </a>
                                            </div>
                                          </div>

                                          {editingCredPartyId === sub.partyId && (
                                            <form
                                              onSubmit={(e) => void handleSaveCreds(e, sub)}
                                              className="pt-1.5 border-t border-slate-200/80 dark:border-slate-700/70 grid grid-cols-1 sm:grid-cols-12 gap-1.5"
                                            >
                                              <input
                                                type="text"
                                                required
                                                minLength={2}
                                                maxLength={32}
                                                value={editLoginId}
                                                onChange={(e) =>
                                                  setEditLoginId(
                                                    e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '')
                                                  )
                                                }
                                                placeholder="Login ID"
                                                className="sm:col-span-5 px-2 py-1 text-[11px] font-black font-mono-tabular uppercase bg-slate-50 dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-300 dark:border-slate-600 rounded-md"
                                              />
                                              <input
                                                type="text"
                                                required
                                                minLength={4}
                                                maxLength={32}
                                                value={editLoginPass}
                                                onChange={(e) => setEditLoginPass(e.target.value)}
                                                placeholder="Password"
                                                className="sm:col-span-4 px-2 py-1 text-[11px] font-black font-mono-tabular bg-slate-50 dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-300 dark:border-slate-600 rounded-md"
                                              />
                                              <div className="sm:col-span-3 flex items-center gap-1">
                                                <button
                                                  type="submit"
                                                  disabled={subBusy}
                                                  className="flex-1 px-2 py-1 text-[10px] font-extrabold text-white bg-emerald-700 rounded-md cursor-pointer"
                                                >
                                                  Save
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() => setEditingCredPartyId(null)}
                                                  className="px-2 py-1 text-[10px] font-bold text-slate-600 dark:text-slate-200 bg-slate-200/70 dark:bg-slate-800 rounded-md cursor-pointer"
                                                >
                                                  ×
                                                </button>
                                              </div>
                                            </form>
                                          )}
                                        </div>

                                        {/* Inline Level+1 Assign Form under this Sub-Master */}
                                        {assigningParentId === sub.partyId && (
                                          <form
                                            onSubmit={(e) => void handleAssignSubSubmit(e, sub)}
                                            className="bg-white dark:bg-[#0B1528] border border-indigo-200 dark:border-teal-400/35 rounded-xl p-2.5 grid grid-cols-1 sm:grid-cols-12 gap-1.5"
                                          >
                                            <input
                                              type="text"
                                              value={subName}
                                              onChange={(e) => setSubName(e.target.value)}
                                              placeholder={`L${level + 1} Seller under ${sub.name}`}
                                              required
                                              className="sm:col-span-5 px-2.5 py-1.5 text-xs font-bold uppercase bg-slate-50 dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-200 dark:border-slate-600 rounded-lg"
                                            />
                                            <input
                                              type="number"
                                              step="0.01"
                                              min="0"
                                              value={subRate}
                                              onChange={(e) => setSubRate(e.target.value)}
                                              placeholder="Rate"
                                              required
                                              className="sm:col-span-2 px-2.5 py-1.5 text-xs font-bold font-mono-tabular bg-slate-50 dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-200 dark:border-slate-600 rounded-lg"
                                            />
                                            <input
                                              type="tel"
                                              value={subMobile}
                                              onChange={(e) => setSubMobile(e.target.value)}
                                              placeholder="Mobile"
                                              className="sm:col-span-3 px-2.5 py-1.5 text-xs font-bold font-mono-tabular bg-slate-50 dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-200 dark:border-slate-600 rounded-lg"
                                            />
                                            <button
                                              type="submit"
                                              disabled={subBusy}
                                              className="sm:col-span-2 px-2.5 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-extrabold cursor-pointer"
                                            >
                                              Assign
                                            </button>
                                            <label className="sm:col-span-12 flex items-center gap-1.5 text-[10.5px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                                              <input
                                                type="checkbox"
                                                checked={subAllowChain}
                                                onChange={(e) => setSubAllowChain(e.target.checked)}
                                                className="accent-[var(--kk-brand)]"
                                              />
                                              <span>Allow further Sub-Chain IDs</span>
                                            </label>
                                          </form>
                                        )}

                                        {subKids.length > 0 && (
                                          <div className="pl-3 border-l-2 border-indigo-200 dark:border-teal-400/35">
                                            {renderSubNodes(subKids, level + 1)}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              );

                              return (
                                <div className="pt-1 border-t border-slate-100 dark:border-slate-700/70 space-y-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        AppSounds.tap();
                                        setExpandedMasters((prev) => ({
                                          ...prev,
                                          [party.partyId]: !prev[party.partyId],
                                        }));
                                      }}
                                      className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[var(--kk-brand)] dark:text-teal-300 hover:underline cursor-pointer"
                                    >
                                      {isExpanded ? (
                                        <ChevronDown className="w-3.5 h-3.5" />
                                      ) : (
                                        <ChevronRight className="w-3.5 h-3.5" />
                                      )}
                                      <span>
                                        Sub-Seller Chain ({totalSubs} Assigned)
                                      </span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => openAssignSubForm(party)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-extrabold text-[var(--kk-brand)] dark:text-teal-200 bg-indigo-50 dark:bg-teal-500/20 hover:bg-indigo-100 dark:hover:bg-teal-500/30 border border-indigo-200 dark:border-teal-400/35 rounded-lg cursor-pointer"
                                    >
                                      <Plus className="w-3 h-3" />
                                      <span>
                                        {assigningParentId === party.partyId
                                          ? 'Close'
                                          : 'Assign Sub-ID'}
                                      </span>
                                    </button>
                                  </div>

                                  {assigningParentId === party.partyId && (
                                    <form
                                      onSubmit={(e) => void handleAssignSubSubmit(e, party)}
                                      className="bg-indigo-50/60 dark:bg-[#091326] border border-indigo-200 dark:border-teal-400/35 rounded-xl p-3 grid grid-cols-1 sm:grid-cols-12 gap-2"
                                    >
                                      <input
                                        type="text"
                                        value={subName}
                                        onChange={(e) => setSubName(e.target.value)}
                                        placeholder={`Sub-Seller under ${party.name}`}
                                        required
                                        className="sm:col-span-5 px-2.5 py-2 text-xs font-bold uppercase bg-white dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-200 dark:border-slate-600 rounded-lg outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400"
                                      />
                                      <input
                                        type="number"
                                        step="0.01"
                                        min="0"
                                        value={subRate}
                                        onChange={(e) => setSubRate(e.target.value)}
                                        placeholder="Rate"
                                        required
                                        className="sm:col-span-2 px-2.5 py-2 text-xs font-bold font-mono-tabular bg-white dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-200 dark:border-slate-600 rounded-lg outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400"
                                      />
                                      <input
                                        type="tel"
                                        value={subMobile}
                                        onChange={(e) => setSubMobile(e.target.value)}
                                        placeholder="Mobile (Optional)"
                                        className="sm:col-span-3 px-2.5 py-2 text-xs font-bold font-mono-tabular bg-white dark:bg-[#132340] text-slate-950 dark:text-white border border-slate-200 dark:border-slate-600 rounded-lg outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400"
                                      />
                                      <button
                                        type="submit"
                                        disabled={isBusy}
                                        className="sm:col-span-2 px-3 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
                                      >
                                        Assign ID
                                      </button>
                                      <label className="sm:col-span-12 flex items-center gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                                        <input
                                          type="checkbox"
                                          checked={subAllowChain}
                                          onChange={(e) => setSubAllowChain(e.target.checked)}
                                          className="w-3.5 h-3.5 accent-[var(--kk-brand)] cursor-pointer"
                                        />
                                        <span>
                                          Multi-Level Chain ON (Yeh Sub-Seller bhi aage apne Sub-IDs bana sake)
                                        </span>
                                      </label>
                                    </form>
                                  )}

                                  {isExpanded && (
                                    <div className="pl-2.5 border-l-2 border-indigo-200/90 dark:border-teal-400/35 space-y-2">
                                      {directSubs.length === 0 ? (
                                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium py-1">
                                          Abhi koi Sub-Seller assign nahi hai. Upar "+ Assign Sub-ID" dabakar banayein ya {party.name} apne phone ke Chain tab se bana sakte hain.
                                        </div>
                                      ) : (
                                        renderSubNodes(directSubs, 2)
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
