import { useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import { decideApproval } from '../lib/cib-api';
import type { ApprovalRequest, WorkspacePayload } from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, formatMoney, riskLabel, statusClass } from '../lib/format';

interface ApprovalQueueViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function ApprovalQueueView({ workspace, onRefresh, onNotify }: ApprovalQueueViewProps) {
  const { approvalRequests, corporate, actor } = workspace;
  const [filter, setFilter] = useState<'IN_REVIEW' | 'ALL'>('IN_REVIEW');
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const visibleRequests =
    filter === 'IN_REVIEW'
      ? approvalRequests.filter((r) => r.status === 'IN_REVIEW')
      : approvalRequests;

  async function handleDecision(req: ApprovalRequest, action: 'APPROVE' | 'REJECT') {
    setBusyId(req.id);
    try {
      const updated = await decideApproval(
        corporate.id,
        actor.id,
        req.id,
        action,
        (comments[req.id] ?? '').trim(),
      );
      await onRefresh();
      onNotify(
        'success',
        updated.status === 'IN_REVIEW'
          ? `Stage ${updated.currentStageOrder - 1} approved. Advanced to Stage ${updated.currentStageOrder} (${updated.stages[updated.currentStageOrder - 1]?.stageName}).`
          : `Workflow ${updated.id} marked ${updated.status}. Domain state synchronized.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Approval decision rejected by policy engine.'));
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
              {formatCompactUsd(actor.approvalLimitUsd)}) — Enforces Maker-Checker separation of
              duties across Payments, Sweeps, Trade &amp; VAM
            </p>
          </div>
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
              className={filter === 'ALL' ? 'active' : ''}
              onClick={() => setFilter('ALL')}
            >
              All History ({approvalRequests.length})
            </button>
          </div>
        </div>

        {visibleRequests.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>
            No workflow items match the current filter.
          </p>
        ) : (
          <div className="list-rows">
            {visibleRequests.map((req) => {
              const currentStage = req.stages.find((s) => s.stageOrder === req.currentStageOrder);
              const isMakerSelf = req.makerId === actor.id;
              const roleMatches =
                !currentStage ||
                actor.role === currentStage.requiredRole ||
                actor.role === 'CORP_ADMIN';
              const isFinalStage = req.currentStageOrder === req.stages.length;
              const withinLimit = !isFinalStage || actor.approvalLimitUsd >= req.amountUsdEq;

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
                      <div className="meta-line" style={{ marginTop: 4 }}>
                        <span className="tabular-nums">{req.id}</span>
                        <span>· Domain: {req.domain}</span>
                        <span>· Policy: {req.policyName}</span>
                        <span>· Maker: {req.makerName}</span>
                        <span>· {formatDateTime(req.createdAt)}</span>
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

                  {/* Stage Progress */}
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
                    {req.stages.map((st) => {
                      const decision = req.decisions.find((d) => d.stageOrder === st.stageOrder);
                      const isCurrent =
                        req.status === 'IN_REVIEW' && st.stageOrder === req.currentStageOrder;
                      return (
                        <div key={st.stageOrder} className="meta-line">
                          <span
                            className={`status-text ${
                              decision
                                ? decision.action === 'APPROVE'
                                  ? 'status-nominal'
                                  : 'status-danger'
                                : isCurrent
                                  ? 'status-warning'
                                  : 'status-neutral'
                            }`}
                          >
                            Stage {st.stageOrder}: {st.stageName} ({st.requiredRole})
                          </span>
                          {decision && (
                            <span>
                              — {decision.action} by {decision.actorName}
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

                  {/* Decision Controls */}
                  {req.status === 'IN_REVIEW' && (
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
                                ? `Requires ${currentStage?.requiredRole} role for Stage ${req.currentStageOrder}.`
                                : `Exceeds active persona limit (${formatCompactUsd(actor.approvalLimitUsd)}).`}
                          </div>
                        )}
                      </div>

                      <div className="topbar-actions">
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
                          {busyId === req.id ? 'Processing...' : `Approve Stage ${req.currentStageOrder}`}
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
    </>
  );
}
