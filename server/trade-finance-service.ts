import crypto from 'node:crypto';
import {
  computeCanonicalDomainHash,
  DomainHttpError,
  recordAuditEvent,
  submitToApprovalEngine,
} from './approval-engine.ts';
import { assertAccountPermission } from './corporate-admin-service.ts';
import {
  accounts,
  convertCurrency,
  toUsdEquivalent,
  tradeAmendments,
  tradeClaims,
  tradeDocuments,
  tradeFacilities,
  tradeInstruments,
} from './store.ts';
import type {
  ApprovalDomain,
  ApprovalRequest,
  CorporateMember,
  TradeAmendment,
  TradeClaim,
  TradeDocumentRecord,
  TradeFacilityLimit,
  TradeInstrument,
  TradeInstrumentSubType,
} from './types.ts';

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function getTradeFacilitySummary(corporateId: string): TradeFacilityLimit {
  let base = tradeFacilities.find((f) => f.corporateId === corporateId);
  if (!base) {
    base = {
      corporateId,
      totalLimitUsd: 3_000_000,
      defaultMarginPct: 10,
      utilizedUsd: 0,
      availableUsd: 3_000_000,
      totalMarginHeldUsd: 0,
      updatedAt: new Date().toISOString(),
    };
    tradeFacilities.push(base);
  }

  const activeUtilized = round2(
    tradeInstruments
      .filter(
        (t) =>
          t.corporateId === corporateId &&
          (t.status === 'PENDING_APPROVAL' || t.status === 'ISSUED'),
      )
      .reduce((acc, t) => acc + (Number(t.amountUsdEq) || 0), 0),
  );

  const marginHeldUsd = round2(
    tradeInstruments
      .filter(
        (t) =>
          t.corporateId === corporateId &&
          (t.status === 'PENDING_APPROVAL' || t.status === 'ISSUED') &&
          (t.marginHoldAmount ?? 0) > 0,
      )
      .reduce((acc, t) => {
        const marginAcc = t.marginAccountId
          ? accounts.find((a) => a.id === t.marginAccountId)
          : null;
        const marginCcy = marginAcc?.currency ?? t.currency;
        return acc + toUsdEquivalent(t.marginHoldAmount ?? 0, marginCcy);
      }, 0),
  );

  base.utilizedUsd = activeUtilized;
  base.availableUsd = Math.max(0, round2(base.totalLimitUsd - activeUtilized));
  base.totalMarginHeldUsd = marginHeldUsd;
  base.updatedAt = new Date().toISOString();
  return { ...base };
}

function assertTradeInitiatorRole(actor: CorporateMember): void {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(actor.role)) {
    throw new DomainHttpError(
      403,
      `Role ${actor.role} cannot initiate or draft trade finance instruments.`,
    );
  }
}

