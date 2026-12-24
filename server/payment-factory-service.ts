import { positiveMoney, roundMoney, addMoney, subtractMoney, debitTotal } from './money.ts';
import crypto from 'node:crypto';
import { reservePaymentHoldAtomic } from './account-service.ts';
import {
  computeCanonicalDomainHash,
  computePayloadHash,
  DomainHttpError,
  recordAuditEvent,
  submitToApprovalEngine,
} from './approval-engine.ts';
import { assertAccountPermission } from './corporate-admin-service.ts';
import { emitCorporateNotification } from './phase10-service.ts';
import {
  accounts,
  beneficiaries,
  billPayments,
  cbaPostings,
  convertCurrency,
  FX_RATES,
  idempotencyDigests,
  lockedQuotes,
  ledgerEntries,
  virtualAccounts,
  MARKETS,
  payments,
  payrollBatches,
  sadadBillers,
  toUsdEquivalent,
} from './store.ts';
import type {
  BeneficiaryRecord,
  BillPaymentOrder,
  CorporateMember,
  PaymentOrder,
  PaymentQuote,
  PayrollBatch,
  PayrollBatchItem,
  SanctionsStatus,
} from './types.ts';

const IBAN_REGEX = /^[A-Z0-9]{8,34}$/;
const BIC_REGEX = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
const SANCTIONS_BLOCK_TERMS = ['SANCTION', 'EMBARGO', 'OFAC-HIT', 'BLACKLIST'];
const SANCTIONS_REVIEW_TERMS = ['OFFSHORE', 'SHELL', 'BEARER'];

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function listCorporateBeneficiaries(corporateId: string): BeneficiaryRecord[] {
  return beneficiaries.filter((b) => b.corporateId === corporateId);
}

/**
 * REQ-P6-003: Register & screen corporate beneficiary with IBAN/BIC validation and Approval Gate.
 */
export function registerBeneficiary(params: {
  corporateId: string;
  actor: CorporateMember;
  shortCode: string;
  name: string;
  category: BeneficiaryRecord['category'];
  country: string;
  currency: string;
  bankName: string;
  bic: string;
  iban: string;
  correlationId: string;
}): { beneficiary: BeneficiaryRecord; approval: ReturnType<typeof submitToApprovalEngine> } {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Active role cannot onboard beneficiaries');
  }

  const name = params.name.trim();
  const shortCode =
    params.shortCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') ||
    `BEN-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const country = params.country.trim().toUpperCase();
  const currency = params.currency.trim().toUpperCase();
  const bankName = params.bankName.trim();
  const bic = params.bic.trim().toUpperCase();
  const iban = params.iban.trim().toUpperCase().replace(/\s+/g, '');

  if (!name || name.length > 120 || !bankName) {
    throw new DomainHttpError(400, 'Beneficiary legal name and bank name are required');
  }
  if (!MARKETS.some((m) => m.code === country)) {
    throw new DomainHttpError(400, `Unsupported corridor country "${country}"`);
  }
  if (currency.length !== 3) {
    throw new DomainHttpError(400, 'Provide a valid 3-letter settlement currency');
  }
  if (!IBAN_REGEX.test(iban)) {
    throw new DomainHttpError(400, 'Beneficiary IBAN / account reference must be 8–34 alphanumeric characters');
  }
  if (!BIC_REGEX.test(bic)) {
    throw new DomainHttpError(400, 'Provide a valid 8 or 11 character SWIFT BIC code');
  }

  const duplicate = beneficiaries.some(
    (b) => b.corporateId === params.corporateId && (b.iban === iban || b.shortCode === shortCode),
  );
  if (duplicate) {
    throw new DomainHttpError(409, 'Beneficiary with the same IBAN or short code already exists');
  }

  const upperName = name.toUpperCase();
  let sanctionsStatus: SanctionsStatus = 'CLEAR';
  if (SANCTIONS_BLOCK_TERMS.some((term) => upperName.includes(term))) {
    throw new DomainHttpError(
      422,
      'Beneficiary onboarding blocked: positive sanctions screening hit.',
    );
  }
  if (SANCTIONS_REVIEW_TERMS.some((term) => upperName.includes(term))) {
    sanctionsStatus = 'REVIEW';
  }

  const now = new Date().toISOString();
  const beneficiary: BeneficiaryRecord = {
    id: `ben-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    shortCode,
    name,
    category: params.category,
    country,
    currency,
    bankName,
    bic,
    iban,
    sanctionsStatus,
    status: 'PENDING_APPROVAL',
    makerId: params.actor.id,
    makerName: params.actor.name,
    approvalRequestId: null,
    createdAt: now,
    updatedAt: now,
  };

  beneficiaries.unshift(beneficiary);

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'BENEFICIARY',
    action: 'ACTIVATE_BENEFICIARY',
    entityId: beneficiary.id,
    summary: `Onboard allowlist beneficiary "${beneficiary.name}" (${beneficiary.country}/${beneficiary.currency} · ${beneficiary.bic})`,
    amount: 0,
    currency: beneficiary.currency,
    amountUsdEq: sanctionsStatus === 'REVIEW' ? 60000 : 1000,
    payloadHash: computeCanonicalDomainHash('BENEFICIARY', beneficiary),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  beneficiary.approvalRequestId = approval.id;
  return { beneficiary, approval };
}

