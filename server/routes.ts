import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  parsePaymentInstruction,
  predictLiquidityAndSweeps,
  runTreasuryCopilot,
  screenPaymentRisk,
  screenTradeDiscrepancy,
} from './ai-service.ts';
import {
  computePayloadHash,
  DomainHttpError,
  processApprovalDecision,
  recordAuditEvent,
  submitToApprovalEngine,
} from './approval-engine.ts';
import {
  accounts,
  approvalPolicies,
  approvalRequests,
  auditEvents,
  convertCurrency,
  corporates,
  FX_RATES,
  idempotencyPayments,
  ledgerEntries,
  MARKETS,
  members,
  payments,
  sweepExecutions,
  sweepRules,
  toUsdEquivalent,
  tradeInstruments,
  virtualAccounts,
} from './store.ts';
import type {
  AiRiskDossier,
  ApprovalDomain,
  CorporateMember,
  PaymentOrder,
  Role,
  SweepExecution,
  TradeInstrument,
  VirtualAccount,
} from './types.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;
const ALIAS_REGEX = /^[a-zA-Z0-9 .,_&-]{1,80}$/;

const SPEC_FILES = [
  { slug: '00-master-architecture', title: '00. Master Architecture & Standards', file: '00-master-architecture.md' },
  { slug: 'phase-01-edge-gateway-bff', title: 'Phase 01. Edge Gateway, BFF & Observability', file: 'phase-01-edge-gateway-bff.md' },
  { slug: 'phase-02-identity-oidc-mfa', title: 'Phase 02. Identity, OIDC & MFA', file: 'phase-02-identity-oidc-mfa.md' },
  { slug: 'phase-03-corporate-admin-rbac', title: 'Phase 03. Corporate Admin & RBAC', file: 'phase-03-corporate-admin-rbac.md' },
  { slug: 'phase-04-reusable-approval-engine', title: 'Phase 04. Reusable Approval Engine & Starter', file: 'phase-04-reusable-approval-engine.md' },
  { slug: 'phase-05-accounts-vam', title: 'Phase 05. Accounts, Ledger & VAM', file: 'phase-05-accounts-vam.md' },
  { slug: 'phase-06-payments-beneficiaries-rails', title: 'Phase 06. Payments Factory & Rails', file: 'phase-06-payments-beneficiaries-rails.md' },
  { slug: 'phase-07-liquidity-sweeping-fx', title: 'Phase 07. Liquidity, Sweeping & FX', file: 'phase-07-liquidity-sweeping-fx.md' },
  { slug: 'phase-08-trade-finance-scf', title: 'Phase 08. Trade Finance & Supply Chain', file: 'phase-08-trade-finance-scf.md' },
  { slug: 'phase-09-ai-intelligence-platform', title: 'Phase 09. AI Intelligence Platform (4 Engines)', file: 'phase-09-ai-intelligence-platform.md' },
  { slug: 'phase-10-audit-reporting-cba-outbox', title: 'Phase 10. Audit, Reporting, Alerts & CBA', file: 'phase-10-audit-reporting-cba-outbox.md' },
];

const STATUS_TITLES: Record<number, string> = {
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Payload Too Large',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export function sendProblem(res: Response, status: number, detail: string, correlationId: string): void {
  res
    .status(status)
    .set('Content-Type', 'application/problem+json')
    .json({
      type: 'about:blank',
      title: STATUS_TITLES[status] ?? 'Error',
      status,
      detail,
      correlationId,
    });
}