export function createTradeInstrument(params: {
  corporateId: string;
  actor: CorporateMember;
  instrumentType: 'LC' | 'BG';
  subType?: TradeInstrumentSubType;
  lcDirection?: 'IMPORT' | 'EXPORT';
  beneficiaryName: string;
  advisingBank: string;
  amount: number;
  currency: string;
  incoterms: string;
  expiryDate: string;
  goodsOrContractSummary: string;
  marginAccountId?: string | null;
  marginRequirementPct?: number;
  aiDiscrepancyStatus?: TradeInstrument['aiDiscrepancyStatus'];
  aiDiscrepancyNotes?: string[];
  asDraft?: boolean;
  correlationId: string;
}): {
  instrument: TradeInstrument;
  approval: ApprovalRequest | null;
  facility: TradeFacilityLimit;
} {
  assertTradeInitiatorRole(params.actor);

  const instrumentType: 'LC' | 'BG' = params.instrumentType === 'BG' ? 'BG' : 'LC';
  const defaultSubType: TradeInstrumentSubType =
    instrumentType === 'LC' ? 'DOCUMENTARY_LC' : 'PERFORMANCE_GUARANTEE';
  const subType = params.subType ?? defaultSubType;

  const beneficiaryName = params.beneficiaryName.trim();
  const advisingBank = params.advisingBank.trim();
  const currency = params.currency.trim().toUpperCase();
  const amount = round2(Number(params.amount));
  const incoterms = params.incoterms.trim() || (instrumentType === 'BG' ? 'URDG-758' : 'CIF');
  const expiryDate = params.expiryDate.trim();
  const goodsOrContractSummary = params.goodsOrContractSummary.trim();

  if (!beneficiaryName || !advisingBank || !goodsOrContractSummary) {
    throw new DomainHttpError(
      400,
      'Beneficiary, advising bank, and goods/contract summary are required',
    );
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new DomainHttpError(400, 'Facility amount must be greater than zero');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
    throw new DomainHttpError(400, 'Valid expiry date (YYYY-MM-DD) is required');
  }

  const facility = getTradeFacilitySummary(params.corporateId);
  const corpAccounts = accounts.filter((a) => a.corporateId === params.corporateId);
  let marginAccountId = params.marginAccountId?.trim() || null;
  if (!marginAccountId) {
    const preferred =
      corpAccounts.find((a) => a.currency === currency) ?? corpAccounts[0] ?? null;
    marginAccountId = preferred?.id ?? null;
  } else {
    const valid = corpAccounts.some((a) => a.id === marginAccountId);
    if (!valid) {
      throw new DomainHttpError(404, 'Selected margin collateral account not found in corporate');
    }
  }

  const marginRequirementPct =
    params.marginRequirementPct !== undefined && Number.isFinite(params.marginRequirementPct)
      ? Math.max(0, Math.min(100, round2(params.marginRequirementPct)))
      : facility.defaultMarginPct;

  const amountUsdEq = toUsdEquivalent(amount, currency);
  const now = new Date().toISOString();
  const id = `trd-${crypto.randomUUID().slice(0, 8)}`;
  const referenceCode = `${instrumentType}-${new Date().getFullYear()}-${Math.floor(
    1000 + Math.random() * 8999,
  )}`;

  const instrument: TradeInstrument = {
    id,
    corporateId: params.corporateId,
    instrumentType,
    subType,
    ...(instrumentType === 'LC' ? { lcDirection: params.lcDirection ?? 'IMPORT' } : {}),
    referenceCode,
    beneficiaryName,
    advisingBank,
    amount,
    currency,
    amountUsdEq,
    incoterms,
    expiryDate,
    goodsOrContractSummary,
    marginAccountId,
    marginRequirementPct,
    marginHoldAmount: 0,
    aiDiscrepancyStatus: params.aiDiscrepancyStatus ?? 'UNSCREENED',
    aiDiscrepancyNotes: Array.isArray(params.aiDiscrepancyNotes)
      ? params.aiDiscrepancyNotes.map(String)
      : [],
    status: 'DRAFT',
    makerId: params.actor.id,
    approvalRequestId: null,
    createdAt: now,
    updatedAt: now,
  };

  tradeInstruments.unshift(instrument);

  if (params.asDraft) {
    recordAuditEvent({
      corporateId: params.corporateId,
      actorId: params.actor.id,
      actorName: params.actor.name,
      action: 'TRADE_INSTRUMENT_DRAFTED',
      resourceType: instrumentType === 'LC' ? 'TRADE_LC' : 'TRADE_BG',
      resourceId: instrument.id,
      correlationId: params.correlationId,
      summary: `Saved ${instrumentType} draft ${referenceCode} (${amount.toLocaleString()} ${currency}) for ${beneficiaryName}`,
    });
    return {
      instrument,
      approval: null,
      facility: getTradeFacilitySummary(params.corporateId),
    };
  }

  return submitTradeInstrumentDraft({
    corporateId: params.corporateId,
    actor: params.actor,
    instrumentId: instrument.id,
    correlationId: params.correlationId,
  });
}

