import { useCallback, useEffect, useState } from 'react';
import { Menu, MessageSquare, Plus } from 'lucide-react';
import { AccountsVamView } from './components/AccountsVamView';
import { ApprovalQueueView } from './components/ApprovalQueueView';
import { CopilotDrawer } from './components/CopilotDrawer';
import { CorporateAdminView } from './components/CorporateAdminView';
import { IdentitySecurityView } from './components/IdentitySecurityView';
import { LiquidityFxView } from './components/LiquidityFxView';
import { PaymentsFactoryView } from './components/PaymentsFactoryView';
import { SpecsViewerView } from './components/SpecsViewerView';
import { TradeFinanceView } from './components/TradeFinanceView';
import { TreasuryHubView } from './components/TreasuryHubView';
import { apiErrorMessage } from './lib/api-error';
import {
  fetchBffTreasuryOverview,
  fetchBootstrap,
  fetchWorkspace,
  issueBffSessionToken,
} from './lib/cib-api';
import type { BootstrapPayload, WorkspacePayload } from './lib/cib-types';

type NavTab =
  | 'treasury'
  | 'accounts'
  | 'payments'
  | 'liquidity'
  | 'trade'
  | 'approvals'
  | 'admin'
  | 'identity'
  | 'specs';

const NAV_ITEMS: Array<{ id: NavTab; num: string; label: string }> = [
  { id: 'treasury', num: '01.', label: 'Treasury Hub' },
  { id: 'accounts', num: '02.', label: 'Accounts & VAM' },
  { id: 'payments', num: '03.', label: 'Payments Factory' },
  { id: 'liquidity', num: '04.', label: 'Liquidity & FX' },
  { id: 'trade', num: '05.', label: 'Trade Finance' },
  { id: 'approvals', num: '06.', label: 'Approval Queue' },
  { id: 'admin', num: '07.', label: 'Admin & Audit' },
  { id: 'identity', num: '08.', label: 'Identity & MFA' },
  { id: 'specs', num: '09.', label: 'Architecture Plan' },
];

export function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null);
  const [corporateId, setCorporateId] = useState<string>('corp-gulf');
  const [actorId, setActorId] = useState<string>('usr-maker-1');
  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('treasury');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const loadWorkspace = useCallback(async (corp: string, actor: string) => {
    const [ws] = await Promise.all([
      fetchWorkspace(corp, actor),
      fetchBffTreasuryOverview(corp, actor),
    ]);
    setWorkspace(ws);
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
        if (active) setWorkspace(ws);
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

  async function handleCorporateChange(nextCorpId: string) {
    if (!bootstrap) return;
    const defaultActor =
      bootstrap.members.find((m) => m.corporateId === nextCorpId)?.id ?? '';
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

  const corpMembers =
    bootstrap?.members.filter((m) => m.corporateId === corporateId) ??
    workspace?.corpMembers ??
    [];

  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];
  const pendingApprovalsCount = workspace?.kpis.pendingApprovalsCount ?? 0;

  return (
    <div className="shell">
      {/* Institutional Navy Navigation Rail */}
      <aside className={`rail ${mobileNavOpen ? 'open' : ''}`} aria-label="Primary navigation">
        <div className="rail-brand">
          <div className="rail-wordmark">CIB NEXUS</div>
          <div className="rail-subtitle">Institutional Transaction Banking</div>
        </div>

        <nav className="rail-nav">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rail-item ${activeTab === item.id ? 'active' : ''}`}
              onClick={() => {
                setActiveTab(item.id);
                setMobileNavOpen(false);
              }}
            >
              <span className="rail-item-left">
                <span className="tabular-nums" style={{ opacity: 0.72, fontSize: 12 }}>
                  {item.num}
                </span>
                <span>{item.label}</span>
              </span>
              {item.id === 'approvals' && pendingApprovalsCount > 0 && (
                <span className="rail-count">{pendingApprovalsCount}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="rail-footer">
          <label className="rail-select-label">
            <span>Corporate Entity</span>
            <select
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
            <span>Active Persona (Maker / Checker)</span>
            <select
              className="rail-select"
              value={actorId}
              onChange={(e) => void handleActorChange(e.target.value)}
            >
              {corpMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} — {m.role}
                </option>
              ))}
            </select>
          </label>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              aria-label="Toggle navigation menu"
              onClick={() => setMobileNavOpen((prev) => !prev)}
            >
              <Menu size={18} />
            </button>
            <div className="breadcrumb">
              <span>{workspace?.corporate.name ?? 'Loading Entity...'}</span>
              <span>/</span>
              <strong>{activeNavMeta.label}</strong>
              {workspace && (
                <span>
                  · {workspace.actor.name} ({workspace.actor.role})
                </span>
              )}
            </div>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="btn"
              onClick={() => setActiveTab('payments')}
            >
              <Plus size={15} />
              <span>New Payment</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setCopilotOpen(true)}
            >
              <MessageSquare size={15} />
              <span>Treasury Copilot</span>
            </button>
          </div>
        </header>

        <main className="viewport">
          {banner && (
            <div
              className={`banner ${banner.kind === 'error' ? 'banner-error' : 'banner-success'}`}
              role="status"
            >
              <span>{banner.text}</span>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 10px', minHeight: 26, fontSize: 12 }}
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
                  onNavigate={(tab) => setActiveTab(tab)}
                  onOpenCopilot={() => setCopilotOpen(true)}
                />
              )}

              {activeTab === 'accounts' && (
                <AccountsVamView
                  workspace={workspace}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                />
              )}

              {activeTab === 'payments' && (
                <PaymentsFactoryView
                  workspace={workspace}
                  markets={bootstrap.markets}
                  aiConfigured={bootstrap.aiConfigured}
                  onRefresh={refreshWorkspace}
                  onNotify={notify}
                  onNavigateApprovals={() => setActiveTab('approvals')}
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

              {activeTab === 'specs' && <SpecsViewerView specs={bootstrap.specs} />}
            </>
          )}
        </main>
      </div>

      {workspace && bootstrap && (
        <CopilotDrawer
          open={copilotOpen}
          onClose={() => setCopilotOpen(false)}
          corporate={workspace.corporate}
          actor={workspace.actor}
          aiConfigured={bootstrap.aiConfigured}
        />
      )}
    </div>
  );
}

export default App;
