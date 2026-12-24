import { debitTotal,addMoney,subtractMoney } from './money.ts';
import crypto from 'node:crypto';
import {
  appendChainedAuditEvent,
  appendUnifiedOutboxEvent,
  dispatchCbaIso20022Posting,
  emitCorporateNotification,
} from './phase10-service.ts';
import {
  accounts,
  approvalDelegations,
  approvalPolicies,
  approvalRequests,
  beneficiaries,
  billPayments,
  fxConversionDeals,
  intercompanyLoans,
  ledgerEntries,
  members,
  payments,
  payrollBatches,
  pendingAdminChanges,
  sweepExecutions,
  sweepRules,
  toUsdEquivalent,
  tradeAmendments,
  tradeClaims,
  tradeInstruments,
  virtualAccounts,
} from './store.ts';
import type {
  AiRiskDossier,
  ApprovalDelegation,
  ApprovalDomain,
  ApprovalPolicy,
  ApprovalPolicySnapshot,
  ApprovalRequest,
  CorporateMember,
} from './types.ts';

export type AdminGovernanceCallback = (
  request: ApprovalRequest,
  outcome: 'APPROVED' | 'REJECTED',
  correlationId: string,
) => void;

let adminGovernanceHandler: AdminGovernanceCallback | null = null;

export function registerAdminGovernanceHandler(handler: AdminGovernanceCallback): void {
  adminGovernanceHandler = handler;
}

export class DomainHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const EPHEMERAL_APPROVAL_SECRET = crypto.randomBytes(32);

function getApprovalSigningSecret(): Buffer {
  const configured = process.env.CIB_APPROVAL_SIGNING_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return Buffer.from(configured, 'utf8');
  }
  return EPHEMERAL_APPROVAL_SECRET;
}

function canonicalizeValue(val: unknown): unknown {
  if (val === null || val === undefined || typeof val !== 'object') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(canonicalizeValue);
  }
  const obj = val as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const v = obj[key];
    if (v !== undefined) {
      sorted[key] = canonicalizeValue(v);
    }
  }
  return sorted;
}

export function computePayloadHash(payload: unknown): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(payload));
  return crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

export function extractCanonicalDomainPayload(
  domain: ApprovalDomain,
  entity: unknown,
): Record<string, unknown> | null {
  if (!entity || typeof entity !== 'object') return null;
  const e = entity as Record<string, unknown>;

  if (domain === 'PAYMENT') {
    return {
      amount: e.amount,
      beneficiaryIban: e.beneficiaryIban,
      corporateId: e.corporateId,
      currency: e.currency,
      ...(e.feeAmount ? { feeAmount: e.feeAmount } : {}),
      fromAccountId: e.fromAccountId,
      ...(e.fromVirtualAccountId ? { fromVirtualAccountId: e.fromVirtualAccountId } : {}),
      id: e.id,
      toCountry: e.toCountry,
    };
  }
  if (domain === 'BENEFICIARY') {
    return {
      bic: e.bic,
      corporateId: e.corporateId,
      country: e.country,
      currency: e.currency,
      iban: e.iban,
      id: e.id,
      name: e.name,
      shortCode: e.shortCode,
    };
  }
  if (domain === 'PAYROLL_BATCH') {
    return {
      batchReference: e.batchReference,
      corporateId: e.corporateId,
      currency: e.currency,
      employeeCount: e.employeeCount,
      fromAccountId: e.fromAccountId,
      id: e.id,
      payPeriod: e.payPeriod,
      sifChecksum: e.sifChecksum,
      totalAmount: e.totalAmount,
    };
  }
  if (domain === 'BILL_PAYMENT') {
    return {
      amount: e.amount,
      billerCode: e.billerCode,
      corporateId: e.corporateId,
      currency: e.currency,
      fromAccountId: e.fromAccountId,
      id: e.id,
      subscriberAccount: e.subscriberAccount,
    };
  }
  if (domain === 'LIQUIDITY_SWEEP') {
    const idStr = typeof e.id === 'string' ? e.id : '';
    if (idStr.startsWith('swr-')) {
      return {
        corporateId: e.corporateId,
        cutoffWindow: e.cutoffWindow ?? '17:00 GST',
        frequency: e.frequency,
        id: e.id,
        ruleType: e.ruleType,
        sourceAccountId: e.sourceAccountId,
        targetAccountId: e.targetAccountId,
        thresholdAmount: e.thresholdAmount,
      };
    }
    if (idStr.startsWith('fxd-')) {
      return {
        buyAmount: e.buyAmount,
        buyCurrency: e.buyCurrency,
        corporateId: e.corporateId,
        dealType: e.dealType,
        id: e.id,
        lockedRate: e.lockedRate,
        sellAmount: e.sellAmount,
        sellCurrency: e.sellCurrency,
        sourceAccountId: e.sourceAccountId,
        spreadBps: e.spreadBps,
        targetAccountId: e.targetAccountId,
        valueDate: e.valueDate,
      };
    }
    return {
      corporateId: e.corporateId,
      fxRateApplied: e.fxRateApplied,
      id: e.id,
      ruleId: e.ruleId ?? null,
      sourceAccountId: e.sourceAccountId,
      sourceAmount: e.sourceAmount,
      sourceCurrency: e.sourceCurrency,
      targetAccountId: e.targetAccountId,
      targetAmount: e.targetAmount,
      targetCurrency: e.targetCurrency,
    };
  }
  if (domain === 'TRADE_LC' || domain === 'TRADE_BG') {
    const idStr = typeof e.id === 'string' ? e.id : '';
    if (idStr.startsWith('trda-')) {
      return {
        corporateId: e.corporateId,
        id: e.id,
        instrumentId: e.instrumentId,
        instrumentType: e.instrumentType,
        proposedAmount: e.proposedAmount,
        proposedExpiryDate: e.proposedExpiryDate,
        proposedGoodsSummary: e.proposedGoodsSummary,
        proposedIncoterms: e.proposedIncoterms,
        reason: e.reason,
        referenceCode: e.referenceCode,
      };
    }
    if (idStr.startsWith('trdc-')) {
      return {
        claimAmount: e.claimAmount,
        claimReference: e.claimReference,
        claimantNote: e.claimantNote,
        corporateId: e.corporateId,
        currency: e.currency,
        id: e.id,
        instrumentId: e.instrumentId,
        referenceCode: e.referenceCode,
      };
    }
    return {
      advisingBank: e.advisingBank,
      amount: e.amount,
      beneficiaryName: e.beneficiaryName,
      corporateId: e.corporateId,
      currency: e.currency,
      expiryDate: e.expiryDate,
      goodsOrContractSummary: e.goodsOrContractSummary,
      id: e.id,
      incoterms: e.incoterms,
      instrumentType: e.instrumentType,
      referenceCode: e.referenceCode,
    };
  }
  if (domain === 'VAM_STRUCTURE') {
    return {
      autoReconcileTag: e.autoReconcileTag,
      businessUnit: e.businessUnit,
      corporateId: e.corporateId,
      currency: e.currency,
      id: e.id,
      masterAccountId: e.masterAccountId,
      name: e.name,
      parentVirtualId: e.parentVirtualId ?? null,
      virtualIban: e.virtualIban,
    };
  }
  if (domain === 'ADMIN_POLICY') {
    return {
      actionType: e.actionType ?? null,
      corporateId: e.corporateId,
      currency: e.currency ?? null,
      domain: e.domain,
      id: e.id,
      maxAmountUsd: e.maxAmountUsd ?? null,
      minAmountUsd: e.minAmountUsd,
      name: e.name,
      sourceAccountId: e.sourceAccountId ?? null,
    };
  }
  if (domain === 'ADMIN_GOVERNANCE') {
    return (e.payload as Record<string, unknown>) ?? e;
  }
  return e;
}

