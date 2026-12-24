import { useCallback, useEffect, useMemo, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  ArrowRightLeft,
  Bell,
  BookOpen,
  CheckSquare,
  Coins,
  FileText,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { AccountsVamView } from './components/AccountsVamView';
import { AiIntelligenceView } from './components/AiIntelligenceView';
import { ApprovalQueueView } from './components/ApprovalQueueView';
import { CopilotDrawer } from './components/CopilotDrawer';
import { CorporateAdminView } from './components/CorporateAdminView';
import { EnterpriseOpsView } from './components/EnterpriseOpsView';
import { IdentitySecurityView } from './components/IdentitySecurityView';
import { LiquidityFxView } from './components/LiquidityFxView';
import { PaymentsFactoryView } from './components/PaymentsFactoryView';
import { SpecsViewerView } from './components/SpecsViewerView';
import { TradeFinanceView } from './components/TradeFinanceView';
import { DemoTreasuryWorkbench } from './components/DemoTreasuryWorkbench';
import type { ErpDraft } from './components/TreasuryWorkbench';
import { TreasuryHubView } from './components/TreasuryHubView';
import { apiErrorMessage } from './lib/api-error';
import {
  fetchBffTreasuryOverview,
  fetchBootstrap,
  fetchWorkspace,
  issueBffSessionToken,
  markAllNotificationsReadApi,
  markNotificationReadApi,
  subscribeNotificationStream,
} from './lib/cib-api';
import type {
  BootstrapPayload,
  CopilotDraftProposal,
  CorporateFeatureFlag,
  CorporateFeatureKey,
  NotificationAlert,
  ParsedPaymentDraft,
  WorkspacePayload,
} from './lib/cib-types';
import { formatDateTime } from './lib/format';

export type NavTab =
  | 'treasury'
  | 'accounts'
  | 'payments'
  | 'approvals'
  | 'liquidity'
  | 'trade'
  | 'ai'
  | 'ops'
  | 'admin'
  | 'identity'
  | 'specs'
  | 'cash-plan'
  | 'statement'
  | 'erp-import';

interface NavMenuItem {
  id: NavTab;
  label: string;
  keywords: string;
  icon: LucideIcon;
  featureKey?: CorporateFeatureKey;
}

const NAV_GROUPS: Array<{ group: string; items: NavMenuItem[] }> = [
  {
    group: 'Overview',
    items: [
      {
        id: 'treasury',
        label: 'Home',
        keywords: 'home cash overview dashboard kpi balances',
        icon: LayoutDashboard,
      },
    ],
  },
  {
    group: 'Cash & Payments',
    items: [
      {
        id: 'accounts',
        label: 'Accounts',
        keywords: 'accounts virtual iban balances statements receivables ledger',
        icon: Landmark,
        featureKey: 'MENU_ACCOUNTS_VAM',
      },
      {
        id: 'payments',
        label: 'Payments',
        keywords: 'wire transfers payroll wps bills sadad beneficiaries',
        icon: ArrowRightLeft,
        featureKey: 'MENU_PAYMENTS',
      },
      {
        id:'erp-import',label:'ERP import',keywords:'erp import csv payment review',icon:FileText,featureKey:'MENU_PAYMENTS',
      },
      {
        id:'statement',label:'Statements',keywords:'statement export csv ledger',icon:BookOpen,featureKey:'MENU_ACCOUNTS_VAM',
      },
      {
        id: 'approvals',
        label: 'Approvals',
        keywords: 'approvals maker checker quorum authorization workflow',
        icon: CheckSquare,
        featureKey: 'MENU_APPROVALS',
      },
    ],
  },
  {
    group: 'Treasury & Trade',
    items: [
      {
        id:'cash-plan',label:'Cash planner',keywords:'cash scenario 30 days forecast shortfall',icon:Coins,featureKey:'MENU_ACCOUNTS_VAM',
      },
      {
        id: 'liquidity',
        label: 'Cash & FX',
        keywords: 'sweeps zba notional pooling fx spot forward intercompany',
        icon: Coins,
        featureKey: 'MENU_LIQUIDITY_FX',
      },
      {
        id: 'trade',
        label: 'Trade Finance',
        keywords: 'letters of credit bank guarantees ucp600 trade documents',
        icon: FileText,
        featureKey: 'MENU_TRADE_FINANCE',
      },
    ],
  },
  {
    group: 'Intelligence & Operations',
    items: [
      {
        id: 'ai',
        label: 'Banking assistant',
        keywords: 'ai parser risk screening liquidity local model ollama',
        icon: Activity,
        featureKey: 'MENU_AI_STUDIO',
      },
      {
        id: 'ops',
        label: 'Reports & alerts',
        keywords: 'audit hash chain compliance csv cba iso20022 outbox alerts',
        icon: ShieldCheck,
        featureKey: 'MENU_OPS_AUDIT_REPORTS',
      },
    ],
  },
  {
    group: 'Governance & Settings',
    items: [
      {
        id: 'admin',
        label: 'Company settings',
        keywords: 'corporate admin modules flags features users rbac policies departments',
        icon: SlidersHorizontal,
      },
      {
        id: 'identity',
        label: 'Security',
        keywords: 'oidc mfa totp passkey sessions step-up security',
        icon: KeyRound,
        featureKey: 'MENU_IDENTITY_MFA',
      },
      {
        id: 'specs',
        label: 'Documentation',
        keywords: 'architecture specs documentation microservices',
        icon: BookOpen,
        featureKey: 'MENU_ARCHITECTURE_SPECS',
      },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

export function hasFeatureEnabled(
  flags: CorporateFeatureFlag[] | undefined,
  key: CorporateFeatureKey,
): boolean {
  if (!flags || flags.length === 0) return true;
  const entry = flags.find((f) => f.featureKey === key);
  if (!entry) return true;
  if (!entry.enabled) return false;
  if (entry.parentFeatureKey) {
    const parent = flags.find((f) => f.featureKey === entry.parentFeatureKey);
    if (parent && !parent.enabled) return false;
  }
  return true;
}

export function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null);
  const [corporateId, setCorporateId] = useState<string>('corp-gulf');
  const [actorId, setActorId] = useState<string>('usr-maker-1');
  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('treasury');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [menuSearch, setMenuSearch] = useState('');
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [alertsDrawerOpen, setAlertsDrawerOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [pendingErpDraft,setPendingErpDraft]=useState<ErpDraft|null>(null);
  const [pendingParsedDraft, setPendingParsedDraft] = useState<ParsedPaymentDraft | null>(null);
  const [liveAlerts, setLiveAlerts] = useState<NotificationAlert[]>([]);
  const [unreadAlertsCount, setUnreadAlertsCount] = useState<number>(0);
  const [sseConnected, setSseConnected] = useState<boolean>(false);

  const loadWorkspace = useCallback(async (corp: string, actor: string) => {
    const [ws] = await Promise.all([
      fetchWorkspace(corp, actor),
      fetchBffTreasuryOverview(corp, actor),
    ]);
    setWorkspace(ws);
    if (ws.notifications) {
      setLiveAlerts(ws.notifications.notifications);
      setUnreadAlertsCount(ws.notifications.unreadCount);
    }
    return ws;
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      setLoading(true);
      try {
        const boot = await fetchBootstrap();
        if (!active) return;
        setBootstrap(boot);
        const firstCorp = boot.corporates[0]?.id ?? 'corp-gulf';
        const firstMember =
          boot.members.find((m) => m.corporateId === firstCorp)?.id ?? 'usr-maker-1';
        setCorporateId(firstCorp);
        setActorId(firstMember);
        await issueBffSessionToken(firstCorp, firstMember);
        const [ws] = await Promise.all([
          fetchWorkspace(firstCorp, firstMember),
          fetchBffTreasuryOverview(firstCorp, firstMember),
        ]);
        if (active) {
          setWorkspace(ws);
          if (ws.notifications) {
            setLiveAlerts(ws.notifications.notifications);
            setUnreadAlertsCount(ws.notifications.unreadCount);
          }
        }
      } catch (err) {
        if (active) {
          setBanner({
            kind: 'error',
            text: apiErrorMessage(err, 'Could not initialize CIB Nexus workspace.'),
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (loading || !corporateId || !actorId) return;
    const unsubscribe = subscribeNotificationStream(corporateId, actorId, {
      onStatusChange: (connected) => setSseConnected(connected),
      onAlert: (alert) => {
        setLiveAlerts((prev) => {
          if (prev.some((a) => a.id === alert.id)) return prev;
          return [alert, ...prev].slice(0, 60);
        });
        setUnreadAlertsCount((prev) => prev + 1);
      },
    });
    return () => {
      unsubscribe();
    };
  }, [actorId, corporateId, loading]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
        setAlertsDrawerOpen(false);
        setCopilotOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const featureFlags = workspace?.featureFlags;

  const isNavTabEnabled = useCallback(
    (tab: NavTab): boolean => {
      const meta = ALL_NAV_ITEMS.find((item) => item.id === tab);
      if (!meta?.featureKey) return true;
      return hasFeatureEnabled(featureFlags, meta.featureKey);
    },
    [featureFlags],
  );

  // Redirect cleanly if an active menu is disabled by corporate DB flag change or entity switch
  useEffect(() => {
    if (!workspace) return;
    if (!isNavTabEnabled(activeTab)) {
      const meta = ALL_NAV_ITEMS.find((item) => item.id === activeTab);
      setActiveTab('treasury');
      setBanner({
        kind: 'success',
        text: `"${meta?.label ?? activeTab}" is disabled for ${workspace.corporate.name}. Redirected to Home.`,
      });
    }
  }, [activeTab, isNavTabEnabled, workspace]);

  async function handleCorporateChange(nextCorpId: string) {
    if (!bootstrap) return;
    const defaultActor =
      bootstrap.members.find((m) => m.corporateId === nextCorpId)?.id ?? '';
    setWorkspace(null);
    setCopilotOpen(false);
    setPendingParsedDraft(null);setPendingErpDraft(null);
    setCorporateId(nextCorpId);
    setActorId(defaultActor);
    setBanner(null);
    try {
      await issueBffSessionToken(nextCorpId, defaultActor);
      await loadWorkspace(nextCorpId, defaultActor);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: apiErrorMessage(err, 'Failed to switch corporate entity.'),
      });
    }
  }

  async function handleActorChange(nextActorId: string) {
    setWorkspace(null);
    setCopilotOpen(false);
    setPendingParsedDraft(null);setPendingErpDraft(null);
    setActorId(nextActorId);
    setBanner(null);
    try {
      await issueBffSessionToken(corporateId, nextActorId);
      await loadWorkspace(corporateId, nextActorId);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: apiErrorMessage(err, 'Failed to switch corporate persona.'),
      });
    }
  }

  const refreshWorkspace = useCallback(async () => {
    const [boot] = await Promise.all([fetchBootstrap(), loadWorkspace(corporateId, actorId)]);
    setBootstrap(boot);
  }, [actorId, corporateId, loadWorkspace]);

  const notify = useCallback((kind: 'success' | 'error', text: string) => {
    setBanner({ kind, text });
  }, []);

  const navigateSafely = useCallback(
    (tab: NavTab) => {
      if (!isNavTabEnabled(tab)) {
        const meta = ALL_NAV_ITEMS.find((item) => item.id === tab);
        setBanner({
          kind: 'error',
          text: `"${meta?.label ?? tab}" is currently disabled for this corporate entity.`,
        });
        return;
      }
      setActiveTab(tab);
      setMobileNavOpen(false);
    },
    [isNavTabEnabled],
  );

  async function handleMarkAlertRead(alertId: string) {
    try {
      await markNotificationReadApi(corporateId, actorId, alertId);
      setLiveAlerts((prev) =>
        prev.map((a) => (a.id === alertId ? { ...a, read: true } : a)),
      );
      setUnreadAlertsCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      notify('error', apiErrorMessage(err, 'Could not mark alert read.'));
    }
  }

  async function handleMarkAllRead() {
    try {
      const res = await markAllNotificationsReadApi(corporateId, actorId);
      setLiveAlerts(res.notifications);
      setUnreadAlertsCount(res.unreadCount);
    } catch (err) {
      notify('error', apiErrorMessage(err, 'Could not mark alerts read.'));
    }
  }

  const visibleGroups = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    return NAV_GROUPS.map((group) => ({
      group: group.group,
      items: group.items.filter((item) => {
        if (!isNavTabEnabled(item.id)) return false;
        if (!q) return true;
        return (
          item.label.toLowerCase().includes(q) ||
          item.keywords.toLowerCase().includes(q) ||
          group.group.toLowerCase().includes(q)
        );
      }),
    })).filter((g) => g.items.length > 0);
  }, [isNavTabEnabled, menuSearch]);

  const corpMembers =
    bootstrap?.members.filter((m) => m.corporateId === corporateId) ??
    workspace?.corpMembers ??
    [];

  const activeNavMeta = ALL_NAV_ITEMS.find((n) => n.id === activeTab) ?? ALL_NAV_ITEMS[0];
  const pendingApprovalsCount = workspace?.kpis.pendingApprovalsCount ?? 0;

  const paymentsEnabled = hasFeatureEnabled(featureFlags, 'MENU_PAYMENTS');
  const copilotEnabled = hasFeatureEnabled(featureFlags, 'FEAT_AI_COPILOT_DRAWER');
  const opsEnabled = hasFeatureEnabled(featureFlags, 'MENU_OPS_AUDIT_REPORTS');
  const enabledMenuCount = ALL_NAV_ITEMS.filter((i) => isNavTabEnabled(i.id)).length;

  return (
    <div className="shell">
      {/* Mobile Backdrop */}
      <div
        className={`rail-backdrop ${mobileNavOpen ? 'open' : ''}`}
        aria-hidden="true"
        onClick={() => setMobileNavOpen(false)}
      />

      {/* Institutional Navy Navigation Rail */}
      <aside
        className={`rail ${mobileNavOpen ? 'open' : ''} ${sidebarCollapsed ? 'collapsed' : ''}`}
        aria-label="Primary navigation"
      >
        <div className="rail-brand">
          <div className="rail-brand-title">
            <div className="rail-wordmark rail-wordmark-full">CIB NEXUS</div>
            <div className="rail-wordmark-mini" title="CIB Nexus">
              CN
            </div>
            <div className="rail-subtitle">Corporate banking</div>
          </div>
          <button
            type="button"
            className="rail-close-btn"
            aria-label="Close navigation menu"
            onClick={() => setMobileNavOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        {/* Workspace Context Switcher (Top of Sidebar for Immediate Clarity) */}
        <div className="rail-context">
          <label className="rail-select-label">
            <span>Demo company</span>
            <select
              aria-label="Select Demo company"
              className="rail-select"
              value={corporateId}
              onChange={(e) => void handleCorporateChange(e.target.value)}
            >
              {(bootstrap?.corporates ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.baseCurrency})
                </option>
              ))}
            </select>
          </label>

          <label className="rail-select-label">
            <span>Demo role</span>
            <select
              aria-label="Select Active Persona"
              className="rail-select"
              value={actorId}
              onChange={(e) => void handleActorChange(e.target.value)}
            >
              {corpMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.role})
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Quick Menu Filter */}
        <div className="rail-search-wrap">
          <div style={{ position: 'relative' }}>
            <Search
              size={14}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#94a3b8',
                pointerEvents: 'none',
              }}
            />
            <input
              type="search"
              className="rail-search"
              aria-label="Filter navigation menus"
              placeholder="Find module..."
              value={menuSearch}
              onChange={(e) => setMenuSearch(e.target.value)}
            />
          </div>
        </div>

        {/* Grouped Domain Navigation */}
        <nav className="rail-nav">
          {visibleGroups.length === 0 ? (
            <div style={{ padding: '12px 10px', fontSize: 12.5, color: '#94a3b8' }}>
              No enabled modules match &ldquo;{menuSearch}&rdquo;.
            </div>
          ) : (
            visibleGroups.map((group) => (
              <div key={group.group} className="rail-group">
                <div className="rail-group-label">{group.group}</div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={item.label}
                      className={`rail-item ${activeTab === item.id ? 'active' : ''}`}
                      onClick={() => navigateSafely(item.id)}
                    >
                      <span className="rail-item-left">
                        <Icon size={16} style={{ flexShrink: 0, opacity: 0.9 }} />
                        <span className="rail-item-label">{item.label}</span>
                      </span>
                      {item.id === 'approvals' && pendingApprovalsCount > 0 && (
                        <span className="rail-count">{pendingApprovalsCount}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </nav>

        <div className="rail-footer-meta">
          <span>
            {enabledMenuCount} of {ALL_NAV_ITEMS.length} modules enabled
          </span>
          {(workspace?.actor.role === 'CORP_ADMIN' || workspace?.actor.role === 'TREASURER') && (
            <button
              type="button"
              onClick={() => navigateSafely('admin')}
              style={{
                background: 'none',
                border: 'none',
                color: '#93c5fd',
                fontSize: 11.5,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              Configure
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-btn mobile-menu-btn"
              aria-label="Open navigation menu"
              onClick={() => setMobileNavOpen((prev) => !prev)}
            >
              <Menu size={18} />
            </button>
            <button
              type="button"
              className="icon-btn desktop-collapse-btn"
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              onClick={() => setSidebarCollapsed((prev) => !prev)}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            </button>

            <div className="breadcrumb">
              <span className="breadcrumb-entity">
                {workspace?.corporate.name ?? 'Loading Entity...'}
              </span>
              <span className="breadcrumb-sep">/</span>
              <strong>{activeNavMeta.label}</strong>
              {workspace && (
                <span className="breadcrumb-actor">
                  · {workspace.actor.name} ({workspace.actor.role})
                </span>
              )}
            </div>
          </div>

          <div className="topbar-actions">
            {opsEnabled && (
              <button
                type="button"
                className="btn"
                aria-label="Open real-time alerts"
                onClick={() => setAlertsDrawerOpen(true)}
              >
                <Bell size={15} />
                <span className="btn-label-sm">Alerts</span>
                {unreadAlertsCount > 0 && (
                  <span className="tabular-nums" style={{ fontWeight: 600 }}>
                    ({unreadAlertsCount})
                  </span>
                )}
              </button>
            )}
            {paymentsEnabled && (
              <button
                type="button"
                className="btn"
                aria-label="Create new payment"
                onClick={() => navigateSafely('payments')}
              >
                <Plus size={15} />
                <span className="btn-label-sm">New Payment</span>
              </button>
            )}
            {copilotEnabled && (
              <button
                type="button"
                className="btn btn-primary"
                aria-label="Open Treasury Copilot"
                onClick={() => setCopilotOpen(true)}
              >
                <MessageSquare size={15} />
                <span className="btn-label-sm">Copilot</span>
              </button>
            )}
          </div>
        </header>

        <main className="viewport"><div className="demo-notice" role="note">Demo workspace • Synthetic data • No real funds or bank connectivity. Persona switching is for testing only.</div>
          {banner && (
            <div
              className={`banner ${banner.kind === 'error' ? 'banner-error' : 'banner-success'}`}
              role="status"
            >
              <span>{banner.text}</span>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', minHeight: 30, fontSize: 12 }}
                onClick={() => setBanner(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          {loading || !workspace || !bootstrap ? (
            <div className="surface">
              <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
                Loading corporate treasury workspace...
              </p>
            </div>
          ) : (
            <>
              {activeTab === 'treasury' && (
                <TreasuryHubView
                  workspace={workspace}
                  fxRates={bootstrap.fxRates}
                  onNavigate={(tab) => navigateSafely(tab)}
                  onOpenCopilot={() => {
                    if (copilotEnabled) setCopilotOpen(true);
                  }}
                />
              )}

              {activeTab === 'accounts' && (
                <AccountsVamView
                  workspace={workspace}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                />
              )}

              {(activeTab==='cash-plan'||activeTab==='statement'||activeTab==='erp-import')&&<DemoTreasuryWorkbench key={corporateId+':'+actorId+':'+activeTab} corporateId={corporateId} actorId={actorId} mode={activeTab==='cash-plan'?'cash':activeTab==='statement'?'statement':'erp'} onDraft={draft=>{setPendingParsedDraft(null);setPendingErpDraft(draft);navigateSafely('payments');}}/>}
              {activeTab === 'payments' && (
                <PaymentsFactoryView
                  workspace={workspace}
                  markets={bootstrap.markets}
                  aiConfigured={bootstrap.aiConfigured}
                  externalDraft={pendingParsedDraft}
                  externalErpDraft={pendingErpDraft}
                  onClearErpDraft={()=>setPendingErpDraft(null)}
                  onClearExternalDraft={() => setPendingParsedDraft(null)}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                  onNavigateApprovals={() => navigateSafely('approvals')}
                />
              )}

              {activeTab === 'liquidity' && (
                <LiquidityFxView
                  workspace={workspace}
                  fxRates={bootstrap.fxRates}
                  aiConfigured={bootstrap.aiConfigured}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                />
              )}

              {activeTab === 'trade' && (
                <TradeFinanceView
                  workspace={workspace}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                />
              )}

              {activeTab === 'approvals' && (
                <ApprovalQueueView
                  workspace={workspace}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                />
              )}

              {activeTab === 'admin' && (
                <CorporateAdminView
                  workspace={workspace}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                />
              )}

              {activeTab === 'identity' && (
                <IdentitySecurityView workspace={workspace} onNotify={notify} />
              )}

              {activeTab === 'ai' && (
                <AiIntelligenceView
                  workspace={workspace}
                  aiConfigured={bootstrap.aiConfigured}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                  onOpenPaymentDraft={(draft) => {
                    setPendingParsedDraft(draft);
                    navigateSafely('payments');
                  }}
                  onNavigateTab={(tab) => navigateSafely(tab)}
                />
              )}

              {activeTab === 'ops' && (
                <EnterpriseOpsView
                  workspace={workspace}
                  liveAlerts={liveAlerts}
                  sseConnected={sseConnected}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                  onSyncAlerts={(alerts, unreadCount) => {
                    setLiveAlerts(alerts);
                    setUnreadAlertsCount(unreadCount);
                  }}
                />
              )}

              {activeTab === 'specs' && <SpecsViewerView specs={bootstrap.specs} />}
            </>
          )}
        </main>
      </div>

      {/* Live Alerts Slide-Over Drawer (Accessible from Any View) */}
      {alertsDrawerOpen && workspace && (
        <div
          className="drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Live Corporate Alerts"
          onClick={() => setAlertsDrawerOpen(false)}
        >
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <div>
                <h2 style={{ fontSize: 16, fontWeight: 600 }}>Corporate Alert Feed</h2>
                <div className="meta-line" style={{ fontSize: 12, marginTop: 2 }}>
                  <span>{sseConnected ? 'Live stream active' : 'Reconnecting'}</span>
                  <span>·</span>
                  <span className="tabular-nums">{unreadAlertsCount} unread</span>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close alerts panel"
                onClick={() => setAlertsDrawerOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div
              style={{
                padding: '10px 20px',
                borderBottom: '1px solid var(--border-hairline)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <button
                type="button"
                className="btn"
                style={{ minHeight: 32, padding: '4px 12px', fontSize: 12 }}
                disabled={unreadAlertsCount === 0}
                onClick={() => void handleMarkAllRead()}
              >
                Mark All Read
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ minHeight: 32, padding: '4px 12px', fontSize: 12 }}
                onClick={() => {
                  setAlertsDrawerOpen(false);
                  navigateSafely('ops');
                }}
              >
                Alert Rules &amp; Audit →
              </button>
            </div>

            <div className="drawer-messages">
              {liveAlerts.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
                  No alerts recorded for {workspace.corporate.name} yet.
                </p>
              ) : (
                liveAlerts.map((alert) => (
                  <div
                    key={alert.id}
                    style={{
                      padding: 12,
                      border: '1px solid var(--border-hairline)',
                      borderRadius: 8,
                      background: alert.read ? 'var(--bg-surface)' : '#f8fbff',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                        alignItems: 'flex-start',
                      }}
                    >
                      <strong style={{ fontSize: 13 }}>{alert.title}</strong>
                      {!alert.read && (
                        <button
                          type="button"
                          className="btn"
                          style={{ minHeight: 26, padding: '2px 8px', fontSize: 11.5 }}
                          onClick={() => void handleMarkAlertRead(alert.id)}
                        >
                          Mark read
                        </button>
                      )}
                    </div>
                    <p style={{ margin: '4px 0 6px', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      {alert.message}
                    </p>
                    <div className="meta-line" style={{ fontSize: 11.5 }}>
                      <span>{alert.category}</span>
                      <span>·</span>
                      <span className="tabular-nums">{formatDateTime(alert.createdAt)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {workspace && bootstrap && copilotEnabled && (
        <CopilotDrawer
          key={workspace.corporate.id + ":" + workspace.actor.id}
          open={copilotOpen}
          onClose={() => setCopilotOpen(false)}
          corporate={workspace.corporate}
          actor={workspace.actor}
          aiConfigured={bootstrap.aiConfigured}
          onReviewProposal={(proposal: CopilotDraftProposal) => {
            if (proposal.kind === 'SWEEP') {
              navigateSafely('liquidity');
            } else {
              navigateSafely('payments');
            }
          }}
        />
      )}
    </div>
  );
}

export default App;
