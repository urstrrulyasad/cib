import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import {
  dispatchCbaPostingApi,
  exportAuditTrailFile,
  exportComplianceReportCsvApi,
  fetchConsolidatedReportApi,
  markAllNotificationsReadApi,
  markNotificationReadApi,
  reconcileCbaPostingApi,
  replayOutboxDlqApi,
  simulateOutboxDlqApi,
  updateNotificationPreferencesApi,
  verifyAuditChainApi,
} from '../lib/cib-api';
import type {
  AuditIntegrityReport,
  ConsolidatedCashReport,
  NotificationAlert,
  NotificationPreference,
  WorkspacePayload,
} from '../lib/cib-types';
import { formatDateTime, formatMoney, isFeatureEnabled, statusClass } from '../lib/format';

interface EnterpriseOpsViewProps {
  workspace: WorkspacePayload;
  liveAlerts: NotificationAlert[];
  sseConnected: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onSyncAlerts: (alerts: NotificationAlert[], unreadCount: number) => void;
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function EnterpriseOpsView({
  workspace,
  liveAlerts,
  sseConnected,
  onRefresh,
  onNotify,
  onSyncAlerts,
}: EnterpriseOpsViewProps) {
  const { corporate, actor, auditEvents, payments, featureFlags } = workspace;
  const postings = workspace.cbaPostings ?? [];
  const outbox = workspace.outboxEvents ?? [];
  const cbaEnabled = isFeatureEnabled(featureFlags, 'FEAT_CBA_ISO20022');
  const preferences: NotificationPreference = workspace.notifications?.preferences ?? {
    corporateId: corporate.id,
    actorId: actor.id,
    pendingApprovals: true,
    settlements: true,
    highRiskAi: true,
    liquidityBreaches: true,
    updatedAt: '',
  };

  const [section, setSection] = useState<'audit' | 'reports' | 'cba' | 'outbox' | 'alerts'>('audit');

  useEffect(() => {
    if (!cbaEnabled && (section === 'cba' || section === 'outbox')) {
      setSection('audit');
    }
  }, [cbaEnabled, section]);
  const [busy, setBusy] = useState(false);
  const [integrity, setIntegrity] = useState<AuditIntegrityReport | null>(
    workspace.auditIntegrity ?? null,
  );
  const [consolidated, setConsolidated] = useState<ConsolidatedCashReport | null>(null);
  const [selectedXmlId, setSelectedXmlId] = useState<string | null>(null);

  const eligiblePayments = payments.filter((p) =>
    ['APPROVED', 'SENT_TO_CBA', 'SETTLED'].includes(p.status),
  );
  const [dispatchPaymentId, setDispatchPaymentId] = useState<string>(
    eligiblePayments[0]?.id ?? '',
  );
  const [dispatchStandard, setDispatchStandard] = useState<'pacs.008' | 'pain.001'>('pacs.008');

  const loadConsolidated = useCallback(async () => {
    try {
      const report = await fetchConsolidatedReportApi(corporate.id, actor.id);
      setConsolidated(report);
      setIntegrity(report.auditIntegrity);
    } catch {
      // Keep graceful UI if temporarily unavailable
    }
  }, [actor.id, corporate.id]);

  useEffect(() => {
    void loadConsolidated();
  }, [loadConsolidated, workspace.payments.length, workspace.auditEvents.length]);

  useEffect(() => {
    if (!dispatchPaymentId && eligiblePayments[0]) {
      setDispatchPaymentId(eligiblePayments[0].id);
    }
  }, [dispatchPaymentId, eligiblePayments]);

  async function handleVerifyAuditChain() {
    setBusy(true);
    try {
      const res = await verifyAuditChainApi(corporate.id, actor.id);
      setIntegrity(res);
      onNotify(
        res.valid ? 'success' : 'error',
        res.valid
          ? `SHA-256 WORM hash chain verified across ${res.checkedCount} audit events.`
          : `Audit integrity breach detected at event ${res.brokenEventId ?? 'unknown'}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Audit chain verification failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleExportAudit(format: 'csv' | 'json') {
    setBusy(true);
    try {
      const file = await exportAuditTrailFile(corporate.id, actor.id, format);
      downloadTextFile(
        file.filename,
        file.content,
        format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8',
      );
      onNotify('success', `Downloaded WORM audit log (${file.filename}).`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not export audit log.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleExportComplianceCsv() {
    setBusy(true);
    try {
      const file = await exportComplianceReportCsvApi(corporate.id, actor.id);
      downloadTextFile(file.filename, file.content, 'text/csv;charset=utf-8');
      onNotify('success', `Downloaded consolidated compliance report (${file.filename}).`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not export consolidated report.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleDispatchCba(e: React.FormEvent) {
    e.preventDefault();
    if (!dispatchPaymentId) return;
    setBusy(true);
    try {
      const created = await dispatchCbaPostingApi(
        corporate.id,
        actor.id,
        dispatchPaymentId,
        dispatchStandard,
      );
      setSelectedXmlId(created.id);
      await onRefresh();
      onNotify(
        'success',
        `ISO 20022 ${created.messageStandard} payload generated (${created.dispatchRef}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not dispatch Core Banking message.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleReconcilePosting(postingId: string, status: 'MATCHED' | 'FAILED') {
    setBusy(true);
    try {
      const updated = await reconcileCbaPostingApi(corporate.id, actor.id, postingId, status);
      await onRefresh();
      onNotify(
        status === 'MATCHED' ? 'success' : 'error',
        `Core Banking posting ${updated.dispatchRef} reconciled as ${updated.reconciliationStatus}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not reconcile posting.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleSimulateDlq(eventId: string) {
    setBusy(true);
    try {
      const updated = await simulateOutboxDlqApi(
        corporate.id,
        actor.id,
        eventId,
        'Downstream clearing topic timeout (manual DLQ drill)',
      );
      await onRefresh();
      onNotify('error', `Event ${updated.id} moved to Dead-Letter Queue.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not quarantine outbox event.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleReplayDlq(eventId: string) {
    setBusy(true);
    try {
      const res = await replayOutboxDlqApi(corporate.id, actor.id, eventId);
      await onRefresh();
      onNotify(
        'success',
        res.idempotentDuplicate
          ? `Idempotent consumer skipped duplicate replay for ${res.event.id}.`
          : `Replayed DLQ event ${res.event.id} to PUBLISHED state.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not replay DLQ event.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePreference(
    field: 'pendingApprovals' | 'settlements' | 'highRiskAi' | 'liquidityBreaches',
    value: boolean,
  ) {
    setBusy(true);
    try {
      await updateNotificationPreferencesApi(corporate.id, actor.id, { [field]: value });
      await onRefresh();
      onNotify('success', 'Updated real-time alert subscription preferences.');
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Failed to update alert preferences.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleMarkRead(notificationId: string) {
    try {
      await markNotificationReadApi(corporate.id, actor.id, notificationId);
      const updated = liveAlerts.map((a) =>
        a.id === notificationId ? { ...a, read: true } : a,
      );
      onSyncAlerts(updated, updated.filter((a) => !a.read).length);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not mark alert read.'));
    }
  }

  async function handleMarkAllRead() {
    setBusy(true);
    try {
      const res = await markAllNotificationsReadApi(corporate.id, actor.id);
      onSyncAlerts(res.notifications, res.unreadCount);
      onNotify('success', 'All corporate alerts marked as read.');
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not clear alert unread state.'));
    } finally {
      setBusy(false);
    }
  }

  const activeXmlPosting = postings.find((p) => p.id === selectedXmlId) ?? postings[0] ?? null;

  return (
    <>
      {/* Top Module Summary Strip */}
      <div className={cbaEnabled ? 'kpi-grid' : 'split-inline'}>
        <div className="kpi-cell">
          <div className="kpi-label">WORM Audit Hash Chain</div>
          <div className="kpi-value" style={{ fontSize: 18 }}>
            {integrity?.valid ? 'VERIFIED' : 'CHECK REQUIRED'}
          </div>
          <div className="kpi-meta tabular-nums">
            {integrity?.checkedCount ?? auditEvents.length} chained events · Head{' '}
            {(integrity?.headHash ?? '').slice(0, 10) || '—'}
          </div>
        </div>
        {cbaEnabled && (
          <div className="kpi-cell">
            <div className="kpi-label">Core Banking Adapter (ISO 20022)</div>
            <div className="kpi-value">{postings.length}</div>
            <div className="kpi-meta tabular-nums">
              {postings.filter((p) => p.reconciliationStatus === 'MATCHED').length} matched ·{' '}
              {postings.filter((p) => p.reconciliationStatus === 'PENDING').length} pending clearing
            </div>
          </div>
        )}
        {cbaEnabled && (
          <div className="kpi-cell">
            <div className="kpi-label">Integration Outbox &amp; DLQ</div>
            <div className="kpi-value">{outbox.length}</div>
            <div className="kpi-meta tabular-nums">
              {outbox.filter((o) => o.status === 'DEAD_LETTER').length} quarantined in DLQ
            </div>
          </div>
        )}
        <div className="kpi-cell">
          <div className="kpi-label">Reactive Notification Stream</div>
          <div className="kpi-value" style={{ fontSize: 18 }}>
            {sseConnected ? 'SSE CONNECTED' : 'OFFLINE'}
          </div>
          <div className="kpi-meta tabular-nums">
            {liveAlerts.filter((a) => !a.read).length} unread alerts · {liveAlerts.length} buffered
          </div>
        </div>
      </div>

      {/* Sub-navigation tabs inside Operations module */}
      <div className="surface" style={{ padding: '12px 16px' }}>
        <div className="segmented" role="tablist" aria-label="Operations and audit sections">
          {(
            [
              ['audit', 'WORM Hash-Chained Audit', true],
              ['reports', 'Cash & Compliance Reports', true],
              ['cba', 'Core Banking Adapter (ISO 20022)', cbaEnabled],
              ['outbox', 'Transactional Outbox & DLQ', cbaEnabled],
              ['alerts', 'Reactive Alerts & Preferences', true],
            ] as const
          )
            .filter(([, , visible]) => visible)
            .map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={section === key}
                className={section === key ? 'active' : ''}
                onClick={() => setSection(key)}
              >
                {label}
              </button>
            ))}
        </div>
      </div>

      {/* Section 1: WORM Audit Chain */}
      {section === 'audit' && (
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Immutable Hash-Chained Audit Ledger (WORM)</h2>
              <p className="surface-sub">
                SHA-256 linked event records with secret, token, and raw PII redaction before
                persistence
              </p>
            </div>
            <div className="surface-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handleVerifyAuditChain()}
              >
                Verify Hash Chain
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void handleExportAudit('csv')}
              >
                Export CSV
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void handleExportAudit('json')}
              >
                Export JSON
              </button>
            </div>
          </div>

          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>Timestamp</th>
                  <th>Actor</th>
                  <th>Action &amp; Resource</th>
                  <th>Summary &amp; Redacted Snapshot</th>
                  <th>Prev → Event Hash (SHA-256)</th>
                  <th>Correlation ID</th>
                </tr>
              </thead>
              <tbody>
                {auditEvents.map((evt) => (
                  <tr key={evt.id}>
                    <td className="num tabular-nums">{evt.chainIndex ?? '—'}</td>
                    <td className="tabular-nums" style={{ fontSize: 12 }}>
                      {formatDateTime(evt.createdAt)}
                    </td>
                    <td>{evt.actorName}</td>
                    <td>
                      <div className="tabular-nums" style={{ fontWeight: 600, fontSize: 12 }}>
                        {evt.action}
                      </div>
                      <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {evt.resourceType} · {evt.resourceId}
                      </div>
                    </td>
                    <td>
                      <div>{evt.summary}</div>
                      {evt.afterRedacted && Object.keys(evt.afterRedacted).length > 0 && (
                        <div
                          className="tabular-nums"
                          style={{
                            fontSize: 11,
                            color: 'var(--text-muted)',
                            marginTop: 4,
                            wordBreak: 'break-word',
                          }}
                        >
                          {JSON.stringify(evt.afterRedacted)}
                        </div>
                      )}
                    </td>
                    <td className="tabular-nums" style={{ fontSize: 11 }}>
                      <div>{(evt.prevEventHash ?? '').slice(0, 10) || '—'} →</div>
                      <div style={{ fontWeight: 600 }}>
                        {(evt.eventHash ?? '').slice(0, 14) || '—'}
                      </div>
                    </td>
                    <td className="tabular-nums" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {evt.correlationId}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Section 2: Consolidated Cash & Compliance Reporting */}
      {section === 'reports' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Consolidated Multi-Currency Cash Position</h2>
                <p className="surface-sub">
                  Aggregated strictly across entitled physical accounts for {actor.name}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handleExportComplianceCsv()}
              >
                Download Compliance CSV
              </button>
            </div>

            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Currency</th>
                    <th className="num">Accounts</th>
                    <th className="num">Ledger Balance</th>
                    <th className="num">Available</th>
                    <th className="num">Holds</th>
                    <th className="num">USD Equivalent</th>
                  </tr>
                </thead>
                <tbody>
                  {(consolidated?.currencyPositions ?? []).map((row) => (
                    <tr key={row.currency}>
                      <td className="tabular-nums" style={{ fontWeight: 600 }}>
                        {row.currency}
                      </td>
                      <td className="num tabular-nums">{row.accountCount}</td>
                      <td className="num tabular-nums">
                        {formatMoney(row.totalLedger, row.currency)}
                      </td>
                      <td className="num tabular-nums">
                        {formatMoney(row.totalAvailable, row.currency)}
                      </td>
                      <td className="num tabular-nums">
                        {formatMoney(row.totalHold, row.currency)}
                      </td>
                      <td className="num tabular-nums" style={{ fontWeight: 600 }}>
                        {formatMoney(row.usdEquivalent, 'USD')}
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
                <h2 className="surface-title">Approval &amp; Clearing Compliance Summary</h2>
                <p className="surface-sub">
                  Signed workflow decisions, tamper checks, and core settlement metrics
                </p>
              </div>
            </div>

            <div className="table-wrap">
              <table className="cib-table">
                <tbody>
                  <tr>
                    <td>Total Entitled Cash (USD Equivalent)</td>
                    <td className="num tabular-nums" style={{ fontWeight: 600 }}>
                      {formatMoney(consolidated?.totalCashUsd ?? 0, 'USD')}
                    </td>
                  </tr>
                  <tr>
                    <td>Approval Workflows Recorded</td>
                    <td className="num tabular-nums">
                      {consolidated?.approvalCompliance.totalWorkflows ?? 0}
                    </td>
                  </tr>
                  <tr>
                    <td>Approved / Rejected / Expired / In Review</td>
                    <td className="num tabular-nums">
                      {consolidated?.approvalCompliance.approvedCount ?? 0} /{' '}
                      {consolidated?.approvalCompliance.rejectedCount ?? 0} /{' '}
                      {consolidated?.approvalCompliance.expiredCount ?? 0} /{' '}
                      {consolidated?.approvalCompliance.inReviewCount ?? 0}
                    </td>
                  </tr>
                  <tr>
                    <td>HMAC Callback Verified Decisions</td>
                    <td className="num tabular-nums">
                      {consolidated?.approvalCompliance.hmacVerifiedCount ?? 0}
                    </td>
                  </tr>
                  <tr>
                    <td>Security Tamper Mismatches Blocked</td>
                    <td className="num tabular-nums">
                      {consolidated?.approvalCompliance.tamperAlertCount ?? 0}
                    </td>
                  </tr>
                  <tr>
                    <td>CBA ISO 20022 Dispatches (Matched / Total)</td>
                    <td className="num tabular-nums">
                      {consolidated?.settlementSummary.cbaMatchedCount ?? 0} /{' '}
                      {consolidated?.settlementSummary.cbaMessagesGenerated ?? 0}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Section 3: Core Banking Adapter (ISO 20022) */}
      {section === 'cba' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Core Banking ISO 20022 Postings</h2>
                <p className="surface-sub">
                  Idempotent pacs.008 &amp; pain.001 clearing dispatch log and core reconciliation
                </p>
              </div>
            </div>

            <form onSubmit={handleDispatchCba} className="form-grid" style={{ marginBottom: 16 }}>
              <div className="form-field">
                <label htmlFor="cba-pay">Approved Payment Order</label>
                <select
                  id="cba-pay"
                  value={dispatchPaymentId}
                  onChange={(e) => setDispatchPaymentId(e.target.value)}
                >
                  {eligiblePayments.length === 0 ? (
                    <option value="">Approve a payment first to dispatch</option>
                  ) : (
                    eligiblePayments.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id} — {formatMoney(p.amount, p.currency)} → {p.beneficiaryName}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="cba-std">ISO 20022 Standard</label>
                <select
                  id="cba-std"
                  value={dispatchStandard}
                  onChange={(e) => setDispatchStandard(e.target.value as 'pacs.008' | 'pain.001')}
                >
                  <option value="pacs.008">pacs.008.001.10 (FI-to-FI Credit Transfer)</option>
                  <option value="pain.001">pain.001.001.09 (Customer Credit Transfer)</option>
                </select>
              </div>
              <div className="form-field full">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || eligiblePayments.length === 0}
                >
                  Generate ISO 20022 Core Posting
                </button>
              </div>
            </form>

            {postings.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-muted)' }}>
                No Core Banking ISO 20022 postings dispatched yet. Approve any payment order or
                dispatch one above.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="cib-table">
                  <thead>
                    <tr>
                      <th>Dispatch Ref &amp; Standard</th>
                      <th>Payment &amp; Creditor</th>
                      <th className="num">Amount</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {postings.map((pos) => (
                      <tr key={pos.id}>
                        <td>
                          <div className="tabular-nums" style={{ fontWeight: 600 }}>
                            {pos.dispatchRef}
                          </div>
                          <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {pos.messageStandard}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontWeight: 500 }}>{pos.creditorName}</div>
                          <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {pos.paymentId}
                          </div>
                        </td>
                        <td className="num tabular-nums">
                          {formatMoney(pos.amount, pos.currency)}
                        </td>
                        <td>
                          <span className={`status-text ${statusClass(pos.reconciliationStatus)}`}>
                            {pos.reconciliationStatus}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '4px 8px', minHeight: 28, fontSize: 12 }}
                              onClick={() => setSelectedXmlId(pos.id)}
                            >
                              XML
                            </button>
                            {pos.reconciliationStatus !== 'MATCHED' && (
                              <button
                                type="button"
                                className="btn btn-primary"
                                style={{ padding: '4px 8px', minHeight: 28, fontSize: 12 }}
                                disabled={busy}
                                onClick={() => void handleReconcilePosting(pos.id, 'MATCHED')}
                              >
                                Mark Matched
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">ISO 20022 Message Payload Inspector</h2>
                <p className="surface-sub">
                  {activeXmlPosting
                    ? `${activeXmlPosting.dispatchRef} (${activeXmlPosting.messageStandard})`
                    : 'Select a CBA posting to inspect generated XML'}
                </p>
              </div>
            </div>
            <pre
              className="tabular-nums"
              style={{
                margin: 0,
                padding: 14,
                background: 'var(--bg-subtle)',
                border: '1px solid var(--border-hairline)',
                borderRadius: 6,
                fontSize: 11.5,
                lineHeight: 1.5,
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                minHeight: 220,
              }}
            >
              {activeXmlPosting
                ? activeXmlPosting.iso20022Xml
                : '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Approve a payment order to inspect generated pacs.008 / pain.001 payload -->'}
            </pre>
          </div>
        </div>
      )}

      {/* Section 4: Transactional Outbox & DLQ Replay */}
      {section === 'outbox' && (
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Transactional Outbox &amp; Dead-Letter Queue (DLQ)</h2>
              <p className="surface-sub">
                Idempotent domain event publishing, failure quarantine, and operator-triggered DLQ
                replay
              </p>
            </div>
          </div>

          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Event &amp; ID</th>
                  <th>Aggregate</th>
                  <th className="num">Ver / Retries</th>
                  <th>Delivery State</th>
                  <th>Timestamp</th>
                  <th>Operations</th>
                </tr>
              </thead>
              <tbody>
                {outbox.map((ev) => {
                  const st = ev.status ?? 'PUBLISHED';
                  return (
                    <tr key={ev.id}>
                      <td>
                        <div className="tabular-nums" style={{ fontWeight: 600, fontSize: 12 }}>
                          {ev.eventType}
                        </div>
                        <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {ev.id}
                        </div>
                      </td>
                      <td className="tabular-nums" style={{ fontSize: 12 }}>
                        {ev.aggregateType} · {ev.aggregateId}
                      </td>
                      <td className="num tabular-nums">
                        v{ev.eventVersion} · {ev.retryCount ?? 0} retry
                      </td>
                      <td>
                        <span
                          className={`status-text ${
                            st === 'DEAD_LETTER'
                              ? 'status-danger'
                              : st === 'PENDING'
                                ? 'status-warning'
                                : 'status-nominal'
                          }`}
                        >
                          {st}
                        </span>
                        {ev.lastError && (
                          <div style={{ fontSize: 11, color: 'var(--status-red)', marginTop: 2 }}>
                            {ev.lastError}
                          </div>
                        )}
                        {ev.replayedAt && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                            Replayed {formatDateTime(ev.replayedAt)}
                          </div>
                        )}
                      </td>
                      <td className="tabular-nums" style={{ fontSize: 11.5 }}>
                        {formatDateTime(ev.createdAt)}
                      </td>
                      <td>
                        {st === 'DEAD_LETTER' ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            style={{ padding: '4px 10px', minHeight: 28, fontSize: 12 }}
                            disabled={busy}
                            onClick={() => void handleReplayDlq(ev.id)}
                          >
                            Replay DLQ
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 10px', minHeight: 28, fontSize: 12 }}
                            disabled={busy}
                            onClick={() => void handleSimulateDlq(ev.id)}
                          >
                            Simulate DLQ
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Section 5: Reactive SSE Alerts & Preferences */}
      {section === 'alerts' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Real-Time Notification Feed</h2>
                <p className="surface-sub">
                  Server-Sent Events (/api/bff/v1/notifications/stream) · Status:{' '}
                  <strong>{sseConnected ? 'Connected' : 'Disconnected'}</strong>
                </p>
              </div>
              <button
                type="button"
                className="btn"
                disabled={busy || liveAlerts.length === 0}
                onClick={() => void handleMarkAllRead()}
              >
                Mark All Read
              </button>
            </div>

            {liveAlerts.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-muted)' }}>
                No corporate alerts emitted yet.
              </p>
            ) : (
              <div className="list-rows">
                {liveAlerts.map((alert) => (
                  <div key={alert.id} className="list-row">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span
                          className={`status-text ${
                            alert.severity === 'CRITICAL'
                              ? 'status-danger'
                              : alert.severity === 'WARNING'
                                ? 'status-warning'
                                : 'status-nominal'
                          }`}
                        >
                          {alert.severity}
                        </span>
                        <strong style={{ fontSize: 13 }}>{alert.title}</strong>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                        {alert.message}
                      </div>
                      <div className="tabular-nums" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                        {alert.category} · Target {alert.targetRole} · {formatDateTime(alert.createdAt)}
                      </div>
                    </div>
                    {!alert.read && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '4px 10px', minHeight: 28, fontSize: 12, flexShrink: 0 }}
                        onClick={() => void handleMarkRead(alert.id)}
                      >
                        Mark Read
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">SSE Stream Alert Preferences</h2>
                <p className="surface-sub">
                  Per-user subscription filters enforced by the reactive notification relay
                </p>
              </div>
            </div>

            <div className="list-rows">
              {(
                [
                  [
                    'pendingApprovals',
                    'Pending Approval Assignments',
                    'Alert Checkers and Treasurers immediately when Maker workflows enter review',
                  ],
                  [
                    'settlements',
                    'Payment Settlements & Rejections',
                    'Notify Makers and Treasury Desk when CBA clearing or Checker sign-offs finalize',
                  ],
                  [
                    'highRiskAi',
                    'High-Risk AI Fraud & Sanctions Alerts',
                    'Escalate HIGH risk scores or watchlist anomalies to Treasury Directors',
                  ],
                  [
                    'liquidityBreaches',
                    'Liquidity Sweep & Balance Breaches',
                    'Alert when sweep evaluation or floor thresholds trigger',
                  ],
                ] as const
              ).map(([field, title, desc]) => (
                <label
                  key={field}
                  className="list-row"
                  style={{ cursor: 'pointer', alignItems: 'center' }}
                >
                  <div>
                    <div style={{ fontWeight: 500, fontSize: 13.5 }}>{title}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{desc}</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(preferences[field])}
                    disabled={busy}
                    onChange={(e) => void handleTogglePreference(field, e.target.checked)}
                  />
                </label>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
