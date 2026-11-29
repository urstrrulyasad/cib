import { useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import { createSweepRule, predictLiquidityWithAi, submitLiquiditySweep } from '../lib/cib-api';
import type {
  FxRate,
  PredictiveLiquidityResult,
  SweepProposal,
  SweepRule,
  WorkspacePayload,
} from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, formatMoney, statusClass } from '../lib/format';

interface LiquidityFxViewProps {
  workspace: WorkspacePayload;
  fxRates: FxRate[];
  aiConfigured: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function LiquidityFxView({
  workspace,
  fxRates,
  aiConfigured,
  onRefresh,
  onNotify,
}: LiquidityFxViewProps) {
  const { accounts, sweepRules, sweepExecutions, corporate, actor } = workspace;

  const [prediction, setPrediction] = useState<PredictiveLiquidityResult | null>(null);
  const [predicting, setPredicting] = useState(false);
  const [queueingProposalIdx, setQueueingProposalIdx] = useState<number | null>(null);

  // Manual sweep state
  const [sourceAccountId, setSourceAccountId] = useState(accounts[0]?.id ?? '');
  const [targetAccountId, setTargetAccountId] = useState(accounts[1]?.id ?? accounts[0]?.id ?? '');
  const [sweepAmount, setSweepAmount] = useState('50000');
  const [rationale, setRationale] = useState('Treasury pooling to primary concentration account');
  const [submittingSweep, setSubmittingSweep] = useState(false);

  // Rule composer state
  const [ruleName, setRuleName] = useState('');
  const [ruleType, setRuleType] = useState<SweepRule['ruleType']>('TARGET_THRESHOLD');
  const [thresholdAmount, setThresholdAmount] = useState('100000');
  const [frequency, setFrequency] = useState<SweepRule['frequency']>('END_OF_DAY');
  const [creatingRule, setCreatingRule] = useState(false);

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
        thresholdAmount: Number(thresholdAmount),
        frequency,
      });
      await onRefresh();
      setRuleName('');
      onNotify('success', `Automated sweep rule "${created.name}" activated.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not create sweep rule.'));
    } finally {
      setCreatingRule(false);
    }
  }

  return (
    <>
      {/* Engine 4: Predictive Liquidity & FX Sweeping */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">AI Predictive Liquidity &amp; FX Sweeping Engine</h2>
            <p className="surface-sub">
              Analyzes multi-currency idle balances, upcoming obligations, and FX spots to propose
              yield-optimizing sweeps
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
            Click <strong>Generate AI Forecast &amp; Sweeps</strong> to compute a 30-day cashflow
            projection and actionable cross-currency sweep proposals for {corporate.name}.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
              <div className="kpi-cell">
                <div className="kpi-label">30-Day Net Projection</div>
                <div className="kpi-value">{formatCompactUsd(prediction.net30dProjectionUsd)}</div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Idle Cash Identified</div>
                <div className="kpi-value">{formatCompactUsd(prediction.idleCashIdentifiedUsd)}</div>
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
                          {formatMoney(prop.sourceAmount, prop.sourceCurrency)} → {prop.targetCurrency}
                        </span>
                        <span>· Est. Annual Yield: {formatCompactUsd(prop.estimatedAnnualBenefitUsd)}</span>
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

      {/* Split: Manual Sweep / Sweep Rule Builder + Live FX Spot Desk */}
      <div className="grid-sidebar-split">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Execute Sweep / Configure Pooling Rule</h2>
              <p className="surface-sub">ZBA, target-balancing, and cross-currency FX concentration</p>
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

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-hairline)', margin: '18px 0' }} />

          <form onSubmit={handleCreateRule} className="form-grid">
            <div className="form-field">
              <label htmlFor="rule-name">New Automated Rule Name</label>
              <input
                id="rule-name"
                required
                placeholder="e.g., EOD Surplus Sweep to USD Pool"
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
                <option value="ZERO_BALANCE">Zero Balance (ZBA)</option>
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
                value={thresholdAmount}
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
            <div className="form-field full">
              <button type="submit" className="btn" disabled={creatingRule}>
                {creatingRule ? 'Saving Rule...' : 'Activate Automated Sweep Rule'}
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
              <h2 className="surface-title">Active Liquidity Sweep Rules</h2>
              <p className="surface-sub">Automated ZBA and concentration rules</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Rule Name</th>
                  <th>Type</th>
                  <th className="num">Threshold</th>
                  <th>Cadence</th>
                </tr>
              </thead>
              <tbody>
                {sweepRules.map((r) => (
                  <tr key={r.id}>
                    <td style={{ fontWeight: 500 }}>{r.name}</td>
                    <td>{r.ruleType.replace(/_/g, ' ')}</td>
                    <td className="num">{formatMoney(r.thresholdAmount, r.currency)}</td>
                    <td>
                      <span className={`status-text ${statusClass(r.status)}`}>
                        {r.frequency.replace(/_/g, ' ')}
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
              <h2 className="surface-title">Sweep Executions Log</h2>
              <p className="surface-sub">Manual and AI-recommended concentration sweeps</p>
            </div>
          </div>
          {sweepExecutions.length === 0 ? (
            <p style={{ margin: 0, color: 'var(--text-muted)' }}>No sweep executions yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>ID / Date</th>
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
                          {formatDateTime(ex.createdAt)}
                        </div>
                      </td>
                      <td className="tabular-nums">
                        {formatMoney(ex.sourceAmount, ex.sourceCurrency)} →{' '}
                        {formatMoney(ex.targetAmount, ex.targetCurrency)}
                      </td>
                      <td className="num">{ex.fxRateApplied.toFixed(4)}</td>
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
  );
}
