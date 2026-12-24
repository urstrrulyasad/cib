import { roundMoney,addMoney,subtractMoney } from './money.ts';
import crypto from 'node:crypto';
import {
  computeCanonicalDomainHash,
  DomainHttpError,
  recordAuditEvent,
  submitToApprovalEngine,
} from './approval-engine.ts';
import { assertAccountPermission, isMemberSnapshotRevoked } from './corporate-admin-service.ts';
import {
  accounts,
  ledgerEntries,
  receivableInvoices,
  toUsdEquivalent,
  virtualAccounts,
} from './store.ts';
import type {
  Account,
  CorporateMember,
  LedgerEntry,
  ReceivableInvoice,
  VirtualAccount,
} from './types.ts';

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function matchesWildcardTag(pattern: string, reference: string): boolean {
  const cleanPattern = pattern.trim().toUpperCase();
  const cleanRef = reference.trim().toUpperCase();
  if (!cleanPattern || !cleanRef) return false;
  if (cleanPattern === cleanRef) return true;
  if (cleanPattern.endsWith('*')) {
    const prefix = cleanPattern.slice(0, -1);
    return prefix.length > 0 && cleanRef.startsWith(prefix);
  }
  return cleanRef.includes(cleanPattern);
}

/**
 * REQ-P5-007: Return physical accounts where the actor holds VIEW_BALANCE entitlement.
 */