/**
 * REQ-P6-003: Dual-control beneficiary status toggle (Suspend or Reactivate).
 */
export function stageBeneficiaryStatusChange(params: {
  corporateId: string;
  actor: CorporateMember;
  beneficiaryId: string;
  action: 'SUSPEND' | 'ACTIVATE';
  correlationId: string;
}) {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot modify beneficiary allowlist status');
  }
  const ben = beneficiaries.find(
    (b) => b.id === params.beneficiaryId && b.corporateId === params.corporateId,
  );
  if (!ben) {
    throw new DomainHttpError(404, 'Beneficiary not found');
  }
  const approvalAction = params.action === 'SUSPEND' ? 'SUSPEND_BENEFICIARY' : 'ACTIVATE_BENEFICIARY';
  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'BENEFICIARY',
    action: approvalAction,
    entityId: ben.id,
    summary: `${params.action === 'SUSPEND' ? 'Suspend' : 'Reactivate'} beneficiary "${ben.name}" (${ben.iban})`,
    amount: 0,
    currency: ben.currency,
    amountUsdEq: 1000,
    payloadHash: computeCanonicalDomainHash('BENEFICIARY', ben),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  return { beneficiary: ben, approval };
}

/**
 * REQ-P6-004: Pre-submit Fee & FX Quote Locking.
 */
