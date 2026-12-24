import type {ErpDraft} from './TreasuryWorkbench';
import { useEffect, useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import {
  createNewIdempotencyKey,
  lockPaymentQuoteApi,
  parsePaymentWithAi,
  registerBeneficiaryApi,
  screenPaymentWithAi,
  sendClearingCallbackApi,
  stageBeneficiaryStatusApi,
  submitBillPaymentApi,
  submitCibPayment,
  submitPayrollBatchApi,
} from '../lib/cib-api';
import type {
  AiRiskDossier,
  BeneficiaryRecord,
  Market,
  ParsedPaymentDraft,
  PaymentOrder,
  PaymentQuote,
  WorkspacePayload,
} from '../lib/cib-types';
import { formatDateTime, formatMoney, isFeatureEnabled, riskLabel, statusClass } from '../lib/format';

interface PaymentsFactoryViewProps {
  workspace: WorkspacePayload;
  markets: Market[];
  aiConfigured: boolean;
  externalDraft?: ParsedPaymentDraft | null;
  externalErpDraft?: ErpDraft|null;
  onClearErpDraft?:()=>void;
  onClearExternalDraft?: () => void;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onNavigateApprovals: () => void;
}

type FactorySubTab = 'WIRE' | 'BENEFICIARIES' | 'PAYROLL' | 'BILLERS';

const DEFAULT_PAYROLL_CSV = [
  'EMP-2001,Amira Al Hashimi,AE070331234567890123009,CIBNAEAD,45000,5000',
  'EMP-2002,Tariq Al Mansoor,AE070331234567890123010,CIBNAEAD,38000,4500',
  'EMP-2003,Nadia Al Qasimi,AE070331234567890123011,CIBNAEAD,32000,3000',
].join('\n');

export function PaymentsFactoryView({
  workspace,
  markets,
  aiConfigured,
  externalDraft,
  externalErpDraft,
  onClearErpDraft,
  onClearExternalDraft,
  onRefresh,
  onNotify,
  onNavigateApprovals,
}: PaymentsFactoryViewProps) {
  const {
    accounts,
    virtualAccounts,
    payments,
    beneficiaries = [],
    payrollBatches = [],
    billers = [],
    billPayments = [],
    corporate,
    actor,
    featureFlags,
  } = workspace;

  const payrollEnabled = isFeatureEnabled(featureFlags, 'FEAT_PAYROLL_BATCHES');
  const billersEnabled = isFeatureEnabled(featureFlags, 'FEAT_BILL_PAYMENTS');

  const [subTab, setSubTab] = useState<FactorySubTab>('WIRE');

  useEffect(() => {
    if ((subTab === 'PAYROLL' && !payrollEnabled) || (subTab === 'BILLERS' && !billersEnabled)) {
      setSubTab('WIRE');
    }
  }, [billersEnabled, payrollEnabled, subTab]);

  // Natural-language & Invoice AI parser state
  const [nlPrompt, setNlPrompt] = useState('');
  const [invoiceFileName, setInvoiceFileName] = useState<string | null>(null);
  const [invoiceBase64, setInvoiceBase64] = useState<string | undefined>(undefined);
  const [invoiceMime, setInvoiceMime] = useState<string | undefined>(undefined);
  const [parseResult, setParseResult] = useState<ParsedPaymentDraft | null>(null);
  const [parsingAi, setParsingAi] = useState(false);

  // Payment initiation state
  const [fromAccountId, setFromAccountId] = useState(accounts[0]?.id ?? '');
  const [fromVirtualAccountId, setFromVirtualAccountId] = useState('');
  const [selectedBeneficiaryId, setSelectedBeneficiaryId] = useState('');
  const [toCountry, setToCountry] = useState('IN');
  const [paymentType, setPaymentType] = useState<PaymentOrder['type']>('DEMO_CROSS_BORDER');
  const [chargeBearer, setChargeBearer] = useState<'OUR' | 'SHA' | 'BEN'>('OUR');
  const [deferredClearing, setDeferredClearing] = useState(false);
  const [amount, setAmount] = useState('25000');
  const [beneficiaryName, setBeneficiaryName] = useState('');
  const [beneficiaryIban, setBeneficiaryIban] = useState('');
  const [purpose, setPurpose] = useState('Commercial vendor invoice settlement');
  const [idempotencyKey, setIdempotencyKey] = useState(() => createNewIdempotencyKey());
  const [lockedQuote, setLockedQuote] = useState<PaymentQuote | null>(null);
  const [lockingQuote, setLockingQuote] = useState(false);

  // AI Fraud & Sanctions dossier state
  const [riskDossier, setRiskDossier] = useState<AiRiskDossier | null>(null);
  const [screeningAi, setScreeningAi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [clearingBusyId, setClearingBusyId] = useState<string | null>(null);

  // Beneficiary onboarding state
  const [benShortCode, setBenShortCode] = useState('');
  const [benName, setBenName] = useState('');
  const [benCategory, setBenCategory] = useState<BeneficiaryRecord['category']>('VENDOR');
  const [benCountry, setBenCountry] = useState('AE');
  const [benCurrency, setBenCurrency] = useState('AED');
  const [benBankName, setBenBankName] = useState('');
  const [benBic, setBenBic] = useState('');
  const [benIban, setBenIban] = useState('');
  const [submittingBen, setSubmittingBen] = useState(false);
  const [benBusyId, setBenBusyId] = useState<string | null>(null);

  // Payroll (WPS) state
  const [payrollAccountId, setPayrollAccountId] = useState(accounts[0]?.id ?? '');
  const [payrollRef, setPayrollRef] = useState('WPS-NOV-2026-01');
  const [payrollPeriod, setPayrollPeriod] = useState('2026-11');
  const [payrollCsv, setPayrollCsv] = useState(DEFAULT_PAYROLL_CSV);
  const [submittingPayroll, setSubmittingPayroll] = useState(false);

  // Bills (SADAD) state
  const [billAccountId, setBillAccountId] = useState(accounts[0]?.id ?? '');
  const [billerCode, setBillerCode] = useState(billers[0]?.billerCode ?? 'DEWA');
  const [subscriberAccount, setSubscriberAccount] = useState('2049-8831-001');
  const [billAmount, setBillAmount] = useState('4200');
  const [submittingBill, setSubmittingBill] = useState(false);

  const selectedAccount = accounts.find((a) => a.id === fromAccountId);
  const candidateVams = virtualAccounts.filter(
    (v) => v.masterAccountId === (selectedAccount?.id ?? '') && v.status === 'ACTIVE',
  );
  const activeBeneficiaries = beneficiaries.filter((b) => b.status === 'ACTIVE');

  useEffect(() => {
    if (!externalDraft) return;
    setSubTab('WIRE');
    setParseResult(externalDraft);
    const matchedAcc =
      accounts.find((a) => a.currency === externalDraft.currency && a.country === externalDraft.fromCountry);
    setFromAccountId(matchedAcc?.id ?? '');
    if (externalDraft.toCountry) setToCountry(externalDraft.toCountry);
    setPaymentType(externalDraft.type);
    if (externalDraft.amount > 0) setAmount(String(externalDraft.amount));
    if (externalDraft.beneficiaryName) setBeneficiaryName(externalDraft.beneficiaryName);
    if (externalDraft.beneficiaryIban) setBeneficiaryIban(externalDraft.beneficiaryIban);
    if (externalDraft.purpose) setPurpose(externalDraft.purpose);
    setSelectedBeneficiaryId('');
    setLockedQuote(null);
    setRiskDossier(null);
    onClearExternalDraft?.();
  }, [accounts, externalDraft, onClearExternalDraft]);

  useEffect(()=>{
    if(!externalErpDraft)return;
    const account=accounts.find(a=>a.id===externalErpDraft.account),ben=activeBeneficiaries.find(b=>b.id===externalErpDraft.beneficiary);
    if(account&&ben){
      setSubTab('WIRE');setParseResult(null);setFromAccountId(account.id);setFromVirtualAccountId('');
      setSelectedBeneficiaryId(ben.id);setBeneficiaryName(ben.name);setBeneficiaryIban(ben.iban);setToCountry(ben.country);
      setPaymentType(account.country===ben.country?'DEMO_DOMESTIC':'DEMO_CROSS_BORDER');setAmount(externalErpDraft.amount);setPurpose(externalErpDraft.purpose);
      setLockedQuote(null);setRiskDossier(null);setIdempotencyKey(createNewIdempotencyKey());setChargeBearer('OUR');setDeferredClearing(false);
      onNotify('success','ERP row loaded as a draft. Review the payment details and quote before submission.');
    }
    onClearErpDraft?.();
  },[externalErpDraft,accounts,activeBeneficiaries,onClearErpDraft,onNotify]);

  function handleSelectAllowlistBeneficiary(benId: string) {
    setSelectedBeneficiaryId(benId);
    setLockedQuote(null);
    setRiskDossier(null);
    if (!benId) return;
    const ben = beneficiaries.find((b) => b.id === benId);
    if (!ben) return;
    setToCountry(ben.country);
    setBeneficiaryName(ben.name);
    setBeneficiaryIban(ben.iban);
    if (selectedAccount) {
      setPaymentType(ben.country === selectedAccount.country ? 'DEMO_DOMESTIC' : 'DEMO_CROSS_BORDER');
    }
  }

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
      onNotify('error', 'Enter a payment instruction.');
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
      const matchedAcc =
        accounts.find((a) => a.currency === draft.currency && a.country === draft.fromCountry);
      setFromAccountId(matchedAcc?.id ?? '');
      if (draft.toCountry) setToCountry(draft.toCountry);
      setPaymentType(draft.type);
      if (draft.amount > 0) setAmount(String(draft.amount));
      if (draft.beneficiaryName) setBeneficiaryName(draft.beneficiaryName);
      if (draft.beneficiaryIban) setBeneficiaryIban(draft.beneficiaryIban);
      if (draft.purpose) setPurpose(draft.purpose);
      setSelectedBeneficiaryId('');
      setLockedQuote(null);
      setRiskDossier(null);
      onNotify('success', `AI Smart Draft populated fields (${draft.confidence} confidence).`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'AI payment parser failed.'));
    } finally {
      setParsingAi(false);
    }
  }

  async function handleLockQuote() {
    if (!selectedAccount) return;
    setLockingQuote(true);
    try {
      const quote = await lockPaymentQuoteApi(corporate.id, actor.id, {
        fromAccountId: selectedAccount.id,
        toCountry,
        type: paymentType,
        amount: Number(amount) || 0,
        chargeBearer,
      });
      setLockedQuote(quote);
      onNotify(
        'success',
        `Locked quote ${quote.quoteId} (FX ${quote.fxRate} · Total Fee ${formatMoney(quote.totalFee, quote.sourceCurrency)}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not lock FX & fee quote.'));
    } finally {
      setLockingQuote(false);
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
        `Demo risk review completed: ${dossier.riskLevel} (${dossier.riskScore}/100) · ${dossier.sanctionsStatus}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Demo review unavailable.'));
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
        fromVirtualAccountId: fromVirtualAccountId || null,
        beneficiaryId: selectedBeneficiaryId || null,
        toCountry,
        type: paymentType,
        amount: Number(amount),
        beneficiaryName: beneficiaryName.trim(),
        beneficiaryIban: beneficiaryIban.trim(),
        purpose: purpose.trim(),
        chargeBearer,
        quoteId: lockedQuote?.quoteId ?? null,
        deferredClearing,
        aiRiskDossier: riskDossier,
      });
      await onRefresh();
      setIdempotencyKey(createNewIdempotencyKey());
      setBeneficiaryName('');
      setBeneficiaryIban('');
      setSelectedBeneficiaryId('');
      setLockedQuote(null);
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

  async function handleClearingCallback(paymentId: string, outcome: 'SETTLED' | 'FAILED') {
    setClearingBusyId(paymentId);
    try {
      const updated = await sendClearingCallbackApi(corporate.id, actor.id, paymentId, outcome);
      await onRefresh();
      onNotify('success', `Clearing callback applied: ${updated.id} is now ${updated.status}.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Clearing callback failed.'));
    } finally {
      setClearingBusyId(null);
    }
  }

  async function handleRegisterBeneficiary(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingBen(true);
    try {
      const res = await registerBeneficiaryApi(corporate.id, actor.id, {
        shortCode: benShortCode.trim(),
        name: benName.trim(),
        category: benCategory,
        country: benCountry,
        currency: benCurrency.trim().toUpperCase(),
        bankName: benBankName.trim(),
        bic: benBic.trim().toUpperCase(),
        iban: benIban.trim().toUpperCase(),
      });
      await onRefresh();
      setBenShortCode('');
      setBenName('');
      setBenBankName('');
      setBenBic('');
      setBenIban('');
      onNotify(
        'success',
        `Beneficiary "${res.beneficiary.name}" queued in Approval Engine (${res.approval.id}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Beneficiary onboarding failed.'));
    } finally {
      setSubmittingBen(false);
    }
  }

  async function handleToggleBeneficiaryStatus(ben: BeneficiaryRecord, action: 'SUSPEND' | 'ACTIVATE') {
    setBenBusyId(ben.id);
    try {
      const res = await stageBeneficiaryStatusApi(corporate.id, actor.id, ben.id, action);
      await onRefresh();
      onNotify(
        'success',
        `${action === 'SUSPEND' ? 'Suspension' : 'Reactivation'} for ${ben.name} queued in Approval Engine (${res.approval.id}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not stage beneficiary status change.'));
    } finally {
      setBenBusyId(null);
    }
  }

  async function handleSubmitPayroll(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingPayroll(true);
    try {
      const res = await submitPayrollBatchApi(corporate.id, actor.id, createNewIdempotencyKey(), {
        fromAccountId: payrollAccountId || accounts[0]?.id || '',
        batchReference: payrollRef.trim(),
        payPeriod: payrollPeriod.trim(),
        csvText: payrollCsv,
      });
      await onRefresh();
      onNotify(
        'success',
        `Payroll batch ${res.batch.batchReference} (${res.batch.employeeCount} employees · ${formatMoney(res.batch.totalAmount, res.batch.currency)}) queued in Approval Engine.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Payroll batch submission failed.'));
    } finally {
      setSubmittingPayroll(false);
    }
  }

  async function handleSubmitBill(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingBill(true);
    try {
      const res = await submitBillPaymentApi(corporate.id, actor.id, createNewIdempotencyKey(), {
        fromAccountId: billAccountId || accounts[0]?.id || '',
        billerCode,
        subscriberAccount: subscriberAccount.trim(),
        amount: Number(billAmount) || 0,
      });
      await onRefresh();
      onNotify(
        'success',
        `Bill payment ${res.billPayment.id} (${res.billPayment.billerCode}) queued in Approval Engine.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Bill payment submission failed.'));
    } finally {
      setSubmittingBill(false);
    }
  }

  return (
    <>
      <div className="surface" style={{ padding: '14px 20px' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={{ fontWeight: 600, fontSize: 15 }}>
              Payments Factory, Beneficiaries &amp; Regional Rails
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              Cryptographic idempotency, dual-control allowlist, pre-submit FX/fee quotes, WPS SIF
              payroll &amp; SADAD utility clearing
            </div>
          </div>
          <div className="segmented" role="tablist" aria-label="Payments factory rail tabs">
            <button
              type="button"
              className={subTab === 'WIRE' ? 'active' : ''}
              onClick={() => setSubTab('WIRE')}
            >
              Transfers ({payments.length})
            </button>
            <button
              type="button"
              className={subTab === 'BENEFICIARIES' ? 'active' : ''}
              onClick={() => setSubTab('BENEFICIARIES')}
            >
              Beneficiaries ({beneficiaries.length})
            </button>
            {payrollEnabled && (
              <button
                type="button"
                className={subTab === 'PAYROLL' ? 'active' : ''}
                onClick={() => setSubTab('PAYROLL')}
              >
                Payroll (WPS · {payrollBatches.length})
              </button>
            )}
            {billersEnabled && (
              <button
                type="button"
                className={subTab === 'BILLERS' ? 'active' : ''}
                onClick={() => setSubTab('BILLERS')}
              >
                Bills (SADAD · {billPayments.length})
              </button>
            )}
          </div>
        </div>
      </div>

      {subTab === 'WIRE' && (
        <>
          <div className="grid-sidebar-split">
            {/* Left: AI Smart Draft + Payment Order Form */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {/* Engine 2: Natural-Language & Invoice Parser */}
              <div className="surface">
                <div className="surface-header">
                  <div>
                    <h2 className="surface-title">Create a payment from text</h2>
                    <p className="surface-sub">
                      Paste a synthetic payment instruction. Validate every field before submitting.
                    </p>
                  </div>
                  <span className={`status-text ${aiConfigured ? 'status-nominal' : 'status-warning'}`}>
                    {aiConfigured ? 'Local model configured' : 'Local AI not configured'}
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
                    <label htmlFor="ai-invoice-file">Document upload (not supported with local text model)</label>
                    <input
                      id="ai-invoice-file"
                      type="file"
                      disabled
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
                      disabled={parsingAi || !aiConfigured}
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
                      {parseResult.beneficiaryName} ·{' '}
                      {formatMoney(parseResult.amount, parseResult.currency)} ·{' '}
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
                    <h2 className="surface-title">Payment details</h2>
                    <p className="surface-sub">
                      Submits atomic balance hold, fee/FX quote lock, and multi-stage Maker-Checker approval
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
                      onChange={(e) => {
                        setFromAccountId(e.target.value);
                        setFromVirtualAccountId('');
                        setLockedQuote(null);
                      }}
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
                    <label htmlFor="pay-from-vam">Debit Virtual IBAN (Optional VAM)</label>
                    <select
                      id="pay-from-vam"
                      value={fromVirtualAccountId}
                      onChange={(e) => setFromVirtualAccountId(e.target.value)}
                    >
                      <option value="">Direct Physical Master Account</option>
                      {candidateVams.map((vam) => (
                        <option key={vam.id} value={vam.id}>
                          {vam.name} ({vam.virtualIban} ·{' '}
                          {vam.allocatedBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}{' '}
                          {vam.currency})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="form-field">
                    <label htmlFor="pay-allowlist">Allowlist Beneficiary (Optional)</label>
                    <select
                      id="pay-allowlist"
                      value={selectedBeneficiaryId}
                      onChange={(e) => handleSelectAllowlistBeneficiary(e.target.value)}
                    >
                      <option value="">Manual / Ad-hoc Beneficiary</option>
                      {activeBeneficiaries.map((ben) => (
                        <option key={ben.id} value={ben.id}>
                          {ben.name} ({ben.country} · {ben.shortCode})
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
                        setLockedQuote(null);
                        if (selectedAccount) {
                          setPaymentType(
                            next === selectedAccount.country ? 'DEMO_DOMESTIC' : 'DEMO_CROSS_BORDER',
                          );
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
                      onChange={(e) => {
                        setPaymentType(e.target.value as PaymentOrder['type']);
                        setLockedQuote(null);
                      }}
                    >
                      <option value="DEMO_DOMESTIC">Domestic RTGS / Instant</option>
                      <option value="DEMO_CROSS_BORDER">Cross-Border SWIFT ISO 20022</option>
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
                      onChange={(e) => {
                        setAmount(e.target.value);
                        setLockedQuote(null);
                      }}
                    />
                  </div>

                  <div className="form-field">
                    <label htmlFor="pay-bearer">Charge Bearer (ISO 20022 ChrgBr)</label>
                    <select
                      id="pay-bearer"
                      value={chargeBearer}
                      onChange={(e) => {
                        setChargeBearer(e.target.value as 'OUR' | 'SHA' | 'BEN');
                        setLockedQuote(null);
                      }}
                    >
                      <option value="OUR">OUR (Sender Pays All Fees)</option>
                      <option value="SHA">SHA (Shared Rail &amp; Receiver)</option>
                      <option value="BEN">BEN (Deducted from Principal)</option>
                    </select>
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

                  <div className="form-field">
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
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={deferredClearing}
                        onChange={(e) => setDeferredClearing(e.target.checked)}
                        style={{ width: 'auto' }}
                      />
                      <span>
                        Asynchronous CBA Clearing Mode (Hold in <code>SENT_TO_CBA</code> until bank clearing callback)
                      </span>
                    </label>
                  </div>

                  {lockedQuote && (
                    <div className="form-field full">
                      <div className="banner banner-info" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                        <div>
                          <strong>Locked Quote {lockedQuote.quoteId}:</strong> FX{' '}
                          <span className="tabular-nums">{lockedQuote.fxRate}</span> ({lockedQuote.sourceCurrency} →{' '}
                          {lockedQuote.settlementCurrency} · {lockedQuote.fxSpreadBps} bps) · Rail Fee{' '}
                          <span className="tabular-nums">{formatMoney(lockedQuote.railFee, lockedQuote.sourceCurrency)}</span> +
                          Correspondent{' '}
                          <span className="tabular-nums">
                            {formatMoney(lockedQuote.correspondentFee, lockedQuote.sourceCurrency)}
                          </span>
                        </div>
                        <div className="tabular-nums" style={{ fontSize: 12.5 }}>
                          Total Debit Hold: <strong>{formatMoney(lockedQuote.totalDebitAmount, lockedQuote.sourceCurrency)}</strong> ·
                          Beneficiary Receives:{' '}
                          <strong>
                            {formatMoney(lockedQuote.beneficiaryReceivesAmount, lockedQuote.settlementCurrency)}
                          </strong>{' '}
                          · Expires {formatDateTime(lockedQuote.expiresAt)}
                        </div>
                      </div>
                    </div>
                  )}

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
                      disabled={lockingQuote}
                      onClick={() => void handleLockQuote()}
                    >
                      {lockingQuote ? 'Quoting FX & Fees...' : 'Lock Fee & FX Quote'}
                    </button>
                  </div>
                  <div className="form-field">
                    <button
                      type="button"
                      className="btn"
                      disabled={screeningAi}
                      onClick={handleAiRiskScreen}
                    >
                      {screeningAi ? 'Screening Risk...' : 'Run demo review checks'}
                    </button>
                  </div>
                  <div className="form-field full">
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
                  <h2 className="surface-title">Payment risk review (demo)</h2>
                  <p className="surface-sub">
                    Pre-submit anomaly scoring attached to the Maker-Checker approval packet
                  </p>
                </div>
              </div>

              {!riskDossier ? (
                <div style={{ color: 'var(--text-secondary)', fontSize: 13.5 }}>
                  <p style={{ marginTop: 0 }}>
                    No pre-submit AI screening has been run for the current draft. Click{' '}
                    <strong>Run demo risk review</strong> to flag illustrative risk indicators, not clear sanctions
                    exposure, amount velocity anomalies, and corridor risk before routing to Checkers.
                  </p>
                  <button type="button" className="btn" onClick={onNavigateApprovals}>
                    View Approval Queue →
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div
                    className="split-inline"
                    style={{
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
                  End-to-end Maker-Checker tracking, fee bearer, CBA dispatch state &amp; reservation status
                </p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Payment ID / Created</th>
                    <th>Beneficiary &amp; Purpose</th>
                    <th>Corridor &amp; Charges</th>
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
                          {p.fromVirtualAccountId ? ` · VAM: ${p.fromVirtualAccountId}` : ''}
                        </div>
                        {p.cbaDispatchRef && (
                          <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            CBA Ref: {p.cbaDispatchRef}
                          </div>
                        )}
                      </td>
                      <td className="tabular-nums">
                        <div>
                          {p.fromCountry} → {p.toCountry}
                        </div>
                        {(p.chargeBearer || p.feeAmount) && (
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {p.chargeBearer ?? 'OUR'}
                            {p.feeAmount ? ` · Fee ${formatMoney(p.feeAmount, p.currency)}` : ''}
                          </div>
                        )}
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
                        {p.status === 'SENT_TO_CBA' && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '2px 8px', minHeight: 24, fontSize: 11.5 }}
                              disabled={clearingBusyId === p.id}
                              onClick={() => void handleClearingCallback(p.id, 'SETTLED')}
                            >
                              Settle
                            </button>
                            <button
                              type="button"
                              className="btn btn-reject"
                              style={{ padding: '2px 8px', minHeight: 24, fontSize: 11.5 }}
                              disabled={clearingBusyId === p.id}
                              onClick={() => void handleClearingCallback(p.id, 'FAILED')}
                            >
                              Fail
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {subTab === 'BENEFICIARIES' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Onboard Corporate Beneficiary</h2>
                <p className="surface-sub">
                  Checks beneficiary details and queues for checker review; independent sanctions screening required
                </p>
              </div>
            </div>
            <form onSubmit={handleRegisterBeneficiary} className="form-grid">
              <div className="form-field">
                <label htmlFor="ben-code">Short Code</label>
                <input
                  id="ben-code"
                  placeholder="e.g., ETIHAD-SUP"
                  value={benShortCode}
                  onChange={(e) => setBenShortCode(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="ben-cat">Category</label>
                <select
                  id="ben-cat"
                  value={benCategory}
                  onChange={(e) => setBenCategory(e.target.value as BeneficiaryRecord['category'])}
                >
                  <option value="VENDOR">Vendor / Supplier</option>
                  <option value="SUBSIDIARY">Group Subsidiary</option>
                  <option value="UTILITY">Utility / Gov Authority</option>
                  <option value="TAX_AUTHORITY">Tax Authority</option>
                </select>
              </div>
              <div className="form-field full">
                <label htmlFor="ben-name">Legal Beneficiary Name</label>
                <input
                  id="ben-name"
                  required
                  placeholder="e.g., Gulf Maritime Logistics LLC"
                  value={benName}
                  onChange={(e) => setBenName(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="ben-country">Country</label>
                <select
                  id="ben-country"
                  value={benCountry}
                  onChange={(e) => {
                    const next = e.target.value;
                    setBenCountry(next);
                    const mkt = markets.find((m) => m.code === next);
                    if (mkt) setBenCurrency(mkt.currency);
                  }}
                >
                  {markets.map((m) => (
                    <option key={m.code} value={m.code}>
                      {m.code} — {m.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="ben-curr">Currency</label>
                <input
                  id="ben-curr"
                  maxLength={3}
                  required
                  value={benCurrency}
                  onChange={(e) => setBenCurrency(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="ben-bank">Beneficiary Bank</label>
                <input
                  id="ben-bank"
                  required
                  placeholder="e.g., First Abu Dhabi Bank"
                  value={benBankName}
                  onChange={(e) => setBenBankName(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="ben-bic">SWIFT BIC</label>
                <input
                  id="ben-bic"
                  required
                  placeholder="e.g., NBADAEAAXXX"
                  value={benBic}
                  onChange={(e) => setBenBic(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <label htmlFor="ben-iban">IBAN / Account Number</label>
                <input
                  id="ben-iban"
                  required
                  placeholder="e.g., AE070331234567890123499"
                  value={benIban}
                  onChange={(e) => setBenIban(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={submittingBen}>
                  {submittingBen ? 'Screening & Submitting...' : 'Submit Beneficiary to Approval'}
                </button>
              </div>
            </form>
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Corporate Beneficiaries</h2>
                <p className="surface-sub">
                  Only ACTIVE beneficiaries can receive allowlist-linked corporate payments
                </p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Beneficiary</th>
                    <th>Bank / IBAN</th>
                    <th>Sanctions</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {beneficiaries.map((b) => (
                    <tr key={b.id}>
                      <td>
                        <div style={{ fontWeight: 500 }}>{b.name}</div>
                        <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {b.shortCode} · {b.country}/{b.currency}
                        </div>
                      </td>
                      <td>
                        <div>{b.bankName}</div>
                        <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {b.bic} · {b.iban}
                        </div>
                      </td>
                      <td>
                        <span className={`status-text ${statusClass(b.sanctionsStatus)}`}>
                          {b.sanctionsStatus}
                        </span>
                      </td>
                      <td>
                        <span className={`status-text ${statusClass(b.status)}`}>
                          {b.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td>
                        {b.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            className="btn btn-reject"
                            style={{ padding: '4px 10px', minHeight: 28, fontSize: 12 }}
                            disabled={benBusyId === b.id}
                            onClick={() => void handleToggleBeneficiaryStatus(b, 'SUSPEND')}
                          >
                            Suspend
                          </button>
                        ) : b.status === 'SUSPENDED' ? (
                          <button
                            type="button"
                            className="btn btn-approve"
                            style={{ padding: '4px 10px', minHeight: 28, fontSize: 12 }}
                            disabled={benBusyId === b.id}
                            onClick={() => void handleToggleBeneficiaryStatus(b, 'ACTIVATE')}
                          >
                            Reactivate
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
          </div>
        </div>
      )}

      {subTab === 'PAYROLL' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">WPS / SIF Corporate Payroll Batch Upload</h2>
                <p className="surface-sub">
                  Validates every employee row before reserving master account funds and generating SIF checksum
                </p>
              </div>
            </div>
            <form onSubmit={handleSubmitPayroll} className="form-grid">
              <div className="form-field full">
                <label htmlFor="payr-acc">Funding Master Account</label>
                <select
                  id="payr-acc"
                  value={payrollAccountId}
                  onChange={(e) => setPayrollAccountId(e.target.value)}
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
                <label htmlFor="payr-ref">Batch Reference</label>
                <input
                  id="payr-ref"
                  required
                  value={payrollRef}
                  onChange={(e) => setPayrollRef(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="payr-period">Pay Period</label>
                <input
                  id="payr-period"
                  required
                  value={payrollPeriod}
                  onChange={(e) => setPayrollPeriod(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <label htmlFor="payr-csv">
                  Employee Payroll Rows (<code>employeeId,name,iban,bic,salary,allowance</code>)
                </label>
                <textarea
                  id="payr-csv"
                  rows={5}
                  required
                  value={payrollCsv}
                  onChange={(e) => setPayrollCsv(e.target.value)}
                  style={{ fontFamily: 'monospace', fontSize: 12.5 }}
                />
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={submittingPayroll}>
                  {submittingPayroll ? 'Validating & Reserving Batch...' : 'Validate & Submit Payroll Batch'}
                </button>
              </div>
            </form>
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">WPS SIF Payroll Batches</h2>
                <p className="surface-sub">
                  Atomic employee validation, SHA-256 SIF manifest digest &amp; approval status
                </p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Batch / SIF File</th>
                    <th className="num">Employees</th>
                    <th className="num">Total</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {payrollBatches.map((b) => (
                    <tr key={b.id}>
                      <td>
                        <div className="tabular-nums" style={{ fontWeight: 500 }}>
                          {b.batchReference} · {b.sifFileName}
                        </div>
                        <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          Period {b.payPeriod} · SHA-256 {b.sifChecksum.slice(0, 12)}…
                        </div>
                      </td>
                      <td className="num">{b.employeeCount}</td>
                      <td className="num">{formatMoney(b.totalAmount, b.currency)}</td>
                      <td>
                        <span className={`status-text ${statusClass(b.status)}`}>
                          {b.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'BILLERS' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Regional Bill &amp; Tax Clearing (SADAD / DEWA / ZATCA)</h2>
                <p className="surface-sub">
                  Pay registered GCC &amp; Singapore government utilities and customs authorities
                </p>
              </div>
            </div>
            <form onSubmit={handleSubmitBill} className="form-grid">
              <div className="form-field full">
                <label htmlFor="bill-acc">Debit Corporate Account</label>
                <select
                  id="bill-acc"
                  value={billAccountId}
                  onChange={(e) => setBillAccountId(e.target.value)}
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency} · Available{' '}
                      {acc.availableBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field full">
                <label htmlFor="bill-biller">Registered Biller</label>
                <select
                  id="bill-biller"
                  value={billerCode}
                  onChange={(e) => setBillerCode(e.target.value)}
                >
                  {billers.map((b) => (
                    <option key={b.billerCode} value={b.billerCode}>
                      {b.billerCode} — {b.billerName} ({b.country}/{b.currency})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="bill-sub">Subscriber / Tax TIN Reference</label>
                <input
                  id="bill-sub"
                  required
                  value={subscriberAccount}
                  onChange={(e) => setSubscriberAccount(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="bill-amt">Payment Amount</label>
                <input
                  id="bill-amt"
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={billAmount}
                  onChange={(e) => setBillAmount(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={submittingBill}>
                  {submittingBill ? 'Submitting Bill...' : 'Submit Regional Bill Payment'}
                </button>
              </div>
            </form>
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Regional Bill Payments Register</h2>
                <p className="surface-sub">Dual-control biller settlements posted to double-entry ledger</p>
              </div>
            </div>
            {billPayments.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
                No SADAD / tax bill payments initiated yet for {corporate.name}.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="cib-table">
                  <thead>
                    <tr>
                      <th>Biller &amp; Account</th>
                      <th className="num">Amount</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {billPayments.map((bp) => (
                      <tr key={bp.id}>
                        <td>
                          <div style={{ fontWeight: 500 }}>
                            {bp.billerCode} — {bp.billerName}
                          </div>
                          <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {bp.id} · Subscriber {bp.subscriberAccount}
                          </div>
                        </td>
                        <td className="num">{formatMoney(bp.amount, bp.currency)}</td>
                        <td>
                          <span className={`status-text ${statusClass(bp.status)}`}>
                            {bp.status.replace(/_/g, ' ')}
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
      )}
    </>
  );
}