export function computeCanonicalDomainHash(domain: ApprovalDomain, entity: unknown): string {
  const projected = extractCanonicalDomainPayload(domain, entity);
  return computePayloadHash(projected ?? entity);
}

function buildSignatureCanonicalMessage(params: {
  approvalId: string;
  corporateId: string;
  domain: ApprovalDomain;
  entityId: string;
  outcome: 'APPROVED' | 'REJECTED';
  payloadHash: string;
}): string {
  return [
    params.approvalId,
    params.corporateId,
    params.domain,
    params.entityId,
    params.outcome,
    params.payloadHash,
  ].join('|');
}

export function signApprovalOutcome(params: {
  approvalId: string;
  corporateId: string;
  domain: ApprovalDomain;
  entityId: string;
  outcome: 'APPROVED' | 'REJECTED';
  payloadHash: string;
}): string {
  const message = buildSignatureCanonicalMessage(params);
  return crypto.createHmac('sha256', getApprovalSigningSecret()).update(message, 'utf8').digest('hex');
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function loadDomainEntity(corporateId: string, domain: ApprovalDomain, entityId: string): unknown {
  if (domain === 'PAYMENT') {
    return payments.find((p) => p.id === entityId && p.corporateId === corporateId) ?? null;
  }
  if (domain === 'BENEFICIARY') {
    return beneficiaries.find((b) => b.id === entityId && b.corporateId === corporateId) ?? null;
  }
  if (domain === 'PAYROLL_BATCH') {
    return payrollBatches.find((b) => b.id === entityId && b.corporateId === corporateId) ?? null;
  }
  if (domain === 'BILL_PAYMENT') {
    return billPayments.find((b) => b.id === entityId && b.corporateId === corporateId) ?? null;
  }
  if (domain === 'LIQUIDITY_SWEEP') {
    return (
      sweepExecutions.find((s) => s.id === entityId && s.corporateId === corporateId) ??
      sweepRules.find((r) => r.id === entityId && r.corporateId === corporateId) ??
      fxConversionDeals.find((d) => d.id === entityId && d.corporateId === corporateId) ??
      null
    );
  }
  if (domain === 'TRADE_LC' || domain === 'TRADE_BG') {
    return (
      tradeInstruments.find((t) => t.id === entityId && t.corporateId === corporateId) ??
      tradeAmendments.find((a) => a.id === entityId && a.corporateId === corporateId) ??
      tradeClaims.find((c) => c.id === entityId && c.corporateId === corporateId) ??
      null
    );
  }
  if (domain === 'VAM_STRUCTURE') {
    return virtualAccounts.find((v) => v.id === entityId && v.corporateId === corporateId) ?? null;
  }
  if (domain === 'ADMIN_POLICY') {
    return approvalPolicies.find((p) => p.id === entityId && p.corporateId === corporateId) ?? null;
  }
  if (domain === 'ADMIN_GOVERNANCE') {
    return pendingAdminChanges.find((p) => p.id === entityId && p.corporateId === corporateId) ?? null;
  }
  return null;
}

/**
 * REQ-P4-001: Specificity-ranked policy matching across:
 * (corporateId, domain, actionType, currency, minAmount, maxAmount, sourceAccountId)
 */
export function matchApprovalPolicy(params: {
  corporateId: string;
  domain: ApprovalDomain;
  actionType?: string | null;
  currency?: string | null;
  amountUsdEq: number;
  sourceAccountId?: string | null;
}): ApprovalPolicy {
  const candidates = approvalPolicies.filter(
    (p) =>
      p.corporateId === params.corporateId &&
      p.active &&
      (p.domain === params.domain || p.domain === 'ALL') &&
      (!p.actionType || p.actionType === params.actionType) &&
      (!p.currency || p.currency === params.currency) &&
      (!p.sourceAccountId || p.sourceAccountId === params.sourceAccountId) &&
      params.amountUsdEq >= p.minAmountUsd &&
      (p.maxAmountUsd === null || params.amountUsdEq <= p.maxAmountUsd),
  );

  candidates.sort((a, b) => {
    const score = (p: ApprovalPolicy) =>
      (p.sourceAccountId ? 1000 : 0) +
      (p.currency ? 100 : 0) +
      (p.actionType ? 10 : 0) +
      (p.domain === params.domain ? 1 : 0);
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return b.minAmountUsd - a.minAmountUsd;
  });

  if (candidates.length > 0) return candidates[0];

  return {
    id: 'pol-fallback',
    corporateId: params.corporateId,
    name: 'Default Dual Control',
    domain: 'ALL',
    actionType: null,
    currency: null,
    sourceAccountId: null,
    minAmountUsd: 0,
    maxAmountUsd: null,
    stages: [{ stageOrder: 1, stageName: 'Checker Sign-off', requiredRole: 'CHECKER', minQuorum: 1 }],
    slaMinutes: 1440,
    active: true,
  };
}

export function recordAuditEvent(params: {
  corporateId: string;
  actorId: string;
  actorName: string;
  action: string;
  resourceType: string;
  resourceId: string;
  correlationId: string;
  beforePayload?: Record<string, unknown> | null;
  afterPayload?: Record<string, unknown> | null;
  summary: string;
}): void {
  const evt = appendChainedAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actorId,
    actorName: params.actorName,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    correlationId: params.correlationId,
    beforePayload: params.beforePayload,
    afterPayload: params.afterPayload,
    summary: params.summary,
  });

  if (!params.action.startsWith('OUTBOX_')) {
    appendUnifiedOutboxEvent({
      corporateId: params.corporateId,
      aggregateType: params.resourceType,
      aggregateId: params.resourceId,
      eventType: 'DomainAuditRecorded',
      payload: {
        auditId: evt.id,
        action: params.action,
        chainIndex: evt.chainIndex,
        eventHash: evt.eventHash,
      },
      correlationId: params.correlationId,
    });
  }
}

export interface SubmitApprovalParams {
  corporateId: string;
  domain: ApprovalDomain;
  action: string;
  entityId: string;
  sourceAccountId?: string | null;
  summary: string;
  amount: number;
  currency: string;
  amountUsdEq: number;
  payloadHash: string;
  maker: CorporateMember;
  aiRiskDossier?: AiRiskDossier | null;
  slaMinutesOverride?: number;
  correlationId: string;
}

/**
 * Reusable Approval Starter entrypoint:
 * Matches active corporate approval policy, freezes immutable policySnapshot + SLA window, and records audit event.
 */