export function submitTradeInstrumentDraft(params: {
  corporateId: string;
  actor: CorporateMember;
  instrumentId: string;
  correlationId: string;
}): {
  instrument: TradeInstrument;
  approval: ApprovalRequest;
  facility: TradeFacilityLimit;
} {
  assertTradeInitiatorRole(params.actor);

  const instrument = tradeInstruments.find(
    (t) => t.id === params.instrumentId && t.corporateId === params.corporateId,
  );
  if (!instrument) {
    throw new DomainHttpError(404, 'Trade instrument not found');
  }
  if (instrument.status !== 'DRAFT') {
    throw new DomainHttpError(
      409,
      `Instrument ${instrument.referenceCode} is ${instrument.status}; only DRAFT instruments can be submitted`,
    );
  }

  const facility = getTradeFacilitySummary(params.corporateId);
  if (instrument.amountUsdEq > facility.availableUsd) {
    throw new DomainHttpError(
      409,
      `Trade facility limit exceeded: requested $${instrument.amountUsdEq.toLocaleString()} USD eq., available $${facility.availableUsd.toLocaleString()} USD.`,
    );
  }

  const marginPct = instrument.marginRequirementPct ?? 0;
  let heldMarginAmount = 0;
  if (marginPct > 0 && instrument.marginAccountId) {
    const marginAcc = accounts.find(
      (a) => a.id === instrument.marginAccountId && a.corporateId === params.corporateId,
    );
    if (!marginAcc) {
      throw new DomainHttpError(404, 'Configured cash margin account not found');
    }
    assertAccountPermission({
      corporateId: params.corporateId,
      actor: params.actor,
      accountId: marginAcc.id,
      permission: 'INITIATE_PAYMENT',
    });

    const rawMarginInInstCcy = round2((instrument.amount * marginPct) / 100);
    heldMarginAmount =
      marginAcc.currency === instrument.currency
        ? rawMarginInInstCcy
        : round2(convertCurrency(rawMarginInInstCcy, instrument.currency, marginAcc.currency).targetAmount);

    if (heldMarginAmount > marginAcc.availableBalance) {
      throw new DomainHttpError(
        409,
        `Insufficient available balance in margin account ${marginAcc.name}: needs ${heldMarginAmount.toLocaleString()} ${marginAcc.currency} (${marginPct}% cash margin).`,
      );
    }

    marginAcc.availableBalance = round2(marginAcc.availableBalance - heldMarginAmount);
    marginAcc.holdAmount = round2(marginAcc.holdAmount + heldMarginAmount);
    marginAcc.version += 1;
    marginAcc.updatedAt = new Date().toISOString();
  }

  instrument.marginHoldAmount = heldMarginAmount;
  instrument.status = 'PENDING_APPROVAL';
  instrument.updatedAt = new Date().toISOString();

  const domain: ApprovalDomain = instrument.instrumentType === 'LC' ? 'TRADE_LC' : 'TRADE_BG';
  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain,
    action: `ISSUE_${instrument.instrumentType}`,
    entityId: instrument.id,
    sourceAccountId: instrument.marginAccountId ?? null,
    summary: `Issue ${instrument.instrumentType} ${instrument.referenceCode} (${instrument.amount.toLocaleString()} ${instrument.currency}) for ${instrument.beneficiaryName}${
      heldMarginAmount > 0 ? ` · ${marginPct}% margin hold` : ''
    }`,
    amount: instrument.amount,
    currency: instrument.currency,
    amountUsdEq: instrument.amountUsdEq,
    payloadHash: computeCanonicalDomainHash(domain, instrument),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  instrument.approvalRequestId = approval.id;

  return {
    instrument,
    approval,
    facility: getTradeFacilitySummary(params.corporateId),
  };
}

