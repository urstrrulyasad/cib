import { useEffect, useMemo, useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import {
  bookFxConversionDealApi,
  createNotionalPoolApi,
  createSweepRule,
  evaluateSweepRuleApi,
  predictLiquidityWithAi,
  simulateNotionalPoolApi,
  submitLiquiditySweep,
} from '../lib/cib-api';
import type {
  FxConversionDeal,
  FxRate,
  NotionalPoolSimulationResult,
  PredictiveLiquidityResult,
  SweepProposal,
  SweepRule,
  WorkspacePayload,
} from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, formatMoney, isFeatureEnabled, statusClass } from '../lib/format';

interface LiquidityFxViewProps {
  workspace: WorkspacePayload;
  fxRates: FxRate[];
  aiConfigured: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

type LiquiditySubTab = 'sweeps' | 'pooling' | 'fx' | 'intercompany';

export function LiquidityFxView({
  workspace,
  fxRates,
  aiConfigured,
  onRefresh,
  onNotify,
}: LiquidityFxViewProps) {
  const {
    accounts,
    sweepRules,
    sweepExecutions,
    notionalPools = [],
    intercompanyLoans = [],
    fxConversionDeals = [],
    corporate,
    actor,
    featureFlags,
  } = workspace;

  const poolingFxEnabled = isFeatureEnabled(featureFlags, 'FEAT_NOTIONAL_POOLING_FX');

  const [subTab, setSubTab] = useState<LiquiditySubTab>('sweeps');

  useEffect(() => {
    if (!poolingFxEnabled && (subTab === 'pooling' || subTab === 'fx')) {
      setSubTab('sweeps');
    }
  }, [poolingFxEnabled, subTab]);

  // Engine 4: AI Predictive Liquidity
  const [prediction, setPrediction] = useState<PredictiveLiquidityResult | null>(null);
  const [predicting, setPredicting] = useState(false);
  const [queueingProposalIdx, setQueueingProposalIdx] = useState<number | null>(null);

  // Manual sweep & rule composer state
  const [sourceAccountId, setSourceAccountId] = useState(accounts[0]?.id ?? '');
  const [targetAccountId, setTargetAccountId] = useState(accounts[1]?.id ?? accounts[0]?.id ?? '');
  const [sweepAmount, setSweepAmount] = useState('50000');
  const [rationale, setRationale] = useState('Treasury pooling to primary concentration account');
  const [submittingSweep, setSubmittingSweep] = useState(false);

  const [ruleName, setRuleName] = useState('');
  const [ruleType, setRuleType] = useState<SweepRule['ruleType']>('TARGET_THRESHOLD');
  const [thresholdAmount, setThresholdAmount] = useState('100000');
  const [frequency, setFrequency] = useState<SweepRule['frequency']>('END_OF_DAY');
  const [cutoffWindow, setCutoffWindow] = useState('17:00 GST');
  const [intercompanyTracked, setIntercompanyTracked] = useState(true);
  const [creatingRule, setCreatingRule] = useState(false);
  const [evaluatingRuleId, setEvaluatingRuleId] = useState<string | null>(null);

  // Notional Pooling & Simulation state
  const [selectedPoolId, setSelectedPoolId] = useState(notionalPools[0]?.id ?? '');
  const [adjustments, setAdjustments] = useState<Record<string, string>>({});
  const [simResult, setSimResult] = useState<NotionalPoolSimulationResult | null>(null);
  const [simulating, setSimulating] = useState(false);

  const [newPoolName, setNewPoolName] = useState('');
  const [newPoolCurrency, setNewPoolCurrency] = useState(corporate.baseCurrency || 'USD');
  const [newPoolCreditBps, setNewPoolCreditBps] = useState('315');
  const [newPoolDebitBps, setNewPoolDebitBps] = useState('665');
  const [newPoolAccountIds, setNewPoolAccountIds] = useState<string[]>(
    accounts.slice(0, 2).map((a) => a.id),
  );
  const [creatingPool, setCreatingPool] = useState(false);

  // Treasury FX Spot/Forward Deal Desk state
  const [fxDealType, setFxDealType] = useState<FxConversionDeal['dealType']>('SPOT');
  const [fxSourceAccountId, setFxSourceAccountId] = useState(accounts[0]?.id ?? '');
  const [fxTargetAccountId, setFxTargetAccountId] = useState(
    accounts.find((a) => a.currency !== accounts[0]?.currency)?.id ??
      accounts[1]?.id ??
      accounts[0]?.id ??
      '',
  );
  const [fxSellAmount, setFxSellAmount] = useState('100000');
  const [fxValueDate, setFxValueDate] = useState(() => {
    const d = new Date(Date.now() + 2 * 86_400_000);
    return d.toISOString().slice(0, 10);
  });
  const [bookingFx, setBookingFx] = useState(false);

  // Keep account & pool selections aligned on corporate tenant switch
  useEffect(() => {
    const first = accounts[0]?.id ?? '';
    const second = accounts[1]?.id ?? first;
    const cross = accounts.find((a) => a.currency !== accounts[0]?.currency)?.id ?? second;
    setSourceAccountId(first);
    setTargetAccountId(second);
    setFxSourceAccountId(first);
    setFxTargetAccountId(cross);
    setSelectedPoolId(notionalPools[0]?.id ?? '');
    setNewPoolCurrency(corporate.baseCurrency || 'USD');
    setNewPoolAccountIds(accounts.slice(0, 2).map((a) => a.id));
    setPrediction(null);
    setSimResult(null);
    setAdjustments({});
  }, [corporate.id]);

  const activePool = useMemo(
    () => notionalPools.find((p) => p.id === selectedPoolId) ?? notionalPools[0] ?? null,
    [notionalPools, selectedPoolId],
  );

  const fxPreviewQuote = useMemo(() => {
    const src = accounts.find((a) => a.id === fxSourceAccountId);
    const dst = accounts.find((a) => a.id === fxTargetAccountId);
    const sellAmt = Number(fxSellAmount);
    if (!src || !dst || src.currency === dst.currency || !Number.isFinite(sellAmt) || sellAmt <= 0) {
      return null;
    }
    const srcFx = fxRates.find((r) => r.currency === src.currency);
    const dstFx = fxRates.find((r) => r.currency === dst.currency);
    if (!srcFx || !dstFx) return null;
    const spreadBps =
      Math.max(srcFx.spreadBps, dstFx.spreadBps) + (fxDealType === 'FORWARD' ? 5 : 0);
    const midCross = srcFx.usdPerUnit / dstFx.usdPerUnit;
    const lockedRate = Number((midCross * (1 - spreadBps / 10000)).toFixed(6));
    const buyAmount = Number((sellAmt * lockedRate).toFixed(2));
    return {
      sellCurrency: src.currency,
      buyCurrency: dst.currency,
      lockedRate,
      spreadBps,
      buyAmount,
    };
  }, [accounts, fxRates, fxSourceAccountId, fxTargetAccountId, fxSellAmount, fxDealType]);

  async function handleRunAiPrediction() {
    setPredicting(true);
    try {
      const result = await predictLiquidityWithAi(corporate.id, actor.id);
      setPrediction(result);
      onNotify(
        'success',
        `AI Liquidity Engine generated ${result.proposals.length} sweep recommendations.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'AI predictive liquidity engine failed.'));
    } finally {
      setPredicting(false);
    }
  }

  async function handleQueueAiProposal(proposal: SweepProposal, idx: number) {
    setQueueingProposalIdx(idx);
    try {
      const res = await submitLiquiditySweep(corporate.id, actor.id, {
        sourceAccountId: proposal.sourceAccountId,
        targetAccountId: proposal.targetAccountId,
        sourceAmount: proposal.sourceAmount,
        aiRecommended: true,
        rationale: `${proposal.title} — ${proposal.rationale}`,
      });
      await onRefresh();
      onNotify(
        'success',
        `AI sweep ${res.execution.id} queued for approval (${res.approval.policyName}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not queue AI sweep recommendation.'));
    } finally {
      setQueueingProposalIdx(null);
    }
  }

  async function handleManualSweep(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingSweep(true);
    try {
      const res = await submitLiquiditySweep(corporate.id, actor.id, {
        sourceAccountId,
        targetAccountId,
        sourceAmount: Number(sweepAmount),
        aiRecommended: false,
        rationale: rationale.trim(),
      });
      await onRefresh();
      onNotify('success', `Sweep ${res.execution.id} submitted to Approval Engine.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Sweep submission failed.'));
    } finally {
      setSubmittingSweep(false);
    }
  }

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    setCreatingRule(true);
    try {
      const created = await createSweepRule(corporate.id, actor.id, {
        name: ruleName.trim(),
        ruleType,
        sourceAccountId,
        targetAccountId,
        thresholdAmount: ruleType === 'ZERO_BALANCE' ? 0 : Number(thresholdAmount),
        frequency,
        cutoffWindow: cutoffWindow.trim() || undefined,
        intercompanyTracked,
      });
      await onRefresh();
      setRuleName('');
      onNotify(
        'success',
        `Sweep rule "${created.name}" staged for Maker-Checker approval (${created.status}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not stage sweep rule.'));
    } finally {
      setCreatingRule(false);
    }
  }

  async function handleEvaluateRule(rule: SweepRule) {
    setEvaluatingRuleId(rule.id);
    try {
      const result = await evaluateSweepRuleApi(corporate.id, actor.id, rule.id);
      await onRefresh();
      if (!result.triggered || result.surplus <= 0) {
        onNotify(
          'success',
          `Rule "${rule.name}" evaluated: no surplus above floor (0 ${rule.currency} queued).`,
        );
      } else {
        onNotify(
          'success',
          `Rule "${rule.name}" queued ${formatMoney(result.surplus, rule.currency)} sweep (${result.execution?.id}) for approval.`,
        );
      }
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not evaluate sweep rule.'));
    } finally {
      setEvaluatingRuleId(null);
    }
  }

  async function handleSimulatePool() {
    if (!activePool) return;
    setSimulating(true);
    try {
      const parsed: Record<string, number> = {};
      for (const accId of activePool.accountIds) {
        const raw = Number(adjustments[accId] ?? 0);
        if (Number.isFinite(raw) && raw !== 0) {
          parsed[accId] = raw;
        }
      }
      const res = await simulateNotionalPoolApi(corporate.id, actor.id, activePool.id, parsed);
      setSimResult(res);
      onNotify(
        'success',
        `Simulated notional offset yield: ${formatMoney(res.annualInterestSavingsBase, res.baseCurrency)} annualized savings.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Notional pool simulation failed.'));
    } finally {
      setSimulating(false);
    }
  }

  async function handleCreatePool(e: React.FormEvent) {
    e.preventDefault();
    setCreatingPool(true);
    try {
      const pool = await createNotionalPoolApi(corporate.id, actor.id, {
        name: newPoolName.trim(),
        baseCurrency: newPoolCurrency.trim().toUpperCase(),
        accountIds: newPoolAccountIds,
        creditRateBps: Number(newPoolCreditBps),
        debitRateBps: Number(newPoolDebitBps),
      });
      await onRefresh();
      setSelectedPoolId(pool.id);
      setNewPoolName('');
      onNotify('success', `Notional pool "${pool.name}" created with ${pool.accountIds.length} accounts.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not create notional pool.'));
    } finally {
      setCreatingPool(false);
    }
  }

  function togglePoolParticipant(accId: string) {
    setNewPoolAccountIds((prev) =>
      prev.includes(accId) ? prev.filter((id) => id !== accId) : [...prev, accId],
    );
  }

  async function handleBookFxDeal(e: React.FormEvent) {
    e.preventDefault();
    setBookingFx(true);
    try {
      const res = await bookFxConversionDealApi(corporate.id, actor.id, {
        dealType: fxDealType,
        sourceAccountId: fxSourceAccountId,
        targetAccountId: fxTargetAccountId,
        sellAmount: Number(fxSellAmount),
        valueDate: fxDealType === 'FORWARD' ? fxValueDate : undefined,
      });
      await onRefresh();
      onNotify(
        'success',
        `${res.deal.dealType} FX deal ${res.deal.id} locked at ${res.deal.lockedRate} and routed for approval.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not book FX conversion deal.'));
    } finally {
      setBookingFx(false);
    }
  }

  return (
    <>
      {/* Sub-navigation for Liquidity, Pooling & FX Modules */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div className="segmented" role="tablist" aria-label="Liquidity and FX modules">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'sweeps'}
            className={subTab === 'sweeps' ? 'active' : ''}
            onClick={() => setSubTab('sweeps')}
          >
            Sweeps &amp; AI Forecast
          </button>
          {poolingFxEnabled && (
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'pooling'}
              className={subTab === 'pooling' ? 'active' : ''}
              onClick={() => setSubTab('pooling')}
            >
              Notional Pooling &amp; Yield ({notionalPools.length})
            </button>
          )}
          {poolingFxEnabled && (
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'fx'}
              className={subTab === 'fx' ? 'active' : ''}
              onClick={() => setSubTab('fx')}
            >
              Treasury FX Deal Desk ({fxConversionDeals.length})
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'intercompany'}
            className={subTab === 'intercompany' ? 'active' : ''}
            onClick={() => setSubTab('intercompany')}
          >
            Intercompany Ledger ({intercompanyLoans.length})
          </button>
        </div>

        <div className="meta-line">
          <span>{accounts.length} active cash accounts</span>
          <span>·</span>
          <span>Base CCY: {corporate.baseCurrency}</span>
        </div>
      </div>

      {subTab === 'sweeps' && (
        <>
          {/* Engine 4: Predictive Liquidity & FX Sweeping */}
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">AI Predictive Liquidity &amp; FX Sweeping Engine</h2>
                <p className="surface-sub">
                  Analyzes multi-currency idle balances, upcoming obligations, and FX spots to
                  propose yield-optimizing sweeps (all executions require Maker-Checker approval)
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={predicting}
                onClick={handleRunAiPrediction}
              >
                {predicting
                  ? 'Forecasting Liquidity...'
                  : aiConfigured
                    ? 'Generate AI Forecast & Sweeps'
                    : 'Generate Forecast (Requires Key)'}
              </button>
            </div>

            {!prediction ? (
              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13.5 }}>
                Click <strong>Generate AI Forecast &amp; Sweeps</strong> to compute a 30-day
                cashflow projection and actionable cross-currency sweep proposals for{' '}
                {corporate.name}.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="kpi-grid-3">
                  <div className="kpi-cell">
                    <div className="kpi-label">30-Day Net Projection</div>
                    <div className="kpi-value">
                      {formatCompactUsd(prediction.net30dProjectionUsd)}
                    </div>
                  </div>
                  <div className="kpi-cell">
                    <div className="kpi-label">Idle Cash Identified</div>
                    <div className="kpi-value">
                      {formatCompactUsd(prediction.idleCashIdentifiedUsd)}
                    </div>
                  </div>
                  <div className="kpi-cell">
                    <div className="kpi-label">Actionable Proposals</div>
                    <div className="kpi-value">{prediction.proposals.length}</div>
                  </div>
                </div>

                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
                  {prediction.forecastSummary}
                </p>

                {prediction.proposals.length > 0 && (
                  <div className="list-rows">
                    {prediction.proposals.map((prop, idx) => (
                      <div key={idx} className="list-row">
                        <div>
                          <div style={{ fontWeight: 600 }}>{prop.title}</div>
                          <div className="meta-line" style={{ marginTop: 3 }}>
                            <span className="tabular-nums">
                              {formatMoney(prop.sourceAmount, prop.sourceCurrency)} →{' '}
                              {prop.targetCurrency}
                            </span>
                            <span>
                              · Est. Annual Yield: {formatCompactUsd(prop.estimatedAnnualBenefitUsd)}
                            </span>
                          </div>
                          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                            {prop.rationale}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={queueingProposalIdx === idx}
                          onClick={() => handleQueueAiProposal(prop, idx)}
                        >
                          {queueingProposalIdx === idx ? 'Queueing...' : 'Queue Sweep for Approval'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Split: Manual Sweep / Approval-Gated Sweep Rule Builder + Live FX Spot Desk */}
          <div className="grid-sidebar-split">
            <div className="surface">
              <div className="surface-header">
                <div>
                  <h2 className="surface-title">Execute Sweep &amp; Configure Pooling Rules</h2>
                  <p className="surface-sub">
                    ZBA, target-balancing, and cross-currency concentration (rules enter Approval
                    Engine)
                  </p>
                </div>
              </div>

              <form onSubmit={handleManualSweep} className="form-grid">
                <div className="form-field">
                  <label htmlFor="swp-src">Source Account</label>
                  <select
                    id="swp-src"
                    value={sourceAccountId}
                    onChange={(e) => setSourceAccountId(e.target.value)}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.currency} · Avail {a.availableBalance.toLocaleString()})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="swp-dst">Target Concentration Account</label>
                  <select
                    id="swp-dst"
                    value={targetAccountId}
                    onChange={(e) => setTargetAccountId(e.target.value)}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.currency})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="swp-amt">Sweep Amount (Source CCY)</label>
                  <input
                    id="swp-amt"
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={sweepAmount}
                    onChange={(e) => setSweepAmount(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="swp-rat">Treasury Rationale</label>
                  <input
                    id="swp-rat"
                    required
                    value={rationale}
                    onChange={(e) => setRationale(e.target.value)}
                  />
                </div>
                <div className="form-field full">
                  <button type="submit" className="btn btn-primary" disabled={submittingSweep}>
                    {submittingSweep ? 'Submitting Sweep...' : 'Submit Sweep to Approval Engine'}
                  </button>
                </div>
              </form>

              <hr
                style={{
                  border: 'none',
                  borderTop: '1px solid var(--border-hairline)',
                  margin: '18px 0',
                }}
              />

              <form onSubmit={handleCreateRule} className="form-grid">
                <div className="form-field">
                  <label htmlFor="rule-name">New Automated Rule Name</label>
                  <input
                    id="rule-name"
                    required
                    placeholder="e.g., EOD ZBA Sweep to Concentration Pool"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="rule-type">Pooling Mechanics</label>
                  <select
                    id="rule-type"
                    value={ruleType}
                    onChange={(e) => setRuleType(e.target.value as SweepRule['ruleType'])}
                  >
                    <option value="ZERO_BALANCE">Zero Balance (ZBA · Floor 0)</option>
                    <option value="TARGET_THRESHOLD">Target Balance Threshold</option>
                    <option value="CROSS_CURRENCY_FX">Cross-Currency FX Sweep</option>
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="rule-thresh">Retained Floor / Threshold</label>
                  <input
                    id="rule-thresh"
                    type="number"
                    min="0"
                    step="100"
                    disabled={ruleType === 'ZERO_BALANCE'}
                    value={ruleType === 'ZERO_BALANCE' ? '0' : thresholdAmount}
                    onChange={(e) => setThresholdAmount(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="rule-freq">Schedule Cadence</label>
                  <select
                    id="rule-freq"
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value as SweepRule['frequency'])}
                  >
                    <option value="END_OF_DAY">End of Day (EOD)</option>
                    <option value="INTRADAY">Intraday (Hourly)</option>
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="rule-cutoff">Cut-off Window</label>
                  <input
                    id="rule-cutoff"
                    value={cutoffWindow}
                    onChange={(e) => setCutoffWindow(e.target.value)}
                    placeholder="e.g., 17:00 GST"
                  />
                </div>
                <div className="form-field" style={{ justifyContent: 'flex-end' }}>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      cursor: 'pointer',
                      minHeight: 36,
                    }}
                  >
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={intercompanyTracked}
                      onChange={(e) => setIntercompanyTracked(e.target.checked)}
                    />
                    <span>Track Intercompany Loan Position</span>
                  </label>
                </div>
                <div className="form-field full">
                  <button type="submit" className="btn" disabled={creatingRule}>
                    {creatingRule ? 'Staging Rule...' : 'Propose Sweep Rule (Approval Gated)'}
                  </button>
                </div>
              </form>
            </div>

            {/* Live Institutional FX Rates */}
            <div className="surface">
              <div className="surface-header">
                <div>
                  <h2 className="surface-title">Corporate Treasury FX Spot Desk</h2>
                  <p className="surface-sub">Mid-market reference vs USD &amp; corporate spread (bps)</p>
                </div>
              </div>
              <div className="table-wrap">
                <table className="cib-table">
                  <thead>
                    <tr>
                      <th>Currency</th>
                      <th className="num">USD per 1 Unit</th>
                      <th className="num">Spread (bps)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fxRates.map((fx) => (
                      <tr key={fx.currency}>
                        <td style={{ fontWeight: 600 }}>{fx.currency}</td>
                        <td className="num">{fx.usdPerUnit.toFixed(4)}</td>
                        <td className="num">{fx.spreadBps}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Configured Sweep Rules & Executions */}
          <div className="grid-2">
            <div className="surface">
              <div className="surface-header">
                <div>
                  <h2 className="surface-title">Liquidity Sweep Rules</h2>
                  <p className="surface-sub">
                    Approval-gated ZBA and concentration rules with live surplus evaluation
                  </p>
                </div>
              </div>
              <div className="table-wrap">
                <table className="cib-table">
                  <thead>
                    <tr>
                      <th>Rule &amp; Cut-off</th>
                      <th>Type</th>
                      <th className="num">Floor</th>
                      <th>Status</th>
                      <th className="num">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sweepRules.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <div style={{ fontWeight: 500 }}>{r.name}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {r.frequency.replace(/_/g, ' ')}
                            {r.cutoffWindow ? ` · ${r.cutoffWindow}` : ''}
                            {r.intercompanyTracked ? ' · Intercompany' : ''}
                          </div>
                        </td>
                        <td>{r.ruleType.replace(/_/g, ' ')}</td>
                        <td className="num">{formatMoney(r.thresholdAmount, r.currency)}</td>
                        <td>
                          <span className={`status-text ${statusClass(r.status)}`}>
                            {r.status.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="num">
                          <button
                            type="button"
                            className="btn"
                            style={{ minHeight: 28, padding: '4px 10px', fontSize: 12 }}
                            disabled={r.status !== 'ACTIVE' || evaluatingRuleId === r.id}
                            onClick={() => handleEvaluateRule(r)}
                          >
                            {evaluatingRuleId === r.id ? 'Evaluating...' : 'Evaluate Now'}
                          </button>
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
                  <h2 className="surface-title">Sweep Executions Log</h2>
                  <p className="surface-sub">Rule-evaluated, manual, and AI-proposed sweeps</p>
                </div>
              </div>
              {sweepExecutions.length === 0 ? (
                <p style={{ margin: 0, color: 'var(--text-muted)' }}>No sweep executions yet.</p>
              ) : (
                <div className="table-wrap">
                  <table className="cib-table">
                    <thead>
                      <tr>
                        <th>ID / Source</th>
                        <th>Conversion</th>
                        <th className="num">FX Rate</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sweepExecutions.map((ex) => (
                        <tr key={ex.id}>
                          <td>
                            <div className="tabular-nums" style={{ fontWeight: 600 }}>
                              {ex.id}
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                              {ex.aiRecommended ? 'AI Proposed · ' : ''}
                              {ex.intercompanyTracked ? 'IC Tracked · ' : ''}
                              {formatDateTime(ex.createdAt)}
                            </div>
                          </td>
                          <td className="tabular-nums">
                            {formatMoney(ex.sourceAmount, ex.sourceCurrency)} →{' '}
                            {formatMoney(ex.targetAmount, ex.targetCurrency)}
                          </td>
                          <td className="num">
                            {ex.fxRateApplied.toFixed(4)}
                            {ex.fxSpreadBps ? ` (${ex.fxSpreadBps} bps)` : ''}
                          </td>
                          <td>
                            <span className={`status-text ${statusClass(ex.status)}`}>
                              {ex.status.replace(/_/g, ' ')}
                            </span>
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
      )}

      {subTab === 'pooling' && (
        <div className="grid-sidebar-split">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Multi-Currency Notional Pool Simulator</h2>
                <p className="surface-sub">
                  Model debit/credit interest offset savings across participating entity accounts
                  without moving physical cash
                </p>
              </div>
              {activePool && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={simulating}
                  onClick={handleSimulatePool}
                >
                  {simulating ? 'Simulating...' : 'Run Notional Offset Simulation'}
                </button>
              )}
            </div>

            {notionalPools.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
                No notional pools configured for {corporate.name}. Create one on the right panel.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="form-grid">
                  <div className="form-field full">
                    <label htmlFor="np-select">Active Notional Pool Structure</label>
                    <select
                      id="np-select"
                      value={activePool?.id ?? ''}
                      onChange={(e) => {
                        setSelectedPoolId(e.target.value);
                        setSimResult(null);
                      }}
                    >
                      {notionalPools.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.baseCurrency} · Credit {p.creditRateBps} bps / Debit{' '}
                          {p.debitRateBps} bps · {p.accountIds.length} accounts)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {activePool && (
                  <div className="table-wrap">
                    <table className="cib-table">
                      <thead>
                        <tr>
                          <th>Participant Account</th>
                          <th>CCY</th>
                          <th className="num">Physical Avail</th>
                          <th className="num">Sim Adjustment ({activePool.baseCurrency})</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activePool.accountIds.map((accId) => {
                          const acc = accounts.find((a) => a.id === accId);
                          if (!acc) return null;
                          return (
                            <tr key={acc.id}>
                              <td>
                                <div style={{ fontWeight: 500 }}>{acc.name}</div>
                                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                                  {acc.iban}
                                </div>
                              </td>
                              <td>{acc.currency}</td>
                              <td className="num">
                                {formatMoney(acc.availableBalance, acc.currency)}
                              </td>
                              <td className="num">
                                <input
                                  type="number"
                                  aria-label={`Simulation adjustment for ${acc.name}`}
                                  placeholder="0 (e.g. -3500000)"
                                  value={adjustments[acc.id] ?? ''}
                                  onChange={(e) =>
                                    setAdjustments((prev) => ({
                                      ...prev,
                                      [acc.id]: e.target.value,
                                    }))
                                  }
                                  style={{
                                    width: 150,
                                    textAlign: 'right',
                                    padding: '5px 8px',
                                    borderRadius: 6,
                                    border: '1px solid var(--border-strong)',
                                    fontFamily: 'var(--font-mono)',
                                    fontSize: 12.5,
                                  }}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {simResult && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div className="kpi-grid">
                      <div className="kpi-cell">
                        <div className="kpi-label">Gross Positive</div>
                        <div className="kpi-value" style={{ fontSize: 17 }}>
                          {formatMoney(simResult.grossPositiveBase, simResult.baseCurrency)}
                        </div>
                      </div>
                      <div className="kpi-cell">
                        <div className="kpi-label">Gross Negative</div>
                        <div className="kpi-value" style={{ fontSize: 17 }}>
                          {formatMoney(simResult.grossNegativeBase, simResult.baseCurrency)}
                        </div>
                      </div>
                      <div className="kpi-cell">
                        <div className="kpi-label">Matched Offset</div>
                        <div className="kpi-value" style={{ fontSize: 17 }}>
                          {formatMoney(simResult.matchedOffsetBase, simResult.baseCurrency)}
                        </div>
                      </div>
                      <div className="kpi-cell">
                        <div className="kpi-label">Annual Offset Yield</div>
                        <div className="kpi-value" style={{ fontSize: 17, color: 'var(--status-green)' }}>
                          {formatMoney(simResult.annualInterestSavingsBase, simResult.baseCurrency)}
                        </div>
                        <div className="kpi-meta">
                          {formatCompactUsd(simResult.annualInterestSavingsUsd)} USD eq
                        </div>
                      </div>
                    </div>

                    <div className="table-wrap">
                      <table className="cib-table">
                        <thead>
                          <tr>
                            <th>Entity Account</th>
                            <th>Role</th>
                            <th className="num">Original Bal</th>
                            <th className="num">Sim Adj ({simResult.baseCurrency})</th>
                            <th className="num">Net Position ({simResult.baseCurrency})</th>
                          </tr>
                        </thead>
                        <tbody>
                          {simResult.participantRows.map((row) => (
                            <tr key={row.accountId}>
                              <td style={{ fontWeight: 500 }}>{row.accountName}</td>
                              <td>
                                <span
                                  className={`status-text ${
                                    row.role === 'CREDITOR' ? 'status-nominal' : 'status-danger'
                                  }`}
                                >
                                  {row.role}
                                </span>
                              </td>
                              <td className="num">
                                {formatMoney(row.originalBalance, row.currency)}
                              </td>
                              <td className="num">
                                {formatMoney(row.offsetAdjustmentBase, simResult.baseCurrency)}
                              </td>
                              <td className="num">
                                {formatMoney(row.netPositionBase, simResult.baseCurrency)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Configure Notional Cash Pool</h2>
                <p className="surface-sub">
                  Link 2 or more corporate accounts for interest compensation modeling
                </p>
              </div>
            </div>

            <form onSubmit={handleCreatePool} className="form-grid">
              <div className="form-field full">
                <label htmlFor="np-name">Pool Name</label>
                <input
                  id="np-name"
                  required
                  placeholder="e.g., MENA Multi-Currency Notional Pool"
                  value={newPoolName}
                  onChange={(e) => setNewPoolName(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="np-ccy">Base Valuation Currency</label>
                <select
                  id="np-ccy"
                  value={newPoolCurrency}
                  onChange={(e) => setNewPoolCurrency(e.target.value)}
                >
                  {fxRates.map((fx) => (
                    <option key={fx.currency} value={fx.currency}>
                      {fx.currency}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="np-cbps">Credit Rate (bps)</label>
                <input
                  id="np-cbps"
                  type="number"
                  min="1"
                  required
                  value={newPoolCreditBps}
                  onChange={(e) => setNewPoolCreditBps(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="np-dbps">Debit Overdraft Rate (bps)</label>
                <input
                  id="np-dbps"
                  type="number"
                  min="1"
                  required
                  value={newPoolDebitBps}
                  onChange={(e) => setNewPoolDebitBps(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <label>Participating Accounts (select at least 2)</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
                  {accounts.map((a) => (
                    <label
                      key={a.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 13,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={newPoolAccountIds.includes(a.id)}
                        onChange={() => togglePoolParticipant(a.id)}
                      />
                      <span>
                        {a.name} ({a.currency} · {formatMoney(a.availableBalance, a.currency)})
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="form-field full">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={creatingPool || newPoolAccountIds.length < 2}
                >
                  {creatingPool ? 'Creating Pool...' : 'Create Notional Pool'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {subTab === 'fx' && (
        <div className="grid-sidebar-split">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Book Treasury FX Spot / Forward Conversion Deal</h2>
                <p className="surface-sub">
                  Lock live rate + spread across corporate currency accounts (dual-control approval
                  before settlement)
                </p>
              </div>
            </div>

            <form onSubmit={handleBookFxDeal} className="form-grid">
              <div className="form-field">
                <label htmlFor="fx-type">Deal Tenor</label>
                <select
                  id="fx-type"
                  value={fxDealType}
                  onChange={(e) => setFxDealType(e.target.value as FxConversionDeal['dealType'])}
                >
                  <option value="SPOT">Spot (T+0 / T+2)</option>
                  <option value="FORWARD">Forward Hedge</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="fx-val">Value Date</label>
                <input
                  id="fx-val"
                  type="date"
                  disabled={fxDealType === 'SPOT'}
                  value={
                    fxDealType === 'SPOT' ? new Date().toISOString().slice(0, 10) : fxValueDate
                  }
                  onChange={(e) => setFxValueDate(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="fx-src">Sell Account (Debit)</label>
                <select
                  id="fx-src"
                  value={fxSourceAccountId}
                  onChange={(e) => setFxSourceAccountId(e.target.value)}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency} · Avail {a.availableBalance.toLocaleString()})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="fx-dst">Buy Account (Credit)</label>
                <select
                  id="fx-dst"
                  value={fxTargetAccountId}
                  onChange={(e) => setFxTargetAccountId(e.target.value)}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="fx-amt">Sell Amount</label>
                <input
                  id="fx-amt"
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={fxSellAmount}
                  onChange={(e) => setFxSellAmount(e.target.value)}
                />
              </div>
              <div className="form-field" style={{ justifyContent: 'flex-end' }}>
                {fxPreviewQuote ? (
                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    Indicative Buy:{' '}
                    <strong className="tabular-nums" style={{ color: 'var(--text-primary)' }}>
                      {formatMoney(fxPreviewQuote.buyAmount, fxPreviewQuote.buyCurrency)}
                    </strong>{' '}
                    @ {fxPreviewQuote.lockedRate.toFixed(6)} ({fxPreviewQuote.spreadBps} bps)
                  </div>
                ) : (
                  <div style={{ fontSize: 12.5, color: 'var(--status-amber)' }}>
                    Select distinct source and target account currencies.
                  </div>
                )}
              </div>
              <div className="form-field full">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={bookingFx || !fxPreviewQuote}
                >
                  {bookingFx ? 'Booking FX Deal...' : 'Lock Rate & Submit FX Deal for Approval'}
                </button>
              </div>
            </form>

            <hr
              style={{
                border: 'none',
                borderTop: '1px solid var(--border-hairline)',
                margin: '20px 0',
              }}
            />

            <h3 style={{ fontSize: 14.5, marginBottom: 10 }}>FX Conversion Deals Register</h3>
            {fxConversionDeals.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-muted)' }}>No FX deals booked yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="cib-table">
                  <thead>
                    <tr>
                      <th>Deal / Tenor</th>
                      <th>Pair</th>
                      <th className="num">Locked Rate</th>
                      <th>Value Date</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fxConversionDeals.map((d) => (
                      <tr key={d.id}>
                        <td>
                          <div className="tabular-nums" style={{ fontWeight: 600 }}>
                            {d.id}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {d.dealType} · {d.spreadBps} bps
                          </div>
                        </td>
                        <td className="tabular-nums">
                          {formatMoney(d.sellAmount, d.sellCurrency)} →{' '}
                          {formatMoney(d.buyAmount, d.buyCurrency)}
                        </td>
                        <td className="num">{d.lockedRate.toFixed(6)}</td>
                        <td className="tabular-nums">{d.valueDate}</td>
                        <td>
                          <span className={`status-text ${statusClass(d.status)}`}>
                            {d.status.replace(/_/g, ' ')}
                          </span>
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
                <h2 className="surface-title">Institutional FX Reference Rates</h2>
                <p className="surface-sub">Spot mid-rates vs USD and deal spread tiers</p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Currency</th>
                    <th className="num">USD per 1 Unit</th>
                    <th className="num">Spot Spread</th>
                  </tr>
                </thead>
                <tbody>
                  {fxRates.map((fx) => (
                    <tr key={fx.currency}>
                      <td style={{ fontWeight: 600 }}>{fx.currency}</td>
                      <td className="num">{fx.usdPerUnit.toFixed(4)}</td>
                      <td className="num">{fx.spreadBps} bps</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'intercompany' && (
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Intercompany Sweeping &amp; Loan Position Ledger</h2>
              <p className="surface-sub">
                Automated intercompany lending balances created upon execution of cross-border or
                intercompany-tracked liquidity sweeps
              </p>
            </div>
          </div>

          {intercompanyLoans.length === 0 ? (
            <p style={{ margin: 0, color: 'var(--text-muted)' }}>
              No intercompany loan positions recorded yet. Approve an intercompany-tracked sweep to
              generate a lender/borrower position.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Loan ID / Sweep</th>
                    <th>Lender Entity Account</th>
                    <th>Borrower Concentration Account</th>
                    <th className="num">Principal</th>
                    <th className="num">Rate (bps)</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {intercompanyLoans.map((loan) => (
                    <tr key={loan.id}>
                      <td>
                        <div className="tabular-nums" style={{ fontWeight: 600 }}>
                          {loan.id}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          Sweep {loan.sweepExecutionId} · {formatDateTime(loan.createdAt)}
                        </div>
                      </td>
                      <td>{loan.lenderAccountName}</td>
                      <td>{loan.borrowerAccountName}</td>
                      <td className="num">{formatMoney(loan.principalAmount, loan.currency)}</td>
                      <td className="num">{loan.interestRateBps} bps</td>
                      <td>
                        <span className={`status-text ${statusClass(loan.status)}`}>
                          {loan.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