export function createLockedPaymentQuote(params: {
  corporateId: string;
  actorId?: string;
  fromAccountId: string;
  toCountry: string;
  type: PaymentOrder['type'];
  amount: number;
  chargeBearer: 'OUR' | 'SHA' | 'BEN';
}): PaymentQuote {
  const account = accounts.find(
    (a) => a.id === params.fromAccountId && a.corporateId === params.corporateId,
  );
  if (!account) {
    throw new DomainHttpError(400, 'Select a valid debit account for pricing quote');
  }
  const market = MARKETS.find((m) => m.code === params.toCountry.toUpperCase());
  if (!market) {
    throw new DomainHttpError(400, 'Unknown destination corridor');
  }

  const principalAmount=positiveMoney(params.amount,account.currency);

  const settlementCurrency = market.currency;
  const { targetAmount, rate } = convertCurrency(principalAmount, account.currency, settlementCurrency);
  const spreadBps = FX_RATES.find((r) => r.currency === settlementCurrency)?.spreadBps ?? 5;

  const isDomestic = params.type === 'DEMO_DOMESTIC' || account.country === market.code;
  const railFeeUsd = params.type === 'BILL_PAYMENT' ? 1.5 : params.type === 'PAYROLL_BATCH' ? 12 : isDomestic ? 2.5 : 18;
  const correspondentFeeUsd = !isDomestic && params.chargeBearer === 'OUR' ? 15 : 0;

  const usdPerSrc = FX_RATES.find((r) => r.currency === account.currency)?.usdPerUnit ?? 1;
  const railFee = roundMoney(railFeeUsd / usdPerSrc,account.currency);
  const correspondentFee = roundMoney(correspondentFeeUsd / usdPerSrc,account.currency);
  const totalFee = addMoney(railFee,correspondentFee,account.currency);

  const totalDebitAmount=debitTotal(principalAmount,totalFee,params.chargeBearer,account.currency);
  const netPrincipalSrc=params.chargeBearer==='BEN'?subtractMoney(principalAmount,totalFee,account.currency):principalAmount;
  if(netPrincipalSrc<=0)throw new DomainHttpError(400,'Amount must exceed beneficiary-paid fees');
  const beneficiaryReceivesAmount =
    params.chargeBearer === 'BEN'
      ? convertCurrency(netPrincipalSrc, account.currency, settlementCurrency).targetAmount
      : targetAmount;

  const quote: PaymentQuote = {
    quoteId: `qt-${crypto.randomUUID()}`,
    actorId:params.actorId,
    corporateId: params.corporateId,
    fromAccountId: account.id,
    toCountry: market.code,
    rail: params.type,
    chargeBearer: params.chargeBearer,
    principalAmount,
    sourceCurrency: account.currency,
    settlementCurrency,
    fxRate: rate,
    fxSpreadBps: spreadBps,
    railFee,
    correspondentFee,
    totalFee,
    totalDebitAmount,
    beneficiaryReceivesAmount,
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  };

  for(const [key,old] of lockedQuotes)if(Date.parse(old.expiresAt)<=Date.now())lockedQuotes.delete(key);
  if(lockedQuotes.size>=2000)throw new DomainHttpError(429,'Quote store is busy; try again later');
  lockedQuotes.set(`${params.corporateId}:${quote.quoteId}`, quote);
  return quote;
}

/**
 * REQ-P6-001 & Acceptance Criterion #3:
 * Parse and strictly validate EVERY employee payroll row BEFORE reserving funds in account-service.
 */
