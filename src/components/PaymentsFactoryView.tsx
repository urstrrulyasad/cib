import { useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import {
  createNewIdempotencyKey,
  parsePaymentWithAi,
  screenPaymentWithAi,
  submitCibPayment,
} from '../lib/cib-api';
import type { AiRiskDossier, Market, ParsedPaymentDraft, PaymentOrder, WorkspacePayload } from '../lib/cib-types';
import { formatDateTime, formatMoney, riskLabel, statusClass } from '../lib/format';

interface PaymentsFactoryViewProps {
  workspace: WorkspacePayload;
  markets: Market[];
  aiConfigured: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onNavigateApprovals: () => void;
}

export function PaymentsFactoryView({
  workspace,
  markets,
  aiConfigured,
  onRefresh,
  onNotify,
  onNavigateApprovals,
}: PaymentsFactoryViewProps) {
  const { accounts, payments, corporate, actor } = workspace;

  // Natural-language & Invoice AI parser state
  const [nlPrompt, setNlPrompt] = useState('');
  const [invoiceFileName, setInvoiceFileName] = useState<string | null>(null);
  const [invoiceBase64, setInvoiceBase64] = useState<string | undefined>(undefined);
  const [invoiceMime, setInvoiceMime] = useState<string | undefined>(undefined);
  const [parseResult, setParseResult] = useState<ParsedPaymentDraft | null>(null);
  const [parsingAi, setParsingAi] = useState(false);

  // Payment initiation state
  const [fromAccountId, setFromAccountId] = useState(accounts[0]?.id ?? '');
  const [toCountry, setToCountry] = useState('IN');
  const [paymentType, setPaymentType] = useState<PaymentOrder['type']>('DEMO_CROSS_BORDER');
  const [amount, setAmount] = useState('25000');
  const [beneficiaryName, setBeneficiaryName] = useState('');
  const [beneficiaryIban, setBeneficiaryIban] = useState('');
  const [purpose, setPurpose] = useState('Commercial vendor invoice settlement');
  const [idempotencyKey, setIdempotencyKey] = useState(() => createNewIdempotencyKey());

  // AI Fraud & Sanctions dossier state
  const [riskDossier, setRiskDossier] = useState<AiRiskDossier | null>(null);
  const [screeningAi, setScreeningAi] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const selectedAccount = accounts.find((a) => a.id === fromAccountId) ?? accounts[0];

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setInvoiceFileName(null);
      setInvoiceBase64(undefined);
      setInvoiceMime(undefined);
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      onNotify('error', 'Invoice attachment must be under 4 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      const rawBase64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      setInvoiceFileName(file.name);
      setInvoiceBase64(rawBase64);
      setInvoiceMime(file.type || 'application/pdf');
    };
    reader.readAsDataURL(file);
  }

  async function handleAiParse() {
    if (!nlPrompt.trim() && !invoiceBase64) {
      onNotify('error', 'Enter a payment instruction or attach an invoice PDF/image.');
      return;
    }
    setParsingAi(true);
    try {
      const draft = await parsePaymentWithAi(corporate.id, actor.id, {
        text: nlPrompt.trim() || undefined,
        fileDataBase64: invoiceBase64,
        fileMimeType: invoiceMime,
      });
      setParseResult(draft);
      // Match best debit account matching parsed currency or fromCountry
      const matchedAcc =
        accounts.find((a) => a.currency === draft.currency) ??
        accounts.find((a) => a.country === draft.fromCountry) ??
        accounts[0];
      if (matchedAcc) setFromAccountId(matchedAcc.id);
      if (draft.toCountry) setToCountry(draft.toCountry);
      setPaymentType(draft.type);
      if (draft.amount > 0) setAmount(String(draft.amount));
      if (draft.beneficiaryName) setBeneficiaryName(draft.beneficiaryName);
      if (draft.beneficiaryIban) setBeneficiaryIban(draft.beneficiaryIban);
      if (draft.purpose) setPurpose(draft.purpose);
      setRiskDossier(null);
      onNotify('success', `AI Smart Draft populated fields (${draft.confidence} confidence).`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'AI payment parser failed.'));
    } finally {
      setParsingAi(false);
    }
  }

  async function handleAiRiskScreen() {
    if (!selectedAccount || !beneficiaryName.trim() || !beneficiaryIban.trim()) {
      onNotify('error', 'Complete beneficiary name, IBAN, and amount before AI risk screening.');
      return;
    }
    setScreeningAi(true);
    try {
      const dossier = await screenPaymentWithAi(corporate.id, actor.id, {
        fromAccountId: selectedAccount.id,
        toCountry,
        amount: Number(amount) || 0,
        beneficiaryName: beneficiaryName.trim(),
        beneficiaryIban: beneficiaryIban.trim(),
        purpose: purpose.trim(),
      });
      setRiskDossier(dossier);
      onNotify(
        'success',
        `AI Risk & Sanctions screen completed: ${dossier.riskLevel} (${dossier.riskScore}/100) · ${dossier.sanctionsStatus}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'AI fraud & sanctions screening unavailable.'));
    } finally {
      setScreeningAi(false);
    }
  }

  async function handleSubmitPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedAccount) return;
    setSubmitting(true);
    try {
      const result = await submitCibPayment(corporate.id, actor.id, idempotencyKey, {
        fromAccountId: selectedAccount.id,
        toCountry,
        type: paymentType,
        amount: Number(amount),
        beneficiaryName: beneficiaryName.trim(),
        beneficiaryIban: beneficiaryIban.trim(),
        purpose: purpose.trim(),
        aiRiskDossier: riskDossier,
      });
      await onRefresh();
      setIdempotencyKey(createNewIdempotencyKey());
      setBeneficiaryName('');
      setBeneficiaryIban('');
      setRiskDossier(null);
      onNotify(
        'success',
        `Payment ${result.payment.id} reserved funds and entered Approval Stage 1 (${result.approval.policyName}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Payment submission failed.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className="grid-sidebar-split">
        {/* Left: AI Smart Draft + Payment Order Form */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* Engine 2: Natural-Language & Invoice Parser */}
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">AI Smart Payment &amp; Invoice Parser</h2>
                <p className="surface-sub">
                  Paste a treasury email/instruction or upload an invoice PDF/image to draft a payment
                </p>
              </div>
              <span className={`status-text ${aiConfigured ? 'status-nominal' : 'status-warning'}`}>
                {aiConfigured ? 'Gemini Ready' : 'GEMINI_API_KEY Unset'}
              </span>
            </div>
            <div className="form-grid">
              <div className="form-field full">
                <label htmlFor="ai-nl-input">Natural-Language Payment Instruction</label>
                <textarea
                  id="ai-nl-input"
                  placeholder="e.g., Wire 48,500 AED from our Emirates operating account to Infosys Global Services (IN91ICIC0000192837) for Q4 ERP Cloud Licensing."
                  value={nlPrompt}
                  onChange={(e) => setNlPrompt(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="ai-invoice-file">Invoice Attachment (PDF / PNG / JPEG)</label>
                <input
                  id="ai-invoice-file"
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  onChange={handleFileUpload}
                />
                {invoiceFileName && (
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Attached: {invoiceFileName}
                  </span>
                )}
              </div>
              <div className="form-field" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={parsingAi}
                  onClick={handleAiParse}
                >
                  {parsingAi ? 'Parsing Instruction...' : 'Parse & Auto-Fill Draft'}
                </button>
              </div>
            </div>

            {parseResult && (
              <div className="banner banner-info" style={{ marginTop: 14 }}>
                <div>
                  <strong>Parsed Draft ({parseResult.confidence} confidence):</strong>{' '}
                  {parseResult.beneficiaryName} · {formatMoney(parseResult.amount, parseResult.currency)} ·{' '}
                  {parseResult.fromCountry} → {parseResult.toCountry}
                  {parseResult.warnings.length > 0 && (
                    <div style={{ marginTop: 4, fontSize: 12 }}>
                      Warnings: {parseResult.warnings.join(' | ')}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Payment Initiation Form */}
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Initiate Corporate Payment Order</h2>
                <p className="surface-sub">
                  Submits atomic balance hold and routes into multi-stage Maker-Checker approval
                </p>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setIdempotencyKey(createNewIdempotencyKey())}
              >
                New Idempotency Key
              </button>
            </div>

            <form onSubmit={handleSubmitPayment} className="form-grid">
              <div className="form-field full">
                <label htmlFor="pay-from">Debit Operating Account</label>
                <select
                  id="pay-from"
                  value={selectedAccount?.id ?? ''}
                  onChange={(e) => setFromAccountId(e.target.value)}
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency} · Available{' '}
                      {acc.availableBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })})
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label htmlFor="pay-market">Destination Corridor</label>
                <select
                  id="pay-market"
                  value={toCountry}
                  onChange={(e) => {
                    const next = e.target.value;
                    setToCountry(next);
                    if (selectedAccount) {
                      setPaymentType(next === selectedAccount.country ? 'DEMO_DOMESTIC' : 'DEMO_CROSS_BORDER');
                    }
                  }}
                >
                  {markets.map((m) => (
                    <option key={m.code} value={m.code}>
                      {m.code} — {m.name} ({m.currency})
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label htmlFor="pay-type">Payment Rail / Type</label>
                <select
                  id="pay-type"
                  value={paymentType}
                  onChange={(e) => setPaymentType(e.target.value as PaymentOrder['type'])}
                >
                  <option value="DEMO_DOMESTIC">Domestic RTGS / Instant</option>
                  <option value="DEMO_CROSS_BORDER">Cross-Border SWIFT ISO 20022</option>
                  <option value="PAYROLL_BATCH">WPS / Payroll Batch</option>
                  <option value="BILL_PAYMENT">SADAD / Utility Bill</option>
                </select>
              </div>

              <div className="form-field">
                <label htmlFor="pay-amount">
                  Amount ({selectedAccount?.currency ?? 'USD'})
                </label>
                <input
                  id="pay-amount"
                  type="number"
                  min="0.01"
                  max="1000000"
                  step="0.01"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </div>

              <div className="form-field">
                <label htmlFor="pay-beneficiary">Beneficiary Name</label>
                <input
                  id="pay-beneficiary"
                  required
                  placeholder="e.g., Tata Consultancy Logistics"
                  value={beneficiaryName}
                  onChange={(e) => setBeneficiaryName(e.target.value)}
                />
              </div>

              <div className="form-field full">
                <label htmlFor="pay-iban">Beneficiary IBAN / Account Reference</label>
                <input
                  id="pay-iban"
                  required
                  placeholder="e.g., IN91HDFC00018273645"
                  value={beneficiaryIban}
                  onChange={(e) => setBeneficiaryIban(e.target.value)}
                />
              </div>

              <div className="form-field full">
                <label htmlFor="pay-purpose">Remittance Purpose / Reference</label>
                <input
                  id="pay-purpose"
                  required
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                />
              </div>

              <div className="form-field full">
                <div className="meta-line" style={{ justifyContent: 'space-between' }}>
                  <span className="tabular-nums" style={{ fontSize: 12 }}>
                    Idempotency-Key: {idempotencyKey}
                  </span>
                  <span>Maker: {actor.name} ({actor.role})</span>
                </div>
              </div>

              <div className="form-field">
                <button
                  type="button"
                  className="btn"
                  disabled={screeningAi}
                  onClick={handleAiRiskScreen}
                >
                  {screeningAi ? 'Screening Risk...' : 'Run AI Risk & Sanctions Screen'}
                </button>
              </div>
              <div className="form-field">
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'Submitting Order...' : 'Submit Payment to Approval'}
                </button>
              </div>
            </form>
          </div>
        </div>

        {/* Right: AI Fraud, Anomaly & Sanctions Dossier (Engine 3) */}
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">AI Fraud &amp; Sanctions Dossier</h2>
              <p className="surface-sub">
                Pre-submit anomaly scoring attached to the Maker-Checker approval packet
              </p>
            </div>
          </div>

          {!riskDossier ? (
            <div style={{ color: 'var(--text-secondary)', fontSize: 13.5 }}>
              <p style={{ marginTop: 0 }}>
                No pre-submit AI screening has been run for the current draft. Click{' '}
                <strong>Run AI Risk &amp; Sanctions Screen</strong> to score beneficiary sanctions
                exposure, amount velocity anomalies, and corridor risk before routing to Checkers.
              </p>
              <button type="button" className="btn" onClick={onNavigateApprovals}>
                View Approval Queue →
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 12,
                  padding: 12,
                  background: 'var(--bg-subtle)',
                  borderRadius: 6,
                }}
              >
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>AI Risk Score</div>
                  <div className="tabular-nums" style={{ fontSize: 22, fontWeight: 600 }}>
                    {riskDossier.riskScore} / 100
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Classification
                  </div>
                  <div
                    className={`status-text ${statusClass(riskDossier.riskLevel)}`}
                    style={{ fontSize: 14, marginTop: 4 }}
                  >
                    {riskLabel(riskDossier.riskLevel, riskDossier.sanctionsStatus)}
                  </div>
                </div>
              </div>

              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>
                  Rationale for Approvers
                </div>
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
                  {riskDossier.summaryRationale}
                </p>
              </div>

              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>
                  Detected Signals
                </div>
                {riskDossier.flags.length === 0 ? (
                  <span className="status-text status-nominal">No anomaly flags raised</span>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                    {riskDossier.flags.map((flag, i) => (
                      <li key={i}>{flag}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Payment Orders Register */}
      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">Corporate Payment Orders</h2>
            <p className="surface-sub">
              End-to-end Maker-Checker tracking, AI risk scores, and reservation status
            </p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="cib-table">
            <thead>
              <tr>
                <th>Payment ID / Created</th>
                <th>Beneficiary &amp; Purpose</th>
                <th>Corridor</th>
                <th className="num">Amount</th>
                <th>AI Risk</th>
                <th>Maker / Checker</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="tabular-nums" style={{ fontWeight: 600 }}>
                      {p.id}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      {formatDateTime(p.createdAt)}
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{p.beneficiaryName}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {p.beneficiaryIban} · {p.purpose}
                    </div>
                  </td>
                  <td className="tabular-nums">
                    {p.fromCountry} → {p.toCountry}
                  </td>
                  <td className="num">{formatMoney(p.amount, p.currency)}</td>
                  <td>
                    {p.aiRiskDossier ? (
                      <span className={`status-text ${statusClass(p.aiRiskDossier.riskLevel)}`}>
                        {p.aiRiskDossier.riskScore}/100 · {p.aiRiskDossier.sanctionsStatus}
                      </span>
                    ) : (
                      <span className="status-text status-neutral">Unscreened</span>
                    )}
                  </td>
                  <td style={{ fontSize: 12 }}>
                    <div>M: {p.makerName}</div>
                    <div style={{ color: 'var(--text-muted)' }}>
                      C: {p.checkerName ?? 'Pending'}
                    </div>
                  </td>
                  <td>
                    <span className={`status-text ${statusClass(p.status)}`}>
                      {p.status.replace(/_/g, ' ')}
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
