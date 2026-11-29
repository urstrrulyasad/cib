import type { FxRate, WorkspacePayload } from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, formatMoney, statusClass, toUsd } from '../lib/format';

interface TreasuryHubViewProps {
  workspace: WorkspacePayload;
  fxRates: FxRate[];
  onNavigate: (tab: 'approvals' | 'payments' | 'liquidity' | 'accounts') => void;
  onOpenCopilot: () => void;
}

const CURRENCY_PALETTE = ['#0A2540', '#104C7E', '#2563EB', '#0EA5E9', '#64748B'];

export function TreasuryHubView({
  workspace,
  fxRates,
  onNavigate,
  onOpenCopilot,
}: TreasuryHubViewProps) {
  const { kpis, accounts, approvalRequests, payments, auditEvents } = workspace;

  // Aggregate cash by currency in USD equivalent for the custom SVG stacked bar
  const currencyTotalsMap = new Map<string, { currency: string; native: number; usd: number }>();
  for (const acc of accounts) {
    const usd = toUsd(acc.ledgerBalance, acc.currency, fxRates);
    const existing = currencyTotalsMap.get(acc.currency);
    if (existing) {
      existing.native += acc.ledgerBalance;
      existing.usd += usd;
    } else {
      currencyTotalsMap.set(acc.currency, { currency: acc.currency, native: acc.ledgerBalance, usd });
    }
  }
  const currencyTotals = Array.from(currencyTotalsMap.values()).sort((a, b) => b.usd - a.usd);
  const totalUsd = Math.max(
    1,
    currencyTotals.reduce((sum, item) => sum + item.usd, 0),
  );

  const pendingApprovals = approvalRequests.filter((r) => r.status === 'IN_REVIEW');
  const heldUsd = Math.max(0, Math.round((kpis.totalCashUsd - kpis.totalAvailableUsd) * 100) / 100);

  return (
    <>
      {/* 4-Column Consolidated Treasury KPI Strip */}
      <div className="kpi-grid">
        <div className="kpi-cell">
          <div className="kpi-label">Consolidated Ledger Cash</div>
          <div className="kpi-value">{formatMoney(kpis.totalCashUsd, 'USD')}</div>
          <div className="kpi-meta">
            {accounts.length} physical accounts · Base {workspace.corporate.baseCurrency}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Available Liquidity (USD Eq.)</div>
          <div className="kpi-value">{formatMoney(kpis.totalAvailableUsd, 'USD')}</div>
          <div className="kpi-meta">{formatMoney(heldUsd, 'USD')} reserved in approval holds</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Pending Workflow Approvals</div>
          <div className="kpi-value">{kpis.pendingApprovalsCount}</div>
          <div className="kpi-meta">
            {pendingApprovals.length > 0 ? (
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 10px', minHeight: 26, fontSize: 12, marginTop: 2 }}
                onClick={() => onNavigate('approvals')}
              >
                Review Inbox
              </button>
            ) : (
              'All workflows settled'
            )}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Active Virtual Accounts (VAM)</div>
          <div className="kpi-value">{kpis.activeVamCount}</div>
          <div className="kpi-meta">Auto-reconciled sub-ledger nodes</div>
        </div>
      </div>

      {/* Multi-Currency Concentration Bar + Quick Actions */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Global Multi-Currency Liquidity Concentration</h2>
            <p className="surface-sub">
              Real-time consolidated USD-equivalent position across operating and Nostro pools
            </p>
          </div>
          <div className="topbar-actions">
            <button type="button" className="btn" onClick={() => onNavigate('liquidity')}>
              Liquidity &amp; FX
            </button>
            <button type="button" className="btn btn-primary" onClick={onOpenCopilot}>
              Ask Treasury Copilot
            </button>
          </div>
        </div>

        {/* Clean SVG Stacked Allocation Strip */}
        <svg
          width="100%"
          height="18"
          viewBox="0 0 1000 18"
          preserveAspectRatio="none"
          role="img"
          aria-label="Multi-currency liquidity distribution"
          style={{ borderRadius: 4, overflow: 'hidden', display: 'block', background: '#F1F5F9' }}
        >
          {(() => {
            let offset = 0;
            return currencyTotals.map((item, idx) => {
              const width = Math.max(4, (item.usd / totalUsd) * 1000);
              const rect = (
                <rect
                  key={item.currency}
                  x={offset}
                  y={0}
                  width={width}
                  height={18}
                  fill={CURRENCY_PALETTE[idx % CURRENCY_PALETTE.length]}
                />
              );
              offset += width;
              return rect;
            });
          })()}
        </svg>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 12,
            marginTop: 14,
          }}
        >
          {currencyTotals.map((item, idx) => {
            const pct = Math.round((item.usd / totalUsd) * 1000) / 10;
            return (
              <div
                key={item.currency}
                style={{
                  padding: '8px 12px',
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 6,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <div className="meta-line" style={{ fontSize: 12 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: CURRENCY_PALETTE[idx % CURRENCY_PALETTE.length],
                      display: 'inline-block',
                    }}
                  />
                  <strong style={{ color: 'var(--text-primary)' }}>{item.currency}</strong>
                  <span>· {pct}%</span>
                </div>
                <div className="tabular-nums" style={{ fontSize: 14, fontWeight: 600 }}>
                  {formatMoney(item.native, item.currency)}
                </div>
                <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  ≈ {formatCompactUsd(item.usd)} USD
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Split: Operating Accounts Snapshot & Pending Approval Queue */}
      <div className="grid-sidebar-split">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Operating &amp; Concentration Accounts</h2>
              <p className="surface-sub">Physical ledger balances and intraday reservation holds</p>
            </div>
            <button type="button" className="btn" onClick={() => onNavigate('accounts')}>
              Manage VAM
            </button>
          </div>
          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Bank / Country</th>
                  <th>CCY</th>
                  <th className="num">Ledger</th>
                  <th className="num">Available</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => (
                  <tr key={acc.id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{acc.name}</div>
                      <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {acc.iban}
                      </div>
                    </td>
                    <td>
                      <div>{acc.bankName}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {acc.country} · {acc.accountType.replace(/_/g, ' ')}
                      </div>
                    </td>
                    <td className="tabular-nums">{acc.currency}</td>
                    <td className="num">{formatMoney(acc.ledgerBalance, acc.currency)}</td>
                    <td className="num">{formatMoney(acc.availableBalance, acc.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Pending Maker-Checker Queue</h2>
              <p className="surface-sub">
                Active actor: {workspace.actor.name} ({workspace.actor.role})
              </p>
            </div>
            <button type="button" className="btn" onClick={() => onNavigate('approvals')}>
              Open Queue
            </button>
          </div>
          {pendingApprovals.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>
              No workflows currently awaiting authorization.
            </p>
          ) : (
            <div className="list-rows">
              {pendingApprovals.slice(0, 5).map((req) => (
                <div key={req.id} className="list-row">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 13 }}>{req.summary}</div>
                    <div className="meta-line" style={{ marginTop: 4 }}>
                      <span>{req.domain}</span>
                      <span>· Stage {req.currentStageOrder}/{req.stages.length}</span>
                      <span>· Maker: {req.makerName}</span>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div className="tabular-nums" style={{ fontWeight: 600, fontSize: 13 }}>
                      {formatCompactUsd(req.amountUsdEq)}
                    </div>
                    <div className={`status-text ${statusClass(req.status)}`}>IN REVIEW</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent Payments & Audit Feed */}
      <div className="grid-2">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Recent Payment Instructions</h2>
              <p className="surface-sub">Latest domestic, cross-border, and payroll orders</p>
            </div>
            <button type="button" className="btn" onClick={() => onNavigate('payments')}>
              Payments Factory
            </button>
          </div>
          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Beneficiary</th>
                  <th>Corridor</th>
                  <th className="num">Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {payments.slice(0, 5).map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{p.beneficiaryName}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {p.aiRiskDossier
                          ? `AI Risk ${p.aiRiskDossier.riskScore}/100 · ${p.aiRiskDossier.sanctionsStatus}`
                          : p.type}
                      </div>
                    </td>
                    <td className="tabular-nums">
                      {p.fromCountry} → {p.toCountry}
                    </td>
                    <td className="num">{formatMoney(p.amount, p.currency)}</td>
                    <td>
                      <span className={`status-text ${statusClass(p.status)}`}>
                        {p.status.replace(/_/g, ' ')}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Immutable Business Audit Stream</h2>
              <p className="surface-sub">Correlation-traced domain state transitions</p>
            </div>
          </div>
          <div className="list-rows">
            {auditEvents.slice(0, 5).map((evt) => (
              <div key={evt.id} className="list-row">
                <div>
                  <div style={{ fontWeight: 500, fontSize: 13 }}>{evt.summary}</div>
                  <div className="meta-line" style={{ marginTop: 2 }}>
                    <span>{evt.action}</span>
                    <span>· {evt.actorName}</span>
                    <span>· {formatDateTime(evt.createdAt)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
