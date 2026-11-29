import crypto from 'node:crypto';
import {
  accounts,
  approvalPolicies,
  approvalRequests,
  auditEvents,
  ledgerEntries,
  members,
  payments,
  sweepExecutions,
  tradeInstruments,
  virtualAccounts,
} from './store.ts';
import type {
  AiRiskDossier,
  ApprovalDomain,
  ApprovalPolicy,
  ApprovalRequest,
  CorporateMember,
} from './types.ts';

export class DomainHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function computePayloadHash(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function matchApprovalPolicy(
  corporateId: string,
  domain: ApprovalDomain,
  amountUsdEq: number,
): ApprovalPolicy {
  const candidates = approvalPolicies.filter(
    (p) =>
      p.corporateId === corporateId &&
      p.active &&
      (p.domain === domain || p.domain === 'ALL') &&
      amountUsdEq >= p.minAmountUsd &&
      (p.maxAmountUsd === null || amountUsdEq <= p.maxAmountUsd),
  );

  // Prefer domain-specific rule over ALL, then highest minAmountUsd
  candidates.sort((a, b) => {
    const domainScoreA = a.domain === domain ? 1 : 0;
    const domainScoreB = b.domain === domain ? 1 : 0;
    if (domainScoreA !== domainScoreB) return domainScoreB - domainScoreA;
    return b.minAmountUsd - a.minAmountUsd;
  });

  if (candidates.length > 0) return candidates[0];

  return {
    id: 'pol-fallback',
    corporateId,
    name: 'Default Dual Control',
    domain: 'ALL',
    minAmountUsd: 0,
    maxAmountUsd: null,
    stages: [{ stageOrder: 1, stageName: 'Checker Sign-off', requiredRole: 'CHECKER', minQuorum: 1 }],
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
  summary: string;
}): void {
  auditEvents.unshift({
    id: `aud-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    actorId: params.actorId,
    actorName: params.actorName,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    correlationId: params.correlationId,
    summary: params.summary,
    createdAt: new Date().toISOString(),
  });
}

export interface SubmitApprovalParams {
  corporateId: string;
  domain: ApprovalDomain;
  action: string;
  entityId: string;
  summary: string;
  amount: number;
  currency: string;
  amountUsdEq: number;
  payloadHash: string;
  maker: CorporateMember;
  aiRiskDossier?: AiRiskDossier | null;
  correlationId: string;
}

/**
 * Reusable Approval Starter entrypoint:
 * Matches active corporate approval policy, freezes stage matrix, and records audit event.
 */
export function submitToApprovalEngine(params: SubmitApprovalParams): ApprovalRequest {
  const policy = matchApprovalPolicy(params.corporateId, params.domain, params.amountUsdEq);
  const now = new Date().toISOString();
  const request: ApprovalRequest = {
    id: `apr-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    domain: params.domain,
    action: params.action,
    entityId: params.entityId,
    summary: params.summary,
    amount: params.amount,
    currency: params.currency,
    amountUsdEq: params.amountUsdEq,
    payloadHash: params.payloadHash,
    policyId: policy.id,
    policyName: policy.name,
    stages: policy.stages.map((s) => ({ ...s })),
    currentStageOrder: 1,
    decisions: [],
    status: 'IN_REVIEW',
    makerId: params.maker.id,
    makerName: params.maker.name,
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
    summary: `Routed ${params.domain} (${params.entityId}) under policy "${policy.name}"`,
  });

  return request;
}

/**
 * Central Approval Engine decision handler:
 * Enforces separation of duties, role stage authority, approval limits, and triggers domain callback.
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

  // Idempotent decision replay check
  if (request.status !== 'IN_REVIEW') {
    const alreadySame = request.decisions.some(
      (d) => d.actorId === actor.id && d.action === params.action,
    );
    if (alreadySame) {
      return request;
    }
    throw new DomainHttpError(409, 'Approval request has already reached a final decision');
  }

  // Separation of duties invariant (Maker != Checker)
  if (request.makerId === actor.id) {
    throw new DomainHttpError(
      409,
      'Separation of duties violation: the maker who initiated this instruction cannot approve or reject it. Switch persona to a Checker or Treasurer.',
    );
  }

  const currentStage = request.stages.find((s) => s.stageOrder === request.currentStageOrder);
  if (!currentStage) {
    throw new DomainHttpError(409, 'Approval stage configuration is invalid');
  }

  // Prevent same actor from approving two stages on the same instruction
  if (
    params.action === 'APPROVE' &&
    request.decisions.some((d) => d.actorId === actor.id && d.action === 'APPROVE')
  ) {
    throw new DomainHttpError(
      409,
      'Dual-stage safeguard: the same approver cannot sign off multiple sequential stages. Switch persona for the next stage.',
    );
  }

  // Role eligibility check (TREASURER can act as CHECKER or TREASURER; CORP_ADMIN can approve ADMIN_POLICY)
  const roleAllowed =
    actor.role === currentStage.requiredRole ||
    (currentStage.requiredRole === 'CHECKER' && actor.role === 'TREASURER') ||
    (request.domain === 'ADMIN_POLICY' && actor.role === 'CORP_ADMIN');

  if (!roleAllowed) {
    throw new DomainHttpError(
      403,
      `Stage ${currentStage.stageOrder} (${currentStage.stageName}) requires role ${currentStage.requiredRole}. Active role is ${actor.role}.`,
    );
  }

  const nextStage = request.stages.find((s) => s.stageOrder === request.currentStageOrder + 1);

  // Final-stage financial limit check on APPROVE (intermediate stages verify & escalate to next tier)
  if (params.action === 'APPROVE' && !nextStage && actor.approvalLimitUsd < request.amountUsdEq) {
    throw new DomainHttpError(
      403,
      `Amount ($${request.amountUsdEq.toLocaleString()} USD eq.) exceeds ${actor.name}'s final release limit ($${actor.approvalLimitUsd.toLocaleString()} USD eq.).`,
    );
  }

  const now = new Date().toISOString();
  request.decisions.push({
    stageOrder: currentStage.stageOrder,
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: params.action,
    comment: params.comment.trim() || `${params.action} recorded via CIB Approval Engine`,
    decidedAt: now,
  });
  request.updatedAt = now;

  if (params.action === 'REJECT') {
    request.status = 'REJECTED';
    executeDomainCallback(request, actor, 'REJECTED', params.correlationId);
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
      summary: `Cleared Stage ${currentStage.stageOrder}; advancing to Stage ${nextStage.stageOrder} (${nextStage.requiredRole})`,
    });
    return request;
  }

  request.status = 'APPROVED';
  executeDomainCallback(request, actor, 'APPROVED', params.correlationId);
  return request;
}

function executeDomainCallback(
  request: ApprovalRequest,
  finalActor: CorporateMember,
  outcome: 'APPROVED' | 'REJECTED',
  correlationId: string,
): void {
  const now = new Date().toISOString();

  if (request.domain === 'PAYMENT') {
    const payment = payments.find((p) => p.id === request.entityId);
    if (payment) {
      const account = accounts.find((a) => a.id === payment.fromAccountId);
      if (outcome === 'APPROVED') {
        if (account) {
          account.holdAmount = Math.max(0, Math.round((account.holdAmount - payment.amount) * 100) / 100);
          account.ledgerBalance = Math.round((account.ledgerBalance - payment.amount) * 100) / 100;
          account.updatedAt = now;
          ledgerEntries.unshift({
            id: `led-${crypto.randomUUID().slice(0, 8)}`,
            corporateId: payment.corporateId,
            accountId: account.id,
            virtualAccountId: null,
            direction: 'DEBIT',
            amount: payment.amount,
            currency: payment.currency,
            reference: payment.id.toUpperCase(),
            description: `${payment.type} settled to ${payment.beneficiaryName}`,
            createdAt: now,
          });
        }
        payment.status = 'SETTLED';
      } else {
        if (account) {
          account.holdAmount = Math.max(0, Math.round((account.holdAmount - payment.amount) * 100) / 100);
          account.availableBalance = Math.round((account.availableBalance + payment.amount) * 100) / 100;
          account.updatedAt = now;
        }
        payment.status = 'REJECTED';
      }
      payment.checkerId = finalActor.id;
      payment.checkerName = finalActor.name;
      payment.updatedAt = now;
    }
  } else if (request.domain === 'LIQUIDITY_SWEEP') {
    const sweep = sweepExecutions.find((s) => s.id === request.entityId);
    if (sweep) {
      if (outcome === 'APPROVED') {
        const src = accounts.find((a) => a.id === sweep.sourceAccountId);
        const dst = accounts.find((a) => a.id === sweep.targetAccountId);
        if (src && dst && src.availableBalance >= sweep.sourceAmount) {
          src.availableBalance = Math.round((src.availableBalance - sweep.sourceAmount) * 100) / 100;
          src.ledgerBalance = Math.round((src.ledgerBalance - sweep.sourceAmount) * 100) / 100;
          src.updatedAt = now;
          dst.availableBalance = Math.round((dst.availableBalance + sweep.targetAmount) * 100) / 100;
          dst.ledgerBalance = Math.round((dst.ledgerBalance + sweep.targetAmount) * 100) / 100;
          dst.updatedAt = now;
          ledgerEntries.unshift(
            {
              id: `led-${crypto.randomUUID().slice(0, 8)}`,
              corporateId: sweep.corporateId,
              accountId: src.id,
              virtualAccountId: null,
              direction: 'DEBIT',
              amount: sweep.sourceAmount,
              currency: sweep.sourceCurrency,
              reference: sweep.id.toUpperCase(),
              description: `Liquidity sweep out to ${dst.name}`,
              createdAt: now,
            },
            {
              id: `led-${crypto.randomUUID().slice(0, 8)}`,
              corporateId: sweep.corporateId,
              accountId: dst.id,
              virtualAccountId: null,
              direction: 'CREDIT',
              amount: sweep.targetAmount,
              currency: sweep.targetCurrency,
              reference: sweep.id.toUpperCase(),
              description: `Liquidity sweep in from ${src.name} @ ${sweep.fxRateApplied}`,
              createdAt: now,
            },
          );
          sweep.status = 'EXECUTED';
        } else {
          sweep.status = 'REJECTED';
        }
      } else {
        sweep.status = 'REJECTED';
      }
    }
  } else if (request.domain === 'TRADE_LC' || request.domain === 'TRADE_BG') {
    const instrument = tradeInstruments.find((t) => t.id === request.entityId);
    if (instrument) {
      instrument.status = outcome === 'APPROVED' ? 'ISSUED' : 'REJECTED';
    }
  } else if (request.domain === 'VAM_STRUCTURE') {
    const vam = virtualAccounts.find((v) => v.id === request.entityId);
    if (vam) {
      vam.status = outcome === 'APPROVED' ? 'ACTIVE' : 'CLOSED';
    }
  } else if (request.domain === 'ADMIN_POLICY') {
    const policy = approvalPolicies.find((p) => p.id === request.entityId);
    if (policy) {
      policy.active = outcome === 'APPROVED';
    }
  }

  recordAuditEvent({
    corporateId: request.corporateId,
    actorId: finalActor.id,
    actorName: finalActor.name,
    action: outcome === 'APPROVED' ? 'APPROVAL_EXECUTED' : 'APPROVAL_REJECTED',
    resourceType: request.domain,
    resourceId: request.entityId,
    correlationId,
    summary: `${outcome}: ${request.summary}`,
  });
}