function getCorrelationId(req: Request): string {
  const raw = req.headers['x-correlation-id'];
  if (typeof raw === 'string' && UUID_REGEX.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
}

function resolveTenantContext(req: Request): { corporateId: string; actor: CorporateMember } {
  const requestedCorpId =
    typeof req.headers['x-corporate-id'] === 'string' ? req.headers['x-corporate-id'].trim() : 'corp-gulf';
  const corporate = corporates.find((c) => c.id === requestedCorpId && c.status === 'ACTIVE');
  if (!corporate) {
    throw new DomainHttpError(404, 'Corporate entity not found or suspended');
  }

  const requestedActorId =
    typeof req.headers['x-actor-id'] === 'string' ? req.headers['x-actor-id'].trim() : '';
  const corpMembers = members.filter((m) => m.corporateId === corporate.id && m.status === 'ACTIVE');
  const actor =
    corpMembers.find((m) => m.id === requestedActorId) ?? corpMembers[0];
  if (!actor) {
    throw new DomainHttpError(403, 'No active corporate membership found');
  }
  return { corporateId: corporate.id, actor };
}

function paramStr(raw: string | string[] | undefined): string {
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
}

export function createCibApiRouter(): express.Router {
  const router = express.Router();

  router.use((req: Request, res: Response, next: NextFunction) => {
    const correlationId = getCorrelationId(req);
    res.locals.correlationId = correlationId;
    res.setHeader('X-Correlation-ID', correlationId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Allow up to 6MB on AI parse route for invoice PDF/images, 64KB on all other routes
  router.use('/cib/v1/ai/parse-payment', express.json({ limit: '6mb' }));
  router.use(express.json({ limit: '64kb' }));

  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const correlationId = (res.locals.correlationId as string) || crypto.randomUUID();
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
      sendProblem(res, 413, 'Request payload exceeds allowed size limit', correlationId);
      return;
    }
    if (err instanceof SyntaxError) {
      sendProblem(res, 400, 'Malformed JSON request body', correlationId);
      return;
    }
    next(err);
  });

  // Legacy Phase 1 capability endpoint preserved
  router.get('/platform/capabilities', (_req: Request, res: Response) => {
    res.json({
      product: 'CIB Nexus',
      phase: 10,
      authenticationEnabled: true,
      paymentsEnabled: true,
      approvalsEnabled: true,
      businessAuditEnabled: true,
      aiEnabled: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  // Bootstrap metadata: corporates, members, markets, FX rates, specs catalog
  router.get('/cib/v1/bootstrap', (_req: Request, res: Response) => {
    res.json({
      corporates,
      members,
      markets: MARKETS,
      fxRates: FX_RATES,
      specs: SPEC_FILES.map(({ slug, title }) => ({ slug, title })),
      aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  // Scoped corporate workspace state
  router.get('/cib/v1/workspace', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const corpAccounts = accounts.filter((a) => a.corporateId === corporateId);
    const totalCashUsd = corpAccounts.reduce(
      (sum, acc) => sum + toUsdEquivalent(acc.ledgerBalance, acc.currency),
      0,
    );
    const totalAvailableUsd = corpAccounts.reduce(
      (sum, acc) => sum + toUsdEquivalent(acc.availableBalance, acc.currency),
      0,
    );

    res.json({
      corporate: corporates.find((c) => c.id === corporateId),
      actor,
      corpMembers: members.filter((m) => m.corporateId === corporateId),
      kpis: {
        totalCashUsd: Math.round(totalCashUsd * 100) / 100,
        totalAvailableUsd: Math.round(totalAvailableUsd * 100) / 100,
        pendingApprovalsCount: approvalRequests.filter(
          (r) => r.corporateId === corporateId && r.status === 'IN_REVIEW',
        ).length,
        activeVamCount: virtualAccounts.filter(
          (v) => v.corporateId === corporateId && v.status === 'ACTIVE',
        ).length,
      },
      accounts: corpAccounts,
      virtualAccounts: virtualAccounts.filter((v) => v.corporateId === corporateId),
      ledgerEntries: ledgerEntries.filter((l) => l.corporateId === corporateId).slice(0, 40),
      payments: payments.filter((p) => p.corporateId === corporateId),
      sweepRules: sweepRules.filter((s) => s.corporateId === corporateId),
      sweepExecutions: sweepExecutions.filter((s) => s.corporateId === corporateId),
      tradeInstruments: tradeInstruments.filter((t) => t.corporateId === corporateId),
      approvalPolicies: approvalPolicies.filter((p) => p.corporateId === corporateId),
      approvalRequests: approvalRequests.filter((r) => r.corporateId === corporateId),
      auditEvents: auditEvents.filter((e) => e.corporateId === corporateId).slice(0, 50),
    });
  });

  // Create Virtual IBAN (VAM)
  router.post('/cib/v1/accounts/virtual', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(actor.role)) {
      throw new DomainHttpError(403, 'Role cannot create virtual account structures');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const masterAccountId = String(body.masterAccountId ?? '');
    const master = accounts.find((a) => a.id === masterAccountId && a.corporateId === corporateId);
    if (!master) {
      throw new DomainHttpError(400, 'Select a valid physical master account');
    }
    const name = String(body.name ?? '').trim();
    const businessUnit = String(body.businessUnit ?? '').trim();
    const autoReconcileTag = String(body.autoReconcileTag ?? '').trim() || 'AR-AUTO-*';
    const allocatedBalance = Math.max(0, Math.round((Number(body.allocatedBalance) || 0) * 100) / 100);
    if (!name || name.length > 80 || !businessUnit) {
      throw new DomainHttpError(400, 'Provide valid virtual account name and business unit');
    }
    if (allocatedBalance > master.availableBalance) {
      throw new DomainHttpError(400, 'Allocated virtual balance exceeds master account availability');
    }

    const randomDigits = Math.floor(10000000 + Math.random() * 89999999);
    const vam: VirtualAccount = {
      id: `vam-${crypto.randomUUID().slice(0, 8)}`,
      corporateId,
      masterAccountId: master.id,
      parentVirtualId: typeof body.parentVirtualId === 'string' && body.parentVirtualId ? body.parentVirtualId : null,
      virtualIban: `${master.country}91033999${randomDigits}`,
      name,
      businessUnit,
      currency: master.currency,
      allocatedBalance,
      autoReconcileTag,
      status: allocatedBalance > 0 ? 'PENDING_APPROVAL' : 'ACTIVE',
      createdAt: new Date().toISOString(),
    };
    virtualAccounts.unshift(vam);

    if (vam.status === 'PENDING_APPROVAL') {
      submitToApprovalEngine({
        corporateId,
        domain: 'VAM_STRUCTURE',
        action: 'ACTIVATE_VAM',
        entityId: vam.id,
        summary: `Activate funded Virtual IBAN "${vam.name}" (${allocatedBalance.toLocaleString()} ${vam.currency})`,
        amount: allocatedBalance,
        currency: vam.currency,
        amountUsdEq: toUsdEquivalent(allocatedBalance, vam.currency),
        payloadHash: computePayloadHash(vam),
        maker: actor,
        correlationId,
      });
    } else {
      recordAuditEvent({
        corporateId,
        actorId: actor.id,
        actorName: actor.name,
        action: 'VAM_CREATED',
        resourceType: 'VAM_STRUCTURE',
        resourceId: vam.id,
        correlationId,
        summary: `Created Virtual IBAN ${vam.virtualIban} (${vam.name})`,
      });
    }

    res.status(201).json(vam);
  });

  // Submit Payment Order (with Idempotency-Key, AI Risk Dossier, and Reusable Approval Engine)
  router.post('/cib/v1/payments', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(actor.role)) {
      throw new DomainHttpError(403, 'Active role cannot initiate payments. Switch to Maker or Treasurer.');
    }

    const keyHeader = req.headers['idempotency-key'];
    const idempotencyKey = typeof keyHeader === 'string' ? keyHeader.trim() : '';
    if (!IDEMPOTENCY_REGEX.test(idempotencyKey)) {
      throw new DomainHttpError(400, 'Valid Idempotency-Key header is required');
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const fromAccountId = String(body.fromAccountId ?? '');
    const fromAccount = accounts.find((a) => a.id === fromAccountId && a.corporateId === corporateId);
    if (!fromAccount) {
      throw new DomainHttpError(400, 'Select a valid corporate debit account');
    }

    const toCountry = String(body.toCountry ?? '').trim().toUpperCase();
    const targetMarket = MARKETS.find((m) => m.code === toCountry);
    if (!targetMarket) {
      throw new DomainHttpError(400, 'Unknown destination market');
    }

    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
      throw new DomainHttpError(400, 'Amount must be positive and up to 1,000,000');
    }
    const normalizedAmount = Math.round(amount * 100) / 100;

    const beneficiaryName = String(body.beneficiaryName ?? '').trim();
    const beneficiaryIban = String(body.beneficiaryIban ?? '').trim();
    const purpose = String(body.purpose ?? '').trim() || 'Corporate settlement';
    const typeRaw = String(body.type ?? '');
    const type: PaymentOrder['type'] =
      typeRaw === 'PAYROLL_BATCH' || typeRaw === 'BILL_PAYMENT'
        ? typeRaw
        : fromAccount.country === toCountry
          ? 'DEMO_DOMESTIC'
          : 'DEMO_CROSS_BORDER';

    if (!beneficiaryName || !ALIAS_REGEX.test(beneficiaryName)) {
      throw new DomainHttpError(400, 'Provide a valid beneficiary name');
    }
    if (!beneficiaryIban || beneficiaryIban.length < 4 || beneficiaryIban.length > 34) {
      throw new DomainHttpError(400, 'Provide a valid beneficiary IBAN / account reference');
    }

    const scopedKey = `${corporateId}:${idempotencyKey}`;
    const replay = idempotencyPayments.get(scopedKey);
    if (replay) {
      if (
        replay.fromAccountId !== fromAccount.id ||
        replay.toCountry !== toCountry ||
        replay.amount !== normalizedAmount ||
        replay.beneficiaryName !== beneficiaryName
      ) {
        throw new DomainHttpError(409, 'Idempotency key already used for different payment data');
      }
      res.status(200).json(replay);
      return;
    }

    if (fromAccount.availableBalance < normalizedAmount) {
      throw new DomainHttpError(
        400,
        `Insufficient available balance in ${fromAccount.name} (${fromAccount.availableBalance.toLocaleString()} ${fromAccount.currency} available)`,
      );
    }

    const amountUsdEq = toUsdEquivalent(normalizedAmount, fromAccount.currency);
    const aiRiskDossier = (body.aiRiskDossier as AiRiskDossier | null) ?? null;

    // Place atomic reservation hold
    fromAccount.availableBalance = Math.round((fromAccount.availableBalance - normalizedAmount) * 100) / 100;
    fromAccount.holdAmount = Math.round((fromAccount.holdAmount + normalizedAmount) * 100) / 100;
    fromAccount.updatedAt = new Date().toISOString();

    const now = new Date().toISOString();
    const paymentId = `pay-${crypto.randomUUID().slice(0, 8)}`;
    const payment: PaymentOrder = {
      id: paymentId,
      corporateId,
      idempotencyKey,
      fromAccountId: fromAccount.id,
      fromCountry: fromAccount.country,
      toCountry,
      type,
      amount: normalizedAmount,
      currency: fromAccount.currency,
      amountUsdEq,
      beneficiaryName,
      beneficiaryIban,
      purpose,
      status: 'PENDING_APPROVAL',
      makerId: actor.id,
      makerName: actor.name,
      checkerId: null,
      checkerName: null,
      approvalRequestId: null,
      aiRiskDossier,
      createdAt: now,
      updatedAt: now,
    };

    const approval = submitToApprovalEngine({
      corporateId,
      domain: 'PAYMENT',
      action: 'EXECUTE_PAYMENT',
      entityId: payment.id,
      summary: `${type} ${normalizedAmount.toLocaleString()} ${fromAccount.currency} to ${beneficiaryName} (${fromAccount.country} → ${toCountry})`,
      amount: normalizedAmount,
      currency: fromAccount.currency,
      amountUsdEq,
      payloadHash: computePayloadHash({
        id: payment.id,
        fromAccountId: payment.fromAccountId,
        amount: payment.amount,
        beneficiaryIban: payment.beneficiaryIban,
      }),
      maker: actor,
      aiRiskDossier,
      correlationId,
    });

    payment.approvalRequestId = approval.id;
    payments.unshift(payment);
    idempotencyPayments.set(scopedKey, payment);

    res.status(201).json({ payment, approval });
  });

  // Liquidity Sweep Submission (Manual or AI-Recommended -> Approval Engine)
  router.post('/cib/v1/liquidity/sweeps', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(actor.role)) {
      throw new DomainHttpError(403, 'Role cannot initiate liquidity sweeps');
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const src = accounts.find((a) => a.id === body.sourceAccountId && a.corporateId === corporateId);
    const dst = accounts.find((a) => a.id === body.targetAccountId && a.corporateId === corporateId);
    if (!src || !dst || src.id === dst.id) {
      throw new DomainHttpError(400, 'Select distinct valid source and target corporate accounts');
    }

    const sourceAmount = Math.round(Number(body.sourceAmount) * 100) / 100;
    if (!Number.isFinite(sourceAmount) || sourceAmount <= 0 || sourceAmount > src.availableBalance) {
      throw new DomainHttpError(400, 'Invalid sweep amount or exceeds source available balance');
    }

    const { targetAmount, rate } = convertCurrency(sourceAmount, src.currency, dst.currency);
    const amountUsdEq = toUsdEquivalent(sourceAmount, src.currency);
    const sweepId = `swp-${crypto.randomUUID().slice(0, 8)}`;

    const execution: SweepExecution = {
      id: sweepId,
      corporateId,
      ruleId: typeof body.ruleId === 'string' ? body.ruleId : null,
      sourceAccountId: src.id,
      targetAccountId: dst.id,
      sourceAmount,
      sourceCurrency: src.currency,
      targetAmount,
      targetCurrency: dst.currency,
      fxRateApplied: rate,
      aiRecommended: Boolean(body.aiRecommended),
      rationale: String(body.rationale ?? 'Manual treasury liquidity sweep'),
      status: 'PENDING_APPROVAL',
      makerId: actor.id,
      approvalRequestId: null,
      createdAt: new Date().toISOString(),
    };

    const approval = submitToApprovalEngine({
      corporateId,
      domain: 'LIQUIDITY_SWEEP',
      action: 'EXECUTE_SWEEP',
      entityId: execution.id,
      summary: `Sweep ${sourceAmount.toLocaleString()} ${src.currency} (${src.name}) → ${targetAmount.toLocaleString()} ${dst.currency} (${dst.name})`,
      amount: sourceAmount,
      currency: src.currency,
      amountUsdEq,
      payloadHash: computePayloadHash(execution),
      maker: actor,
      correlationId,
    });

    execution.approvalRequestId = approval.id;
    sweepExecutions.unshift(execution);
    res.status(201).json({ execution, approval });
  });

  // Create Automated Sweep Rule
  router.post('/cib/v1/liquidity/rules', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    if (!['TREASURER', 'CORP_ADMIN', 'MAKER'].includes(actor.role)) {
      throw new DomainHttpError(403, 'Role cannot configure liquidity sweep rules');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const src = accounts.find((a) => a.id === body.sourceAccountId && a.corporateId === corporateId);
    const dst = accounts.find((a) => a.id === body.targetAccountId && a.corporateId === corporateId);
    if (!src || !dst || src.id === dst.id) {
      throw new DomainHttpError(400, 'Select distinct valid source and target accounts');
    }
    const name = String(body.name ?? '').trim();
    const thresholdAmount = Math.max(0, Math.round((Number(body.thresholdAmount) || 0) * 100) / 100);
    const ruleType: 'ZERO_BALANCE' | 'TARGET_THRESHOLD' | 'CROSS_CURRENCY_FX' =
      body.ruleType === 'ZERO_BALANCE'
        ? 'ZERO_BALANCE'
        : body.ruleType === 'CROSS_CURRENCY_FX'
          ? 'CROSS_CURRENCY_FX'
          : 'TARGET_THRESHOLD';
    if (!name) {
      throw new DomainHttpError(400, 'Rule name is required');
    }
    const rule = {
      id: `swr-${crypto.randomUUID().slice(0, 8)}`,
      corporateId,
      name,
      ruleType,
      sourceAccountId: src.id,
      targetAccountId: dst.id,
      thresholdAmount,
      currency: src.currency,
      frequency: (body.frequency === 'INTRADAY' ? 'INTRADAY' : 'END_OF_DAY') as 'INTRADAY' | 'END_OF_DAY',
      status: 'ACTIVE' as const,
      lastExecutedAt: null,
    };
    sweepRules.unshift(rule);
    recordAuditEvent({
      corporateId,
      actorId: actor.id,
      actorName: actor.name,
      action: 'SWEEP_RULE_CREATED',
      resourceType: 'LIQUIDITY_SWEEP',
      resourceId: rule.id,
      correlationId,
      summary: `Created ${rule.ruleType} rule "${rule.name}"`,
    });
    res.status(201).json(rule);
  });

  // Issue Trade Finance Instrument (LC / BG -> Approval Engine)
  router.post('/cib/v1/trade/instruments', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(actor.role)) {
      throw new DomainHttpError(403, 'Role cannot draft trade finance instruments');
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const instrumentType = body.instrumentType === 'BG' ? 'BG' : 'LC';
    const beneficiaryName = String(body.beneficiaryName ?? '').trim();
    const advisingBank = String(body.advisingBank ?? '').trim();
    const currency = String(body.currency ?? 'USD').trim().toUpperCase();
    const amount = Math.round(Number(body.amount) * 100) / 100;
    const incoterms = String(body.incoterms ?? 'CIF').trim();
    const expiryDate = String(body.expiryDate ?? '2027-06-30').trim();
    const goodsOrContractSummary = String(body.goodsOrContractSummary ?? '').trim();

    if (!beneficiaryName || !advisingBank || !Number.isFinite(amount) || amount <= 0 || !goodsOrContractSummary) {
      throw new DomainHttpError(400, 'Complete all required trade instrument fields');
    }

    const amountUsdEq = toUsdEquivalent(amount, currency);
    const id = `trd-${crypto.randomUUID().slice(0, 8)}`;
    const domain: ApprovalDomain = instrumentType === 'LC' ? 'TRADE_LC' : 'TRADE_BG';
    const instrument: TradeInstrument = {
      id,
      corporateId,
      instrumentType,
      referenceCode: `${instrumentType}-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 8999)}`,
      beneficiaryName,
      advisingBank,
      amount,
      currency,
      amountUsdEq,
      incoterms,
      expiryDate,
      goodsOrContractSummary,
      aiDiscrepancyStatus:
        body.aiDiscrepancyStatus === 'CLEAR' ||
        body.aiDiscrepancyStatus === 'WARNING' ||
        body.aiDiscrepancyStatus === 'CRITICAL'
          ? body.aiDiscrepancyStatus
          : 'UNSCREENED',
      aiDiscrepancyNotes: Array.isArray(body.aiDiscrepancyNotes)
        ? body.aiDiscrepancyNotes.map(String)
        : [],
      status: 'PENDING_APPROVAL',
      makerId: actor.id,
      approvalRequestId: null,
      createdAt: new Date().toISOString(),
    };

    const approval = submitToApprovalEngine({
      corporateId,
      domain,
      action: `ISSUE_${instrumentType}`,
      entityId: instrument.id,
      summary: `Issue ${instrumentType} ${instrument.referenceCode} (${amount.toLocaleString()} ${currency}) for ${beneficiaryName}`,
      amount,
      currency,
      amountUsdEq,
      payloadHash: computePayloadHash(instrument),
      maker: actor,
      correlationId,
    });

    instrument.approvalRequestId = approval.id;
    tradeInstruments.unshift(instrument);
    res.status(201).json({ instrument, approval });
  });

  // Central Approval Engine Decision Endpoint
  router.post('/cib/v1/approvals/:id/decision', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const approvalId = paramStr(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const action = body.action;
    if (action !== 'APPROVE' && action !== 'REJECT') {
      throw new DomainHttpError(400, 'Decision action must be APPROVE or REJECT');
    }
    const comment = typeof body.comment === 'string' ? body.comment : '';

    const updated = processApprovalDecision({
      corporateId,
      approvalId,
      actorId: actor.id,
      action,
      comment,
      correlationId,
    });
    res.json(updated);
  });

  // Corporate Admin: Create Approval Matrix Policy
  router.post('/cib/v1/admin/policies', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    if (!['CORP_ADMIN', 'TREASURER'].includes(actor.role)) {
      throw new DomainHttpError(403, 'Only Corporate Admin or Treasurer can configure approval policies');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = String(body.name ?? '').trim();
    const minAmountUsd = Math.max(0, Number(body.minAmountUsd) || 0);
    const maxAmountUsd =
      body.maxAmountUsd === null || body.maxAmountUsd === '' || body.maxAmountUsd === undefined
        ? null
        : Math.max(minAmountUsd, Number(body.maxAmountUsd));
    const twoStage = Boolean(body.twoStage);
    const domain = (typeof body.domain === 'string' ? body.domain : 'ALL') as ApprovalDomain | 'ALL';

    if (!name) {
      throw new DomainHttpError(400, 'Policy name is required');
    }

    const stages = twoStage
      ? [
          { stageOrder: 1, stageName: 'Level 1 Finance Checker', requiredRole: 'CHECKER' as Role, minQuorum: 1 },
          { stageOrder: 2, stageName: 'Level 2 Treasury Director', requiredRole: 'TREASURER' as Role, minQuorum: 1 },
        ]
      : [{ stageOrder: 1, stageName: 'Checker Sign-off', requiredRole: 'CHECKER' as Role, minQuorum: 1 }];

    const policy = {
      id: `pol-${crypto.randomUUID().slice(0, 8)}`,
      corporateId,
      name,
      domain,
      minAmountUsd,
      maxAmountUsd,
      stages,
      active: true,
    };

    approvalPolicies.unshift(policy);
    recordAuditEvent({
      corporateId,
      actorId: actor.id,
      actorName: actor.name,
      action: 'APPROVAL_POLICY_CREATED',
      resourceType: 'ADMIN_POLICY',
      resourceId: policy.id,
      correlationId,
      summary: `Added approval matrix rule "${policy.name}" (${stages.length} stage${stages.length > 1 ? 's' : ''})`,
    });

    res.status(201).json(policy);
  });

  // Read phased docs/plan markdown safely
  router.get('/cib/v1/specs/:slug', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const slug = paramStr(req.params.slug);
      const entry = SPEC_FILES.find((s) => s.slug === slug);
      if (!entry) {
        throw new DomainHttpError(404, 'Specification document not found');
      }
      const baseDir = path.resolve(process.cwd(), 'docs', 'plan');
      const resolvedPath = path.resolve(baseDir, entry.file);
      if (!resolvedPath.startsWith(baseDir + path.sep)) {
        throw new DomainHttpError(403, 'Invalid specification path');
      }
      const content = await fs.readFile(resolvedPath, 'utf-8');
      res.json({ slug: entry.slug, title: entry.title, content });
    } catch (err) {
      next(err);
    }
  });

  // --- 4 Server-Side Gemini AI Routes ---

  router.post('/cib/v1/ai/copilot', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { corporateId, actor } = resolveTenantContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const message = String(body.message ?? '').trim();
      if (!message) {
        throw new DomainHttpError(400, 'Enter a question for the Treasury Copilot');
      }
      const history = Array.isArray(body.history)
        ? body.history
            .filter(
              (h): h is { role: 'user' | 'model'; text: string } =>
                Boolean(h) &&
                (h.role === 'user' || h.role === 'model') &&
                typeof h.text === 'string',
            )
            .slice(-8)
        : [];
      const result = await runTreasuryCopilot({
        corporateId,
        actorName: actor.name,
        actorRole: actor.role,
        message,
        history,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/cib/v1/ai/parse-payment', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { corporateId } = resolveTenantContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === 'string' ? body.text : undefined;
      const fileDataBase64 = typeof body.fileDataBase64 === 'string' ? body.fileDataBase64 : undefined;
      const fileMimeType = typeof body.fileMimeType === 'string' ? body.fileMimeType : undefined;
      if (!text?.trim() && !fileDataBase64) {
        throw new DomainHttpError(400, 'Provide natural-language instruction text or upload an invoice');
      }
      const draft = await parsePaymentInstruction({
        corporateId,
        text,
        fileDataBase64,
        fileMimeType,
      });
      res.json(draft);
    } catch (err) {
      next(err);
    }
  });

  router.post('/cib/v1/ai/screen-payment', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { corporateId } = resolveTenantContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const fromAccount = accounts.find(
        (a) => a.id === String(body.fromAccountId ?? '') && a.corporateId === corporateId,
      );
      const dossier = await screenPaymentRisk({
        corporateId,
        fromCountry: fromAccount?.country ?? String(body.fromCountry ?? 'AE'),
        toCountry: String(body.toCountry ?? 'IN').toUpperCase(),
        currency: fromAccount?.currency ?? String(body.currency ?? 'AED'),
        amount: Number(body.amount) || 0,
        beneficiaryName: String(body.beneficiaryName ?? ''),
        beneficiaryIban: String(body.beneficiaryIban ?? ''),
        purpose: String(body.purpose ?? 'Corporate payment'),
      });
      res.json(dossier);
    } catch (err) {
      next(err);
    }
  });

  router.post('/cib/v1/ai/predict-sweeps', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { corporateId } = resolveTenantContext(req);
      const result = await predictLiquidityAndSweeps(corporateId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/cib/v1/ai/screen-trade', async (req: Request, res: Response, next: NextFunction) => {
    try {
      resolveTenantContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = await screenTradeDiscrepancy({
        instrumentType: body.instrumentType === 'BG' ? 'BG' : 'LC',
        beneficiaryName: String(body.beneficiaryName ?? ''),
        advisingBank: String(body.advisingBank ?? ''),
        amount: Number(body.amount) || 0,
        currency: String(body.currency ?? 'USD'),
        incoterms: String(body.incoterms ?? 'CIF'),
        expiryDate: String(body.expiryDate ?? '2027-06-30'),
        goodsOrContractSummary: String(body.goodsOrContractSummary ?? ''),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.use((_req: Request, res: Response) => {
    const correlationId = (res.locals.correlationId as string) || crypto.randomUUID();
    sendProblem(res, 404, 'Endpoint not found', correlationId);
  });

  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const correlationId = (res.locals.correlationId as string) || crypto.randomUUID();
    if (err instanceof DomainHttpError) {
      sendProblem(res, err.status, err.message, correlationId);
      return;
    }
    console.error('Unhandled API failure:', err);
    sendProblem(res, 500, 'Unexpected server error; inspect correlation reference', correlationId);
  });

  return router;
}