export function attachTradeDocument(params: {
  corporateId: string;
  actor: CorporateMember;
  instrumentId: string;
  documentType: TradeDocumentRecord['documentType'];
  documentNumber: string;
  shipmentDate: string;
  portOfLoading: string;
  portOfDischarge: string;
  statedAmount: number;
  currency: string;
  summaryNotes: string;
  correlationId: string;
}): TradeDocumentRecord {
  assertTradeInitiatorRole(params.actor);

  const instrument = tradeInstruments.find(
    (t) => t.id === params.instrumentId && t.corporateId === params.corporateId,
  );
  if (!instrument) {
    throw new DomainHttpError(404, 'Trade instrument not found');
  }

  const docNumber = params.documentNumber.trim();
  if (!docNumber) {
    throw new DomainHttpError(400, 'Document reference number is required');
  }

  const doc: TradeDocumentRecord = {
    id: `tdoc-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    instrumentId: instrument.id,
    documentType: params.documentType,
    documentNumber: docNumber,
    shipmentDate: params.shipmentDate.trim() || instrument.expiryDate,
    portOfLoading: params.portOfLoading.trim() || 'Origin Port',
    portOfDischarge: params.portOfDischarge.trim() || 'Destination Port',
    statedAmount: round2(Number(params.statedAmount) || 0),
    currency: (params.currency || instrument.currency).trim().toUpperCase(),
    summaryNotes: params.summaryNotes.trim() || 'Standard commercial presentation document',
    createdAt: new Date().toISOString(),
  };

  tradeDocuments.unshift(doc);
  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'TRADE_DOCUMENT_LINKED',
    resourceType: instrument.instrumentType === 'LC' ? 'TRADE_LC' : 'TRADE_BG',
    resourceId: instrument.id,
    correlationId: params.correlationId,
    summary: `Attached ${doc.documentType} (${doc.documentNumber}) to ${instrument.referenceCode}`,
  });

  return doc;
}

export function runUcp600RuleCheck(params: {
  corporateId: string;
  instrumentId?: string;
  instrumentType: 'LC' | 'BG';
  amount: number;
  currency: string;
  incoterms: string;
  expiryDate: string;
  goodsOrContractSummary: string;
  actor?: CorporateMember;
  correlationId?: string;
}): {
  status: 'CLEAR' | 'WARNING' | 'CRITICAL';
  notes: string[];
  documentsChecked: number;
} {
  const attachedDocs = params.instrumentId
    ? tradeDocuments.filter(
        (d) => d.corporateId === params.corporateId && d.instrumentId === params.instrumentId,
      )
    : [];

  const notes: string[] = [];
  let severity: 'CLEAR' | 'WARNING' | 'CRITICAL' = 'CLEAR';

  const promote = (lvl: 'WARNING' | 'CRITICAL') => {
    if (lvl === 'CRITICAL') severity = 'CRITICAL';
    else if (severity === 'CLEAR') severity = 'WARNING';
  };

  const todayStr = new Date().toISOString().slice(0, 10);
  if (params.expiryDate < todayStr) {
    promote('CRITICAL');
    notes.push(`Expiry date (${params.expiryDate}) is already in the past.`);
  }

  if (params.goodsOrContractSummary.trim().length < 20) {
    promote('WARNING');
    notes.push('Goods/undertaking description is brief; UCP 600 Art. 14 recommends explicit HS code or contract reference.');
  }

  if (
    params.instrumentType === 'LC' &&
    /CIF|FOB|CFR/i.test(params.incoterms) &&
    attachedDocs.length > 0 &&
    !attachedDocs.some((d) => d.documentType === 'BILL_OF_LADING')
  ) {
    promote('WARNING');
    notes.push(
      `Incoterms "${params.incoterms}" requires an on-board Marine Bill of Lading, which is missing from the Document Vault.`,
    );
  }

  if (
    params.instrumentType === 'LC' &&
    /CIF/i.test(params.incoterms) &&
    attachedDocs.length > 0 &&
    !attachedDocs.some((d) => d.documentType === 'INSURANCE_CERT')
  ) {
    promote('WARNING');
    notes.push('CIF Incoterms typically mandates an Insurance Certificate covering 110% of invoice value.');
  }

  for (const doc of attachedDocs) {
    if (doc.statedAmount > params.amount) {
      promote('CRITICAL');
      notes.push(
        `UCP 600 Art. 18b discrepancy: ${doc.documentType} (${doc.documentNumber}) amount ${doc.statedAmount.toLocaleString()} ${doc.currency} exceeds instrument limit ${params.amount.toLocaleString()} ${params.currency}.`,
      );
    }
    if (doc.currency !== params.currency) {
      promote('CRITICAL');
      notes.push(
        `Currency mismatch: ${doc.documentNumber} is denominated in ${doc.currency} vs instrument currency ${params.currency}.`,
      );
    }
    if (doc.shipmentDate > params.expiryDate) {
      promote('CRITICAL');
      notes.push(
        `Late shipment discrepancy: ${doc.documentNumber} shipment date (${doc.shipmentDate}) is after instrument expiry (${params.expiryDate}).`,
      );
    }
    const portTokens = params.incoterms
      .replace(/^(CIF|FOB|CFR|DDP|EXW)\s*/i, '')
      .trim()
      .toLowerCase();
    if (
      portTokens &&
      doc.portOfDischarge &&
      !doc.portOfDischarge.toLowerCase().includes(portTokens) &&
      !portTokens.includes(doc.portOfDischarge.toLowerCase())
    ) {
      promote('WARNING');
      notes.push(
        `Port mismatch on ${doc.documentNumber}: discharge port "${doc.portOfDischarge}" does not align with Incoterms destination "${params.incoterms}".`,
      );
    }
  }

  if (notes.length === 0) {
    notes.push(
      attachedDocs.length > 0
        ? `All ${attachedDocs.length} vault document(s) and ICC clauses match instrument terms cleanly.`
        : 'Draft terms comply with ICC UCP 600 / URDG 758 structural checks.',
    );
  }

  if (params.instrumentId) {
    const inst = tradeInstruments.find(
      (t) => t.id === params.instrumentId && t.corporateId === params.corporateId,
    );
    if (inst) {
      inst.aiDiscrepancyStatus = severity;
      inst.aiDiscrepancyNotes = notes;
      inst.updatedAt = new Date().toISOString();
    }
    if (params.actor && params.correlationId) {
      recordAuditEvent({
        corporateId: params.corporateId,
        actorId: params.actor.id,
        actorName: params.actor.name,
        action: 'TRADE_UCP600_SCREENED',
        resourceType: params.instrumentType === 'LC' ? 'TRADE_LC' : 'TRADE_BG',
        resourceId: params.instrumentId,
        correlationId: params.correlationId,
        summary: `UCP 600 documentary review completed (${severity}) across ${attachedDocs.length} attached documents`,
      });
    }
  }

  return { status: severity, notes, documentsChecked: attachedDocs.length };
}

export function proposeTradeAmendment(params: {
  corporateId: string;
  actor: CorporateMember;
  instrumentId: string;
  proposedAmount: number;
  proposedExpiryDate: string;
  proposedIncoterms: string;
  proposedGoodsSummary: string;
  reason: string;
  correlationId: string;
}): {
  amendment: TradeAmendment;
  approval: ApprovalRequest;
  facility: TradeFacilityLimit;
} {
  assertTradeInitiatorRole(params.actor);

  const instrument = tradeInstruments.find(
    (t) => t.id === params.instrumentId && t.corporateId === params.corporateId,
  );
  if (!instrument) {
    throw new DomainHttpError(404, 'Trade instrument not found');
  }
  if (instrument.status !== 'ISSUED') {
    throw new DomainHttpError(
      409,
      `Only ISSUED instruments can be amended (current status: ${instrument.status})`,
    );
  }

  const proposedAmount = round2(Number(params.proposedAmount));
  if (!Number.isFinite(proposedAmount) || proposedAmount <= 0) {
    throw new DomainHttpError(400, 'Amended amount must be positive');
  }
  const proposedExpiryDate = params.proposedExpiryDate.trim() || instrument.expiryDate;
  const proposedIncoterms = params.proposedIncoterms.trim() || instrument.incoterms;
  const proposedGoodsSummary =
    params.proposedGoodsSummary.trim() || instrument.goodsOrContractSummary;
  const reason = params.reason.trim() || 'Commercial contract amendment';

  const newUsdEq = toUsdEquivalent(proposedAmount, instrument.currency);
  const deltaUsdEq = round2(newUsdEq - instrument.amountUsdEq);
  const facility = getTradeFacilitySummary(params.corporateId);
  if (deltaUsdEq > 0 && deltaUsdEq > facility.availableUsd) {
    throw new DomainHttpError(
      409,
      `Upward amendment exceeds available trade facility ($${facility.availableUsd.toLocaleString()} USD remaining).`,
    );
  }

  let deltaMarginHold = 0;
  const pct = instrument.marginRequirementPct ?? 0;
  if (proposedAmount > instrument.amount && pct > 0 && instrument.marginAccountId) {
    const marginAcc = accounts.find(
      (a) => a.id === instrument.marginAccountId && a.corporateId === params.corporateId,
    );
    if (marginAcc) {
      const deltaInInstCcy = round2(((proposedAmount - instrument.amount) * pct) / 100);
      deltaMarginHold =
        marginAcc.currency === instrument.currency
          ? deltaInInstCcy
          : round2(convertCurrency(deltaInInstCcy, instrument.currency, marginAcc.currency).targetAmount);
      if (deltaMarginHold > marginAcc.availableBalance) {
        throw new DomainHttpError(
          409,
          `Insufficient available balance in margin account ${marginAcc.name} for amendment margin top-up (${deltaMarginHold.toLocaleString()} ${marginAcc.currency}).`,
        );
      }
      marginAcc.availableBalance = round2(marginAcc.availableBalance - deltaMarginHold);
      marginAcc.holdAmount = round2(marginAcc.holdAmount + deltaMarginHold);
      marginAcc.version += 1;
      marginAcc.updatedAt = new Date().toISOString();
    }
  }

  const domain: ApprovalDomain = instrument.instrumentType === 'LC' ? 'TRADE_LC' : 'TRADE_BG';
  const amendment: TradeAmendment = {
    id: `trda-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    instrumentId: instrument.id,
    referenceCode: instrument.referenceCode,
    instrumentType: instrument.instrumentType,
    proposedAmount,
    proposedExpiryDate,
    proposedIncoterms,
    proposedGoodsSummary,
    deltaAmountUsdEq: deltaUsdEq,
    deltaMarginHold,
    reason,
    status: 'PENDING_APPROVAL',
    makerId: params.actor.id,
    makerName: params.actor.name,
    approvalRequestId: null,
    createdAt: new Date().toISOString(),
  };

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain,
    action: `AMEND_${instrument.instrumentType}`,
    entityId: amendment.id,
    sourceAccountId: instrument.marginAccountId ?? null,
    summary: `Amend ${instrument.referenceCode}: ${proposedAmount.toLocaleString()} ${instrument.currency}, Exp ${proposedExpiryDate} (${reason})`,
    amount: Math.max(Math.abs(proposedAmount - instrument.amount), proposedAmount),
    currency: instrument.currency,
    amountUsdEq: Math.max(Math.abs(deltaUsdEq), newUsdEq),
    payloadHash: computeCanonicalDomainHash(domain, amendment),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  amendment.approvalRequestId = approval.id;
  tradeAmendments.unshift(amendment);

  return {
    amendment,
    approval,
    facility: getTradeFacilitySummary(params.corporateId),
  };
}

