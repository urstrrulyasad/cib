import { useEffect, useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import {
  closeVirtualAccountApi,
  createReceivableInvoiceApi,
  createVirtualAccount,
  downloadAccountStatement,
  fetchAccountStatements,
  postReceivableCreditApi,
} from '../lib/cib-api';
import type { StatementQueryResponse, VirtualAccount, WorkspacePayload } from '../lib/cib-types';
import { formatDateTime, formatMoney, isFeatureEnabled, statusClass } from '../lib/format';

interface AccountsVamViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function AccountsVamView({ workspace, onRefresh, onNotify }: AccountsVamViewProps) {
  const {
    accounts,
    virtualAccounts,
    receivableInvoices = [],
    ledgerEntries,
    corporate,
    actor,
    featureFlags,
  } = workspace;

  const vamEnabled = isFeatureEnabled(featureFlags, 'FEAT_VAM_HIERARCHY');

  // Provision Virtual IBAN form state
  const [masterAccountId, setMasterAccountId] = useState(accounts[0]?.id ?? '');
  const [parentVirtualId, setParentVirtualId] = useState('');
  const [name, setName] = useState('');
  const [businessUnit, setBusinessUnit] = useState('');
  const [autoReconcileTag, setAutoReconcileTag] = useState('AR-INV-*');
  const [allocatedBalance, setAllocatedBalance] = useState('0');
  const [busy, setBusy] = useState(false);

  // Receivables auto-reconciliation state
  const activeVams = virtualAccounts.filter((v) => v.status === 'ACTIVE');
  const [creditVamId, setCreditVamId] = useState(activeVams[0]?.id ?? '');
  const [creditAmount, setCreditAmount] = useState('320000');
  const [creditReference, setCreditReference] = useState('AR-ADNOC-9088');
  const [creditDescription, setCreditDescription] = useState(
    'Inbound customer collection settlement',
  );
  const [postingCredit, setPostingCredit] = useState(false);

  const [invNumber, setInvNumber] = useState('');
  const [invCustomer, setInvCustomer] = useState('');
  const [invAmount, setInvAmount] = useState('150000');
  const [invDueDate, setInvDueDate] = useState('2026-12-30');
  const [creatingInv, setCreatingInv] = useState(false);

  // Statement query & camt.053 / MT940 export state
  const [stmtAccountId, setStmtAccountId] = useState(accounts[0]?.id ?? '');
  const [stmtSearch, setStmtSearch] = useState('');
  const [stmtFrom, setStmtFrom] = useState('');
  const [stmtTo, setStmtTo] = useState('');
  const [statementData, setStatementData] = useState<StatementQueryResponse | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'camt053' | 'mt940' | null>(null);

  const selectedMaster = accounts.find((a) => a.id === masterAccountId) ?? accounts[0];
  const selectedCreditVam = activeVams.find((v) => v.id === creditVamId) ?? activeVams[0];
  const selectedStmtAccount = accounts.find((a) => a.id === stmtAccountId) ?? accounts[0];

  const candidateParents = virtualAccounts.filter(
    (v) =>
      v.masterAccountId === (selectedMaster?.id ?? '') &&
      v.status !== 'CLOSED' &&
      v.status !== 'CLOSE_PENDING',
  );

  useEffect(() => {
    let cancelled = false;
    async function loadStatements() {
      try {
        const res = await fetchAccountStatements(corporate.id, actor.id, {
          accountId: stmtAccountId || undefined,
          from: stmtFrom || undefined,
          to: stmtTo || undefined,
          q: stmtSearch.trim() || undefined,
        });
        if (!cancelled) setStatementData(res);
      } catch {
        if (!cancelled) setStatementData(null);
      }
    }
    void loadStatements();
    return () => {
      cancelled = true;
    };
  }, [corporate.id, actor.id, stmtAccountId, stmtFrom, stmtTo, stmtSearch, ledgerEntries.length]);

  async function handleCreateVam(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMaster) return;
    setBusy(true);
    try {
      const created = await createVirtualAccount(corporate.id, actor.id, {
        masterAccountId: selectedMaster.id,
        parentVirtualId: parentVirtualId || null,
        name: name.trim(),
        businessUnit: businessUnit.trim(),
        autoReconcileTag: autoReconcileTag.trim(),
        allocatedBalance: Number(allocatedBalance) || 0,
      });
      await onRefresh();
      setName('');
      setBusinessUnit('');
      setAllocatedBalance('0');
      onNotify(
        'success',
        created.status === 'PENDING_APPROVAL'
          ? `Funded Virtual IBAN ${created.virtualIban} queued in Approval Engine.`
          : `Virtual IBAN ${created.virtualIban} provisioned and active.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not provision virtual account.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseVam(vam: VirtualAccount) {
    try {
      const res = await closeVirtualAccountApi(corporate.id, actor.id, vam.id);
      await onRefresh();
      onNotify(
        'success',
        res.approvalId
          ? `Funded VAM "${vam.name}" closure routed to Approval Engine (${res.approvalId}).`
          : `Zero-balance VAM "${vam.name}" closed immediately.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not close virtual node.'));
    }
  }

  async function handlePostReceivableCredit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCreditVam) return;
    setPostingCredit(true);
    try {
      const result = await postReceivableCreditApi(corporate.id, actor.id, {
        virtualAccountId: selectedCreditVam.id,
        amount: Number(creditAmount) || 0,
        reference: creditReference.trim(),
        description: creditDescription.trim(),
      });
      await onRefresh();
      onNotify(
        'success',
        result.matchedInvoice
          ? `Credited ${formatMoney(result.entry.amount, result.entry.currency)} — auto-reconciled invoice ${result.matchedInvoice.invoiceNumber} (${result.matchedInvoice.status}).`
          : `Credited ${formatMoney(result.entry.amount, result.entry.currency)} to ${result.virtualAccount.virtualIban}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not record VAM collection credit.'));
    } finally {
      setPostingCredit(false);
    }
  }

  async function handleRegisterInvoice(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCreditVam) return;
    setCreatingInv(true);
    try {
      const created = await createReceivableInvoiceApi(corporate.id, actor.id, {
        virtualAccountId: selectedCreditVam.id,
        invoiceNumber: invNumber.trim(),
        customerName: invCustomer.trim(),
        expectedAmount: Number(invAmount) || 0,
        dueDate: invDueDate,
      });
      await onRefresh();
      setInvNumber('');
      setInvCustomer('');
      onNotify(
        'success',
        `Registered open receivable ${created.invoiceNumber} on ${selectedCreditVam.virtualIban}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not register receivable invoice.'));
    } finally {
      setCreatingInv(false);
    }
  }

  async function handleExportStatement(format: 'camt053' | 'mt940') {
    const targetId = selectedStmtAccount?.id;
    if (!targetId) {
      onNotify('error', 'Select an entitled physical account before exporting statements.');
      return;
    }
    setExportingFormat(format);
    try {
      const { filename, content } = await downloadAccountStatement(corporate.id, actor.id, {
        accountId: targetId,
        format,
        from: stmtFrom || undefined,
        to: stmtTo || undefined,
      });
      const blob = new Blob([content], {
        type: format === 'mt940' ? 'text/plain;charset=utf-8' : 'application/xml;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      onNotify('success', `Downloaded ${filename} (${format.toUpperCase()}).`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, `Failed to export ${format.toUpperCase()} statement.`));
    } finally {
      setExportingFormat(null);
    }
  }

  function cumulativeAllocatedForMaster(masterId: string): number {
    return virtualAccounts
      .filter((v) => v.masterAccountId === masterId && v.status !== 'CLOSED')
      .reduce((sum, v) => sum + v.allocatedBalance, 0);
  }

  // Recursive multi-tier VAM tree renderer (supports 3+ tiers)
  function renderVamNode(
    node: VirtualAccount,
    childrenMap: Map<string, VirtualAccount[]>,
    depth: number,
  ) {
    const children = childrenMap.get(node.id) ?? [];
    const canClose =
      node.status !== 'CLOSED' &&
      node.status !== 'CLOSE_PENDING' &&
      children.every((c) => c.status === 'CLOSED');

    return (
      <div
        key={node.id}
        className={depth > 0 ? 'vam-child' : undefined}
        style={{
          padding: depth === 0 ? '10px 0' : '8px 0 4px 14px',
          marginTop: depth > 0 ? 8 : 0,
          borderBottom: depth === 0 ? '1px solid var(--border-hairline)' : undefined,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <div style={{ fontWeight: depth === 0 ? 600 : 500 }}>
              {depth > 0 ? `L${depth + 1} · ` : ''}
              {node.name}
            </div>
            <div className="meta-line" style={{ marginTop: 2 }}>
              <span className="tabular-nums">{node.virtualIban}</span>
              <span>· BU: {node.businessUnit}</span>
              <span>· Rule: {node.autoReconcileTag}</span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ textAlign: 'right' }}>
              <div className="tabular-nums" style={{ fontWeight: depth === 0 ? 600 : 500 }}>
                {formatMoney(node.allocatedBalance, node.currency)}
              </div>
              <span className={`status-text ${statusClass(node.status)}`}>
                {node.status.replace(/_/g, ' ')}
              </span>
            </div>
            {canClose && (
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => handleCloseVam(node)}
              >
                Close Node
              </button>
            )}
          </div>
        </div>
        {children.map((child) => renderVamNode(child, childrenMap, depth + 1))}
      </div>
    );
  }

  function renderVamRows(masterId: string) {
    const roots = virtualAccounts.filter(
      (v) => v.masterAccountId === masterId && !v.parentVirtualId,
    );
    const childrenMap = new Map<string, VirtualAccount[]>();
    for (const v of virtualAccounts) {
      if (v.masterAccountId === masterId && v.parentVirtualId) {
        const list = childrenMap.get(v.parentVirtualId) ?? [];
        list.push(v);
        childrenMap.set(v.parentVirtualId, list);
      }
    }

    if (roots.length === 0) {
      return (
        <div style={{ color: 'var(--text-muted)', fontSize: 12.5, padding: '6px 0' }}>
          No virtual sub-accounts attached to this physical master account yet.
        </div>
      );
    }

    return (
      <div className="list-rows">
        {roots.map((root) => renderVamNode(root, childrenMap, 0))}
      </div>
    );
  }

  const displayedEntries = statementData?.entries ?? ledgerEntries;

  return (
    <>
      {/* Master Physical Accounts Table */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Master Physical Accounts</h2>
            <p className="surface-sub">
              Real-time ledger, available liquidity, VAM cumulative allocations, and reservation holds
            </p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="cib-table">
            <thead>
              <tr>
                <th>Account &amp; IBAN</th>
                <th>Institution / BIC</th>
                <th>CCY</th>
                <th className="num">Ledger Balance</th>
                <th className="num">Available Balance</th>
                <th className="num">VAM Allocated</th>
                <th className="num">Active Holds</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((acc) => {
                const vamSum = cumulativeAllocatedForMaster(acc.id);
                return (
                  <tr key={acc.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{acc.name}</div>
                      <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {acc.iban} · #{acc.accountNumber}
                      </div>
                    </td>
                    <td>
                      <div>{acc.bankName}</div>
                      <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {acc.bic ?? 'CIBNAEAD'} · {acc.country} · {acc.accountType.replace(/_/g, ' ')}
                      </div>
                    </td>
                    <td className="tabular-nums">{acc.currency}</td>
                    <td className="num">{formatMoney(acc.ledgerBalance, acc.currency)}</td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      {formatMoney(acc.availableBalance, acc.currency)}
                    </td>
                    <td className="num tabular-nums">{formatMoney(vamSum, acc.currency)}</td>
                    <td className="num">{formatMoney(acc.holdAmount, acc.currency)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* VAM Hierarchy + Provisioning Form */}
      {!vamEnabled ? (
        <div className="banner banner-info" role="status">
          <span>
            <strong>Virtual Account Management (VAM)</strong> sub-feature is disabled for{' '}
            {corporate.name}. Master physical accounts and statement exports remain active.
          </span>
        </div>
      ) : (
        <>
          <div className="grid-sidebar-split">
            <div className="surface">
              <div className="surface-header">
                <div>
                  <h2 className="surface-title">Virtual Account Management (VAM) Tree</h2>
                  <p className="surface-sub">
                    Multi-tier virtual IBAN hierarchy enforced under master account liquidity ceilings
                  </p>
                </div>
              </div>
              {accounts.map((acc) => {
                const allocatedTotal = cumulativeAllocatedForMaster(acc.id);
                const remainingHeadroom = Math.max(0, acc.availableBalance - allocatedTotal);
                return (
                  <div key={acc.id} style={{ marginBottom: 18 }}>
                    <div
                      style={{
                        padding: '8px 12px',
                        background: 'var(--bg-subtle)',
                        borderRadius: 6,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      <span>
                        {acc.name} ({acc.currency})
                      </span>
                      <span className="tabular-nums" style={{ fontWeight: 500, fontSize: 12.5 }}>
                        VAM Headroom: {formatMoney(remainingHeadroom, acc.currency)}
                      </span>
                    </div>
                <div style={{ padding: '4px 10px' }}>{renderVamRows(acc.id)}</div>
              </div>
            );
          })}
        </div>

        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Provision Virtual IBAN</h2>
              <p className="surface-sub">
                Cumulative allocations across all nodes cannot exceed master available funds
              </p>
            </div>
          </div>
          <form onSubmit={handleCreateVam} className="form-grid">
            <div className="form-field full">
              <label htmlFor="vam-master">Physical Master Account</label>
              <select
                id="vam-master"
                value={selectedMaster?.id ?? ''}
                onChange={(e) => {
                  setMasterAccountId(e.target.value);
                  setParentVirtualId('');
                }}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency} · Avail {a.availableBalance.toLocaleString()})
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field full">
              <label htmlFor="vam-parent">Parent Virtual Node (Multi-Tier Supported)</label>
              <select
                id="vam-parent"
                value={parentVirtualId}
                onChange={(e) => setParentVirtualId(e.target.value)}
              >
                <option value="">Root node under Master Account</option>
                {candidateParents.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.parentVirtualId ? '↳ Sub-node: ' : ''}
                    {v.name} ({v.virtualIban})
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field full">
              <label htmlFor="vam-name">Virtual Account Label</label>
              <input
                id="vam-name"
                required
                placeholder="e.g., Retail Receivables — Abu Dhabi"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="vam-bu">Business Unit</label>
              <input
                id="vam-bu"
                required
                placeholder="e.g., E-Commerce Division"
                value={businessUnit}
                onChange={(e) => setBusinessUnit(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="vam-tag">Auto-Reconcile Pattern</label>
              <input
                id="vam-tag"
                value={autoReconcileTag}
                onChange={(e) => setAutoReconcileTag(e.target.value)}
              />
            </div>

            <div className="form-field full">
              <label htmlFor="vam-alloc">
                Initial Allocation ({selectedMaster?.currency ?? 'USD'})
              </label>
              <input
                id="vam-alloc"
                type="number"
                min="0"
                step="0.01"
                value={allocatedBalance}
                onChange={(e) => setAllocatedBalance(e.target.value)}
              />
            </div>

            <div className="form-field full">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Provisioning...' : 'Provision Virtual IBAN'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Automated Receivables & VAM Auto-Reconciliation */}
      <div className="grid-sidebar-split">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Receivable Invoices &amp; Auto-Reconciliation</h2>
              <p className="surface-sub">
                Open invoices matched automatically when inbound VAM credits arrive with matching reference or wildcard pattern
              </p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Customer / Due</th>
                  <th>Virtual IBAN</th>
                  <th className="num">Expected</th>
                  <th className="num">Paid</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {receivableInvoices.map((inv) => {
                  const vam = virtualAccounts.find((v) => v.id === inv.virtualAccountId);
                  return (
                    <tr key={inv.id}>
                      <td className="tabular-nums" style={{ fontWeight: 600 }}>
                        {inv.invoiceNumber}
                      </td>
                      <td>
                        <div>{inv.customerName}</div>
                        <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          Due {inv.dueDate}
                        </div>
                      </td>
                      <td className="tabular-nums" style={{ fontSize: 12 }}>
                        {vam?.virtualIban ?? inv.virtualAccountId}
                      </td>
                      <td className="num">{formatMoney(inv.expectedAmount, inv.currency)}</td>
                      <td className="num">{formatMoney(inv.paidAmount, inv.currency)}</td>
                      <td>
                        <span className={`status-text ${statusClass(inv.status)}`}>{inv.status}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Post VAM Receivable Credit</h2>
              <p className="surface-sub">
                Credits physical master + VAM balance atomically and settles matching open invoice
              </p>
            </div>
          </div>
          <form onSubmit={handlePostReceivableCredit} className="form-grid">
            <div className="form-field full">
              <label htmlFor="rc-vam">Target Active Virtual IBAN</label>
              <select
                id="rc-vam"
                value={selectedCreditVam?.id ?? ''}
                onChange={(e) => setCreditVamId(e.target.value)}
              >
                {activeVams.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.virtualIban} · {v.autoReconcileTag})
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="rc-amount">
                Collection Amount ({selectedCreditVam?.currency ?? 'AED'})
              </label>
              <input
                id="rc-amount"
                type="number"
                min="0.01"
                step="0.01"
                required
                value={creditAmount}
                onChange={(e) => setCreditAmount(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="rc-ref">Remittance / Invoice Reference</label>
              <input
                id="rc-ref"
                required
                placeholder="e.g., AR-ADNOC-9088"
                value={creditReference}
                onChange={(e) => setCreditReference(e.target.value)}
              />
            </div>

            <div className="form-field full">
              <label htmlFor="rc-desc">Collection Narrative</label>
              <input
                id="rc-desc"
                value={creditDescription}
                onChange={(e) => setCreditDescription(e.target.value)}
              />
            </div>

            <div className="form-field full">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={postingCredit || activeVams.length === 0}
              >
                {postingCredit ? 'Posting Credit...' : 'Credit VAM & Auto-Reconcile'}
              </button>
            </div>
          </form>

          <form
            onSubmit={handleRegisterInvoice}
            className="form-grid"
            style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border-hairline)' }}
          >
            <div className="form-field">
              <label htmlFor="inv-num">New Invoice Reference</label>
              <input
                id="inv-num"
                placeholder="e.g., AR-INV-9901"
                required
                value={invNumber}
                onChange={(e) => setInvNumber(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="inv-cust">Customer Name</label>
              <input
                id="inv-cust"
                placeholder="e.g., DP World Terminal"
                required
                value={invCustomer}
                onChange={(e) => setInvCustomer(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="inv-amt">Expected Amount</label>
              <input
                id="inv-amt"
                type="number"
                min="1"
                step="0.01"
                required
                value={invAmount}
                onChange={(e) => setInvAmount(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="inv-due">Due Date</label>
              <input
                id="inv-due"
                type="date"
                required
                value={invDueDate}
                onChange={(e) => setInvDueDate(e.target.value)}
              />
            </div>
            <div className="form-field full">
              <button type="submit" className="btn" disabled={creatingInv || activeVams.length === 0}>
                {creatingInv ? 'Saving Invoice...' : 'Register Open Receivable Invoice'}
              </button>
            </div>
          </form>
        </div>
      </div>
        </>
      )}

      {/* Live Double-Entry Ledger Stream + ISO camt.053 / MT940 Exports */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Account Statement &amp; Ledger Postings</h2>
            <p className="surface-sub">
              Real-time double-entry postings across entitled corporate accounts with camt.053 &amp; MT940 exports
            </p>
          </div>
          <div className="surface-actions">
            <button
              type="button"
              className="btn"
              disabled={exportingFormat !== null || !selectedStmtAccount}
              onClick={() => handleExportStatement('camt053')}
            >
              {exportingFormat === 'camt053' ? 'Exporting XML...' : 'Export camt.053 XML'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={exportingFormat !== null || !selectedStmtAccount}
              onClick={() => handleExportStatement('mt940')}
            >
              {exportingFormat === 'mt940' ? 'Exporting MT940...' : 'Export MT940'}
            </button>
          </div>
        </div>

        <div className="form-grid" style={{ marginBottom: 14 }}>
          <div className="form-field">
            <label htmlFor="stmt-acc">Filter Account</label>
            <select
              id="stmt-acc"
              value={stmtAccountId}
              onChange={(e) => setStmtAccountId(e.target.value)}
            >
              <option value="">All Entitled Accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency})
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="stmt-search">Search Reference / Narrative</label>
            <input
              id="stmt-search"
              placeholder="e.g., AR-ADNOC or SWIFT"
              value={stmtSearch}
              onChange={(e) => setStmtSearch(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="stmt-from">From Date</label>
            <input
              id="stmt-from"
              type="date"
              value={stmtFrom}
              onChange={(e) => setStmtFrom(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="stmt-to">To Date</label>
            <input
              id="stmt-to"
              type="date"
              value={stmtTo}
              onChange={(e) => setStmtTo(e.target.value)}
            />
          </div>
        </div>

        {statementData && (
          <div
            className="meta-line"
            style={{
              marginBottom: 12,
              padding: '8px 12px',
              background: 'var(--bg-subtle)',
              borderRadius: 6,
              justifyContent: 'space-between',
            }}
          >
            <span className="tabular-nums">Entries: {statementData.summary.entryCount}</span>
            <span className="tabular-nums">
              Period Credits: +{statementData.summary.totalCredits.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </span>
            <span className="tabular-nums">
              Period Debits: -{statementData.summary.totalDebits.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </span>
            <span className="tabular-nums">
              VAM Nodes Included: {statementData.vamRollup.length}
            </span>
          </div>
        )}

        <div className="table-wrap">
          <table className="cib-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Reference</th>
                <th>Description / VAM</th>
                <th>Direction</th>
                <th className="num">Amount</th>
                <th className="num">Balance After</th>
              </tr>
            </thead>
            <tbody>
              {displayedEntries.map((entry) => {
                const vam = entry.virtualAccountId
                  ? virtualAccounts.find((v) => v.id === entry.virtualAccountId)
                  : null;
                return (
                  <tr key={entry.id}>
                    <td className="tabular-nums" style={{ fontSize: 12 }}>
                      {formatDateTime(entry.createdAt)}
                    </td>
                    <td className="tabular-nums">{entry.reference}</td>
                    <td>
                      <div>{entry.description}</div>
                      {vam && (
                        <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          VAM: {vam.virtualIban} ({vam.name})
                        </div>
                      )}
                    </td>
                    <td>
                      <span
                        className={`status-text ${
                          entry.direction === 'CREDIT' ? 'status-nominal' : 'status-neutral'
                        }`}
                      >
                        {entry.direction}
                      </span>
                    </td>
                    <td className="num">{formatMoney(entry.amount, entry.currency)}</td>
                    <td className="num tabular-nums">
                      {typeof entry.balanceAfter === 'number'
                        ? formatMoney(entry.balanceAfter, entry.currency)
                        : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
