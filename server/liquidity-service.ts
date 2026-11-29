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
  FX_RATES,
  fxConversionDeals,
  notionalPools,
  sweepExecutions,
  sweepRules,
  toUsdEquivalent,
} from './store.ts';
import type {
  CorporateMember,
  FxConversionDeal,
  NotionalPool,
  NotionalPoolParticipantRow,
  NotionalPoolSimulationResult,
  SweepExecution,
  SweepRule,
} from './types.ts';

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * REQ-P7-001 & REQ-P7-006: Approval-gated sweep rule creation (ZBA, Target Threshold, Cross-Currency FX).
 */
export function createApprovalGatedSweepRule(params: {
  corporateId: string;
  actor: CorporateMember;
  name: string;
  ruleType: SweepRule['ruleType'];
  sourceAccountId: string;
  targetAccountId: string;
  thresholdAmount: number;
  frequency: SweepRule['frequency'];
  cutoffWindow?: string;
  intercompanyTracked?: boolean;
  correlationId: string;
}): { rule: SweepRule; approval: ReturnType<typeof submitToApprovalEngine> } {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot configure liquidity sweep rules');
  }
  const src = accounts.find(
    (a) => a.id === params.sourceAccountId && a.corporateId === params.corporateId,
  );
  const dst = accounts.find(
    (a) => a.id === params.targetAccountId && a.corporateId === params.corporateId,
  );
  if (!src || !dst || src.id === dst.id) {
    throw new DomainHttpError(400, 'Select distinct valid corporate source and target accounts');
  }
  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: src.id,
    permission: 'INITIATE_SWEEP',
  });

  const name = params.name.trim();
  if (!name) {
    throw new DomainHttpError(400, 'Rule name is required');
  }

  const thresholdAmount =
    params.ruleType === 'ZERO_BALANCE' ? 0 : Math.max(0, round2(Number(params.thresholdAmount) || 0));
  const cutoffWindow =
    params.cutoffWindow?.trim() || (params.frequency === 'INTRADAY' ? 'Hourly Cut-off' : '17:00 GST');
  const intercompanyTracked = Boolean(params.intercompanyTracked || src.country !== dst.country);

  const rule: SweepRule = {
    id: `swr-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    name,
    ruleType: params.ruleType,
    sourceAccountId: src.id,
    targetAccountId: dst.id,
    thresholdAmount,
    currency: src.currency,
    frequency: params.frequency,
    cutoffWindow,
    intercompanyTracked,
    status: 'PENDING_APPROVAL',
    approvalRequestId: null,
    lastExecutedAt: null,
  };

  sweepRules.unshift(rule);

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'LIQUIDITY_SWEEP',
    action: 'CREATE_SWEEP_RULE',
    entityId: rule.id,
    sourceAccountId: src.id,
    summary: `Activate ${rule.ruleType} sweep rule "${rule.name}" (${src.name} → ${dst.name}, floor ${thresholdAmount.toLocaleString()} ${src.currency})`,
    amount: thresholdAmount,
    currency: src.currency,
    amountUsdEq: Math.max(1000, toUsdEquivalent(thresholdAmount, src.currency)),
    payloadHash: computeCanonicalDomainHash('LIQUIDITY_SWEEP', rule),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  rule.approvalRequestId = approval.id;
  return { rule, approval };
}

/**
 * REQ-P7-001, REQ-P7-003 & Acceptance Criterion #1:
 * Evaluate an ACTIVE sweep rule: calculates `source.availableBalance - floor`, transfers positive surplus ONLY,
 * and routes execution through Maker-Checker Approval Engine.
 */
export function evaluateSweepRule(params: {
  corporateId: string;
  actor: CorporateMember;
  ruleId: string;
  correlationId: string;
}): {
  triggered: boolean;
  surplus: number;
  currency: string;
  message: string;
  execution?: SweepExecution;
  approval?: ReturnType<typeof submitToApprovalEngine>;
} {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot trigger liquidity sweep rule evaluation');
  }
  const rule = sweepRules.find(
    (r) => r.id === params.ruleId && r.corporateId === params.corporateId,
  );
  if (!rule) {
    throw new DomainHttpError(404, 'Sweep rule not found for this corporate entity');
  }
  if (rule.status !== 'ACTIVE') {
    throw new DomainHttpError(409, `Sweep rule "${rule.name}" is ${rule.status} and cannot evaluate until active`);
  }

  const src = accounts.find((a) => a.id === rule.sourceAccountId && a.corporateId === params.corporateId);
  const dst = accounts.find((a) => a.id === rule.targetAccountId && a.corporateId === params.corporateId);
  if (!src || !dst) {
    throw new DomainHttpError(404, 'Rule linked accounts not found');
  }
  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: src.id,
    permission: 'INITIATE_SWEEP',
  });

  const targetFloor = rule.ruleType === 'ZERO_BALANCE' ? 0 : Math.max(0, rule.thresholdAmount);
  const surplus = round2(src.availableBalance - targetFloor);
  if (surplus <= 0) {
    return {
      triggered: false,
      surplus: 0,
      currency: src.currency,
      message: `No sweepable surplus: available ${src.availableBalance.toLocaleString()} ${src.currency} is at or below floor ${targetFloor.toLocaleString()} ${src.currency}.`,
    };
  }

  const { targetAmount, rate } = convertCurrency(surplus, src.currency, dst.currency);
  const fxSpreadBps =
    src.currency === dst.currency
      ? 0
      : FX_RATES.find((r) => r.currency === dst.currency)?.spreadBps ?? 5;
  const intercompanyTracked = Boolean(rule.intercompanyTracked || src.country !== dst.country);

  const execution: SweepExecution = {
    id: `swp-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    ruleId: rule.id,
    sourceAccountId: src.id,
    targetAccountId: dst.id,
    sourceAmount: surplus,
    sourceCurrency: src.currency,
    targetAmount,
    targetCurrency: dst.currency,
    fxRateApplied: rate,
    fxSpreadBps,
    aiRecommended: false,
    intercompanyTracked,
    rationale: `Rule "${rule.name}" (${rule.ruleType}) surplus above ${targetFloor.toLocaleString()} ${src.currency} [${rule.cutoffWindow ?? 'EOD'}]`,
    status: 'PENDING_APPROVAL',
    makerId: params.actor.id,
    approvalRequestId: null,
    createdAt: new Date().toISOString(),
  };

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'LIQUIDITY_SWEEP',
    action: 'EXECUTE_SWEEP',
    entityId: execution.id,
    sourceAccountId: src.id,
    summary: `Rule Sweep (${rule.ruleType}): ${surplus.toLocaleString()} ${src.currency} (${src.name}) → ${targetAmount.toLocaleString()} ${dst.currency} (${dst.name})`,
    amount: surplus,
    currency: src.currency,
    amountUsdEq: toUsdEquivalent(surplus, src.currency),
    payloadHash: computeCanonicalDomainHash('LIQUIDITY_SWEEP', execution),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  execution.approvalRequestId = approval.id;
  sweepExecutions.unshift(execution);

  return {
    triggered: true,
    surplus,
    currency: src.currency,
    message: `Surplus ${surplus.toLocaleString()} ${src.currency} queued for Maker-Checker approval (${approval.id}).`,
    execution,
    approval,
  };
}

