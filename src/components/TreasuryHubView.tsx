import { ArrowDownRight, ArrowRight, ArrowRightLeft, CheckCircle2, ChevronRight, Landmark, Sparkles, Wallet } from 'lucide-react';
import type { FxRate, WorkspacePayload } from '../lib/cib-types';
import { formatMoney, isFeatureEnabled, statusClass } from '../lib/format';

interface TreasuryHubViewProps {
  workspace: WorkspacePayload;
  fxRates: FxRate[];
  onNavigate: (tab: 'approvals' | 'payments' | 'liquidity' | 'accounts' | 'admin') => void;
  onOpenCopilot: () => void;
}

export function TreasuryHubView({ workspace, fxRates, onNavigate, onOpenCopilot }: TreasuryHubViewProps) {
  const { corporate, actor, accounts, approvalRequests, payments, featureFlags } = workspace;
  const entitled = new Set(accounts.map(a => a.id));
  const pending = approvalRequests.filter(a => a.status === 'IN_REVIEW' &&
    (a.makerId === actor.id || (a.sourceAccountId && entitled.has(a.sourceAccountId))));
  const recent = payments.filter(p => entitled.has(p.fromAccountId)).slice().sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6);
  const canPay = ['MAKER','CORP_ADMIN','TREASURER'].includes(actor.role) && isFeatureEnabled(featureFlags, 'MENU_PAYMENTS');
  const canAccounts = isFeatureEnabled(featureFlags, 'MENU_ACCOUNTS_VAM');
  const canApprovals = isFeatureEnabled(featureFlags, 'MENU_APPROVALS');
  const canLiquidity = isFeatureEnabled(featureFlags, 'MENU_LIQUIDITY_FX');
  const canAsk = isFeatureEnabled(featureFlags, 'FEAT_AI_COPILOT_DRAWER');
  const byCurrency = new Map<string, {available:number;ledger:number}>();
  for (const account of accounts) {
    const row = byCurrency.get(account.currency) ?? {available:0, ledger:0};
    row.available += account.availableBalance;
    row.ledger += account.ledgerBalance;
    byCurrency.set(account.currency,row);
  }
  const currencies = Array.from(byCurrency.entries()).sort((a,b) => (a[0]===corporate.baseCurrency?-1:b[0]===corporate.baseCurrency?1:a[0].localeCompare(b[0])));
  const base = fxRates.find(r=>r.currency===corporate.baseCurrency)?.usdPerUnit;
  const baseDisplay = (usd:number) => base && base>0 ? formatMoney(usd/base,corporate.baseCurrency) : formatMoney(usd,'USD');
  return (
    <div className="bank-home">
      <section className="bank-welcome">
        <div>
          <h1>Good to see you, {actor.name.split(' ')[0]}.</h1>
          <p>{corporate.name} · {corporate.baseCurrency} · Simulation only</p></div>
        {canPay && <button className="btn btn-primary bank-main-action" onClick={()=>onNavigate('payments')}><ArrowRightLeft size={18}/> Make a payment</button>}
      </section>

      <section className="bank-summary" aria-label="Cash and work summary">
        <article className="bank-cash-card">
          <div className="bank-card-title"><Wallet size={19}/> Available cash</div>
          <strong className="bank-cash-value">{baseDisplay(workspace.kpis.totalAvailableUsd)}</strong>
          <p>Estimated total in your company’s base currency</p>
          <div className="bank-cash-detail"><span>Total ledger cash</span><b>{baseDisplay(workspace.kpis.totalCashUsd)}</b></div>
          <span className="bank-cash-note">Demo rates · not a live exchange quote</span>
        </article>
        <article className="bank-stat-card"><div className="bank-card-title"><CheckCircle2 size={19}/> Waiting for approval</div>
          <strong>{pending.length}</strong><p>Items linked to your workspace</p>
          {canApprovals && <button className="bank-link" onClick={()=>onNavigate('approvals')}>Open approvals <ArrowRight size={16}/></button>}
        </article>
        <article className="bank-stat-card"><div className="bank-card-title"><Landmark size={19}/> Your accounts</div>
          <strong>{accounts.length}</strong><p>{byCurrency.size} currencies</p>
          {canAccounts && <button className="bank-link" onClick={()=>onNavigate('accounts')}>View accounts <ArrowRight size={16}/></button>}
        </article>
      </section>

      <section className="bank-actions" aria-label="Quick actions">
        <h2>What would you like to do?</h2>
        <div className="bank-action-grid">
          {canPay && <button onClick={()=>onNavigate('payments')}><ArrowRightLeft size={22}/><span><b>Send money</b><small>Domestic or international</small></span><ChevronRight size={16}/></button>}
          {canApprovals && <button onClick={()=>onNavigate('approvals')}><CheckCircle2 size={22}/><span><b>Review approvals</b><small>Check pending requests</small></span><ChevronRight size={16}/></button>}
          {canAccounts && <button onClick={()=>onNavigate('accounts')}><Landmark size={22}/><span><b>See account activity</b><small>Balances and statements</small></span><ChevronRight size={16}/></button>}
          {canLiquidity && <button onClick={()=>onNavigate('liquidity')}><ArrowDownRight size={22}/><span><b>Manage cash &amp; FX</b><small>Transfers and currency</small></span><ChevronRight size={16}/></button>}
        </div>
      </section>
      {canAsk && <section className="bank-assistant-card">
        <div className="bank-assistant-icon"><Sparkles size={25}/></div>
        <div><h2>Ask your banking assistant</h2><p>Get an account summary, review payment activity, or understand pending approvals. The assistant never moves money or approves transactions.</p></div>
        <button className="btn btn-primary" onClick={onOpenCopilot}>Ask a question <ArrowRight size={17}/></button>
      </section>}

      <div className="bank-detail-grid">
        <section className="surface bank-detail">
          <div className="surface-header"><div><h2 className="surface-title">Balances by currency</h2><p className="surface-sub">Available funds from accounts you can view</p></div></div>
          {currencies.length ? <ul className="bank-balance-list">{currencies.map(([ccy,row])=><li key={ccy}><span className="bank-ccy">{ccy}</span><div><strong>{formatMoney(row.available,ccy)}</strong><small>Ledger {formatMoney(row.ledger,ccy)}</small></div></li>)}</ul> : <p>No accounts available to this persona.</p>}
        </section>
        <section className="surface bank-detail">
          <div className="surface-header"><div><h2 className="surface-title">Recent payments</h2><p className="surface-sub">Activity in your visible accounts</p></div>{isFeatureEnabled(featureFlags,'MENU_PAYMENTS') && <button className="bank-link" onClick={()=>onNavigate('payments')}>View all <ArrowRight size={16}/></button>}</div>
          {recent.length ? <ul className="bank-payment-list">{recent.map(p=><li key={p.id}><span><b>{p.beneficiaryName}</b><small>{p.fromCountry} → {p.toCountry}</small></span><span><b>{formatMoney(p.amount,p.currency)}</b><small className={`status-text ${statusClass(p.status)}`}>{p.status.replaceAll('_',' ').toLowerCase()}</small></span></li>)}</ul> : <p>No recent payments in your visible accounts.</p>}
        </section>
      </div>
    </div>
  );
}
