import { useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import { createVirtualAccount } from '../lib/cib-api';
import type { VirtualAccount, WorkspacePayload } from '../lib/cib-types';
import { formatDateTime, formatMoney, statusClass } from '../lib/format';

interface AccountsVamViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function AccountsVamView({ workspace, onRefresh, onNotify }: AccountsVamViewProps) {
  const { accounts, virtualAccounts, ledgerEntries, corporate, actor } = workspace;

  const [masterAccountId, setMasterAccountId] = useState(accounts[0]?.id ?? '');
  const [parentVirtualId, setParentVirtualId] = useState('');
  const [name, setName] = useState('');
  const [businessUnit, setBusinessUnit] = useState('');
  const [autoReconcileTag, setAutoReconcileTag] = useState('AR-INV-*');
  const [allocatedBalance, setAllocatedBalance] = useState('0');
  const [busy, setBusy] = useState(false);

  const selectedMaster = accounts.find((a) => a.id === masterAccountId) ?? accounts[0];
  const candidateParents = virtualAccounts.filter(
    (v) => v.masterAccountId === (selectedMaster?.id ?? '') && !v.parentVirtualId,
  );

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

  // Group VAM tree by master account
  function renderVamRows(masterId: string) {
    const roots = virtualAccounts.filter(
      (v) => v.masterAccountId === masterId && !v.parentVirtualId,
    );
    const childrenMap = new Map<string, VirtualAccount[]>();
    for (const v of virtualAccounts) {
      if (v.parentVirtualId) {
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
        {roots.map((root) => {
          const children = childrenMap.get(root.id) ?? [];
          return (
            <div key={root.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border-hairline)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
                <div>
                  <div style={{ fontWeight: 600 }}>{root.name}</div>
                  <div className="meta-line" style={{ marginTop: 2 }}>
                    <span className="tabular-nums">{root.virtualIban}</span>
                    <span>· BU: {root.businessUnit}</span>
                    <span>· Rule: {root.autoReconcileTag}</span>
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div className="tabular-nums" style={{ fontWeight: 600 }}>
                    {formatMoney(root.allocatedBalance, root.currency)}
                  </div>
                  <span className={`status-text ${statusClass(root.status)}`}>
                    {root.status.replace(/_/g, ' ')}
                  </span>
                </div>
              </div>
              {children.map((child) => (
                <div
                  key={child.id}
                  className="vam-child"
                  style={{
                    marginTop: 10,
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 16,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 500 }}>{child.name}</div>
                    <div className="meta-line">
                      <span className="tabular-nums">{child.virtualIban}</span>
                      <span>· BU: {child.businessUnit}</span>
                      <span>· Rule: {child.autoReconcileTag}</span>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div className="tabular-nums" style={{ fontWeight: 500 }}>
                      {formatMoney(child.allocatedBalance, child.currency)}
                    </div>
                    <span className={`status-text ${statusClass(child.status)}`}>
                      {child.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <>
      {/* Master Physical Accounts Table */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Master Physical Accounts</h2>
            <p className="surface-sub">Real-time ledger, available liquidity, and reservation holds</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="cib-table">
            <thead>
              <tr>
                <th>Account &amp; IBAN</th>
                <th>Institution / Type</th>
                <th>CCY</th>
                <th className="num">Ledger Balance</th>
                <th className="num">Available Balance</th>
                <th className="num">Active Holds</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((acc) => (
                <tr key={acc.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{acc.name}</div>
                    <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {acc.iban} · #{acc.accountNumber}
                    </div>
                  </td>
                  <td>
                    <div>{acc.bankName}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {acc.country} · {acc.accountType.replace(/_/g, ' ')}
                    </div>
                  </td>
                  <td className="tabular-nums">{acc.currency}</td>
                  <td className="num">{formatMoney(acc.ledgerBalance, acc.currency)}</td>
                  <td className="num" style={{ fontWeight: 600 }}>
                    {formatMoney(acc.availableBalance, acc.currency)}
                  </td>
                  <td className="num">{formatMoney(acc.holdAmount, acc.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* VAM Hierarchy + Provisioning Form */}
      <div className="grid-sidebar-split">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Virtual Account Management (VAM) Tree</h2>
              <p className="surface-sub">
                Multi-tier virtual IBAN hierarchy for automated receivables reconciliation
              </p>
            </div>
          </div>
          {accounts.map((acc) => (
            <div key={acc.id} style={{ marginBottom: 18 }}>
              <div
                style={{
                  padding: '8px 12px',
                  background: 'var(--bg-subtle)',
                  borderRadius: 6,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                <span>
                  {acc.name} ({acc.currency})
                </span>
                <span className="tabular-nums">{formatMoney(acc.ledgerBalance, acc.currency)}</span>
              </div>
              <div style={{ padding: '4px 10px' }}>{renderVamRows(acc.id)}</div>
            </div>
          ))}
        </div>

        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Provision Virtual IBAN</h2>
              <p className="surface-sub">
                Zero-balance nodes activate immediately; funded allocations route through Approval Engine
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
              <label htmlFor="vam-parent">Parent Virtual Node (Optional)</label>
              <select
                id="vam-parent"
                value={parentVirtualId}
                onChange={(e) => setParentVirtualId(e.target.value)}
              >
                <option value="">Root node under Master Account</option>
                {candidateParents.map((v) => (
                  <option key={v.id} value={v.id}>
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

      {/* Live Double-Entry Ledger Stream */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Account Statement &amp; Ledger Postings</h2>
            <p className="surface-sub">Real-time settled debits and credits across corporate accounts</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="cib-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Reference</th>
                <th>Description</th>
                <th>Direction</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {ledgerEntries.map((entry) => (
                <tr key={entry.id}>
                  <td className="tabular-nums" style={{ fontSize: 12 }}>
                    {formatDateTime(entry.createdAt)}
                  </td>
                  <td className="tabular-nums">{entry.reference}</td>
                  <td>{entry.description}</td>
                  <td>
                    <span
                      className={`status-text ${entry.direction === 'CREDIT' ? 'status-nominal' : 'status-neutral'}`}
                    >
                      {entry.direction}
                    </span>
                  </td>
                  <td className="num">{formatMoney(entry.amount, entry.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
