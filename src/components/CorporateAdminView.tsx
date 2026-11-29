import { useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import { createApprovalPolicy } from '../lib/cib-api';
import type { ApprovalPolicy, WorkspacePayload } from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, statusClass } from '../lib/format';

interface CorporateAdminViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function CorporateAdminView({
  workspace,
  onRefresh,
  onNotify,
}: CorporateAdminViewProps) {
  const { corporate, corpMembers, approvalPolicies, auditEvents, actor } = workspace;

  const [policyName, setPolicyName] = useState('');
  const [domain, setDomain] = useState<ApprovalPolicy['domain']>('PAYMENT');
  const [minAmountUsd, setMinAmountUsd] = useState('50000');
  const [maxAmountUsd, setMaxAmountUsd] = useState('250000');
  const [twoStage, setTwoStage] = useState(true);
  const [creating, setCreating] = useState(false);

  async function handleCreatePolicy(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const created = await createApprovalPolicy(corporate.id, actor.id, {
        name: policyName.trim(),
        domain,
        minAmountUsd: Number(minAmountUsd) || 0,
        maxAmountUsd: maxAmountUsd.trim() === '' ? null : Number(maxAmountUsd),
        twoStage,
      });
      await onRefresh();
      setPolicyName('');
      onNotify('success', `Approval policy "${created.name}" activated.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not create approval policy.'));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <div className="grid-2">
        {/* Corporate Entity & Members */}
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">{corporate.name} — Role Entitlements</h2>
              <p className="surface-sub">
                CIF {corporate.cifReference} · Country {corporate.country} · Base{' '}
                {corporate.baseCurrency}
              </p>
            </div>
            <span className={`status-text ${statusClass(corporate.status)}`}>
              {corporate.status}
            </span>
          </div>
          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Role</th>
                  <th className="num">Approval Limit</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {corpMembers.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{m.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {m.title} · {m.email}
                      </div>
                    </td>
                    <td style={{ fontWeight: 600 }}>{m.role}</td>
                    <td className="num">{formatCompactUsd(m.approvalLimitUsd)}</td>
                    <td>
                      <span className={`status-text ${statusClass(m.status)}`}>{m.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Approval Matrix Configuration */}
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Add Approval Matrix Policy</h2>
              <p className="surface-sub">
                Requires CORP_ADMIN or TREASURER role · Applied immediately by Central Approval
                Engine
              </p>
            </div>
          </div>
          <form onSubmit={handleCreatePolicy} className="form-grid">
            <div className="form-field full">
              <label htmlFor="pol-name">Policy Name</label>
              <input
                id="pol-name"
                required
                placeholder="e.g., Executive Cross-Border Wire Tier"
                value={policyName}
                onChange={(e) => setPolicyName(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="pol-domain">Target Domain</label>
              <select
                id="pol-domain"
                value={domain}
                onChange={(e) => setDomain(e.target.value as ApprovalPolicy['domain'])}
              >
                <option value="ALL">ALL Domains</option>
                <option value="PAYMENT">PAYMENT</option>
                <option value="LIQUIDITY_SWEEP">LIQUIDITY_SWEEP</option>
                <option value="TRADE_LC">TRADE_LC</option>
                <option value="TRADE_BG">TRADE_BG</option>
                <option value="VAM_STRUCTURE">VAM_STRUCTURE</option>
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="pol-stages">Workflow Depth</label>
              <select
                id="pol-stages"
                value={twoStage ? '2' : '1'}
                onChange={(e) => setTwoStage(e.target.value === '2')}
              >
                <option value="1">1 Stage (Checker Only)</option>
                <option value="2">2 Stages (Checker → Treasurer)</option>
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="pol-min">Min Amount (USD)</label>
              <input
                id="pol-min"
                type="number"
                min="0"
                value={minAmountUsd}
                onChange={(e) => setMinAmountUsd(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="pol-max">Max Amount (USD, blank = unlimited)</label>
              <input
                id="pol-max"
                type="number"
                min="0"
                value={maxAmountUsd}
                onChange={(e) => setMaxAmountUsd(e.target.value)}
              />
            </div>
            <div className="form-field full">
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? 'Creating Policy...' : 'Activate Matrix Rule'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Active Matrix Rules */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Configured Approval Matrix Rules</h2>
            <p className="surface-sub">
              Evaluated dynamically across all microservices via the Approval Starter SDK
            </p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="cib-table">
            <thead>
              <tr>
                <th>Policy Name</th>
                <th>Domain</th>
                <th className="num">Min USD</th>
                <th className="num">Max USD</th>
                <th>Stage Routing</th>
              </tr>
            </thead>
            <tbody>
              {approvalPolicies.map((pol) => (
                <tr key={pol.id}>
                  <td style={{ fontWeight: 500 }}>{pol.name}</td>
                  <td>{pol.domain}</td>
                  <td className="num">{formatCompactUsd(pol.minAmountUsd)}</td>
                  <td className="num">
                    {pol.maxAmountUsd === null ? 'Unlimited' : formatCompactUsd(pol.maxAmountUsd)}
                  </td>
                  <td>
                    {pol.stages
                      .map((s) => `${s.stageOrder}. ${s.stageName} (${s.requiredRole})`)
                      .join(' → ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Full Correlation-Traced Audit Log */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Regulatory Audit &amp; Compliance Trail</h2>
            <p className="surface-sub">Append-only domain events tagged with X-Correlation-ID</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="cib-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Summary</th>
                <th>Correlation ID</th>
              </tr>
            </thead>
            <tbody>
              {auditEvents.map((evt) => (
                <tr key={evt.id}>
                  <td className="tabular-nums" style={{ fontSize: 12 }}>
                    {formatDateTime(evt.createdAt)}
                  </td>
                  <td>{evt.actorName}</td>
                  <td className="tabular-nums" style={{ fontSize: 12, fontWeight: 600 }}>
                    {evt.action}
                  </td>
                  <td>{evt.summary}</td>
                  <td className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {evt.correlationId}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