export function submitToApprovalEngine(params: SubmitApprovalParams): ApprovalRequest {
  const policy = matchApprovalPolicy({
    corporateId: params.corporateId,
    domain: params.domain,
    actionType: params.action,
    currency: params.currency,
    amountUsdEq: params.amountUsdEq,
    sourceAccountId: params.sourceAccountId ?? null,
  });

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const slaMinutes =
    typeof params.slaMinutesOverride === 'number' && params.slaMinutesOverride > 0
      ? params.slaMinutesOverride
      : policy.slaMinutes || 1440;
  const expiresAt = new Date(nowMs + slaMinutes * 60_000).toISOString();
  const frozenStages = policy.stages.map((s) => ({ ...s }));

  const policySnapshot: ApprovalPolicySnapshot = {
    policyId: policy.id,
    policyName: policy.name,
    matchedDomain: policy.domain,
    actionType: policy.actionType,
    currency: policy.currency,
    sourceAccountId: policy.sourceAccountId,
    minAmountUsd: policy.minAmountUsd,
    maxAmountUsd: policy.maxAmountUsd,
    slaMinutes,
    capturedAt: now,
    stages: frozenStages.map((s) => ({ ...s })),
  };

  const request: ApprovalRequest = {
    id: `apr-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    domain: params.domain,
    action: params.action,
    entityId: params.entityId,
    sourceAccountId: params.sourceAccountId ?? null,
    summary: params.summary,
    amount: params.amount,
    currency: params.currency,
    amountUsdEq: params.amountUsdEq,
    payloadHash: params.payloadHash,
    policyId: policy.id,
    policyName: policy.name,
    policySnapshot,
    stages: frozenStages,
    currentStageOrder: 1,
    decisions: [],
    status: 'IN_REVIEW',
    makerId: params.maker.id,
    makerName: params.maker.name,
    slaMinutes,
    expiresAt,
    decisionSignature: null,
    callbackVerified: false,
    aiRiskDossier: params.aiRiskDossier ?? null,
    createdAt: now,
    updatedAt: now,
  };

  approvalRequests.unshift(request);
  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.maker.id,
    actorName: params.maker.name,
    action: 'APPROVAL_WORKFLOW_STARTED',
    resourceType: params.domain,
    resourceId: params.entityId,
    correlationId: params.correlationId,
    afterPayload: {
      approvalId: request.id,
      amount: params.amount,
      currency: params.currency,
      policyId: policy.id,
    },
    summary: `Routed ${params.domain} (${params.entityId}) under frozen snapshot "${policy.name}" (SLA ${slaMinutes}m)`,
  });

  emitCorporateNotification({
    corporateId: params.corporateId,
    targetRole: request.stages[0]?.requiredRole ?? 'CHECKER',
    category: 'PENDING_APPROVAL',
    severity: 'INFO',
    title: `Approval Required: ${params.domain.replace(/_/g, ' ')}`,
    message: params.summary,
    resourceType: params.domain,
    resourceId: params.entityId,
    correlationId: params.correlationId,
  });

  if (params.aiRiskDossier && ['HIGH', 'CRITICAL'].includes(params.aiRiskDossier.riskLevel)) {
    emitCorporateNotification({
      corporateId: params.corporateId,
      targetRole: 'TREASURER',
      category: 'HIGH_RISK_AI',
      severity: 'CRITICAL',
      title: `High-Risk AI Alert (${params.aiRiskDossier.riskScore}/100)`,
      message: `${params.summary} — ${params.aiRiskDossier.summaryRationale}`,
      resourceType: params.domain,
      resourceId: params.entityId,
      correlationId: params.correlationId,
    });
  }

  return request;
}

function expireSingleRequest(request: ApprovalRequest, correlationId: string): void {
  if (request.status !== 'IN_REVIEW') return;
  const now = new Date().toISOString();
  request.status = 'EXPIRED';
  request.updatedAt = now;

  if (request.domain === 'PAYMENT') {
    const payment = payments.find((p) => p.id === request.entityId && p.corporateId === request.corporateId);
    if (payment && payment.status === 'PENDING_APPROVAL') {
      const totalHold = debitTotal(payment.amount,payment.feeAmount??0,payment.chargeBearer,payment.currency);
      const account = accounts.find((a) => a.id === payment.fromAccountId);
      if (account) {
        account.holdAmount = Math.max(0,subtractMoney(account.holdAmount,totalHold,account.currency));
        account.availableBalance = addMoney(account.availableBalance,totalHold,account.currency);
        account.version += 1;
        account.updatedAt = now;
      }
      if (payment.fromVirtualAccountId) {
        const vam = virtualAccounts.find((v) => v.id === payment.fromVirtualAccountId);
        if (vam) {
          vam.allocatedBalance = addMoney(vam.allocatedBalance,payment.amount,payment.currency);
          vam.version = (vam.version ?? 1) + 1;
        }
      }
      payment.status = 'REJECTED';
      payment.stateHistory = [
        ...(payment.stateHistory ?? []),
        { state: 'EXPIRED', at: now, note: 'Approval SLA exceeded; reserved funds released' },
      ];
      payment.updatedAt = now;
    }
  } else if (request.domain === 'BENEFICIARY') {
    const ben = beneficiaries.find((b) => b.id === request.entityId && b.corporateId === request.corporateId);
    if (ben && ben.status === 'PENDING_APPROVAL') {
      ben.status = 'REJECTED';
      ben.updatedAt = now;
    }
  } else if (request.domain === 'PAYROLL_BATCH') {
    const batch = payrollBatches.find((b) => b.id === request.entityId && b.corporateId === request.corporateId);
    if (batch && batch.status === 'PENDING_APPROVAL') {
      const account = accounts.find((a) => a.id === batch.fromAccountId);
      if (account) {
        account.holdAmount = Math.max(0, Math.round((account.holdAmount - batch.totalAmount) * 100) / 100);
        account.availableBalance = Math.round((account.availableBalance + batch.totalAmount) * 100) / 100;
        account.version += 1;
        account.updatedAt = now;
      }
      batch.status = 'REJECTED';
      batch.items.forEach((it) => { it.status = 'REJECTED'; });
      batch.updatedAt = now;
    }
  } else if (request.domain === 'BILL_PAYMENT') {
    const bill = billPayments.find((b) => b.id === request.entityId && b.corporateId === request.corporateId);
    if (bill && bill.status === 'PENDING_APPROVAL') {
      const account = accounts.find((a) => a.id === bill.fromAccountId);
      if (account) {
        account.holdAmount = Math.max(0, Math.round((account.holdAmount - bill.amount) * 100) / 100);
        account.availableBalance = Math.round((account.availableBalance + bill.amount) * 100) / 100;
        account.version += 1;
        account.updatedAt = now;
      }
      bill.status = 'REJECTED';
      bill.updatedAt = now;
    }
  } else if (request.domain === 'LIQUIDITY_SWEEP') {
    if (request.action === 'CREATE_SWEEP_RULE') {
      const rule = sweepRules.find((r) => r.id === request.entityId && r.corporateId === request.corporateId);
      if (rule && rule.status === 'PENDING_APPROVAL') rule.status = 'REJECTED';
    } else if (request.action === 'EXECUTE_FX_DEAL') {
      const deal = fxConversionDeals.find((d) => d.id === request.entityId && d.corporateId === request.corporateId);
      if (deal && deal.status === 'PENDING_APPROVAL') deal.status = 'REJECTED';
    } else {
      const sweep = sweepExecutions.find((s) => s.id === request.entityId && s.corporateId === request.corporateId);
      if (sweep && sweep.status === 'PENDING_APPROVAL') sweep.status = 'REJECTED';
    }
  } else if (request.domain === 'TRADE_LC' || request.domain === 'TRADE_BG') {
    if (request.action.startsWith('AMEND_')) {
      const amend = tradeAmendments.find((a) => a.id === request.entityId && a.corporateId === request.corporateId);
      if (amend && amend.status === 'PENDING_APPROVAL') {
        const inst = tradeInstruments.find((t) => t.id === amend.instrumentId);
        if (inst && amend.deltaMarginHold > 0 && inst.marginAccountId) {
          const marginAcc = accounts.find((a) => a.id === inst.marginAccountId);
          if (marginAcc) {
            marginAcc.holdAmount = Math.max(0, Math.round((marginAcc.holdAmount - amend.deltaMarginHold) * 100) / 100);
            marginAcc.availableBalance = Math.round((marginAcc.availableBalance + amend.deltaMarginHold) * 100) / 100;
            marginAcc.version += 1;
            marginAcc.updatedAt = now;
          }
        }
        amend.status = 'REJECTED';
      }
    } else if (request.action === 'SETTLE_TRADE_CLAIM') {
      const claim = tradeClaims.find((c) => c.id === request.entityId && c.corporateId === request.corporateId);
      if (claim && claim.status === 'PENDING_APPROVAL') claim.status = 'REJECTED';
    } else {
      const inst = tradeInstruments.find((t) => t.id === request.entityId && t.corporateId === request.corporateId);
      if (inst && inst.status === 'PENDING_APPROVAL') {
        if ((inst.marginHoldAmount ?? 0) > 0 && inst.marginAccountId) {
          const marginAcc = accounts.find((a) => a.id === inst.marginAccountId);
          if (marginAcc) {
            const held = inst.marginHoldAmount ?? 0;
            marginAcc.holdAmount = Math.max(0, Math.round((marginAcc.holdAmount - held) * 100) / 100);
            marginAcc.availableBalance = Math.round((marginAcc.availableBalance + held) * 100) / 100;
            marginAcc.version += 1;
            marginAcc.updatedAt = now;
          }
        }
        inst.marginHoldAmount = 0;
        inst.status = 'REJECTED';
        inst.updatedAt = now;
      }
    }
  } else if (request.domain === 'VAM_STRUCTURE') {
    const vam = virtualAccounts.find((v) => v.id === request.entityId && v.corporateId === request.corporateId);
    if (vam) {
      if (request.action === 'CLOSE_VAM' && vam.status === 'CLOSE_PENDING') {
        vam.status = 'ACTIVE';
      } else if (vam.status === 'PENDING_APPROVAL') {
        vam.status = 'CLOSED';
      }
      vam.version = (vam.version ?? 1) + 1;
    }
  } else if (request.domain === 'ADMIN_GOVERNANCE') {
    adminGovernanceHandler?.(request, 'REJECTED', correlationId);
  }

  recordAuditEvent({
    corporateId: request.corporateId,
    actorId: 'system-sla-sweeper',
    actorName: 'SLA Escalation & Expiry Sweeper',
    action: 'APPROVAL_EXPIRED',
    resourceType: request.domain,
    resourceId: request.entityId,
    correlationId,
    summary: `SLA cut-off exceeded (${request.expiresAt}); ${request.id} marked EXPIRED and holds released`,
  });
}

/**
 * REQ-P4-006: Sweeps expired IN_REVIEW approval requests past sla_expires_at.
 */
export function sweepExpiredApprovals(
  corporateId?: string,
  correlationId: string = crypto.randomUUID(),
  domain?: ApprovalDomain,
): number {
  const nowMs = Date.now();
  let expiredCount = 0;
  for (const req of approvalRequests) {
    if (corporateId && req.corporateId !== corporateId) continue;
    if (domain && req.domain !== domain) continue;
    if (req.status === 'IN_REVIEW' && new Date(req.expiresAt).getTime() <= nowMs) {
      expireSingleRequest(req, correlationId);
      expiredCount += 1;
    }
  }
  return expiredCount;
}

function isRoleEligibleForStage(
  actorRole: CorporateMember['role'],
  requiredRole: CorporateMember['role'],
  domain: ApprovalDomain,
): boolean {
  if (actorRole === requiredRole) return true;
  if (requiredRole === 'CHECKER' && actorRole === 'TREASURER') return true;
  if (
    (domain === 'ADMIN_POLICY' || domain === 'ADMIN_GOVERNANCE') &&
    (actorRole === 'CORP_ADMIN' || actorRole === 'CHECKER' || actorRole === 'TREASURER')
  ) {
    return true;
  }
  return false;
}

function findMatchingDelegation(params: {
  corporateId: string;
  actor: CorporateMember;
  requiredRole: CorporateMember['role'];
  request: ApprovalRequest;
}): { delegator: CorporateMember; delegation: ApprovalDelegation } | null {
  const nowMs = Date.now();
  for (const del of approvalDelegations) {
    if (
      del.corporateId !== params.corporateId ||
      !del.active ||
      del.delegateId !== params.actor.id ||
      new Date(del.expiresAt).getTime() <= nowMs
    ) {
      continue;
    }
    if (del.domain !== 'ALL' && del.domain !== params.request.domain) continue;
    if (params.request.amountUsdEq > del.maxAmountUsd) continue;
    const delegator = members.find(
      (m) => m.id === del.delegatorId && m.corporateId === params.corporateId && m.status === 'ACTIVE',
    );
    if (!delegator || delegator.id === params.request.makerId) continue;
    if (isRoleEligibleForStage(delegator.role, params.requiredRole, params.request.domain)) {
      return { delegator, delegation: del };
    }
  }
  return null;
}

/**
 * Central Approval Engine decision handler:
 * Enforces SLA expiry, Maker != Checker, per-stage parallel quorum, delegations,
 * idempotent replay vs 409 Conflict, and fail-closed SHA-256 + HMAC callback execution.
 */
export function processApprovalDecision(params: {
  corporateId: string;
  approvalId: string;
  actorId: string;
  action: 'APPROVE' | 'REJECT';
  comment: string;
  correlationId: string;
}): ApprovalRequest {
  const request = approvalRequests.find(
    (r) => r.id === params.approvalId && r.corporateId === params.corporateId,
  );
  if (!request) {
    throw new DomainHttpError(404, 'Approval request not found for this corporate entity');
  }

  const actor = members.find(
    (m) => m.id === params.actorId && m.corporateId === params.corporateId && m.status === 'ACTIVE',
  );
  if (!actor) {
    throw new DomainHttpError(403, 'Active corporate membership required to approve or reject');
  }

  // REQ-P4-007: Idempotent decision replay vs 409 Conflict check (before terminal state rejection)
  const priorDecisionByActor = request.decisions.find((d) => d.actorId === actor.id);
  if (priorDecisionByActor) {
    if (
      priorDecisionByActor.action === params.action &&
      (request.status !== 'IN_REVIEW' || priorDecisionByActor.stageOrder === request.currentStageOrder)
    ) {
      return request;
    }
    throw new DomainHttpError(
      409,
      'Conflict: actor has already recorded a decision on this workflow or attempted multi-stage approval.',
    );
  }

  // Enforce SLA cut-off lazily even before sweeper ticks
  if (request.status === 'IN_REVIEW' && new Date(request.expiresAt).getTime() <= Date.now()) {
    expireSingleRequest(request, params.correlationId);
    throw new DomainHttpError(
      409,
      'Approval workflow exceeded its SLA deadline and transitioned to EXPIRED.',
    );
  }

  if (request.status !== 'IN_REVIEW') {
    throw new DomainHttpError(409, `Approval request has already reached terminal state (${request.status})`);
  }

  // REQ-P4-003: Separation of duties invariant (Maker != Checker)
  if (request.makerId === actor.id) {
    throw new DomainHttpError(
      409,
      'Separation of duties violation: the maker who initiated this instruction cannot approve or reject it. Switch persona to a Checker or Treasurer.',
    );
  }

  const stagesSource = request.policySnapshot?.stages?.length ? request.policySnapshot.stages : request.stages;
  const currentStage = stagesSource.find((s) => s.stageOrder === request.currentStageOrder);
  if (!currentStage) {
    throw new DomainHttpError(409, 'Approval stage configuration is invalid');
  }

  const directRoleEligible = isRoleEligibleForStage(actor.role, currentStage.requiredRole, request.domain);
  const delegationMatch = directRoleEligible
    ? null
    : findMatchingDelegation({
        corporateId: params.corporateId,
        actor,
        requiredRole: currentStage.requiredRole,
        request,
      });

  if (!directRoleEligible && !delegationMatch) {
    throw new DomainHttpError(
      403,
      `Stage ${currentStage.stageOrder} (${currentStage.stageName}) requires role ${currentStage.requiredRole}. Active role is ${actor.role}.`,
    );
  }

  const effectiveLimit = delegationMatch
    ? Math.max(actor.approvalLimitUsd, Math.min(delegationMatch.delegation.maxAmountUsd, delegationMatch.delegator.approvalLimitUsd))
    : actor.approvalLimitUsd;

  const nextStage = stagesSource.find((s) => s.stageOrder === request.currentStageOrder + 1);
  const stageApprovalsSoFar = request.decisions.filter(
    (d) => d.stageOrder === currentStage.stageOrder && d.action === 'APPROVE',
  ).length;
  const willCompleteCurrentStage = stageApprovalsSoFar + 1 >= (currentStage.minQuorum || 1);

  // Final-stage financial limit check on APPROVE when completing the final stage
  if (params.action === 'APPROVE' && !nextStage && willCompleteCurrentStage && effectiveLimit < request.amountUsdEq) {
    throw new DomainHttpError(
      403,
      `Amount ($${request.amountUsdEq.toLocaleString()} USD eq.) exceeds ${actor.name}'s final release limit ($${effectiveLimit.toLocaleString()} USD eq.).`,
    );
  }

  const now = new Date().toISOString();
  request.decisions.push({
    stageOrder: currentStage.stageOrder,
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    delegatedFromId: delegationMatch ? delegationMatch.delegator.id : null,
    action: params.action,
    comment:
      params.comment.trim() ||
      (delegationMatch
        ? `${params.action} via delegation from ${delegationMatch.delegator.name}`
        : `${params.action} recorded via CIB Approval Engine`),
    decidedAt: now,
  });
  request.updatedAt = now;

  if (params.action === 'REJECT') {
    request.status = 'REJECTED';
    executeDomainCallback(request, actor, 'REJECTED', params.correlationId);
    return request;
  }

  if (!willCompleteCurrentStage) {
    recordAuditEvent({
      corporateId: request.corporateId,
      actorId: actor.id,
      actorName: actor.name,
      action: 'APPROVAL_QUORUM_VOTE',
      resourceType: request.domain,
      resourceId: request.entityId,
      correlationId: params.correlationId,
      summary: `Stage ${currentStage.stageOrder} quorum progress ${stageApprovalsSoFar + 1}/${currentStage.minQuorum} by ${actor.name}`,
    });
    return request;
  }

  if (nextStage) {
    request.currentStageOrder = nextStage.stageOrder;
    recordAuditEvent({
      corporateId: request.corporateId,
      actorId: actor.id,
      actorName: actor.name,
      action: 'APPROVAL_STAGE_CLEARED',
      resourceType: request.domain,
      resourceId: request.entityId,
      correlationId: params.correlationId,
      summary: `Cleared Stage ${currentStage.stageOrder} (quorum ${currentStage.minQuorum}); advancing to Stage ${nextStage.stageOrder} (${nextStage.requiredRole})`,
    });
    return request;
  }

  request.status = 'APPROVED';
  executeDomainCallback(request, actor, 'APPROVED', params.correlationId);
  return request;
}