export function submitPayrollBatch(params: {
  corporateId: string;
  actor: CorporateMember;
  idempotencyKey: string;
  fromAccountId: string;
  batchReference: string;
  payPeriod: string;
  csvText: string;
  correlationId: string;
}): { batch: PayrollBatch; approval: ReturnType<typeof submitToApprovalEngine> } {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Active role cannot upload payroll batches');
  }

  const account = accounts.find(
    (a) => a.id === params.fromAccountId && a.corporateId === params.corporateId,
  );
  if (!account) {
    throw new DomainHttpError(400, 'Select a valid corporate payroll funding account');
  }
  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: account.id,
    permission: 'INITIATE_PAYMENT',
  });

  const rawLines = params.csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (rawLines.length === 0) {
    throw new DomainHttpError(400, 'Payroll CSV/SIF upload contains no employee rows');
  }

  const dataLines =
    rawLines[0].toLowerCase().includes('employee') || rawLines[0].toLowerCase().includes('iban')
      ? rawLines.slice(1)
      : rawLines;

  if (dataLines.length === 0 || dataLines.length > 500) {
    throw new DomainHttpError(400, 'Payroll batch must include between 1 and 500 employee rows');
  }

  const items: PayrollBatchItem[] = [];
  const rowErrors: string[] = [];

  for (let i = 0; i < dataLines.length; i++) {
    const cols = dataLines[i].split(',').map((c) => c.trim());
    const rowNum = i + 1;
    if (cols.length < 5) {
      rowErrors.push(`Row ${rowNum}: expected employeeId,employeeName,iban,bankCode,salaryAmount[,allowanceAmount]`);
      continue;
    }
    const [empId, empName, rawIban, bankCode, salaryRaw, allowanceRaw = '0'] = cols;
    const cleanIban = rawIban.toUpperCase().replace(/\s+/g, '');
    const salaryAmount = round2(Number(salaryRaw));
    const allowanceAmount = round2(Number(allowanceRaw || 0));
    const netPay = round2(salaryAmount + allowanceAmount);

    if (!empId || !empName) {
      rowErrors.push(`Row ${rowNum}: employee ID and name are required`);
      continue;
    }
    if (!IBAN_REGEX.test(cleanIban)) {
      rowErrors.push(`Row ${rowNum} (${empId}): invalid employee IBAN "${rawIban}"`);
      continue;
    }
    if (!Number.isFinite(salaryAmount) || salaryAmount <= 0 || !Number.isFinite(allowanceAmount) || allowanceAmount < 0) {
      rowErrors.push(`Row ${rowNum} (${empId}): invalid salary or allowance amount`);
      continue;
    }

    items.push({
      employeeId: empId,
      employeeName: empName,
      iban: cleanIban,
      bankCode: bankCode.toUpperCase() || 'CIBNAEAD',
      salaryAmount,
      allowanceAmount,
      netPay,
      status: 'VALIDATED',
    });
  }

  if (rowErrors.length > 0) {
    throw new DomainHttpError(
      400,
      `Payroll validation failed before fund reservation: ${rowErrors.slice(0, 3).join('; ')}`,
    );
  }

  const totalAmount = round2(items.reduce((sum, item) => sum + item.netPay, 0));
  const batchReference =
    params.batchReference.trim().toUpperCase() || `WPS-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const payPeriod = params.payPeriod.trim() || '2026-11';

  const requestDigest = computePayloadHash({
    fromAccountId: account.id,
    batchReference,
    payPeriod,
    items,
  });
  const scopedKey = `${params.corporateId}:PAYROLL:${params.idempotencyKey}`;
  const replay = idempotencyDigests.get(scopedKey);
  if (replay) {
    if (replay.digest !== requestDigest) {
      throw new DomainHttpError(409, 'Idempotency key already used for a different payroll batch payload');
    }
    return replay.response as { batch: PayrollBatch; approval: ReturnType<typeof submitToApprovalEngine> };
  }

  // Reserve total amount ONLY after every employee row validated cleanly
  reservePaymentHoldAtomic({
    corporateId: params.corporateId,
    actor: params.actor,
    fromAccountId: account.id,
    amount: totalAmount,
  });

  const sifLines = items.map(
    (it) =>
      `EDR,${it.employeeId},${it.bankCode},${it.iban},${payPeriod},${it.salaryAmount.toFixed(2)},${it.allowanceAmount.toFixed(2)},${it.netPay.toFixed(2)}`,
  );
  const sifChecksum = crypto.createHash('sha256').update(sifLines.join('\n')).digest('hex');

  const now = new Date().toISOString();
  const batch: PayrollBatch = {
    id: `payr-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    idempotencyKey: params.idempotencyKey,
    batchReference,
    payPeriod,
    fromAccountId: account.id,
    currency: account.currency,
    totalAmount,
    employeeCount: items.length,
    sifFileName: `${batchReference}_WPS.SIF`,
    sifChecksum,
    status: 'PENDING_APPROVAL',
    items,
    makerId: params.actor.id,
    makerName: params.actor.name,
    approvalRequestId: null,
    createdAt: now,
    updatedAt: now,
  };

  payrollBatches.unshift(batch);

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'PAYROLL_BATCH',
    action: 'EXECUTE_PAYROLL',
    entityId: batch.id,
    sourceAccountId: account.id,
    summary: `WPS Payroll ${batch.batchReference} (${batch.employeeCount} employees · ${totalAmount.toLocaleString()} ${account.currency})`,
    amount: totalAmount,
    currency: account.currency,
    amountUsdEq: toUsdEquivalent(totalAmount, account.currency),
    payloadHash: computeCanonicalDomainHash('PAYROLL_BATCH', batch),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  batch.approvalRequestId = approval.id;
  const response = { batch, approval };
  idempotencyDigests.set(scopedKey, { digest: requestDigest, response });
  return response;
}

/**
 * REQ-P6-001: Regional Bill Payments (SADAD / DEWA / Tax Authorities).
 */