export function getEntitledAccounts(corporateId: string, actor: CorporateMember): Account[] {
  if (isMemberSnapshotRevoked(corporateId, actor.id)) {
    throw new DomainHttpError(403, 'Entitlement snapshot revoked; re-authentication required');
  }
  return accounts.filter((acc) => {
    if (acc.corporateId !== corporateId) return false;
    try {
      assertAccountPermission({
        corporateId,
        actor,
        accountId: acc.id,
        permission: 'VIEW_BALANCE',
      });
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * REQ-P5-002: Sum of allocated balances across all non-CLOSED VAMs linked to a physical master account.
 */
export function getCumulativeVamAllocatedBalance(
  corporateId: string,
  masterAccountId: string,
): number {
  const sum = virtualAccounts
    .filter(
      (v) =>
        v.corporateId === corporateId &&
        v.masterAccountId === masterAccountId &&
        v.status !== 'CLOSED',
    )
    .reduce((acc, v) => acc + v.allocatedBalance, 0);
  return round2(sum);
}

/**
 * REQ-P5-002 & Acceptance Criterion #1:
 * Multi-level VAM creation with strict cumulative liquidity invariant against master availableBalance.
 */
export function provisionVirtualAccount(params: {
  corporateId: string;
  actor: CorporateMember;
  masterAccountId: string;
  parentVirtualId: string | null;
  name: string;
  businessUnit: string;
  autoReconcileTag: string;
  allocatedBalance: number;
  correlationId: string;
}): VirtualAccount {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot create virtual account structures');
  }

  const master = accounts.find(
    (a) => a.id === params.masterAccountId && a.corporateId === params.corporateId,
  );
  if (!master) {
    throw new DomainHttpError(400, 'Select a valid physical master account');
  }

  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: master.id,
    permission: 'MANAGE_VAM',
  });

  if (params.parentVirtualId) {
    const parentVam = virtualAccounts.find(
      (v) => v.id === params.parentVirtualId && v.corporateId === params.corporateId,
    );
    if (!parentVam) {
      throw new DomainHttpError(400, 'Parent virtual node does not exist in this corporate');
    }
    if (parentVam.masterAccountId !== master.id) {
      throw new DomainHttpError(
        409,
        'Parent virtual node must belong to the same physical master account',
      );
    }
    if (parentVam.status === 'CLOSED' || parentVam.status === 'CLOSE_PENDING') {
      throw new DomainHttpError(409, 'Cannot attach a child node under a closed or closing virtual IBAN');
    }
  }

  const name = params.name.trim();
  const businessUnit = params.businessUnit.trim();
  const autoReconcileTag = params.autoReconcileTag.trim() || 'AR-AUTO-*';
  const allocatedBalance = Math.max(0, round2(Number(params.allocatedBalance) || 0));

  if (!name || name.length > 80 || !businessUnit) {
    throw new DomainHttpError(400, 'Provide valid virtual account name and business unit');
  }

  // Cumulative VAM liquidity invariant across ALL active/pending nodes on this master
  const existingCumulative = getCumulativeVamAllocatedBalance(params.corporateId, master.id);
  const projectedCumulative = round2(existingCumulative + allocatedBalance);
  if (projectedCumulative > master.availableBalance) {
    throw new DomainHttpError(
      409,
      `VAM cumulative liquidity invariant violation: existing allocations (${existingCumulative.toLocaleString()} ${master.currency}) + requested (${allocatedBalance.toLocaleString()} ${master.currency}) exceed master available balance (${master.availableBalance.toLocaleString()} ${master.currency}).`,
    );
  }

  const randomDigits = Math.floor(10000000 + Math.random() * 89999999);
  const vam: VirtualAccount = {
    id: `vam-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    masterAccountId: master.id,
    parentVirtualId: params.parentVirtualId || null,
    virtualIban: `${master.country}91033999${randomDigits}`,
    name,
    businessUnit,
    currency: master.currency,
    allocatedBalance,
    autoReconcileTag,
    status: allocatedBalance > 0 ? 'PENDING_APPROVAL' : 'ACTIVE',
    version: 1,
    createdAt: new Date().toISOString(),
  };

  virtualAccounts.unshift(vam);

  if (vam.status === 'PENDING_APPROVAL') {
    submitToApprovalEngine({
      corporateId: params.corporateId,
      domain: 'VAM_STRUCTURE',
      action: 'ACTIVATE_VAM',
      entityId: vam.id,
      sourceAccountId: master.id,
      summary: `Activate funded Virtual IBAN "${vam.name}" (${allocatedBalance.toLocaleString()} ${vam.currency})`,
      amount: allocatedBalance,
      currency: vam.currency,
      amountUsdEq: toUsdEquivalent(allocatedBalance, vam.currency),
      payloadHash: computeCanonicalDomainHash('VAM_STRUCTURE', vam),
      maker: params.actor,
      correlationId: params.correlationId,
    });
  } else {
    recordAuditEvent({
      corporateId: params.corporateId,
      actorId: params.actor.id,
      actorName: params.actor.name,
      action: 'VAM_CREATED',
      resourceType: 'VAM_STRUCTURE',
      resourceId: vam.id,
      correlationId: params.correlationId,
      summary: `Created Virtual IBAN ${vam.virtualIban} (${vam.name})${
        vam.parentVirtualId ? ` under parent ${vam.parentVirtualId}` : ''
      }`,
    });
  }

  return vam;
}

/**
 * REQ-P5-002: Close a Virtual Account node.
 * Zero-balance childless nodes close immediately; funded nodes route through Approval Engine.
 */
export function requestCloseVirtualAccount(params: {
  corporateId: string;
  actor: CorporateMember;
  virtualAccountId: string;
  correlationId: string;
}): { virtualAccount: VirtualAccount; approvalId: string | null } {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot close virtual account structures');
  }

  const vam = virtualAccounts.find(
    (v) => v.id === params.virtualAccountId && v.corporateId === params.corporateId,
  );
  if (!vam) {
    throw new DomainHttpError(404, 'Virtual account not found');
  }
  if (vam.status === 'CLOSED' || vam.status === 'CLOSE_PENDING') {
    throw new DomainHttpError(409, `Virtual account is already ${vam.status.toLowerCase()}`);
  }

  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: vam.masterAccountId,
    permission: 'MANAGE_VAM',
  });

  const openChildren = virtualAccounts.filter(
    (v) =>
      v.corporateId === params.corporateId &&
      v.parentVirtualId === vam.id &&
      v.status !== 'CLOSED',
  );
  if (openChildren.length > 0) {
    throw new DomainHttpError(
      409,
      `Cannot close virtual node "${vam.name}" while ${openChildren.length} child node(s) remain active or pending`,
    );
  }

  if (vam.allocatedBalance <= 0) {
    vam.status = 'CLOSED';
    vam.version = (vam.version ?? 1) + 1;
    recordAuditEvent({
      corporateId: params.corporateId,
      actorId: params.actor.id,
      actorName: params.actor.name,
      action: 'VAM_CLOSED',
      resourceType: 'VAM_STRUCTURE',
      resourceId: vam.id,
      correlationId: params.correlationId,
      summary: `Closed zero-balance Virtual IBAN ${vam.virtualIban} (${vam.name})`,
    });
    return { virtualAccount: vam, approvalId: null };
  }

  vam.status = 'CLOSE_PENDING';
  vam.version = (vam.version ?? 1) + 1;
  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'VAM_STRUCTURE',
    action: 'CLOSE_VAM',
    entityId: vam.id,
    sourceAccountId: vam.masterAccountId,
    summary: `Close funded Virtual IBAN "${vam.name}" (${vam.allocatedBalance.toLocaleString()} ${vam.currency} release)`,
    amount: vam.allocatedBalance,
    currency: vam.currency,
    amountUsdEq: toUsdEquivalent(vam.allocatedBalance, vam.currency),
    payloadHash: computeCanonicalDomainHash('VAM_STRUCTURE', vam),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  return { virtualAccount: vam, approvalId: approval.id };
}

/**
 * REQ-P5-003: Atomic pessimistic/optimistic reservation hold on master account (+ optional VAM sub-allocation).
 * Executes synchronously without await points so concurrent payment requests cannot overdraw.
 */
export function reservePaymentHoldAtomic(params: {
  corporateId: string;
  actor: CorporateMember;
  fromAccountId: string;
  fromVirtualAccountId?: string | null;
  amount: number;
  feeAmount?: number;
  expectedVersion?: number;
}): { account: Account; virtualAccount: VirtualAccount | null } {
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

  if (
    typeof params.expectedVersion === 'number' &&
    Number.isFinite(params.expectedVersion) &&
    params.expectedVersion !== account.version
  ) {
    throw new DomainHttpError(
      409,
      `Optimistic version conflict on ${account.name}: expected v${params.expectedVersion}, found v${account.version}. Refresh balances and retry.`,
    );
  }

  let sourceVam: VirtualAccount | null = null;
  if (params.fromVirtualAccountId) {
    sourceVam =
      virtualAccounts.find(
        (v) => v.id === params.fromVirtualAccountId && v.corporateId === params.corporateId,
      ) ?? null;
    if (!sourceVam) {
      throw new DomainHttpError(400, 'Selected debit Virtual IBAN does not exist');
    }
    if (sourceVam.masterAccountId !== account.id) {
      throw new DomainHttpError(
        409,
        'Selected Virtual IBAN does not map to the chosen physical master account',
      );
    }
    if (sourceVam.status !== 'ACTIVE') {
      throw new DomainHttpError(
        409,
        `Virtual IBAN ${sourceVam.virtualIban} is ${sourceVam.status} and cannot originate payments`,
      );
    }
    assertAccountPermission({
      corporateId: params.corporateId,
      actor: params.actor,
      accountId: sourceVam.id,
      permission: 'INITIATE_PAYMENT',
    });
    if (sourceVam.allocatedBalance < params.amount) {
      throw new DomainHttpError(
        400,
        `Insufficient VAM sub-allocation in ${sourceVam.name} (${sourceVam.allocatedBalance.toLocaleString()} ${sourceVam.currency} allocated)`,
      );
    }
  }

  const feeAmount = Math.max(0,roundMoney(Number(params.feeAmount)||0,account.currency));
  const totalMasterHold=addMoney(params.amount,feeAmount,account.currency);

  if (account.availableBalance < totalMasterHold) {
    throw new DomainHttpError(
      400,
      `Insufficient available balance in ${account.name} (${account.availableBalance.toLocaleString()} ${account.currency} available; requires ${totalMasterHold.toLocaleString()} ${account.currency})`,
    );
  }

  const now = new Date().toISOString();
  account.availableBalance=subtractMoney(account.availableBalance,totalMasterHold,account.currency);
  account.holdAmount=addMoney(account.holdAmount,totalMasterHold,account.currency);
  account.version += 1;
  account.updatedAt = now;

  if (sourceVam) {
    sourceVam.allocatedBalance=subtractMoney(sourceVam.allocatedBalance,params.amount,account.currency);
    sourceVam.version = (sourceVam.version ?? 1) + 1;
  }

  return { account, virtualAccount: sourceVam };
}

/**
 * Register an open receivable invoice anchored to an active/pending VAM for auto-reconciliation.
 */
export function createReceivableInvoice(params: {
  corporateId: string;
  actor: CorporateMember;
  virtualAccountId: string;
  invoiceNumber: string;
  customerName: string;
  expectedAmount: number;
  dueDate: string;
  correlationId: string;
}): ReceivableInvoice {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot register receivable invoices');
  }

  const vam = virtualAccounts.find(
    (v) => v.id === params.virtualAccountId && v.corporateId === params.corporateId,
  );
  if (!vam || vam.status === 'CLOSED') {
    throw new DomainHttpError(400, 'Select an active Virtual IBAN for invoice matching');
  }

  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: vam.masterAccountId,
    permission: 'MANAGE_VAM',
  });

  const invoiceNumber = params.invoiceNumber.trim().toUpperCase();
  const customerName = params.customerName.trim();
  const expectedAmount = round2(Number(params.expectedAmount));
  const dueDate = params.dueDate.trim() || '2026-12-31';

  if (!invoiceNumber || !customerName || !Number.isFinite(expectedAmount) || expectedAmount <= 0) {
    throw new DomainHttpError(400, 'Provide valid invoice number, customer name, and positive expected amount');
  }

  const duplicate = receivableInvoices.some(
    (inv) => inv.corporateId === params.corporateId && inv.invoiceNumber === invoiceNumber,
  );
  if (duplicate) {
    throw new DomainHttpError(409, `Invoice ${invoiceNumber} already exists`);
  }

  const invoice: ReceivableInvoice = {
    id: `inv-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    virtualAccountId: vam.id,
    invoiceNumber,
    customerName,
    currency: vam.currency,
    expectedAmount,
    paidAmount: 0,
    status: 'OPEN',
    matchedEntryId: null,
    dueDate,
    reconciledAt: null,
    createdAt: new Date().toISOString(),
  };

  receivableInvoices.unshift(invoice);

  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'RECEIVABLE_INVOICE_REGISTERED',
    resourceType: 'RECEIVABLE_INVOICE',
    resourceId: invoice.id,
    correlationId: params.correlationId,
    summary: `Registered receivable ${invoice.invoiceNumber} (${expectedAmount.toLocaleString()} ${invoice.currency}) against ${vam.virtualIban}`,
  });

  return invoice;
}