export function verifyApprovalCallback(params: {
  corporateId: string;
  approvalId: string;
  actor: CorporateMember;
  candidatePayloadHash?: string;
  candidateSignature?: string;
  correlationId: string;
}): {
  verified: boolean;
  approvalId: string;
  expectedPayloadHash: string;
  localEntityHash: string | null;
  signatureValid: boolean;
  payloadDigestValid: boolean;
} {
  const request = approvalRequests.find(
    (r) => r.id === params.approvalId && r.corporateId === params.corporateId,
  );
  if (!request) {
    throw new DomainHttpError(404, 'Approval request not found for this corporate entity');
  }
  if (request.status !== 'APPROVED' && request.status !== 'REJECTED') {
    throw new DomainHttpError(409, 'Approval request has not finalized a signed decision yet');
  }

  const entity = loadDomainEntity(params.corporateId, request.domain, request.entityId);
  const localHash = entity ? computeCanonicalDomainHash(request.domain, entity) : null;
  const hashToCheck = params.candidatePayloadHash?.trim() || localHash || '';
  const sigToCheck = params.candidateSignature?.trim() || request.decisionSignature || '';

  const expectedSig = signApprovalOutcome({
    approvalId: request.id,
    corporateId: request.corporateId,
    domain: request.domain,
    entityId: request.entityId,
    outcome: request.status,
    payloadHash: request.payloadHash,
  });

  const payloadDigestValid = Boolean(hashToCheck && constantTimeHexEqual(hashToCheck, request.payloadHash));
  const signatureValid = Boolean(sigToCheck && constantTimeHexEqual(sigToCheck, expectedSig));

  if (!payloadDigestValid || !signatureValid) {
    request.callbackVerified = false;
    request.tamperDetected = true;
    recordAuditEvent({
      corporateId: params.corporateId,
      actorId: params.actor.id,
      actorName: params.actor.name,
      action: 'SECURITY_TAMPER_DETECTED',
      resourceType: request.domain,
      resourceId: request.entityId,
      correlationId: params.correlationId,
      summary: `Callback verification failed closed on ${request.id}: ${
        !payloadDigestValid ? 'payload SHA-256 digest mismatch' : 'HMAC signature mismatch'
      }`,
    });
    throw new DomainHttpError(
      422,
      'SECURITY_TAMPER_DETECTED: Payload SHA-256 digest or HMAC decision signature mismatch; failing closed.',
    );
  }

  request.callbackVerified = true;
  request.tamperDetected = false;
  return {
    verified: true,
    approvalId: request.id,
    expectedPayloadHash: request.payloadHash,
    localEntityHash: localHash,
    signatureValid: true,
    payloadDigestValid: true,
  };
}