export function submitBillPayment(params: {
  corporateId: string;
  actor: CorporateMember;
  idempotencyKey: string;
  fromAccountId: string;
  billerCode: string;
  subscriberAccount: string;
  amount: number;
  correlationId: string;
}): { billPayment: BillPaymentOrder; approval: ReturnType<typeof submitToApprovalEngine> } {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Active role cannot initiate regional bill payments');
  }

  const account = accounts.find(
    (a) => a.id === params.fromAccountId && a.corporateId === params.corporateId,
  );
  if (!account) {
    throw new DomainHttpError(400, 'Select a valid corporate debit account');
  }
  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: account.id,
    permission: 'INITIATE_PAYMENT',
  });

  const biller = sadadBillers.find((b) => b.billerCode === params.billerCode.trim().toUpperCase());
  if (!biller) {
    throw new DomainHttpError(400, 'Select a registered regional SADAD / tax biller');
  }
  const subscriberAccount = params.subscriberAccount.trim();
  const amount = round2(Number(params.amount));
  if (!subscriberAccount || subscriberAccount.length < 4 || !Number.isFinite(amount) || amount <= 0) {
    throw new DomainHttpError(400, 'Provide valid subscriber/tax account reference and positive amount');
  }

  const requestDigest = computePayloadHash({
    fromAccountId: account.id,
    billerCode: biller.billerCode,
    subscriberAccount,
    amount,
  });
  const scopedKey = `${params.corporateId}:BILL:${params.idempotencyKey}`;
  const replay = idempotencyDigests.get(scopedKey);
  if (replay) {
    if (replay.digest !== requestDigest) {
      throw new DomainHttpError(409, 'Idempotency key already used for different bill payment data');
    }
    return replay.response as { billPayment: BillPaymentOrder; approval: ReturnType<typeof submitToApprovalEngine> };
  }

  reservePaymentHoldAtomic({
    corporateId: params.corporateId,
    actor: params.actor,
    fromAccountId: account.id,
    amount,
  });

  const now = new Date().toISOString();
  const billPayment: BillPaymentOrder = {
    id: `bill-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    idempotencyKey: params.idempotencyKey,
    billerCode: biller.billerCode,
    billerName: biller.billerName,
    subscriberAccount,
    fromAccountId: account.id,
    amount,
    currency: account.currency,
    status: 'PENDING_APPROVAL',
    makerId: params.actor.id,
    makerName: params.actor.name,
    approvalRequestId: null,
    createdAt: now,
    updatedAt: now,
  };

  billPayments.unshift(billPayment);

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'BILL_PAYMENT',
    action: 'EXECUTE_BILL_PAYMENT',
    entityId: billPayment.id,
    sourceAccountId: account.id,
    summary: `Bill Payment ${biller.billerCode} (${subscriberAccount}) — ${amount.toLocaleString()} ${account.currency}`,
    amount,
    currency: account.currency,
    amountUsdEq: toUsdEquivalent(amount, account.currency),
    payloadHash: computeCanonicalDomainHash('BILL_PAYMENT', billPayment),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  billPayment.approvalRequestId = approval.id;
  const response = { billPayment, approval };
  idempotencyDigests.set(scopedKey, { digest: requestDigest, response });
  return response;
}

/**
 * REQ-P6-006: Clearing callback handler for deferred payments held in SENT_TO_CBA.
 */
export function applyPaymentClearingCallback(params: {
  corporateId: string;
  actor: Pick<CorporateMember,'id'|'name'>;
  paymentId: string;
  outcome: 'SETTLED' | 'FAILED';
  clearingReference?: string;
  correlationId: string;
  simulated?: boolean;
}): PaymentOrder {
  const payment = payments.find(
    (p) => p.id === params.paymentId && p.corporateId === params.corporateId,
  );
  if (!payment) {
    throw new DomainHttpError(404, 'Payment order not found');
  }
  if (payment.status !== 'SENT_TO_CBA') {
    throw new DomainHttpError(409, `Payment ${payment.id} is in status ${payment.status}, not awaiting clearing callback`);
  }

  const now = new Date().toISOString();
  const totalDebit=debitTotal(payment.amount,payment.feeAmount??0,payment.chargeBearer,payment.currency);
  const account = accounts.find((a) => a.id === payment.fromAccountId);

  if (!account||account.corporateId!==payment.corporateId||account.currency!==payment.currency||account.holdAmount<totalDebit)throw new DomainHttpError(409,'Clearing source hold is inconsistent');
  if (params.outcome === 'SETTLED') {
    if (account) {
      account.holdAmount = Math.max(0,subtractMoney(account.holdAmount,totalDebit,account.currency));
      account.ledgerBalance = subtractMoney(account.ledgerBalance,totalDebit,account.currency);
      account.version += 1;
      account.updatedAt = now;
      ledgerEntries.unshift({id:crypto.randomUUID(),corporateId:payment.corporateId,accountId:account.id,virtualAccountId:payment.fromVirtualAccountId??null,
        entryGroupId:payment.id,direction:'DEBIT',amount:totalDebit,currency:payment.currency,balanceAfter:account.ledgerBalance,reference:payment.id.toUpperCase(),
        description:params.simulated?'Synthetic clearing settlement':'Clearing settlement',createdAt:now});
    }
    payment.status = 'SETTLED';
    payment.cbaDispatchRef = params.clearingReference?.trim() || payment.cbaDispatchRef;
    payment.stateHistory = [
      ...(payment.stateHistory ?? []),
      {
        state: 'SETTLED',
        at: now,
        note: `${params.simulated?'Sandbox':'Core bank'} clearing confirmation (${payment.cbaDispatchRef ?? 'CBA'})`,
      },
    ];
  } else {
    if (account) {
      account.holdAmount = Math.max(0,subtractMoney(account.holdAmount,totalDebit,account.currency));
      account.availableBalance = addMoney(account.availableBalance,totalDebit,account.currency);
      account.version += 1;
      account.updatedAt = now;
    }
    if(payment.fromVirtualAccountId){
      const vam=virtualAccounts.find(v=>v.id===payment.fromVirtualAccountId&&v.corporateId===payment.corporateId);
      if(vam){vam.allocatedBalance=addMoney(vam.allocatedBalance,payment.amount,payment.currency);vam.version=(vam.version??1)+1;}
    }
    payment.status = 'FAILED';
    payment.stateHistory = [
      ...(payment.stateHistory ?? []),
      {
        state: 'FAILED',
        at: now,
        note: 'Clearing failure; reserved funds returned to available balance',
      },
    ];
  }

  payment.updatedAt = now;
  const matchedPosting = cbaPostings.find(
    (c) => c.corporateId === params.corporateId && c.paymentId === payment.id,
  );
  if (matchedPosting) {
    matchedPosting.reconciliationStatus = params.outcome === 'SETTLED' ? 'MATCHED' : 'FAILED';
    matchedPosting.reconciledAt = now;
  }

  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: params.outcome === 'SETTLED' ? 'CBA_CLEARING_SETTLED' : 'CBA_CLEARING_FAILED',
    resourceType: 'PAYMENT',
    resourceId: payment.id,
    correlationId: params.correlationId,
    afterPayload: { status: payment.status, cbaDispatchRef: payment.cbaDispatchRef },
    summary: `Payment ${payment.id} clearing callback -> ${payment.status}`,
  });

  emitCorporateNotification({
    corporateId: params.corporateId,
    targetRole: 'MAKER',
    category: 'SETTLEMENT',
    severity: params.outcome === 'SETTLED' ? 'INFO' : 'CRITICAL',
    title: `Clearing ${params.outcome}: ${payment.beneficiaryName}`,
    message: `${payment.amount.toLocaleString()} ${payment.currency} (${payment.cbaDispatchRef ?? payment.id}) -> ${payment.status}`,
    resourceType: 'PAYMENT',
    resourceId: payment.id,
    correlationId: params.correlationId,
  });

  return payment;
}
