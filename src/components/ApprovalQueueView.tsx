import { useEffect, useState } from 'react';
import { ApiHttpError, apiErrorMessage } from '../lib/api-error';
import {
  createApprovalDelegationApi,
  decideApproval,
  issueStepUpChallenge,
  revokeApprovalDelegationApi,
  sweepExpiredApprovalsApi,
  verifyApprovalCallbackApi,
  verifyStepUpChallenge,
} from '../lib/cib-api';
import type { ApprovalDomain, ApprovalRequest, WorkspacePayload } from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, formatMoney, riskLabel, statusClass } from '../lib/format';

interface ApprovalQueueViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function ApprovalQueueView({ workspace, onRefresh, onNotify }: ApprovalQueueViewProps) {
  const { approvalRequests, approvalDelegations = [], corpMembers, corporate, actor } = workspace;
  const [filter, setFilter] = useState<'IN_REVIEW' | 'EXPIRED_OR_REJECTED' | 'ALL'>('IN_REVIEW');
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);

  const [pendingStepUp, setPendingStepUp] = useState<{
    req: ApprovalRequest;
    action: 'APPROVE' | 'REJECT';
    challengeId: string;
  } | null>(null);
  const [stepUpTotp, setStepUpTotp] = useState('');

  // Delegation form state
  const delegateCandidates = corpMembers.filter((m) => m.id !== actor.id && m.status === 'ACTIVE');
  const [delegateId, setDelegateId] = useState(delegateCandidates[0]?.id ?? '');
  const [delegateDomain, setDelegateDomain] = useState<ApprovalDomain | 'ALL'>('ALL');
  const [delegateMaxUsd, setDelegateMaxUsd] = useState('50000');
  const [delegateHours, setDelegateHours] = useState('24');
  const [delegating, setDelegating] = useState(false);

  useEffect(() => {
    setDelegateId(corpMembers.find((m) => m.id !== actor.id && m.status === 'ACTIVE')?.id ?? '');
  }, [corporate.id, actor.id]);

  const expiredOrRejectedCount = approvalRequests.filter(
    (r) => r.status === 'EXPIRED' || r.status === 'REJECTED',
  ).length;

  const visibleRequests =
    filter === 'IN_REVIEW'
      ? approvalRequests.filter((r) => r.status === 'IN_REVIEW')
      : filter === 'EXPIRED_OR_REJECTED'
        ? approvalRequests.filter((r) => r.status === 'EXPIRED' || r.status === 'REJECTED')
        : approvalRequests;

  async function handleDecision(
    req: ApprovalRequest,
    action: 'APPROVE' | 'REJECT',
    stepUpId?: string,
  ) {
    setBusyId(req.id);
    try {
      const updated = await decideApproval(
        corporate.id,
        actor.id,
        req.id,
        action,
        (comments[req.id] ?? '').trim(),
        stepUpId,
      );
      setPendingStepUp(null);
      setStepUpTotp('');
      await onRefresh();
      const stageCfg = updated.stages.find((s) => s.stageOrder === updated.currentStageOrder);
      const stageVotes = updated.decisions.filter(
        (d) => d.stageOrder === updated.currentStageOrder && d.action === 'APPROVE',
      ).length;
      onNotify(
        'success',
        updated.status === 'IN_REVIEW'
          ? `Stage ${updated.currentStageOrder} progress (${stageVotes}/${stageCfg?.minQuorum ?? 1} quorum) recorded for ${updated.id}.`
          : `Workflow ${updated.id} marked ${updated.status}. Signed callback synchronized.`,
      );
    } catch (err) {
      const msg = apiErrorMessage(err, 'Approval decision rejected by policy engine.');
      if (err instanceof ApiHttpError && err.status === 403 && msg.includes('Step-up MFA')) {
        try {
          const ch = await issueStepUpChallenge(corporate.id, actor.id, 'HIGH_VALUE_APPROVAL');
          setPendingStepUp({ req, action, challengeId: ch.id });
          onNotify('error', 'Step-up MFA verification required for this approval action.');
        } catch (chErr) {
          onNotify('error', apiErrorMessage(chErr, msg));
        }
      } else {
        onNotify('error', msg);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmStepUp(usePasskey: boolean) {
    if (!pendingStepUp) return;
    setBusyId(pendingStepUp.req.id);
    try {
      await verifyStepUpChallenge(corporate.id, actor.id, {
        challengeId: pendingStepUp.challengeId,
        totpCode: usePasskey ? undefined : stepUpTotp,
        usePasskey,
      });
      await handleDecision(pendingStepUp.req, pendingStepUp.action, pendingStepUp.challengeId);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Step-up MFA verification failed.'));
      setBusyId(null);
    }
  }

  async function handleSweepExpired() {
    setSweeping(true);
    try {
      const res = await sweepExpiredApprovalsApi(corporate.id, actor.id);
      await onRefresh();
      onNotify(
        'success',
        res.expiredCount > 0
          ? `SLA sweep expired ${res.expiredCount} overdue workflow(s) and released holds.`
          : 'SLA sweep complete: no overdue approval workflows found.',
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'SLA expiry sweep failed.'));
    } finally {
      setSweeping(false);
    }
  }

  async function handleVerifyCallback(req: ApprovalRequest) {
    setBusyId(req.id);
    try {
      const res = await verifyApprovalCallbackApi(corporate.id, actor.id, req.id);
      await onRefresh();
      onNotify(
        'success',
        `HMAC signature and canonical SHA-256 digest verified for ${res.approvalId}.`,
      );
    } catch (err) {
      await onRefresh();
      onNotify('error', apiErrorMessage(err, 'Callback cryptographic verification failed.'));
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateDelegation(e: React.FormEvent) {
    e.preventDefault();
    if (!delegateId) return;
    setDelegating(true);
    try {
      const created = await createApprovalDelegationApi(corporate.id, actor.id, {
        delegateId,
        domain: delegateDomain,
        maxAmountUsd: Number(delegateMaxUsd) || 0,
        durationHours: Number(delegateHours) || 24,
      });
      await onRefresh();
      onNotify(
        'success',
        `Delegated ${created.domain} authority up to ${formatCompactUsd(created.maxAmountUsd)} to ${created.delegateName}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not grant approval delegation.'));
    } finally {
      setDelegating(false);
    }
  }

  async function handleRevokeDelegation(delegationId: string) {
    setBusyId(delegationId);
    try {
      await revokeApprovalDelegationApi(corporate.id, actor.id, delegationId);
      await onRefresh();
      onNotify('success', `Delegation ${delegationId} revoked.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not revoke delegation.'));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Central Reusable Approval Engine</h2>
            <p className="surface-sub">
              Active Persona: <strong>{actor.name}</strong> ({actor.role} · Limit{' '}
              {formatCompactUsd(actor.approvalLimitUsd)}) — Frozen Policy Snapshots, Multi-Stage
              Quorum, SLA Expiry &amp; HMAC-Signed Callbacks
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              disabled={sweeping}
              onClick={() => void handleSweepExpired()}
            >
              {sweeping ? 'Sweeping...' : 'Sweep Expired SLAs'}
            </button>
            <div className="segmented" role="tablist" aria-label="Approval filter">
              <button
                type="button"
                className={filter === 'IN_REVIEW' ? 'active' : ''}
                onClick={() => setFilter('IN_REVIEW')}
              >
                Pending ({approvalRequests.filter((r) => r.status === 'IN_REVIEW').length})
              </button>
              <button
                type="button"
                className={filter === 'EXPIRED_OR_REJECTED' ? 'active' : ''}
                onClick={() => setFilter('EXPIRED_OR_REJECTED')}
              >
                Expired / Rejected ({expiredOrRejectedCount})
              </button>
              <button
                type="button"
                className={filter === 'ALL' ? 'active' : ''}
                onClick={() => setFilter('ALL')}
              >
                All History ({approvalRequests.length})
              </button>
            </div>
          </div>
        </div>

        {visibleRequests.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>
            No workflow items match the current filter.
          </p>
        ) : (
          <div className="list-rows">
            {visibleRequests.map((req) => {
              const effectiveStages = req.policySnapshot?.stages?.length
                ? req.policySnapshot.stages
                : req.stages;
              const currentStage = effectiveStages.find(
                (s) => s.stageOrder === req.currentStageOrder,
              );
              const isMakerSelf = req.makerId === actor.id;
              const hasActiveDelegation = approvalDelegations.some(
                (d) =>
                  d.active &&
                  d.delegateId === actor.id &&
                  (d.domain === 'ALL' || d.domain === req.domain) &&
                  req.amountUsdEq <= d.maxAmountUsd &&
                  new Date(d.expiresAt).getTime() > Date.now(),
              );
              const roleMatches =
                !currentStage ||
                actor.role === currentStage.requiredRole ||
                (currentStage.requiredRole === 'CHECKER' && actor.role === 'TREASURER') ||
                actor.role === 'CORP_ADMIN' ||
                hasActiveDelegation;
              const isFinalStage = req.currentStageOrder === effectiveStages.length;
              const withinLimit = !isFinalStage || actor.approvalLimitUsd >= req.amountUsdEq || hasActiveDelegation;

              return (
                <div
                  key={req.id}
                  style={{
                    padding: '16px 0',
                    borderBottom: '1px solid var(--border-hairline)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 16,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 15 }}>{req.summary}</div>
                      <div className="meta-line" style={{ marginTop: 4, flexWrap: 'wrap' }}>
                        <span className="tabular-nums">{req.id}</span>
                        <span>· Domain: {req.domain}</span>
                        <span>
                          · Frozen Snapshot: {req.policySnapshot?.policyName ?? req.policyName}
                        </span>
                        <span>· Maker: {req.makerName}</span>
                        <span>· SLA Cut-off: {formatDateTime(req.expiresAt)}</span>
                      </div>
                      <div
                        className="meta-line tabular-nums"
                        style={{ marginTop: 3, fontSize: 11.5, color: 'var(--text-muted)' }}
                      >
                        <span>SHA-256: {req.payloadHash.slice(0, 16)}…</span>
                        {req.decisionSignature && (
                          <span>· HMAC Sig: {req.decisionSignature.slice(0, 14)}…</span>
                        )}
                        {req.callbackVerified && (
                          <span className="status-text status-nominal">· Callback Digest Verified</span>
                        )}
                        {req.tamperDetected && (
                          <span className="status-text status-danger">
                            · SECURITY TAMPER DETECTED
                          </span>
                        )}
                      </div>
                    </div>

                    <div style={{ textAlign: 'right' }}>
                      <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 600 }}>
                        {formatMoney(req.amount, req.currency)}
                      </div>
                      <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        ≈ {formatCompactUsd(req.amountUsdEq)} USD
                      </div>
                      <span className={`status-text ${statusClass(req.status)}`}>
                        {req.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                  </div>

                  {/* Stage Quorum Progress */}
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 14,
                      fontSize: 12.5,
                      background: 'var(--bg-subtle)',
                      padding: '8px 12px',
                      borderRadius: 6,
                    }}
                  >
                    {effectiveStages.map((st) => {
                      const stageDecisions = req.decisions.filter(
                        (d) => d.stageOrder === st.stageOrder,
                      );
                      const approveVotes = stageDecisions.filter(
                        (d) => d.action === 'APPROVE',
                      ).length;
                      const rejectedDecision = stageDecisions.find((d) => d.action === 'REJECT');
                      const quorumRequired = st.minQuorum || 1;
                      const cleared = approveVotes >= quorumRequired;
                      const isCurrent =
                        req.status === 'IN_REVIEW' && st.stageOrder === req.currentStageOrder;

                      return (
                        <div key={st.stageOrder} className="meta-line">
                          <span
                            className={`status-text ${
                              rejectedDecision
                                ? 'status-danger'
                                : cleared
                                  ? 'status-nominal'
                                  : isCurrent
                                    ? 'status-warning'
                                    : 'status-neutral'
                            }`}
                          >
                            Stage {st.stageOrder}: {st.stageName} ({st.requiredRole} ·{' '}
                            <span className="tabular-nums">
                              {approveVotes}/{quorumRequired} Quorum
                            </span>
                            )
                          </span>
                          {stageDecisions.length > 0 && (
                            <span>
                              —{' '}
                              {stageDecisions
                                .map(
                                  (d) =>
                                    `${d.action} by ${d.actorName}${d.delegatedFromId ? ' (Delegated)' : ''}`,
                                )
                                .join(', ')}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* AI Risk Dossier if attached */}
                  {req.aiRiskDossier && (
                    <div
                      style={{
                        fontSize: 12.5,
                        padding: '8px 12px',
                        border: '1px solid var(--border-hairline)',
                        borderRadius: 6,
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 12,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <strong>AI Risk Screening:</strong>{' '}
                        <span className={`status-text ${statusClass(req.aiRiskDossier.riskLevel)}`}>
                          {req.aiRiskDossier.riskScore}/100 ·{' '}
                          {riskLabel(req.aiRiskDossier.riskLevel, req.aiRiskDossier.sanctionsStatus)}
                        </span>{' '}
                        — {req.aiRiskDossier.summaryRationale}
                      </div>
                    </div>
                  )}

                  {/* Decision Controls or Cryptographic Callback Audit */}
                  {req.status === 'IN_REVIEW' ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 220 }}>
                        <input
                          type="text"
                          aria-label={`Decision comment for ${req.id}`}
                          placeholder="Optional checker audit remark..."
                          value={comments[req.id] ?? ''}
                          onChange={(e) =>
                            setComments((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                          style={{
                            width: '100%',
                            padding: '7px 10px',
                            border: '1px solid var(--border-strong)',
                            borderRadius: 6,
                            fontSize: 13,
                          }}
                        />
                        {(isMakerSelf || !roleMatches || !withinLimit) && (
                          <div style={{ fontSize: 11.5, color: 'var(--status-amber)', marginTop: 4 }}>
                            {isMakerSelf
                              ? 'Separation of duties: Active actor is the Maker. Switch persona in the left rail to authorize.'
                              : !roleMatches
                                ? `Requires ${currentStage?.requiredRole} role (or active delegation) for Stage ${req.currentStageOrder}.`
                                : `Exceeds active persona limit (${formatCompactUsd(actor.approvalLimitUsd)}).`}
                          </div>
                        )}
                      </div>

                      <div className="surface-actions">
                        <button
                          type="button"
                          className="btn btn-reject"
                          disabled={busyId === req.id}
                          onClick={() => handleDecision(req, 'REJECT')}
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          className="btn btn-approve"
                          disabled={busyId === req.id}
                          onClick={() => handleDecision(req, 'APPROVE')}
                        >
                          {busyId === req.id
                            ? 'Processing...'
                            : `Approve Stage ${req.currentStageOrder}`}
                        </button>
                      </div>
                    </div>
                  ) : (
                    (req.status === 'APPROVED' || req.status === 'REJECTED') && (
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '4px 12px', minHeight: 30, fontSize: 12.5 }}
                          disabled={busyId === req.id}
                          onClick={() => void handleVerifyCallback(req)}
                        >
                          {busyId === req.id
                            ? 'Verifying Digest...'
                            : 'Verify HMAC Signature & SHA-256 Digest'}
                        </button>
                      </div>
                    )
                  )}

                  {pendingStepUp?.req.id === req.id && (
                    <div className="banner banner-info" style={{ flexWrap: 'wrap', gap: 10 }}>
                      <span>
                        <strong>Step-Up MFA Required ({pendingStepUp.action}):</strong> Verify TOTP or
                        Passkey for challenge{' '}
                        <span className="tabular-nums">{pendingStepUp.challengeId}</span>
                      </span>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <input
                          type="text"
                          maxLength={6}
                          placeholder="6-digit TOTP"
                          value={stepUpTotp}
                          onChange={(e) => setStepUpTotp(e.target.value)}
                          style={{
                            width: 110,
                            padding: '5px 8px',
                            border: '1px solid var(--border-strong)',
                            borderRadius: 6,
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={busyId === req.id}
                          onClick={() => void handleConfirmStepUp(false)}
                        >
                          Verify TOTP &amp; Submit
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={busyId === req.id}
                          onClick={() => void handleConfirmStepUp(true)}
                        >
                          Use Passkey
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setPendingStepUp(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Authority Delegations */}
      <div className="grid-2">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Grant Approval Authority Delegation</h2>
              <p className="surface-sub">
                Temporary out-of-office delegation bounded by domain, USD ceiling, and TTL (Maker
                != Checker still enforced)
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateDelegation} className="form-grid">
            <div className="form-field">
              <label htmlFor="del-member">Delegate To</label>
              <select
                id="del-member"
                value={delegateId}
                onChange={(e) => setDelegateId(e.target.value)}
              >
                {delegateCandidates.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.role})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="del-domain">Domain Scope</label>
              <select
                id="del-domain"
                value={delegateDomain}
                onChange={(e) => setDelegateDomain(e.target.value as ApprovalDomain | 'ALL')}
              >
                <option value="ALL">ALL Domains</option>
                <option value="PAYMENT">PAYMENT</option>
                <option value="BENEFICIARY">BENEFICIARY</option>
                <option value="PAYROLL_BATCH">PAYROLL_BATCH</option>
                <option value="BILL_PAYMENT">BILL_PAYMENT</option>
                <option value="LIQUIDITY_SWEEP">LIQUIDITY_SWEEP</option>
                <option value="TRADE_LC">TRADE_LC</option>
                <option value="TRADE_BG">TRADE_BG</option>
                <option value="VAM_STRUCTURE">VAM_STRUCTURE</option>
                <option value="ADMIN_GOVERNANCE">ADMIN_GOVERNANCE</option>
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="del-max">Max Ceiling (USD)</label>
              <input
                id="del-max"
                type="number"
                min="1"
                required
                value={delegateMaxUsd}
                onChange={(e) => setDelegateMaxUsd(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="del-hours">Validity (Hours)</label>
              <input
                id="del-hours"
                type="number"
                min="1"
                max="720"
                required
                value={delegateHours}
                onChange={(e) => setDelegateHours(e.target.value)}
              />
            </div>
            <div className="form-field full">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={delegating || !delegateId}
              >
                {delegating ? 'Granting Delegation...' : 'Activate Temporary Delegation'}
              </button>
            </div>
          </form>
        </div>

        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Active &amp; Recent Delegations</h2>
              <p className="surface-sub">
                Evaluated dynamically by Central Approval Engine when direct role check delegates
              </p>
            </div>
          </div>

          {approvalDelegations.length === 0 ? (
            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
              No approval authority delegations configured for {corporate.name}.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Delegator → Delegate</th>
                    <th>Domain</th>
                    <th className="num">Max USD</th>
                    <th>Expires</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {approvalDelegations.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <div style={{ fontWeight: 500 }}>
                          {d.delegatorName} → {d.delegateName}
                        </div>
                        <div
                          className="tabular-nums"
                          style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                        >
                          {d.id} ·{' '}
                          <span className={`status-text ${d.active ? 'status-nominal' : 'status-neutral'}`}>
                            {d.active ? 'ACTIVE' : 'REVOKED'}
                          </span>
                        </div>
                      </td>
                      <td>{d.domain}</td>
                      <td className="num">{formatCompactUsd(d.maxAmountUsd)}</td>
                      <td className="tabular-nums" style={{ fontSize: 12 }}>
                        {formatDateTime(d.expiresAt)}
                      </td>
                      <td>
                        {d.active ? (
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 10px', minHeight: 28, fontSize: 12 }}
                            disabled={busyId === d.id}
                            onClick={() => void handleRevokeDelegation(d.id)}
                          >
                            Revoke
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