/**
 * REQ-P7-002: Create multi-currency Notional Cash Pool linking >= 2 corporate accounts.
 */
export function createNotionalPool(params: {
  corporateId: string;
  actor: CorporateMember;
  name: string;
  baseCurrency: string;
  accountIds: string[];
  creditRateBps: number;
  debitRateBps: number;
  correlationId: string;
}): NotionalPool {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot configure notional pooling structures');
  }
  const name = params.name.trim();
  const baseCurrency = params.baseCurrency.trim().toUpperCase();
  const uniqueIds = Array.from(new Set(params.accountIds.map((id) => id.trim()).filter(Boolean)));

  if (!name || uniqueIds.length < 2) {
    throw new DomainHttpError(400, 'Notional pool requires a name and at least two corporate accounts');
  }
  if (!FX_RATES.some((r) => r.currency === baseCurrency)) {
    throw new DomainHttpError(400, `Unsupported pool base currency "${baseCurrency}"`);
  }
  const corpAccountIds = new Set(accounts.filter((a) => a.corporateId === params.corporateId).map((a) => a.id));
  if (uniqueIds.some((id) => !corpAccountIds.has(id))) {
    throw new DomainHttpError(400, 'All notional pool participants must belong to the active corporate');
  }

  const creditRateBps = Math.max(0, Math.min(2000, Math.round(Number(params.creditRateBps) || 300)));
  const debitRateBps = Math.max(creditRateBps, Math.min(3000, Math.round(Number(params.debitRateBps) || 650)));

  const pool: NotionalPool = {
    id: `npool-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    name,
    baseCurrency,
    accountIds: uniqueIds,
    creditRateBps,
    debitRateBps,
    status: 'ACTIVE',
    createdAt: new Date().toISOString(),
  };

  notionalPools.unshift(pool);
  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'NOTIONAL_POOL_CREATED',
    resourceType: 'LIQUIDITY_SWEEP',
    resourceId: pool.id,
    correlationId: params.correlationId,
    summary: `Configured Notional Pool "${pool.name}" (${baseCurrency}, ${uniqueIds.length} accounts)`,
  });

  return pool;
}

/**
 * REQ-P7-002: Simulate notional pooling debit/credit offset & net interest optimization without physical commingling.
 */
export function simulateNotionalPool(params: {
  corporateId: string;
  poolId: string;
  simulatedAdjustments?: Record<string, number>;
}): NotionalPoolSimulationResult {
  const pool = notionalPools.find(
    (p) => p.id === params.poolId && p.corporateId === params.corporateId,
  );
  if (!pool) {
    throw new DomainHttpError(404, 'Notional pool not found for this corporate entity');
  }

  const adjustments = params.simulatedAdjustments ?? {};
  let grossPositiveBase = 0;
  let grossNegativeBase = 0;
  const participantRows: NotionalPoolParticipantRow[] = [];

  for (const accId of pool.accountIds) {
    const acc = accounts.find((a) => a.id === accId && a.corporateId === params.corporateId);
    if (!acc) continue;
    const baseBalance = convertCurrency(acc.availableBalance, acc.currency, pool.baseCurrency).targetAmount;
    const adj = Number(adjustments[acc.id] ?? 0);
    const offsetAdjustmentBase = Number.isFinite(adj) ? round2(adj) : 0;
    const netPositionBase = round2(baseBalance + offsetAdjustmentBase);

    if (netPositionBase >= 0) {
      grossPositiveBase = round2(grossPositiveBase + netPositionBase);
    } else {
      grossNegativeBase = round2(grossNegativeBase + Math.abs(netPositionBase));
    }

    participantRows.push({
      accountId: acc.id,
      accountName: acc.name,
      currency: acc.currency,
      originalBalance: acc.availableBalance,
      offsetAdjustmentBase,
      netPositionBase,
      role: netPositionBase >= 0 ? 'CREDITOR' : 'BORROWER',
    });
  }

  const netPoolPositionBase = round2(grossPositiveBase - grossNegativeBase);
  const matchedOffsetBase = round2(Math.min(grossPositiveBase, grossNegativeBase));
  const spreadSavedBps = Math.max(0, pool.debitRateBps - pool.creditRateBps);
  const annualInterestSavingsBase = round2((matchedOffsetBase * spreadSavedBps) / 10_000);
  const annualInterestSavingsUsd = toUsdEquivalent(annualInterestSavingsBase, pool.baseCurrency);

  return {
    poolId: pool.id,
    poolName: pool.name,
    baseCurrency: pool.baseCurrency,
    grossPositiveBase,
    grossNegativeBase,
    netPoolPositionBase,
    matchedOffsetBase,
    creditRateBps: pool.creditRateBps,
    debitRateBps: pool.debitRateBps,
    annualInterestSavingsBase,
    annualInterestSavingsUsd,
    participantRows,
  };
}

/**
 * REQ-P7-004 & Acceptance Criterion #2:
 * Book multi-currency SPOT/FORWARD FX conversion with locked rate, spread bps, and dual-control execution.
 */
export function bookFxConversionDeal(params: {
  corporateId: string;
  actor: CorporateMember;
  dealType: 'SPOT' | 'FORWARD';
  sourceAccountId: string;
  targetAccountId: string;
  sellAmount: number;
  valueDate?: string;
  correlationId: string;
}): { deal: FxConversionDeal; approval: ReturnType<typeof submitToApprovalEngine> } {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot book treasury FX conversion deals');
  }
  const src = accounts.find(
    (a) => a.id === params.sourceAccountId && a.corporateId === params.corporateId,
  );
  const dst = accounts.find(
    (a) => a.id === params.targetAccountId && a.corporateId === params.corporateId,
  );
  if (!src || !dst || src.id === dst.id) {
    throw new DomainHttpError(400, 'Select distinct valid source and target corporate accounts');
  }
  if (src.currency === dst.currency) {
    throw new DomainHttpError(400, 'FX conversion requires accounts in different currencies');
  }
  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: src.id,
    permission: 'INITIATE_SWEEP',
  });

  const sellAmount = round2(Number(params.sellAmount));
  if (!Number.isFinite(sellAmount) || sellAmount <= 0 || sellAmount > src.availableBalance) {
    throw new DomainHttpError(400, 'Sell amount must be positive and within source available balance');
  }

  const dealType: 'SPOT' | 'FORWARD' = params.dealType === 'FORWARD' ? 'FORWARD' : 'SPOT';
  const baseSpread = FX_RATES.find((r) => r.currency === dst.currency)?.spreadBps ?? 6;
  const spreadBps = dealType === 'FORWARD' ? baseSpread + 8 : baseSpread;
  const { rate: midRate } = convertCurrency(sellAmount, src.currency, dst.currency);
  const lockedRate = Math.round(midRate * (1 - spreadBps / 10_000) * 1000000) / 1000000;
  const buyAmount = round2(sellAmount * lockedRate);

  const defaultDate = new Date(Date.now() + (dealType === 'FORWARD' ? 30 : 2) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const valueDate = params.valueDate?.trim() || defaultDate;

  const deal: FxConversionDeal = {
    id: `fxd-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    dealType,
    sourceAccountId: src.id,
    targetAccountId: dst.id,
    sellAmount,
    sellCurrency: src.currency,
    buyAmount,
    buyCurrency: dst.currency,
    lockedRate,
    spreadBps,
    valueDate,
    status: 'PENDING_APPROVAL',
    makerId: params.actor.id,
    makerName: params.actor.name,
    approvalRequestId: null,
    createdAt: new Date().toISOString(),
  };

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'LIQUIDITY_SWEEP',
    action: 'EXECUTE_FX_DEAL',
    entityId: deal.id,
    sourceAccountId: src.id,
    summary: `FX ${dealType} Deal: Sell ${sellAmount.toLocaleString()} ${src.currency} → Buy ${buyAmount.toLocaleString()} ${dst.currency} @ ${lockedRate} (${spreadBps} bps, Val ${valueDate})`,
    amount: sellAmount,
    currency: src.currency,
    amountUsdEq: toUsdEquivalent(sellAmount, src.currency),
    payloadHash: computeCanonicalDomainHash('LIQUIDITY_SWEEP', deal),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  deal.approvalRequestId = approval.id;
  fxConversionDeals.unshift(deal);
  return { deal, approval };
}
