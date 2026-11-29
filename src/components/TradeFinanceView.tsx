import { useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import { issueTradeInstrument, screenTradeWithAi } from '../lib/cib-api';
import type { WorkspacePayload } from '../lib/cib-types';
import { formatDateTime, formatMoney, statusClass } from '../lib/format';

interface TradeFinanceViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function TradeFinanceView({ workspace, onRefresh, onNotify }: TradeFinanceViewProps) {
  const { tradeInstruments, corporate, actor } = workspace;

  const [instrumentType, setInstrumentType] = useState<'LC' | 'BG'>('LC');
  const [beneficiaryName, setBeneficiaryName] = useState('');
  const [advisingBank, setAdvisingBank] = useState('');
  const [amount, setAmount] = useState('180000');
  const [currency, setCurrency] = useState('USD');
  const [incoterms, setIncoterms] = useState('CIF');
  const [expiryDate, setExpiryDate] = useState('2027-06-30');
  const [goodsOrContractSummary, setGoodsOrContractSummary] = useState('');

  const [aiScreening, setAiScreening] = useState<{
    status: 'CLEAR' | 'WARNING' | 'CRITICAL';
    notes: string[];
  } | null>(null);
  const [checkingAi, setCheckingAi] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleAiCheck() {
    if (!beneficiaryName.trim() || !advisingBank.trim() || !goodsOrContractSummary.trim()) {
      onNotify('error', 'Fill beneficiary, advising bank, and goods/contract summary first.');
      return;
    }
    setCheckingAi(true);
    try {
      const res = await screenTradeWithAi(corporate.id, actor.id, {
        instrumentType,
        beneficiaryName: beneficiaryName.trim(),
        advisingBank: advisingBank.trim(),
        amount: Number(amount) || 0,
        currency,
        incoterms,
        expiryDate,
        goodsOrContractSummary: goodsOrContractSummary.trim(),
      });
      setAiScreening(res);
      onNotify('success', `AI UCP 600 check complete: ${res.status}.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'AI trade discrepancy screening failed.'));
    } finally {
      setCheckingAi(false);
    }
  }

  async function handleIssue(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await issueTradeInstrument(corporate.id, actor.id, {
        instrumentType,
        beneficiaryName: beneficiaryName.trim(),
        advisingBank: advisingBank.trim(),
        amount: Number(amount),
        currency,
        incoterms,
        expiryDate,
        goodsOrContractSummary: goodsOrContractSummary.trim(),
        aiDiscrepancyStatus: aiScreening?.status ?? 'UNSCREENED',
        aiDiscrepancyNotes: aiScreening?.notes ?? [],
      });
      await onRefresh();
      setBeneficiaryName('');
      setAdvisingBank('');
      setGoodsOrContractSummary('');
      setAiScreening(null);
      onNotify(
        'success',
        `${res.instrument.instrumentType} ${res.instrument.referenceCode} routed to ${res.approval.policyName}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not issue trade instrument.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className="grid-sidebar-split">
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Issue Letter of Credit (LC) / Bank Guarantee (BG)</h2>
              <p className="surface-sub">
                ICC UCP 600 / URDG 758 issuance routed through the Central Approval Engine
              </p>
            </div>
          </div>

          <form onSubmit={handleIssue} className="form-grid">
            <div className="form-field">
              <label htmlFor="trd-type">Instrument Type</label>
              <select
                id="trd-type"
                value={instrumentType}
                onChange={(e) => setInstrumentType(e.target.value as 'LC' | 'BG')}
              >
                <option value="LC">Documentary Letter of Credit (LC)</option>
                <option value="BG">Performance Bank Guarantee (BG)</option>
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="trd-incoterms">Incoterms / Rule Standard</label>
              <select
                id="trd-incoterms"
                value={incoterms}
                onChange={(e) => setIncoterms(e.target.value)}
              >
                <option value="CIF">CIF (Cost, Insurance &amp; Freight)</option>
                <option value="FOB">FOB (Free On Board)</option>
                <option value="DDP">DDP (Delivered Duty Paid)</option>
                <option value="URDG-758">ICC URDG 758 (Guarantee)</option>
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="trd-ben">Beneficiary / Exporter</label>
              <input
                id="trd-ben"
                required
                placeholder="e.g., Kawasaki Heavy Marine Corp"
                value={beneficiaryName}
                onChange={(e) => setBeneficiaryName(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="trd-bank">Advising / Confirming Bank</label>
              <input
                id="trd-bank"
                required
                placeholder="e.g., MUFG Bank Tokyo (BOTKJPJT)"
                value={advisingBank}
                onChange={(e) => setAdvisingBank(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="trd-amt">Facility Amount</label>
              <input
                id="trd-amt"
                type="number"
                min="1"
                step="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="trd-ccy">Currency</label>
              <select
                id="trd-ccy"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                <option value="USD">USD</option>
                <option value="AED">AED</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
                <option value="SGD">SGD</option>
              </select>
            </div>

            <div className="form-field full">
              <label htmlFor="trd-exp">Expiry Date</label>
              <input
                id="trd-exp"
                type="date"
                required
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
              />
            </div>

            <div className="form-field full">
              <label htmlFor="trd-goods">Goods Description / Contract Undertakings</label>
              <textarea
                id="trd-goods"
                required
                placeholder="e.g., High-voltage switchgear assemblies packed in export containers; partial shipments allowed; presentation within 21 days of Bill of Lading."
                value={goodsOrContractSummary}
                onChange={(e) => setGoodsOrContractSummary(e.target.value)}
              />
            </div>

            <div className="form-field">
              <button
                type="button"
                className="btn"
                disabled={checkingAi}
                onClick={handleAiCheck}
              >
                {checkingAi ? 'Checking Clauses...' : 'Run AI UCP 600 Discrepancy Check'}
              </button>
            </div>
            <div className="form-field">
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Submitting...' : 'Submit to Approval Engine'}
              </button>
            </div>
          </form>
        </div>

        {/* AI UCP 600 Screening Panel */}
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">AI UCP 600 Discrepancy Review</h2>
              <p className="surface-sub">Pre-issuance screening for ambiguous trade clauses</p>
            </div>
          </div>
          {!aiScreening ? (
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13.5 }}>
              Run the AI UCP 600 check to detect missing shipping dates, inconsistent Incoterms, or
              sanctioned dual-use goods phrasing before submitting to treasury sign-off.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className={`status-text ${statusClass(aiScreening.status)}`} style={{ fontSize: 14 }}>
                Screening Result: {aiScreening.status}
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                {aiScreening.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {/* Active Trade Finance Register */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Trade Finance Register</h2>
            <p className="surface-sub">Issued and pending Letters of Credit and Bank Guarantees</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="cib-table">
            <thead>
              <tr>
                <th>Reference / Created</th>
                <th>Type</th>
                <th>Beneficiary &amp; Advising Bank</th>
                <th>Terms &amp; Expiry</th>
                <th className="num">Amount</th>
                <th>AI UCP 600</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {tradeInstruments.map((trd) => (
                <tr key={trd.id}>
                  <td>
                    <div className="tabular-nums" style={{ fontWeight: 600 }}>
                      {trd.referenceCode}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      {formatDateTime(trd.createdAt)}
                    </div>
                  </td>
                  <td>{trd.instrumentType}</td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{trd.beneficiaryName}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{trd.advisingBank}</div>
                  </td>
                  <td>
                    <div>{trd.incoterms}</div>
                    <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Exp {trd.expiryDate}
                    </div>
                  </td>
                  <td className="num">{formatMoney(trd.amount, trd.currency)}</td>
                  <td>
                    <span className={`status-text ${statusClass(trd.aiDiscrepancyStatus)}`}>
                      {trd.aiDiscrepancyStatus}
                    </span>
                  </td>
                  <td>
                    <span className={`status-text ${statusClass(trd.status)}`}>
                      {trd.status.replace(/_/g, ' ')}
                    </span>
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
