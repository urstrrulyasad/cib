import { useEffect, useMemo, useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import {
  attachTradeDocumentApi,
  closeTradeInstrumentApi,
  issueTradeInstrument,
  lodgeTradeClaimApi,
  proposeTradeAmendmentApi,
  runTradeUcpCheckApi,
  screenTradeWithAi,
  submitTradeDraftApi,
} from '../lib/cib-api';
import type {
  TradeDocumentRecord,
  TradeInstrument,
  TradeInstrumentSubType,
  WorkspacePayload,
} from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, formatMoney, statusClass } from '../lib/format';

interface TradeFinanceViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

type TradeSubTab = 'register' | 'vault' | 'amendments';

export function TradeFinanceView({ workspace, onRefresh, onNotify }: TradeFinanceViewProps) {
  const {
    accounts,
    tradeInstruments,
    tradeFacility,
    tradeDocuments = [],
    tradeAmendments = [],
    tradeClaims = [],
    corporate,
    actor,
  } = workspace;

  const [subTab, setSubTab] = useState<TradeSubTab>('register');

  // Issuance / Draft form state
  const [instrumentType, setInstrumentType] = useState<'LC' | 'BG'>('LC');
  const [subType, setSubType] = useState<TradeInstrumentSubType>('DOCUMENTARY_LC');
  const [lcDirection, setLcDirection] = useState<'IMPORT' | 'EXPORT'>('IMPORT');
  const [beneficiaryName, setBeneficiaryName] = useState('');
  const [advisingBank, setAdvisingBank] = useState('');
  const [amount, setAmount] = useState('180000');
  const [currency, setCurrency] = useState('USD');
  const [incoterms, setIncoterms] = useState('CIF');
  const [expiryDate, setExpiryDate] = useState('2027-06-30');
  const [goodsOrContractSummary, setGoodsOrContractSummary] = useState('');
  const [marginAccountId, setMarginAccountId] = useState(accounts[0]?.id ?? '');
  const [marginPct, setMarginPct] = useState('10');

  const [aiScreening, setAiScreening] = useState<{
    status: 'CLEAR' | 'WARNING' | 'CRITICAL';
    notes: string[];
  } | null>(null);
  const [checkingAi, setCheckingAi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);

  // Document Vault state
  const [vaultInstrumentId, setVaultInstrumentId] = useState(tradeInstruments[0]?.id ?? '');
  const [docType, setDocType] = useState<TradeDocumentRecord['documentType']>('COMMERCIAL_INVOICE');
  const [docNumber, setDocNumber] = useState('');
  const [docShipmentDate, setDocShipmentDate] = useState('2027-02-20');
  const [docLoadingPort, setDocLoadingPort] = useState('Hamburg');
  const [docDischargePort, setDocDischargePort] = useState('Jebel Ali');
  const [docAmount, setDocAmount] = useState('400000');
  const [docCurrency, setDocCurrency] = useState('USD');
  const [docNotes, setDocNotes] = useState('');
  const [attachingDoc, setAttachingDoc] = useState(false);
  const [runningVaultCheck, setRunningVaultCheck] = useState(false);

  // Amendment & Claim state
  const issuedInstruments = useMemo(
    () => tradeInstruments.filter((t) => t.status === 'ISSUED'),
    [tradeInstruments],
  );
  const [amendInstrumentId, setAmendInstrumentId] = useState(issuedInstruments[0]?.id ?? '');
  const [amendAmount, setAmendAmount] = useState(
    String(issuedInstruments[0]?.amount ?? '450000'),
  );
  const [amendExpiry, setAmendExpiry] = useState(
    issuedInstruments[0]?.expiryDate ?? '2027-09-30',
  );
  const [amendIncoterms, setAmendIncoterms] = useState(
    issuedInstruments[0]?.incoterms ?? 'CIF Jebel Ali',
  );
  const [amendGoods, setAmendGoods] = useState(
    issuedInstruments[0]?.goodsOrContractSummary ?? '',
  );
  const [amendReason, setAmendReason] = useState('Contract scope and validity extension');
  const [submittingAmend, setSubmittingAmend] = useState(false);

  const [claimInstrumentId, setClaimInstrumentId] = useState(issuedInstruments[0]?.id ?? '');
  const [claimAmount, setClaimAmount] = useState('25000');
  const [claimNote, setClaimNote] = useState('Compliant presentation demand under guarantee terms');
  const [lodgingClaim, setLodgingClaim] = useState(false);

  useEffect(() => {
    setMarginAccountId(accounts[0]?.id ?? '');
    setVaultInstrumentId(tradeInstruments[0]?.id ?? '');
    const firstIssued = tradeInstruments.find((t) => t.status === 'ISSUED');
    setAmendInstrumentId(firstIssued?.id ?? '');
    setAmendAmount(String(firstIssued?.amount ?? '100000'));
    setAmendExpiry(firstIssued?.expiryDate ?? '2027-09-30');
    setAmendIncoterms(firstIssued?.incoterms ?? 'CIF');
    setAmendGoods(firstIssued?.goodsOrContractSummary ?? '');
    setClaimInstrumentId(firstIssued?.id ?? '');
    setAiScreening(null);
  }, [corporate.id]);

  function handleInstrumentTypeChange(nextType: 'LC' | 'BG') {
    setInstrumentType(nextType);
    if (nextType === 'LC') {
      setSubType('DOCUMENTARY_LC');
      setIncoterms('CIF');
    } else {
      setSubType('PERFORMANCE_GUARANTEE');
      setIncoterms('URDG-758');
    }
  }

  function handleSelectAmendInstrument(instId: string) {
    setAmendInstrumentId(instId);
    const inst = issuedInstruments.find((t) => t.id === instId);
    if (inst) {
      setAmendAmount(String(inst.amount));
      setAmendExpiry(inst.expiryDate);
      setAmendIncoterms(inst.incoterms);
      setAmendGoods(inst.goodsOrContractSummary);
    }
  }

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

  async function submitInstrumentForm(asDraft: boolean) {
    if (!beneficiaryName.trim() || !advisingBank.trim() || !goodsOrContractSummary.trim()) {
      onNotify('error', 'Complete beneficiary, advising bank, and goods/contract summary.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await issueTradeInstrument(corporate.id, actor.id, {
        instrumentType,
        subType,
        ...(instrumentType === 'LC' ? { lcDirection } : {}),
        beneficiaryName: beneficiaryName.trim(),
        advisingBank: advisingBank.trim(),
        amount: Number(amount),
        currency,
        incoterms,
        expiryDate,
        goodsOrContractSummary: goodsOrContractSummary.trim(),
        marginAccountId: marginAccountId || undefined,
        marginRequirementPct: Number(marginPct) || 0,
        aiDiscrepancyStatus: aiScreening?.status ?? 'UNSCREENED',
        aiDiscrepancyNotes: aiScreening?.notes ?? [],
        asDraft,
      });
      await onRefresh();
      setVaultInstrumentId(res.instrument.id);
      setBeneficiaryName('');
      setAdvisingBank('');
      setGoodsOrContractSummary('');
      setAiScreening(null);
      onNotify(
        'success',
        asDraft
          ? `Saved ${res.instrument.referenceCode} as DRAFT.`
          : `${res.instrument.instrumentType} ${res.instrument.referenceCode} staged for ${res.approval?.policyName ?? 'Approval Engine'}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not create trade instrument.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitDraftRow(inst: TradeInstrument) {
    setRowBusyId(inst.id);
    try {
      const res = await submitTradeDraftApi(corporate.id, actor.id, inst.id);
      await onRefresh();
      onNotify(
        'success',
        `Submitted draft ${res.instrument.referenceCode} -> PENDING APPROVAL (${res.approval.policyName}).`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not submit trade draft.'));
    } finally {
      setRowBusyId(null);
    }
  }

  async function handleCloseLifecycle(inst: TradeInstrument, action: 'expire' | 'settle') {
    setRowBusyId(inst.id);
    try {
      const res = await closeTradeInstrumentApi(corporate.id, actor.id, inst.id, action);
      await onRefresh();
      onNotify(
        'success',
        `${res.instrument.referenceCode} marked ${res.instrument.status}; released facility limit and ${res.releasedMarginAmount.toLocaleString()} margin hold.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, `Could not mark instrument ${action}.`));
    } finally {
      setRowBusyId(null);
    }
  }

  async function handleAttachDocument(e: React.FormEvent) {
    e.preventDefault();
    if (!vaultInstrumentId) return;
    setAttachingDoc(true);
    try {
      const doc = await attachTradeDocumentApi(corporate.id, actor.id, vaultInstrumentId, {
        documentType: docType,
        documentNumber: docNumber.trim(),
        shipmentDate: docShipmentDate,
        portOfLoading: docLoadingPort.trim(),
        portOfDischarge: docDischargePort.trim(),
        statedAmount: Number(docAmount) || 0,
        currency: docCurrency,
        summaryNotes: docNotes.trim(),
      });
      await onRefresh();
      setDocNumber('');
      setDocNotes('');
      onNotify('success', `Attached ${doc.documentType} (${doc.documentNumber}) to Document Vault.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not attach trade document.'));
    } finally {
      setAttachingDoc(false);
    }
  }

  async function handleRunUcpVaultCheck(useAdvisoryReview: boolean) {
    const inst = tradeInstruments.find((t) => t.id === vaultInstrumentId);
    if (!inst) return;
    setRunningVaultCheck(true);
    try {
      if (useAdvisoryReview) {
        const res = await screenTradeWithAi(corporate.id, actor.id, {
          instrumentId: inst.id,
          instrumentType: inst.instrumentType,
          beneficiaryName: inst.beneficiaryName,
          advisingBank: inst.advisingBank,
          amount: inst.amount,
          currency: inst.currency,
          incoterms: inst.incoterms,
          expiryDate: inst.expiryDate,
          goodsOrContractSummary: inst.goodsOrContractSummary,
        });
        onNotify('success', `Demo document review on ${inst.referenceCode}: ${res.status}.`);
      } else {
        const res = await runTradeUcpCheckApi(corporate.id, actor.id, inst.id);
        await onRefresh();
        onNotify(
          'success',
          `UCP 600 vault rule check (${res.documentsChecked} docs): ${res.status}.`,
        );
      }
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'UCP 600 document verification failed.'));
    } finally {
      setRunningVaultCheck(false);
    }
  }

  async function handleProposeAmendment(e: React.FormEvent) {
    e.preventDefault();
    if (!amendInstrumentId) return;
    setSubmittingAmend(true);
    try {
      const res = await proposeTradeAmendmentApi(corporate.id, actor.id, amendInstrumentId, {
        proposedAmount: Number(amendAmount),
        proposedExpiryDate: amendExpiry,
        proposedIncoterms: amendIncoterms.trim(),
        proposedGoodsSummary: amendGoods.trim(),
        reason: amendReason.trim(),
      });
      await onRefresh();
      onNotify(
        'success',
        `Amendment ${res.amendment.id} for ${res.amendment.referenceCode} routed to ${res.approval.policyName}.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not propose trade amendment.'));
    } finally {
      setSubmittingAmend(false);
    }
  }

  async function handleLodgeClaim(e: React.FormEvent) {
    e.preventDefault();
    if (!claimInstrumentId) return;
    setLodgingClaim(true);
    try {
      const res = await lodgeTradeClaimApi(corporate.id, actor.id, claimInstrumentId, {
        claimAmount: Number(claimAmount),
        claimantNote: claimNote.trim(),
      });
      await onRefresh();
      onNotify(
        'success',
        `Claim ${res.claim.claimReference} under ${res.claim.referenceCode} routed for dual-control settlement approval.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not lodge trade claim.'));
    } finally {
      setLodgingClaim(false);
    }
  }

  const selectedVaultInst = useMemo(
    () => tradeInstruments.find((t) => t.id === vaultInstrumentId) ?? tradeInstruments[0] ?? null,
    [tradeInstruments, vaultInstrumentId],
  );

  const selectedVaultDocs = useMemo(
    () =>
      selectedVaultInst
        ? tradeDocuments.filter((d) => d.instrumentId === selectedVaultInst.id)
        : [],
    [tradeDocuments, selectedVaultInst],
  );

  return (
    <>
      {/* Corporate Trade Credit Facility & Cash Margin Strip */}
      <div className="kpi-grid">
        <div className="kpi-cell">
          <div className="kpi-label">Trade Credit Facility Limit</div>
          <div className="kpi-value">
            {formatCompactUsd(tradeFacility?.totalLimitUsd ?? 5000000)}
          </div>
          <div className="kpi-meta">{corporate.code} corporate trade line</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Active Facility Utilized</div>
          <div className="kpi-value">{formatCompactUsd(tradeFacility?.utilizedUsd ?? 0)}</div>
          <div className="kpi-meta">PENDING APPROVAL + ISSUED LC/BG</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Available Trade Headroom</div>
          <div className="kpi-value" style={{ color: 'var(--status-green)' }}>
            {formatCompactUsd(tradeFacility?.availableUsd ?? 0)}
          </div>
          <div className="kpi-meta">Restored on expiry or settlement</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Cash Margin Held</div>
          <div className="kpi-value">
            {formatCompactUsd(tradeFacility?.totalMarginHeldUsd ?? 0)}
          </div>
          <div className="kpi-meta">
            Default {tradeFacility?.defaultMarginPct ?? 10}% collateral hold
          </div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div className="segmented" role="tablist" aria-label="Trade Finance workspaces">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'register'}
            className={subTab === 'register' ? 'active' : ''}
            onClick={() => setSubTab('register')}
          >
            Issuance &amp; Register ({tradeInstruments.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'vault'}
            className={subTab === 'vault' ? 'active' : ''}
            onClick={() => setSubTab('vault')}
          >
            Document Vault &amp; UCP 600 ({tradeDocuments.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'amendments'}
            className={subTab === 'amendments' ? 'active' : ''}
            onClick={() => setSubTab('amendments')}
          >
            Amendments &amp; Claims ({tradeAmendments.length + tradeClaims.length})
          </button>
        </div>

        <div className="meta-line">
          <span>{issuedInstruments.length} active issued</span>
          <span>·</span>
          <span>ICC UCP 600 &amp; URDG 758 governed</span>
        </div>
      </div>

      {subTab === 'register' && (
        <>
          <div className="grid-sidebar-split">
            <div className="surface">
              <div className="surface-header">
                <div>
                  <h2 className="surface-title">
                    Issue or Draft Letter of Credit (LC) / Bank Guarantee (BG)
                  </h2>
                  <p className="surface-sub">
                    Facility-checked issuance with optional cash margin hold and Maker-Checker
                    approval
                  </p>
                </div>
              </div>

              <div className="form-grid">
                <div className="form-field">
                  <label htmlFor="trd-type">Instrument Family</label>
                  <select
                    id="trd-type"
                    value={instrumentType}
                    onChange={(e) => handleInstrumentTypeChange(e.target.value as 'LC' | 'BG')}
                  >
                    <option value="LC">Letter of Credit (LC)</option>
                    <option value="BG">Bank Guarantee (BG)</option>
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="trd-subtype">Instrument Sub-Type</label>
                  <select
                    id="trd-subtype"
                    value={subType}
                    onChange={(e) => setSubType(e.target.value as TradeInstrumentSubType)}
                  >
                    {instrumentType === 'LC' ? (
                      <>
                        <option value="DOCUMENTARY_LC">Documentary Sight / Usance LC</option>
                        <option value="STANDBY_LC">Standby Letter of Credit (SBLC)</option>
                      </>
                    ) : (
                      <>
                        <option value="BID_BOND">Bid / Tender Bond</option>
                        <option value="PERFORMANCE_GUARANTEE">Performance Guarantee</option>
                        <option value="ADVANCE_PAYMENT_GUARANTEE">Advance Payment Guarantee</option>
                      </>
                    )}
                  </select>
                </div>

                {instrumentType === 'LC' && (
                  <div className="form-field">
                    <label htmlFor="trd-dir">Trade Flow Direction</label>
                    <select
                      id="trd-dir"
                      value={lcDirection}
                      onChange={(e) => setLcDirection(e.target.value as 'IMPORT' | 'EXPORT')}
                    >
                      <option value="IMPORT">Import LC (Applicant)</option>
                      <option value="EXPORT">Export LC (Advised)</option>
                    </select>
                  </div>
                )}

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
                    <option value="SAR">SAR</option>
                    <option value="EUR">EUR</option>
                    <option value="GBP">GBP</option>
                    <option value="SGD">SGD</option>
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="trd-macc">Cash Margin Collateral Account</label>
                  <select
                    id="trd-macc"
                    value={marginAccountId}
                    onChange={(e) => setMarginAccountId(e.target.value)}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.currency} · Avail {a.availableBalance.toLocaleString()})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="trd-mpct">Cash Margin % (0–100)</label>
                  <input
                    id="trd-mpct"
                    type="number"
                    min="0"
                    max="100"
                    step="1"
                    value={marginPct}
                    onChange={(e) => setMarginPct(e.target.value)}
                  />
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

                <div className="form-field full" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={checkingAi}
                    onClick={handleAiCheck}
                  >
                    {checkingAi ? 'Checking Clauses...' : 'Run AI UCP 600 Check'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={submitting}
                    onClick={() => submitInstrumentForm(true)}
                  >
                    {submitting ? 'Saving...' : 'Save as Draft'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={submitting}
                    onClick={() => submitInstrumentForm(false)}
                  >
                    {submitting ? 'Submitting...' : 'Submit to Approval Engine'}
                  </button>
                </div>
              </div>
            </div>

            {/* AI UCP 600 Screening Panel */}
            <div className="surface">
              <div className="surface-header">
                <div>
                  <h2 className="surface-title">AI UCP 600 Discrepancy Review</h2>
                  <p className="surface-sub">Pre-issuance clause screening &amp; risk notes</p>
                </div>
              </div>
              {!aiScreening ? (
                <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13.5 }}>
                  Run the AI UCP 600 check to detect missing shipping dates, inconsistent Incoterms,
                  or dual-use wording before submitting to Maker-Checker sign-off.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div
                    className={`status-text ${statusClass(aiScreening.status)}`}
                    style={{ fontSize: 14 }}
                  >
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
                <h2 className="surface-title">Trade Finance Portfolio Register</h2>
                <p className="surface-sub">
                  Draft, Pending Approval, Issued, Settled, and Expired Letters of Credit &amp; Bank
                  Guarantees
                </p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Reference / Sub-Type</th>
                    <th>Beneficiary &amp; Bank</th>
                    <th>Terms &amp; Margin</th>
                    <th className="num">Amount</th>
                    <th>UCP 600</th>
                    <th>Status</th>
                    <th className="num">Lifecycle Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {tradeInstruments.map((trd) => (
                    <tr key={trd.id}>
                      <td>
                        <div className="tabular-nums" style={{ fontWeight: 600 }}>
                          {trd.referenceCode}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {(trd.subType ?? trd.instrumentType).replace(/_/g, ' ')} ·{' '}
                          {formatDateTime(trd.createdAt)}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 500 }}>{trd.beneficiaryName}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {trd.advisingBank}
                        </div>
                      </td>
                      <td>
                        <div>
                          {trd.incoterms} · Exp <span className="tabular-nums">{trd.expiryDate}</span>
                        </div>
                        <div className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          Margin held: {(trd.marginHoldAmount ?? 0).toLocaleString()} ({trd.marginRequirementPct ?? 0}%)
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
                      <td className="num">
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          {trd.status === 'DRAFT' && (
                            <button
                              type="button"
                              className="btn btn-primary"
                              style={{ minHeight: 28, padding: '4px 10px', fontSize: 12 }}
                              disabled={rowBusyId === trd.id}
                              onClick={() => handleSubmitDraftRow(trd)}
                            >
                              Submit Draft
                            </button>
                          )}
                          {trd.status === 'ISSUED' && (
                            <>
                              <button
                                type="button"
                                className="btn"
                                style={{ minHeight: 28, padding: '4px 10px', fontSize: 12 }}
                                disabled={rowBusyId === trd.id}
                                onClick={() => handleCloseLifecycle(trd, 'settle')}
                              >
                                Settle
                              </button>
                              <button
                                type="button"
                                className="btn"
                                style={{ minHeight: 28, padding: '4px 10px', fontSize: 12 }}
                                disabled={rowBusyId === trd.id}
                                onClick={() => handleCloseLifecycle(trd, 'expire')}
                              >
                                Expire
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {subTab === 'vault' && (
        <div className="grid-sidebar-split">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Trade Document Vault &amp; UCP 600 Screening</h2>
                <p className="surface-sub">
                  Inspect Commercial Invoices, Bills of Lading, and Insurance Certificates for
                  documentary discrepancies
                </p>
              </div>
              {selectedVaultInst && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={runningVaultCheck}
                    onClick={() => handleRunUcpVaultCheck(false)}
                  >
                    {runningVaultCheck ? 'Checking...' : 'Run UCP 600 Vault Check'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={runningVaultCheck}
                    onClick={() => handleRunUcpVaultCheck(true)}
                  >
                    Review document checklist
                  </button>
                </div>
              )}
            </div>

            <div className="form-grid" style={{ marginBottom: 16 }}>
              <div className="form-field full">
                <label htmlFor="vault-inst">Select LC / Guarantee Instrument</label>
                <select
                  id="vault-inst"
                  value={selectedVaultInst?.id ?? ''}
                  onChange={(e) => setVaultInstrumentId(e.target.value)}
                >
                  {tradeInstruments.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.referenceCode} — {t.beneficiaryName} ({formatMoney(t.amount, t.currency)} ·{' '}
                      {t.status})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selectedVaultInst && (
              <div
                style={{
                  padding: '12px 14px',
                  background: 'var(--bg-subtle)',
                  borderRadius: 6,
                  border: '1px solid var(--border-hairline)',
                  marginBottom: 16,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>
                    Discrepancy Findings ({selectedVaultInst.referenceCode} ·{' '}
                    {selectedVaultInst.incoterms} · Exp {selectedVaultInst.expiryDate})
                  </strong>
                  <span
                    className={`status-text ${statusClass(selectedVaultInst.aiDiscrepancyStatus)}`}
                  >
                    {selectedVaultInst.aiDiscrepancyStatus}
                  </span>
                </div>
                {selectedVaultInst.aiDiscrepancyNotes.length === 0 ? (
                  <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--text-muted)' }}>
                    No documentary screening run yet. Attach documents and click{' '}
                    <strong>Run UCP 600 Vault Check</strong>.
                  </p>
                ) : (
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 13 }}>
                    {selectedVaultInst.aiDiscrepancyNotes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {selectedVaultDocs.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-muted)' }}>
                No presentation documents attached to {selectedVaultInst?.referenceCode ?? 'this instrument'} yet.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="cib-table">
                  <thead>
                    <tr>
                      <th>Doc Type &amp; Ref</th>
                      <th>Shipment &amp; Ports</th>
                      <th className="num">Stated Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedVaultDocs.map((d) => (
                      <tr key={d.id}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{d.documentNumber}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {d.documentType.replace(/_/g, ' ')}
                          </div>
                        </td>
                        <td>
                          <div className="tabular-nums">Ship {d.shipmentDate}</div>
                          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                            {d.portOfLoading} → {d.portOfDischarge}
                          </div>
                        </td>
                        <td className="num">{formatMoney(d.statedAmount, d.currency)}</td>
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
                <h2 className="surface-title">Attach Presentation Document</h2>
                <p className="surface-sub">Add Invoice, Bill of Lading, Packing List, or Insurance</p>
              </div>
            </div>
            <form onSubmit={handleAttachDocument} className="form-grid">
              <div className="form-field">
                <label htmlFor="doc-type">Document Type</label>
                <select
                  id="doc-type"
                  value={docType}
                  onChange={(e) =>
                    setDocType(e.target.value as TradeDocumentRecord['documentType'])
                  }
                >
                  <option value="COMMERCIAL_INVOICE">Commercial Invoice</option>
                  <option value="BILL_OF_LADING">Bill of Lading</option>
                  <option value="PACKING_LIST">Packing List</option>
                  <option value="INSURANCE_CERT">Insurance Certificate</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="doc-num">Document Number</label>
                <input
                  id="doc-num"
                  required
                  placeholder="e.g., INV-2027-0092"
                  value={docNumber}
                  onChange={(e) => setDocNumber(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="doc-ship">Shipment Date</label>
                <input
                  id="doc-ship"
                  type="date"
                  required
                  value={docShipmentDate}
                  onChange={(e) => setDocShipmentDate(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="doc-amt">Stated Amount</label>
                <input
                  id="doc-amt"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={docAmount}
                  onChange={(e) => setDocAmount(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="doc-pol">Port of Loading</label>
                <input
                  id="doc-pol"
                  value={docLoadingPort}
                  onChange={(e) => setDocLoadingPort(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="doc-pod">Port of Discharge</label>
                <input
                  id="doc-pod"
                  value={docDischargePort}
                  onChange={(e) => setDocDischargePort(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="doc-ccy">Currency</label>
                <select
                  id="doc-ccy"
                  value={docCurrency}
                  onChange={(e) => setDocCurrency(e.target.value)}
                >
                  <option value="USD">USD</option>
                  <option value="AED">AED</option>
                  <option value="SAR">SAR</option>
                  <option value="EUR">EUR</option>
                  <option value="SGD">SGD</option>
                </select>
              </div>
              <div className="form-field full">
                <label htmlFor="doc-notes">Presentation Notes / Clauses</label>
                <textarea
                  id="doc-notes"
                  placeholder="e.g., Partial shipment lot #1, clean on-board marine bill of lading."
                  value={docNotes}
                  onChange={(e) => setDocNotes(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={attachingDoc || !vaultInstrumentId}
                >
                  {attachingDoc ? 'Attaching...' : 'Upload to Document Vault'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {subTab === 'amendments' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Propose LC / Guarantee Amendment</h2>
                <p className="surface-sub">
                  Amount, expiry, and Incoterms amendments verified against facility &amp; approval
                  authority
                </p>
              </div>
            </div>

            {issuedInstruments.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-muted)' }}>
                No ISSUED instruments available for amendment.
              </p>
            ) : (
              <form onSubmit={handleProposeAmendment} className="form-grid">
                <div className="form-field full">
                  <label htmlFor="amd-inst">Issued Instrument</label>
                  <select
                    id="amd-inst"
                    value={amendInstrumentId}
                    onChange={(e) => handleSelectAmendInstrument(e.target.value)}
                  >
                    {issuedInstruments.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.referenceCode} ({formatMoney(t.amount, t.currency)} · Exp {t.expiryDate})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="amd-amt">Amended Total Amount</label>
                  <input
                    id="amd-amt"
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={amendAmount}
                    onChange={(e) => setAmendAmount(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="amd-exp">Amended Expiry Date</label>
                  <input
                    id="amd-exp"
                    type="date"
                    required
                    value={amendExpiry}
                    onChange={(e) => setAmendExpiry(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="amd-inc">Amended Incoterms</label>
                  <input
                    id="amd-inc"
                    value={amendIncoterms}
                    onChange={(e) => setAmendIncoterms(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="amd-rsn">Amendment Reason</label>
                  <input
                    id="amd-rsn"
                    required
                    value={amendReason}
                    onChange={(e) => setAmendReason(e.target.value)}
                  />
                </div>
                <div className="form-field full">
                  <button type="submit" className="btn btn-primary" disabled={submittingAmend}>
                    {submittingAmend ? 'Submitting...' : 'Submit Amendment for Approval'}
                  </button>
                </div>
              </form>
            )}

            {tradeAmendments.length > 0 && (
              <>
                <hr
                  style={{
                    border: 'none',
                    borderTop: '1px solid var(--border-hairline)',
                    margin: '18px 0',
                  }}
                />
                <div className="table-wrap">
                  <table className="cib-table">
                    <thead>
                      <tr>
                        <th>Ref</th>
                        <th className="num">Proposed Amt</th>
                        <th>Expiry</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tradeAmendments.map((a) => (
                        <tr key={a.id}>
                          <td className="tabular-nums" style={{ fontWeight: 600 }}>
                            {a.referenceCode}
                          </td>
                          <td className="num">{a.proposedAmount.toLocaleString()}</td>
                          <td className="tabular-nums">{a.proposedExpiryDate}</td>
                          <td>
                            <span className={`status-text ${statusClass(a.status)}`}>
                              {a.status.replace(/_/g, ' ')}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">BG Claims &amp; LC Drawdown Settlement</h2>
                <p className="surface-sub">
                  Record compliant presentations or guarantee demands through dual-control release
                </p>
              </div>
            </div>

            {issuedInstruments.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--text-muted)' }}>
                No ISSUED instruments available for claims.
              </p>
            ) : (
              <form onSubmit={handleLodgeClaim} className="form-grid">
                <div className="form-field full">
                  <label htmlFor="clm-inst">Target Issued LC / BG</label>
                  <select
                    id="clm-inst"
                    value={claimInstrumentId}
                    onChange={(e) => setClaimInstrumentId(e.target.value)}
                  >
                    {issuedInstruments.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.referenceCode} — {t.beneficiaryName} ({formatMoney(t.amount, t.currency)})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="clm-amt">Claim / Drawdown Amount</label>
                  <input
                    id="clm-amt"
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={claimAmount}
                    onChange={(e) => setClaimAmount(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="clm-note">Presentation / Demand Basis</label>
                  <input
                    id="clm-note"
                    required
                    value={claimNote}
                    onChange={(e) => setClaimNote(e.target.value)}
                  />
                </div>
                <div className="form-field full">
                  <button type="submit" className="btn btn-primary" disabled={lodgingClaim}>
                    {lodgingClaim ? 'Lodging Claim...' : 'Lodge Claim for Settlement Approval'}
                  </button>
                </div>
              </form>
            )}

            {tradeClaims.length > 0 && (
              <>
                <hr
                  style={{
                    border: 'none',
                    borderTop: '1px solid var(--border-hairline)',
                    margin: '18px 0',
                  }}
                />
                <div className="table-wrap">
                  <table className="cib-table">
                    <thead>
                      <tr>
                        <th>Claim Ref</th>
                        <th>Instrument</th>
                        <th className="num">Amount</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tradeClaims.map((c) => (
                        <tr key={c.id}>
                          <td className="tabular-nums" style={{ fontWeight: 600 }}>
                            {c.claimReference}
                          </td>
                          <td className="tabular-nums">{c.referenceCode}</td>
                          <td className="num">{formatMoney(c.claimAmount, c.currency)}</td>
                          <td>
                            <span className={`status-text ${statusClass(c.status)}`}>
                              {c.status.replace(/_/g, ' ')}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