function executeDomainCallback(
  request: ApprovalRequest,
  finalActor: CorporateMember,
  outcome: 'APPROVED' | 'REJECTED',
  correlationId: string,
): void {
  const now = new Date().toISOString();
  const signature = signApprovalOutcome({
    approvalId: request.id,
    corporateId: request.corporateId,
    domain: request.domain,
    entityId: request.entityId,
    outcome,
    payloadHash: request.payloadHash,
  });
  request.decisionSignature = signature;

  // Fail-closed SHA-256 digest verification on APPROVED execution (Acceptance Criterion #3)
  if (outcome === 'APPROVED') {
    const entity = loadDomainEntity(request.corporateId, request.domain, request.entityId);
    if (entity) {
      const localHash = computeCanonicalDomainHash(request.domain, entity);
      if (!constantTimeHexEqual(localHash, request.payloadHash)) {
        request.callbackVerified = false;
        request.tamperDetected = true;
        recordAuditEvent({
          corporateId: request.corporateId,
          actorId: finalActor.id,
          actorName: finalActor.name,
          action: 'SECURITY_TAMPER_DETECTED',
          resourceType: request.domain,
          resourceId: request.entityId,
          correlationId,
          summary: `Blocked execution on ${request.id}: local payload SHA-256 digest mismatch against frozen hash ${request.payloadHash.slice(0, 12)}...`,
        });
        throw new DomainHttpError(
          422,
          'SECURITY_TAMPER_DETECTED: Local entity payload hash differs from approved SHA-256 digest; execution aborted.',
        );
      }
    }
  }
  request.callbackVerified = true;
  request.tamperDetected = false;

  if (request.domain === 'PAYMENT') {
    const payment = payments.find((p) => p.id === request.entityId);
    if (payment) {
      const totalDebit =
        debitTotal(payment.amount,payment.feeAmount??0,payment.chargeBearer,payment.currency);
      const account = accounts.find((a) => a.id === payment.fromAccountId);
      if (outcome === 'APPROVED') {
        const cbaRef = `CBA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        payment.cbaDispatchRef = cbaRef;
        if (payment.deferredClearing) {
          payment.status = 'SENT_TO_CBA';
          payment.stateHistory = [
            ...(payment.stateHistory ?? []),
            { state: 'APPROVED', at: now, note: `Approved by ${finalActor.name}` },
            { state: 'SENT_TO_CBA', at: now, note: `Dispatched to clearing rail (${cbaRef})` },
          ];
        } else {
          if (account) {
            account.holdAmount = Math.max(0,subtractMoney(account.holdAmount,totalDebit,account.currency));
            account.ledgerBalance = subtractMoney(account.ledgerBalance,totalDebit,account.currency);
            account.version += 1;
            account.updatedAt = now;
            ledgerEntries.unshift({
              id: `led-${crypto.randomUUID().slice(0, 8)}`,
              corporateId: payment.corporateId,
              accountId: account.id,
              virtualAccountId: payment.fromVirtualAccountId ?? null,
              entryGroupId: `grp-${crypto.randomUUID().slice(0, 8)}`,
              direction: 'DEBIT',
              amount: totalDebit,
              currency: payment.currency,
              balanceAfter: account.ledgerBalance,
              reference: payment.id.toUpperCase(),
              description: `${payment.type} settled to ${payment.beneficiaryName}${
                payment.fromVirtualAccountId ? ' (via Virtual IBAN)' : ''
              }${payment.feeAmount ? ` (incl. ${payment.feeAmount} ${payment.currency} ${payment.chargeBearer ?? 'OUR'} fee)` : ''}`,
              createdAt: now,
            });
          }
          payment.status = 'SETTLED';
          payment.stateHistory = [
            ...(payment.stateHistory ?? []),
            { state: 'APPROVED', at: now, note: `Approved by ${finalActor.name}` },
            { state: 'SENT_TO_CBA', at: now, note: `Dispatched to clearing rail (${cbaRef})` },
            { state: 'SETTLED', at: now, note: `Settled cleanly (${cbaRef})` },
          ];
        }
        dispatchCbaIso20022Posting({
          corporateId: payment.corporateId,
          payment,
          reconciliationStatus: payment.deferredClearing ? 'PENDING' : 'MATCHED',
          correlationId,
        });
      } else {
        if (account) {
          account.holdAmount = Math.max(0,subtractMoney(account.holdAmount,totalDebit,account.currency));
          account.availableBalance = addMoney(account.availableBalance,totalDebit,account.currency);
          account.version += 1;
          account.updatedAt = now;
        }
        if (payment.fromVirtualAccountId) {
          const vam = virtualAccounts.find((v) => v.id === payment.fromVirtualAccountId);
          if (vam) {
            vam.allocatedBalance = addMoney(vam.allocatedBalance,payment.amount,payment.currency);
            vam.version = (vam.version ?? 1) + 1;
          }
        }
        payment.status = 'REJECTED';
        payment.stateHistory = [
          ...(payment.stateHistory ?? []),
          { state: 'REJECTED', at: now, note: `Rejected by ${finalActor.name}; reserved funds released` },
        ];
      }
      payment.checkerId = finalActor.id;
      payment.checkerName = finalActor.name;
      payment.updatedAt = now;
    }
  } else if (request.domain === 'BENEFICIARY') {
    const ben = beneficiaries.find((b) => b.id === request.entityId && b.corporateId === request.corporateId);
    if (ben) {
      if (outcome === 'APPROVED') {
        ben.status = request.action === 'SUSPEND_BENEFICIARY' ? 'SUSPENDED' : 'ACTIVE';
      } else if (ben.status === 'PENDING_APPROVAL') {
        ben.status = 'REJECTED';
      }
      ben.updatedAt = now;
    }
  } else if (request.domain === 'PAYROLL_BATCH') {
    const batch = payrollBatches.find((b) => b.id === request.entityId && b.corporateId === request.corporateId);
    if (batch) {
      const account = accounts.find((a) => a.id === batch.fromAccountId);
      if (outcome === 'APPROVED') {
        if (account) {
          account.holdAmount = Math.max(0, Math.round((account.holdAmount - batch.totalAmount) * 100) / 100);
          account.ledgerBalance = Math.round((account.ledgerBalance - batch.totalAmount) * 100) / 100;
          account.version += 1;
          account.updatedAt = now;
          ledgerEntries.unshift({
            id: `led-${crypto.randomUUID().slice(0, 8)}`,
            corporateId: batch.corporateId,
            accountId: account.id,
            virtualAccountId: null,
            entryGroupId: `grp-${crypto.randomUUID().slice(0, 8)}`,
            direction: 'DEBIT',
            amount: batch.totalAmount,
            currency: batch.currency,
            balanceAfter: account.ledgerBalance,
            reference: batch.batchReference,
            description: `WPS Payroll ${batch.batchReference} settled (${batch.employeeCount} employees)`,
            createdAt: now,
          });
        }
        batch.status = 'SETTLED';
        batch.items.forEach((it) => { it.status = 'SETTLED'; });
      } else {
        if (account) {
          account.holdAmount = Math.max(0, Math.round((account.holdAmount - batch.totalAmount) * 100) / 100);
          account.availableBalance = Math.round((account.availableBalance + batch.totalAmount) * 100) / 100;
          account.version += 1;
          account.updatedAt = now;
        }
        batch.status = 'REJECTED';
        batch.items.forEach((it) => { it.status = 'REJECTED'; });
      }
      batch.updatedAt = now;
    }
  } else if (request.domain === 'BILL_PAYMENT') {
    const bill = billPayments.find((b) => b.id === request.entityId && b.corporateId === request.corporateId);
    if (bill) {
      const account = accounts.find((a) => a.id === bill.fromAccountId);
      if (outcome === 'APPROVED') {
        if (account) {
          account.holdAmount = Math.max(0, Math.round((account.holdAmount - bill.amount) * 100) / 100);
          account.ledgerBalance = Math.round((account.ledgerBalance - bill.amount) * 100) / 100;
          account.version += 1;
          account.updatedAt = now;
          ledgerEntries.unshift({
            id: `led-${crypto.randomUUID().slice(0, 8)}`,
            corporateId: bill.corporateId,
            accountId: account.id,
            virtualAccountId: null,
            entryGroupId: `grp-${crypto.randomUUID().slice(0, 8)}`,
            direction: 'DEBIT',
            amount: bill.amount,
            currency: bill.currency,
            balanceAfter: account.ledgerBalance,
            reference: `${bill.billerCode}-${bill.subscriberAccount}`,
            description: `SADAD / Regional Bill settled (${bill.billerName})`,
            createdAt: now,
          });
        }
        bill.status = 'SETTLED';
      } else {
        if (account) {
          account.holdAmount = Math.max(0, Math.round((account.holdAmount - bill.amount) * 100) / 100);
          account.availableBalance = Math.round((account.availableBalance + bill.amount) * 100) / 100;
          account.version += 1;
          account.updatedAt = now;
        }
        bill.status = 'REJECTED';
      }
      bill.updatedAt = now;
    }
  } else if (request.domain === 'LIQUIDITY_SWEEP') {
    if (request.action === 'CREATE_SWEEP_RULE') {
      const rule = sweepRules.find((r) => r.id === request.entityId && r.corporateId === request.corporateId);
      if (rule) {
        rule.status = outcome === 'APPROVED' ? 'ACTIVE' : 'REJECTED';
      }
    } else if (request.action === 'EXECUTE_FX_DEAL') {
      const deal = fxConversionDeals.find((d) => d.id === request.entityId && d.corporateId === request.corporateId);
      if (deal) {
        if (outcome === 'APPROVED') {
          const src = accounts.find((a) => a.id === deal.sourceAccountId);
          const dst = accounts.find((a) => a.id === deal.targetAccountId);
          if (src && dst && src.availableBalance >= deal.sellAmount) {
            const groupId = `grp-${crypto.randomUUID().slice(0, 8)}`;
            src.availableBalance = Math.round((src.availableBalance - deal.sellAmount) * 100) / 100;
            src.ledgerBalance = Math.round((src.ledgerBalance - deal.sellAmount) * 100) / 100;
            src.version += 1;
            src.updatedAt = now;
            dst.availableBalance = Math.round((dst.availableBalance + deal.buyAmount) * 100) / 100;
            dst.ledgerBalance = Math.round((dst.ledgerBalance + deal.buyAmount) * 100) / 100;
            dst.version += 1;
            dst.updatedAt = now;
            ledgerEntries.unshift(
              {
                id: `led-${crypto.randomUUID().slice(0, 8)}`,
                corporateId: deal.corporateId,
                accountId: src.id,
                virtualAccountId: null,
                entryGroupId: groupId,
                direction: 'DEBIT',
                amount: deal.sellAmount,
                currency: deal.sellCurrency,
                balanceAfter: src.ledgerBalance,
                reference: deal.id.toUpperCase(),
                description: `FX ${deal.dealType} sell ${deal.sellCurrency} → ${deal.buyCurrency} @ ${deal.lockedRate} (${deal.spreadBps} bps)`,
                createdAt: now,
              },
              {
                id: `led-${crypto.randomUUID().slice(0, 8)}`,
                corporateId: deal.corporateId,
                accountId: dst.id,
                virtualAccountId: null,
                entryGroupId: groupId,
                direction: 'CREDIT',
                amount: deal.buyAmount,
                currency: deal.buyCurrency,
                balanceAfter: dst.ledgerBalance,
                reference: deal.id.toUpperCase(),
                description: `FX ${deal.dealType} buy ${deal.buyCurrency} (Val ${deal.valueDate}) @ ${deal.lockedRate}`,
                createdAt: now,
              },
            );
            deal.status = 'EXECUTED';
          } else {
            deal.status = 'REJECTED';
          }
        } else {
          deal.status = 'REJECTED';
        }
      }
    } else {
      const sweep = sweepExecutions.find((s) => s.id === request.entityId);
      if (sweep) {
        if (outcome === 'APPROVED') {
          const src = accounts.find((a) => a.id === sweep.sourceAccountId);
          const dst = accounts.find((a) => a.id === sweep.targetAccountId);
          if (src && dst && src.availableBalance >= sweep.sourceAmount) {
            const groupId = `grp-${crypto.randomUUID().slice(0, 8)}`;
            src.availableBalance = Math.round((src.availableBalance - sweep.sourceAmount) * 100) / 100;
            src.ledgerBalance = Math.round((src.ledgerBalance - sweep.sourceAmount) * 100) / 100;
            src.version += 1;
            src.updatedAt = now;
            dst.availableBalance = Math.round((dst.availableBalance + sweep.targetAmount) * 100) / 100;
            dst.ledgerBalance = Math.round((dst.ledgerBalance + sweep.targetAmount) * 100) / 100;
            dst.version += 1;
            dst.updatedAt = now;
            ledgerEntries.unshift(
              {
                id: `led-${crypto.randomUUID().slice(0, 8)}`,
                corporateId: sweep.corporateId,
                accountId: src.id,
                virtualAccountId: null,
                entryGroupId: groupId,
                direction: 'DEBIT',
                amount: sweep.sourceAmount,
                currency: sweep.sourceCurrency,
                balanceAfter: src.ledgerBalance,
                reference: sweep.id.toUpperCase(),
                description: `Liquidity sweep out to ${dst.name}`,
                createdAt: now,
              },
              {
                id: `led-${crypto.randomUUID().slice(0, 8)}`,
                corporateId: sweep.corporateId,
                accountId: dst.id,
                virtualAccountId: null,
                entryGroupId: groupId,
                direction: 'CREDIT',
                amount: sweep.targetAmount,
                currency: sweep.targetCurrency,
                balanceAfter: dst.ledgerBalance,
                reference: sweep.id.toUpperCase(),
                description: `Liquidity sweep in from ${src.name} @ ${sweep.fxRateApplied}${sweep.fxSpreadBps ? ` (${sweep.fxSpreadBps} bps)` : ''}`,
                createdAt: now,
              },
            );
            sweep.status = 'EXECUTED';
            if (sweep.ruleId) {
              const linkedRule = sweepRules.find((r) => r.id === sweep.ruleId);
              if (linkedRule) linkedRule.lastExecutedAt = now;
            }
            if (sweep.intercompanyTracked || src.country !== dst.country) {
              intercompanyLoans.unshift({
                id: `icl-${crypto.randomUUID().slice(0, 8)}`,
                corporateId: sweep.corporateId,
                sweepExecutionId: sweep.id,
                lenderAccountId: src.id,
                lenderAccountName: src.name,
                borrowerAccountId: dst.id,
                borrowerAccountName: dst.name,
                principalAmount: sweep.sourceAmount,
                currency: sweep.sourceCurrency,
                interestRateBps: 425,
                status: 'OPEN',
                createdAt: now,
              });
            }
          } else {
            sweep.status = 'REJECTED';
          }
        } else {
          sweep.status = 'REJECTED';
        }
      }
    }
  } else if (request.domain === 'TRADE_LC' || request.domain === 'TRADE_BG') {
    if (request.action.startsWith('AMEND_')) {
      const amend = tradeAmendments.find((a) => a.id === request.entityId && a.corporateId === request.corporateId);
      if (amend) {
        const inst = tradeInstruments.find((t) => t.id === amend.instrumentId && t.corporateId === request.corporateId);
        if (outcome === 'APPROVED' && inst) {
          inst.amount = amend.proposedAmount;
          inst.amountUsdEq = toUsdEquivalent(amend.proposedAmount, inst.currency);
          inst.expiryDate = amend.proposedExpiryDate;
          inst.incoterms = amend.proposedIncoterms;
          inst.goodsOrContractSummary = amend.proposedGoodsSummary;
          inst.marginHoldAmount = Math.round(((inst.marginHoldAmount ?? 0) + amend.deltaMarginHold) * 100) / 100;
          inst.updatedAt = now;
          amend.status = 'APPLIED';
        } else {
          if (inst && amend.deltaMarginHold > 0 && inst.marginAccountId) {
            const marginAcc = accounts.find((a) => a.id === inst.marginAccountId);
            if (marginAcc) {
              marginAcc.holdAmount = Math.max(0, Math.round((marginAcc.holdAmount - amend.deltaMarginHold) * 100) / 100);
              marginAcc.availableBalance = Math.round((marginAcc.availableBalance + amend.deltaMarginHold) * 100) / 100;
              marginAcc.version += 1;
              marginAcc.updatedAt = now;
            }
          }
          amend.status = 'REJECTED';
        }
      }
    } else if (request.action === 'SETTLE_TRADE_CLAIM') {
      const claim = tradeClaims.find((c) => c.id === request.entityId && c.corporateId === request.corporateId);
      if (claim) {
        if (outcome === 'APPROVED') {
          const inst = tradeInstruments.find((t) => t.id === claim.instrumentId && t.corporateId === request.corporateId);
          const settleAcc = inst?.marginAccountId
            ? accounts.find((a) => a.id === inst.marginAccountId)
            : accounts.find((a) => a.corporateId === claim.corporateId && a.currency === claim.currency);
          if (settleAcc) {
            const held = inst?.marginAccountId === settleAcc.id ? inst.marginHoldAmount ?? 0 : 0;
            const consumeHeld = Math.min(held, claim.claimAmount);
            const extraDebit = Math.max(0, Math.round((claim.claimAmount - consumeHeld) * 100) / 100);
            if (settleAcc.availableBalance >= extraDebit) {
              settleAcc.holdAmount = Math.max(0, Math.round((settleAcc.holdAmount - consumeHeld) * 100) / 100);
              settleAcc.availableBalance = Math.round((settleAcc.availableBalance - extraDebit) * 100) / 100;
              settleAcc.ledgerBalance = Math.round((settleAcc.ledgerBalance - claim.claimAmount) * 100) / 100;
              settleAcc.version += 1;
              settleAcc.updatedAt = now;
              if (inst && consumeHeld > 0) {
                inst.marginHoldAmount = Math.max(0, Math.round((held - consumeHeld) * 100) / 100);
              }
              ledgerEntries.unshift({
                id: `led-${crypto.randomUUID().slice(0, 8)}`,
                corporateId: claim.corporateId,
                accountId: settleAcc.id,
                virtualAccountId: null,
                entryGroupId: `grp-${crypto.randomUUID().slice(0, 8)}`,
                direction: 'DEBIT',
                amount: claim.claimAmount,
                currency: claim.currency,
                balanceAfter: settleAcc.ledgerBalance,
                reference: claim.claimReference,
                description: `Trade claim settled under ${claim.referenceCode}: ${claim.claimantNote}`,
                createdAt: now,
              });
              claim.status = 'SETTLED';
            } else {
              claim.status = 'REJECTED';
            }
          } else {
            claim.status = 'SETTLED';
          }
        } else {
          claim.status = 'REJECTED';
        }
      }
    } else {
      const instrument = tradeInstruments.find((t) => t.id === request.entityId);
      if (instrument) {
        if (outcome === 'APPROVED') {
          instrument.status = 'ISSUED';
        } else {
          if ((instrument.marginHoldAmount ?? 0) > 0 && instrument.marginAccountId) {
            const marginAcc = accounts.find((a) => a.id === instrument.marginAccountId);
            if (marginAcc) {
              const held = instrument.marginHoldAmount ?? 0;
              marginAcc.holdAmount = Math.max(0, Math.round((marginAcc.holdAmount - held) * 100) / 100);
              marginAcc.availableBalance = Math.round((marginAcc.availableBalance + held) * 100) / 100;
              marginAcc.version += 1;
              marginAcc.updatedAt = now;
            }
          }
          instrument.marginHoldAmount = 0;
          instrument.status = 'REJECTED';
        }
        instrument.updatedAt = now;
      }
    }
  } else if (request.domain === 'VAM_STRUCTURE') {
    const vam = virtualAccounts.find((v) => v.id === request.entityId);
    if (vam) {
      if (request.action === 'CLOSE_VAM') {
        if (outcome === 'APPROVED') {
          vam.status = 'CLOSED';
          vam.allocatedBalance = 0;
        } else {
          vam.status = 'ACTIVE';
        }
      } else {
        vam.status = outcome === 'APPROVED' ? 'ACTIVE' : 'CLOSED';
      }
      vam.version = (vam.version ?? 1) + 1;
    }
  } else if (request.domain === 'ADMIN_POLICY') {
    const policy = approvalPolicies.find((p) => p.id === request.entityId);
    if (policy) {
      policy.active = outcome === 'APPROVED';
    }
  } else if (request.domain === 'ADMIN_GOVERNANCE') {
    adminGovernanceHandler?.(request, outcome, correlationId);
  }

  recordAuditEvent({
    corporateId: request.corporateId,
    actorId: finalActor.id,
    actorName: finalActor.name,
    action: outcome === 'APPROVED' ? 'APPROVAL_EXECUTED' : 'APPROVAL_REJECTED',
    resourceType: request.domain,
    resourceId: request.entityId,
    correlationId,
    afterPayload: {
      approvalId: request.id,
      outcome,
      callbackVerified: request.callbackVerified,
    },
    summary: `${outcome} (sig ${signature.slice(0, 10)}…): ${request.summary}`,
  });

  emitCorporateNotification({
    corporateId: request.corporateId,
    targetRole: 'MAKER',
    category: 'SETTLEMENT',
    severity: outcome === 'APPROVED' ? 'INFO' : 'WARNING',
    title: `${request.domain.replace(/_/g, ' ')} ${outcome === 'APPROVED' ? 'Executed' : 'Rejected'}`,
    message: `${request.summary} (${outcome.toLowerCase()} by ${finalActor.name})`,
    resourceType: request.domain,
    resourceId: request.entityId,
    correlationId,
  });
}

export function createApprovalDelegation(params: {
  corporateId: string;
  delegator: CorporateMember;
  delegateId: string;
  domain: ApprovalDomain | 'ALL';
  maxAmountUsd: number;
  durationHours: number;
  correlationId: string;
}): ApprovalDelegation {
  if (!['CHECKER', 'TREASURER', 'CORP_ADMIN'].includes(params.delegator.role)) {
    throw new DomainHttpError(
      403,
      'Only Checker, Treasurer, or Corporate Admin roles can delegate approval authority',
    );
  }
  const delegate = members.find(
    (m) => m.id === params.delegateId && m.corporateId === params.corporateId && m.status === 'ACTIVE',
  );
  if (!delegate) {
    throw new DomainHttpError(404, 'Target delegate member not found or inactive in this corporate');
  }
  if (delegate.id === params.delegator.id) {
    throw new DomainHttpError(409, 'Cannot delegate approval authority to yourself');
  }

  const maxAmountUsd = Math.round((Number(params.maxAmountUsd) || 0) * 100) / 100;
  const durationHours = Math.min(720, Math.max(1, Math.round(Number(params.durationHours) || 24)));
  if (!Number.isFinite(maxAmountUsd) || maxAmountUsd <= 0) {
    throw new DomainHttpError(400, 'Delegation ceiling must be greater than 0 USD');
  }
  const cappedAmount =
    params.delegator.approvalLimitUsd > 0
      ? Math.min(maxAmountUsd, params.delegator.approvalLimitUsd)
      : maxAmountUsd;

  const nowMs = Date.now();
  const delegation: ApprovalDelegation = {
    id: `del-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    delegatorId: params.delegator.id,
    delegatorName: params.delegator.name,
    delegateId: delegate.id,
    delegateName: delegate.name,
    domain: params.domain,
    maxAmountUsd: cappedAmount,
    expiresAt: new Date(nowMs + durationHours * 3_600_000).toISOString(),
    active: true,
    createdAt: new Date(nowMs).toISOString(),
  };

  approvalDelegations.unshift(delegation);
  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.delegator.id,
    actorName: params.delegator.name,
    action: 'APPROVAL_DELEGATION_CREATED',
    resourceType: 'APPROVAL_DELEGATION',
    resourceId: delegation.id,
    correlationId: params.correlationId,
    summary: `Delegated ${params.domain} authority up to $${cappedAmount.toLocaleString()} USD to ${delegate.name} for ${durationHours}h`,
  });

  return delegation;
}