export function lodgeTradeClaim(params: {
  corporateId: string;
  actor: CorporateMember;
  instrumentId: string;
  claimAmount: number;
  claimantNote: string;
  correlationId: string;
}): {
  claim: TradeClaim;
  approval: ApprovalRequest;
} {
  assertTradeInitiatorRole(params.actor);

  const instrument = tradeInstruments.find(
    (t) => t.id === params.instrumentId && t.corporateId === params.corporateId,
  );
  if (!instrument) {
    throw new DomainHttpError(404, 'Trade instrument not found');
  }
  if (instrument.status !== 'ISSUED') {
    throw new DomainHttpError(
      409,
      `Claims/drawdowns require an ISSUED instrument (current status: ${instrument.status})`,
    );
  }

  const claimAmount = round2(Number(params.claimAmount));
  if (!Number.isFinite(claimAmount) || claimAmount <= 0 || claimAmount > instrument.amount) {
    throw new DomainHttpError(
      400,
      `Claim amount must be positive and up to ${instrument.amount.toLocaleString()} ${instrument.currency}`,
    );
  }

  const claimRef = `CLM-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 8999)}`;
  const domain: ApprovalDomain = instrument.instrumentType === 'LC' ? 'TRADE_LC' : 'TRADE_BG';
  const claim: TradeClaim = {
    id: `trdc-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    instrumentId: instrument.id,
    referenceCode: instrument.referenceCode,
    instrumentType: instrument.instrumentType,
    claimReference: claimRef,
    claimAmount,
    currency: instrument.currency,
    claimantNote: params.claimantNote.trim() || 'Compliant beneficiary presentation / claim demand',
    status: 'PENDING_APPROVAL',
    makerId: params.actor.id,
    makerName: params.actor.name,
    approvalRequestId: null,
    createdAt: new Date().toISOString(),
  };

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain,
    action: 'SETTLE_TRADE_CLAIM',
    entityId: claim.id,
    sourceAccountId: instrument.marginAccountId ?? null,
    summary: `Settle ${instrument.instrumentType} claim ${claimRef} (${claimAmount.toLocaleString()} ${instrument.currency}) under ${instrument.referenceCode}`,
    amount: claimAmount,
    currency: instrument.currency,
    amountUsdEq: toUsdEquivalent(claimAmount, instrument.currency),
    payloadHash: computeCanonicalDomainHash(domain, claim),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  claim.approvalRequestId = approval.id;
  tradeClaims.unshift(claim);

  return { claim, approval };
}

export function closeTradeInstrument(params: {
  corporateId: string;
  actor: CorporateMember;
  instrumentId: string;
  terminalStatus: 'EXPIRED' | 'SETTLED';
  correlationId: string;
}): {
  instrument: TradeInstrument;
  facility: TradeFacilityLimit;
  releasedMarginAmount: number;
} {
  if (!['MAKER', 'CHECKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, `Role ${params.actor.role} cannot close trade instruments`);
  }

  const instrument = tradeInstruments.find(
    (t) => t.id === params.instrumentId && t.corporateId === params.corporateId,
  );
  if (!instrument) {
    throw new DomainHttpError(404, 'Trade instrument not found');
  }
  if (instrument.status !== 'ISSUED') {
    throw new DomainHttpError(
      409,
      `Instrument ${instrument.referenceCode} is ${instrument.status}; only ISSUED instruments can transition to ${params.terminalStatus}`,
    );
  }

  const releasedMarginAmount = instrument.marginHoldAmount ?? 0;
  if (releasedMarginAmount > 0 && instrument.marginAccountId) {
    const marginAcc = accounts.find(
      (a) => a.id === instrument.marginAccountId && a.corporateId === params.corporateId,
    );
    if (marginAcc) {
      marginAcc.holdAmount = Math.max(0, round2(marginAcc.holdAmount - releasedMarginAmount));
      marginAcc.availableBalance = round2(marginAcc.availableBalance + releasedMarginAmount);
      marginAcc.version += 1;
      marginAcc.updatedAt = new Date().toISOString();
    }
  }

  instrument.marginHoldAmount = 0;
  instrument.status = params.terminalStatus;
  instrument.updatedAt = new Date().toISOString();

  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: `TRADE_INSTRUMENT_${params.terminalStatus}`,
    resourceType: instrument.instrumentType === 'LC' ? 'TRADE_LC' : 'TRADE_BG',
    resourceId: instrument.id,
    correlationId: params.correlationId,
    summary: `Marked ${instrument.referenceCode} as ${params.terminalStatus}; released $${instrument.amountUsdEq.toLocaleString()} facility limit${
      releasedMarginAmount > 0 ? ` and ${releasedMarginAmount.toLocaleString()} cash margin hold` : ''
    }`,
  });

  return {
    instrument,
    facility: getTradeFacilitySummary(params.corporateId),
    releasedMarginAmount,
  };
}