/**
 * REQ-P5-004: Post inbound collection to a Virtual IBAN, credit master physical + VAM balances,
 * write a balanced double-entry ledger row, and auto-reconcile matching receivable invoices.
 */
export function postReceivableCredit(params: {
  corporateId: string;
  actor: CorporateMember;
  virtualAccountId: string;
  amount: number;
  reference: string;
  description: string;
  correlationId: string;
}): {
  entry: LedgerEntry;
  account: Account;
  virtualAccount: VirtualAccount;
  matchedInvoice: ReceivableInvoice | null;
} {
  if (!['MAKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot record inbound VAM receivable collections');
  }

  const vam = virtualAccounts.find(
    (v) => v.id === params.virtualAccountId && v.corporateId === params.corporateId,
  );
  if (!vam) {
    throw new DomainHttpError(404, 'Virtual account not found');
  }
  if (vam.status !== 'ACTIVE') {
    throw new DomainHttpError(409, `Virtual account ${vam.virtualIban} must be ACTIVE to receive collections`);
  }

  const master = accounts.find(
    (a) => a.id === vam.masterAccountId && a.corporateId === params.corporateId,
  );
  if (!master) {
    throw new DomainHttpError(404, 'Master physical account not found for virtual IBAN');
  }

  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: master.id,
    permission: 'MANAGE_VAM',
  });

  const amount = round2(Number(params.amount));
  const reference = params.reference.trim().toUpperCase();
  const description =
    params.description.trim() || `Inbound VAM collection via ${vam.virtualIban}`;

  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
    throw new DomainHttpError(400, 'Collection amount must be positive and up to 10,000,000');
  }
  if (!reference) {
    throw new DomainHttpError(400, 'Provide a remittance/invoice reference for auto-reconciliation');
  }

  const now = new Date().toISOString();
  master.ledgerBalance = round2(master.ledgerBalance + amount);
  master.availableBalance = round2(master.availableBalance + amount);
  master.version += 1;
  master.updatedAt = now;

  vam.allocatedBalance = round2(vam.allocatedBalance + amount);
  vam.version = (vam.version ?? 1) + 1;

  const entry: LedgerEntry = {
    id: `led-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    accountId: master.id,
    virtualAccountId: vam.id,
    entryGroupId: `grp-${crypto.randomUUID().slice(0, 8)}`,
    direction: 'CREDIT',
    amount,
    currency: master.currency,
    balanceAfter: master.ledgerBalance,
    reference,
    description,
    createdAt: now,
  };
  ledgerEntries.unshift(entry);

  // Auto-reconcile exact invoice number first, or wildcard tag match against open invoices on this VAM
  let matchedInvoice =
    receivableInvoices.find(
      (inv) =>
        inv.corporateId === params.corporateId &&
        inv.virtualAccountId === vam.id &&
        inv.status !== 'RECONCILED' &&
        inv.invoiceNumber.toUpperCase() === reference,
    ) ?? null;

  if (!matchedInvoice && matchesWildcardTag(vam.autoReconcileTag, reference)) {
    matchedInvoice =
      receivableInvoices.find(
        (inv) =>
          inv.corporateId === params.corporateId &&
          inv.virtualAccountId === vam.id &&
          inv.status !== 'RECONCILED' &&
          matchesWildcardTag(vam.autoReconcileTag, inv.invoiceNumber),
      ) ?? null;
  }

  if (matchedInvoice) {
    matchedInvoice.paidAmount = round2(matchedInvoice.paidAmount + amount);
    matchedInvoice.matchedEntryId = entry.id;
    if (matchedInvoice.paidAmount >= matchedInvoice.expectedAmount) {
      matchedInvoice.status = 'RECONCILED';
      matchedInvoice.reconciledAt = now;
    } else {
      matchedInvoice.status = 'PARTIAL';
    }
  }

  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: matchedInvoice ? 'RECEIVABLE_AUTO_RECONCILED' : 'VAM_COLLECTION_POSTED',
    resourceType: 'LEDGER_ENTRY',
    resourceId: entry.id,
    correlationId: params.correlationId,
    summary: matchedInvoice
      ? `Credited ${amount.toLocaleString()} ${master.currency} to ${vam.virtualIban}; invoice ${matchedInvoice.invoiceNumber} -> ${matchedInvoice.status}`
      : `Credited ${amount.toLocaleString()} ${master.currency} to ${vam.virtualIban} (ref ${reference})`,
  });

  return { entry, account: master, virtualAccount: vam, matchedInvoice };
}

/**
 * REQ-P5-005 & REQ-P5-007: Query entitled ledger statements + VAM balance roll-up.
 */
export function queryAccountStatements(params: {
  corporateId: string;
  actor: CorporateMember;
  accountId?: string;
  virtualAccountId?: string;
  fromDate?: string;
  toDate?: string;
  q?: string;
}): {
  entitledAccounts: Account[];
  entries: LedgerEntry[];
  vamRollup: Array<{
    vamId: string;
    name: string;
    virtualIban: string;
    masterAccountId: string;
    parentVirtualId: string | null;
    currency: string;
    allocatedBalance: number;
    creditsTotal: number;
    debitsTotal: number;
    status: VirtualAccount['status'];
  }>;
  summary: {
    totalCredits: number;
    totalDebits: number;
    netFlow: number;
    entryCount: number;
  };
} {
  const entitledAccounts = getEntitledAccounts(params.corporateId, params.actor);
  const entitledIds = new Set(entitledAccounts.map((a) => a.id));

  if (params.accountId) {
    const requested = accounts.find(
      (a) => a.id === params.accountId && a.corporateId === params.corporateId,
    );
    if (!requested) {
      throw new DomainHttpError(404, 'Requested account not found');
    }
    assertAccountPermission({
      corporateId: params.corporateId,
      actor: params.actor,
      accountId: requested.id,
      permission: 'VIEW_BALANCE',
    });
  }

  const fromMs = params.fromDate ? Date.parse(params.fromDate) : null;
  const toMs = params.toDate ? Date.parse(`${params.toDate}T23:59:59.999Z`) : null;
  const search = params.q?.trim().toLowerCase() ?? '';

  const filtered = ledgerEntries.filter((e) => {
    if (e.corporateId !== params.corporateId) return false;
    if (!entitledIds.has(e.accountId)) return false;
    if (params.accountId && e.accountId !== params.accountId) return false;
    if (params.virtualAccountId && e.virtualAccountId !== params.virtualAccountId) return false;
    const createdMs = Date.parse(e.createdAt);
    if (fromMs !== null && Number.isFinite(fromMs) && createdMs < fromMs) return false;
    if (toMs !== null && Number.isFinite(toMs) && createdMs > toMs) return false;
    if (
      search &&
      !e.reference.toLowerCase().includes(search) &&
      !e.description.toLowerCase().includes(search)
    ) {
      return false;
    }
    return true;
  });

  const totalCredits = round2(
    filtered.filter((e) => e.direction === 'CREDIT').reduce((sum, e) => sum + e.amount, 0),
  );
  const totalDebits = round2(
    filtered.filter((e) => e.direction === 'DEBIT').reduce((sum, e) => sum + e.amount, 0),
  );

  const corpVams = virtualAccounts.filter(
    (v) =>
      v.corporateId === params.corporateId &&
      entitledIds.has(v.masterAccountId) &&
      (!params.accountId || v.masterAccountId === params.accountId),
  );

  const vamRollup = corpVams.map((v) => {
    const vamEntries = filtered.filter((e) => e.virtualAccountId === v.id);
    const creditsTotal = round2(
      vamEntries.filter((e) => e.direction === 'CREDIT').reduce((s, e) => s + e.amount, 0),
    );
    const debitsTotal = round2(
      vamEntries.filter((e) => e.direction === 'DEBIT').reduce((s, e) => s + e.amount, 0),
    );
    return {
      vamId: v.id,
      name: v.name,
      virtualIban: v.virtualIban,
      masterAccountId: v.masterAccountId,
      parentVirtualId: v.parentVirtualId,
      currency: v.currency,
      allocatedBalance: v.allocatedBalance,
      creditsTotal,
      debitsTotal,
      status: v.status,
    };
  });

  return {
    entitledAccounts,
    entries: filtered,
    vamRollup,
    summary: {
      totalCredits,
      totalDebits,
      netFlow: round2(totalCredits - totalDebits),
      entryCount: filtered.length,
    },
  };
}

/**
 * REQ-P5-005 & REQ-P5-007: Export entitled account statement as ISO 20022 camt.053.001.08 XML or SWIFT MT940.
 */
export function exportAccountStatement(params: {
  corporateId: string;
  actor: CorporateMember;
  accountId: string;
  fromDate?: string;
  toDate?: string;
  format: 'camt053' | 'mt940';
}): { contentType: string; filename: string; body: string } {
  const account = accounts.find(
    (a) => a.id === params.accountId && a.corporateId === params.corporateId,
  );
  if (!account) {
    throw new DomainHttpError(404, 'Account not found for statement export');
  }

  assertAccountPermission({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: account.id,
    permission: 'VIEW_BALANCE',
  });

  const { entries, summary } = queryAccountStatements({
    corporateId: params.corporateId,
    actor: params.actor,
    accountId: account.id,
    fromDate: params.fromDate,
    toDate: params.toDate,
  });

  const todayIso = new Date().toISOString();
  const safeCode = account.accountNumber.replace(/[^a-zA-Z0-9_-]/g, '');

  if (params.format === 'mt940') {
    const dateYYMMDD = todayIso.slice(2, 10).replace(/-/g, '');
    const openingBal = round2(account.ledgerBalance - summary.netFlow);
    const fmtMtAmount = (amt: number) => Math.abs(amt).toFixed(2).replace('.', ',');
    const lines = [
      `:20:STMT-${safeCode}-${dateYYMMDD}`,
      `:25:${account.iban}`,
      `:28C:00001/001`,
      `:60F:${openingBal >= 0 ? 'C' : 'D'}${dateYYMMDD}${account.currency}${fmtMtAmount(openingBal)}`,
    ];

    for (const entry of entries) {
      const entryDate = entry.createdAt.slice(2, 10).replace(/-/g, '');
      const dcMark = entry.direction === 'CREDIT' ? 'C' : 'D';
      const refClean = entry.reference.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 16) || 'NOREF';
      lines.push(`:61:${entryDate}${dcMark}${fmtMtAmount(entry.amount)}NTRFNONREF//${refClean}`);
      lines.push(
        `:86:${entry.description.slice(0, 65)}${entry.virtualAccountId ? ` /VAM/${entry.virtualAccountId}` : ''}`,
      );
    }

    lines.push(
      `:62F:${account.ledgerBalance >= 0 ? 'C' : 'D'}${dateYYMMDD}${account.currency}${fmtMtAmount(account.ledgerBalance)}`,
    );
    lines.push(
      `:64:${account.availableBalance >= 0 ? 'C' : 'D'}${dateYYMMDD}${account.currency}${fmtMtAmount(account.availableBalance)}`,
    );

    return {
      contentType: 'text/plain; charset=utf-8',
      filename: `statement-${safeCode}.mt940.txt`,
      body: lines.join('\r\n') + '\r\n',
    };
  }

  const openingBalance = round2(account.ledgerBalance - summary.netFlow);
  const entryXml = entries
    .map(
      (entry) => `      <Ntry>
        <NtryRef>${escapeXml(entry.id)}</NtryRef>
        <Amt Ccy="${escapeXml(entry.currency)}">${entry.amount.toFixed(2)}</Amt>
        <CdtDbtInd>${entry.direction === 'CREDIT' ? 'CRDT' : 'DBIT'}</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><DtTm>${escapeXml(entry.createdAt)}</DtTm></BookgDt>
        <AcctSvcrRef>${escapeXml(entry.reference)}</AcctSvcrRef>
        <AddtlNtryInf>${escapeXml(entry.description)}${
          entry.virtualAccountId ? ` [VAM:${escapeXml(entry.virtualAccountId)}]` : ''
        }</AddtlNtryInf>
      </Ntry>`,
    )
    .join('\n');

  const xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt>
    <GrpHdr>
      <MsgId>${escapeXml(`CAMT053-${safeCode}-${Date.now()}`)}</MsgId>
      <CreDtTm>${escapeXml(todayIso)}</CreDtTm>
    </GrpHdr>
    <Stmt>
      <Id>${escapeXml(`STMT-${safeCode}`)}</Id>
      <CreDtTm>${escapeXml(todayIso)}</CreDtTm>
      <Acct>
        <Id><IBAN>${escapeXml(account.iban)}</IBAN></Id>
        <Ccy>${escapeXml(account.currency)}</Ccy>
        <Nm>${escapeXml(account.name)}</Nm>
        <Svcr><FinInstnId><BICFI>${escapeXml(account.bic)}</BICFI></FinInstnId></Svcr>
      </Acct>
      <Bal>
        <Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="${escapeXml(account.currency)}">${openingBalance.toFixed(2)}</Amt>
        <CdtDbtInd>${openingBalance >= 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd>
        <Dt><Dt>${escapeXml(todayIso.slice(0, 10))}</Dt></Dt>
      </Bal>
      <Bal>
        <Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="${escapeXml(account.currency)}">${account.ledgerBalance.toFixed(2)}</Amt>
        <CdtDbtInd>${account.ledgerBalance >= 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd>
        <Dt><Dt>${escapeXml(todayIso.slice(0, 10))}</Dt></Dt>
      </Bal>
      <Bal>
        <Tp><CdOrPrtry><Cd>CLAV</Cd></CdOrPrtry></Tp>
        <Amt Ccy="${escapeXml(account.currency)}">${account.availableBalance.toFixed(2)}</Amt>
        <CdtDbtInd>${account.availableBalance >= 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd>
        <Dt><Dt>${escapeXml(todayIso.slice(0, 10))}</Dt></Dt>
      </Bal>
${entryXml}
    </Stmt>
  </BkToCstmrStmt>
</Document>
`;

  return {
    contentType: 'application/xml; charset=utf-8',
    filename: `statement-${safeCode}.camt053.xml`,
    body: xmlBody,
  };
}