export function revokeApprovalDelegation(params: {
  corporateId: string;
  delegationId: string;
  actor: CorporateMember;
  correlationId: string;
}): ApprovalDelegation {
  const delegation = approvalDelegations.find(
    (d) => d.id === params.delegationId && d.corporateId === params.corporateId,
  );
  if (!delegation) {
    throw new DomainHttpError(404, 'Approval delegation not found');
  }
  if (
    delegation.delegatorId !== params.actor.id &&
    !['CORP_ADMIN', 'TREASURER'].includes(params.actor.role)
  ) {
    throw new DomainHttpError(403, 'Only the delegator, Treasurer, or Admin can revoke a delegation');
  }
  delegation.active = false;
  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'APPROVAL_DELEGATION_REVOKED',
    resourceType: 'APPROVAL_DELEGATION',
    resourceId: delegation.id,
    correlationId: params.correlationId,
    summary: `Revoked approval delegation ${delegation.id} for ${delegation.delegateName}`,
  });
  return delegation;
}

export function getApprovalEngineOverview(corporateId: string) {
  return {
    requests: approvalRequests.filter((r) => r.corporateId === corporateId),
    policies: approvalPolicies.filter((p) => p.corporateId === corporateId),
    delegations: approvalDelegations.filter((d) => d.corporateId === corporateId),
  };
}
