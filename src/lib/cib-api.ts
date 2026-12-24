import { fetchApiJson } from './api-error';
import { createRequestIdentity, RequestIdentityUnavailableError } from './request-identity';
import type {
  Account,
  AccountPermission,
  AdminChangeProposal,
  AiRiskDossier,
  ApprovalDelegation,
  ApprovalDomain,
  ApprovalPolicy,
  ApprovalRequest,
  BeneficiaryRecord,
  BillPaymentOrder,
  BootstrapPayload,
  CopilotDraftProposal,
  Corporate,
  CorporateAdminOverview,
  CorporateMember,
  Department,
  FxConversionDeal,
  LedgerEntry,
  NotionalPool,
  NotionalPoolSimulationResult,
  ParsedPaymentDraft,
  PaymentOrder,
  PaymentQuote,
  PayrollBatch,
  PredictiveLiquidityResult,
  ReceivableInvoice,
  Role,
  StatementQueryResponse,
  SweepExecution,
  SweepRule,
  TradeAmendment,
  TradeClaim,
  TradeDocumentRecord,
  TradeFacilityLimit,
  TradeInstrument,
  TradeInstrumentSubType,
  VirtualAccount,
  WorkspacePayload,
} from './cib-types';

let inMemoryBffToken: string | null = null;

export function setBffSessionToken(token: string | null): void {
  inMemoryBffToken = token;
}

export function tenantHeaders(corporateId: string, actorId: string, extra: Record<string, string> = {}): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-corporate-id': corporateId,
    'x-actor-id': actorId,
    ...extra,
  };
  if (inMemoryBffToken) {
    headers['Authorization'] = `Bearer ${inMemoryBffToken}`;
  }
  return headers;
}

export async function issueBffSessionToken(
  corporateId: string,
  actorId: string,
): Promise<{ sessionToken: string; corporateId: string; actorId: string; role: string; expiresAt: string }> {
  const session = await fetchApiJson<{
    sessionToken: string;
    corporateId: string;
    actorId: string;
    role: string;
    expiresAt: string;
  }>('/api/bff/v1/session/issue', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ corporateId, actorId }),
  });
  setBffSessionToken(session.sessionToken);
  return session;
}

export function fetchBffTreasuryOverview(corporateId: string, actorId: string): Promise<unknown> {
  return fetchApiJson<unknown>('/api/bff/v1/treasury/overview', {
    headers: tenantHeaders(corporateId, actorId),
  });
}

export function fetchBootstrap(): Promise<BootstrapPayload> {
  return fetchApiJson<BootstrapPayload>('/api/cib/v1/bootstrap');
}

export function fetchWorkspace(corporateId: string, actorId: string): Promise<WorkspacePayload> {
  return fetchApiJson<WorkspacePayload>('/api/cib/v1/workspace', {
    headers: tenantHeaders(corporateId, actorId),
  });
}

export function createVirtualAccount(
  corporateId: string,
  actorId: string,
  payload: {
    masterAccountId: string;
    parentVirtualId?: string | null;
    name: string;
    businessUnit: string;
    autoReconcileTag: string;
    allocatedBalance: number;
  },
): Promise<VirtualAccount> {
  return fetchApiJson<VirtualAccount>('/api/cib/v1/accounts/virtual', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function closeVirtualAccountApi(
  corporateId: string,
  actorId: string,
  virtualAccountId: string,
): Promise<{ virtualAccount: VirtualAccount; approvalId: string | null }> {
  return fetchApiJson<{ virtualAccount: VirtualAccount; approvalId: string | null }>(
    `/api/cib/v1/accounts/virtual/${encodeURIComponent(virtualAccountId)}/close`,
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify({}),
    },
  );
}

export function createReceivableInvoiceApi(
  corporateId: string,
  actorId: string,
  payload: {
    virtualAccountId: string;
    invoiceNumber: string;
    customerName: string;
    expectedAmount: number;
    dueDate: string;
  },
): Promise<ReceivableInvoice> {
  return fetchApiJson<ReceivableInvoice>('/api/cib/v1/accounts/receivables/invoices', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function postReceivableCreditApi(
  corporateId: string,
  actorId: string,
  payload: {
    virtualAccountId: string;
    amount: number;
    reference: string;
    description: string;
  },
): Promise<{
  entry: LedgerEntry;
  account: Account;
  virtualAccount: VirtualAccount;
  matchedInvoice: ReceivableInvoice | null;
}> {
  return fetchApiJson('/api/cib/v1/accounts/receivables/credit', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function fetchAccountStatements(
  corporateId: string,
  actorId: string,
  filters: {
    accountId?: string;
    virtualAccountId?: string;
    from?: string;
    to?: string;
    q?: string;
  } = {},
): Promise<StatementQueryResponse> {
  const params = new URLSearchParams();
  if (filters.accountId) params.set('accountId', filters.accountId);
  if (filters.virtualAccountId) params.set('virtualAccountId', filters.virtualAccountId);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.q) params.set('q', filters.q);
  const qs = params.toString();
  return fetchApiJson<StatementQueryResponse>(
    `/api/cib/v1/accounts/statements${qs ? `?${qs}` : ''}`,
    {
      headers: tenantHeaders(corporateId, actorId),
    },
  );
}

export async function downloadAccountStatement(
  corporateId: string,
  actorId: string,
  params: {
    accountId: string;
    format: 'camt053' | 'mt940';
    from?: string;
    to?: string;
  },
): Promise<{ filename: string; content: string }> {
  const qs = new URLSearchParams({
    accountId: params.accountId,
    format: params.format,
  });
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);

  const response = await fetch(`/api/cib/v1/accounts/statements/export?${qs.toString()}`, {
    headers: tenantHeaders(corporateId, actorId),
  });
  if (!response.ok) {
    const errText = await response.text();
    let msg = `Statement export failed (${response.status})`;
    try {
      const parsed = JSON.parse(errText) as { detail?: string; title?: string };
      msg = parsed.detail || parsed.title || msg;
    } catch {
      if (errText) msg = errText;
    }
    throw new Error(msg);
  }
  const content = await response.text();
  const disp = response.headers.get('content-disposition') ?? '';
  const match = disp.match(/filename="([^"]+)"/i);
  const filename =
    match?.[1] ??
    `statement-${params.accountId}.${params.format === 'mt940' ? 'mt940.txt' : 'camt053.xml'}`;
  return { filename, content };
}

export function submitCibPayment(
  corporateId: string,
  actorId: string,
  idempotencyKey: string,
  payload: {
    fromAccountId: string;
    fromVirtualAccountId?: string | null;
    beneficiaryId?: string | null;
    toCountry: string;
    type: PaymentOrder['type'];
    amount: number;
    beneficiaryName: string;
    beneficiaryIban: string;
    purpose: string;
    chargeBearer?: 'OUR' | 'SHA' | 'BEN';
    quoteId?: string | null;
    deferredClearing?: boolean;
    aiRiskDossier: AiRiskDossier | null;
  },
): Promise<{ payment: PaymentOrder; approval: ApprovalRequest }> {
  if (!idempotencyKey) throw new RequestIdentityUnavailableError();
  return fetchApiJson<{ payment: PaymentOrder; approval: ApprovalRequest }>('/api/cib/v1/payments', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId, { 'Idempotency-Key': idempotencyKey }),
    body: JSON.stringify(payload),
  });
}

// --- Phase 6: Beneficiaries, Pricing/FX Quotes, Payroll & Regional Rails ---

export function registerBeneficiaryApi(
  corporateId: string,
  actorId: string,
  payload: {
    shortCode: string;
    name: string;
    category: BeneficiaryRecord['category'];
    country: string;
    currency: string;
    bankName: string;
    bic: string;
    iban: string;
  },
): Promise<{ beneficiary: BeneficiaryRecord; approval: ApprovalRequest }> {
  return fetchApiJson('/api/cib/v1/beneficiaries', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function stageBeneficiaryStatusApi(
  corporateId: string,
  actorId: string,
  beneficiaryId: string,
  action: 'SUSPEND' | 'ACTIVATE',
): Promise<{ beneficiary: BeneficiaryRecord; approval: ApprovalRequest }> {
  return fetchApiJson(`/api/cib/v1/beneficiaries/${encodeURIComponent(beneficiaryId)}/status`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ action }),
  });
}

export function lockPaymentQuoteApi(
  corporateId: string,
  actorId: string,
  payload: {
    fromAccountId: string;
    toCountry: string;
    type: PaymentOrder['type'];
    amount: number;
    chargeBearer: 'OUR' | 'SHA' | 'BEN';
  },
): Promise<PaymentQuote> {
  return fetchApiJson<PaymentQuote>('/api/cib/v1/payments/quote', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function submitPayrollBatchApi(
  corporateId: string,
  actorId: string,
  idempotencyKey: string,
  payload: {
    fromAccountId: string;
    batchReference: string;
    payPeriod: string;
    csvText: string;
  },
): Promise<{ batch: PayrollBatch; approval: ApprovalRequest }> {
  if (!idempotencyKey) throw new RequestIdentityUnavailableError();
  return fetchApiJson('/api/cib/v1/payroll/batches', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId, { 'Idempotency-Key': idempotencyKey }),
    body: JSON.stringify(payload),
  });
}

export function submitBillPaymentApi(
  corporateId: string,
  actorId: string,
  idempotencyKey: string,
  payload: {
    fromAccountId: string;
    billerCode: string;
    subscriberAccount: string;
    amount: number;
  },
): Promise<{ billPayment: BillPaymentOrder; approval: ApprovalRequest }> {
  if (!idempotencyKey) throw new RequestIdentityUnavailableError();
  return fetchApiJson('/api/cib/v1/bills/pay', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId, { 'Idempotency-Key': idempotencyKey }),
    body: JSON.stringify(payload),
  });
}

export function sendClearingCallbackApi(
  corporateId: string,
  actorId: string,
  paymentId: string,
  outcome: 'SETTLED' | 'FAILED',
): Promise<PaymentOrder> {
  return fetchApiJson(`/api/cib/v1/payments/${encodeURIComponent(paymentId)}/clearing-callback`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ outcome }),
  });
}

export function createNewIdempotencyKey(): string {
  const key = createRequestIdentity();
  if (!key) throw new RequestIdentityUnavailableError();
  return key;
}

export function decideApproval(
  corporateId: string,
  actorId: string,
  approvalId: string,
  action: 'APPROVE' | 'REJECT',
  comment: string,
  stepUpId?: string,
): Promise<ApprovalRequest> {
  return fetchApiJson<ApprovalRequest>(
    `/api/cib/v1/approvals/${encodeURIComponent(approvalId)}/decision`,
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId, stepUpId ? { 'X-Step-Up-ID': stepUpId } : {}),
      body: JSON.stringify({ action, comment }),
    },
  );
}

export function submitLiquiditySweep(
  corporateId: string,
  actorId: string,
  payload: {
    sourceAccountId: string;
    targetAccountId: string;
    sourceAmount: number;
    aiRecommended: boolean;
    rationale: string;
  },
): Promise<{ execution: SweepExecution; approval: ApprovalRequest }> {
  return fetchApiJson<{ execution: SweepExecution; approval: ApprovalRequest }>(
    '/api/cib/v1/liquidity/sweeps',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify(payload),
    },
  );
}

export function createSweepRule(
  corporateId: string,
  actorId: string,
  payload: {
    name: string;
    ruleType: SweepRule['ruleType'];
    sourceAccountId: string;
    targetAccountId: string;
    thresholdAmount: number;
    frequency: SweepRule['frequency'];
    cutoffWindow?: string;
    intercompanyTracked?: boolean;
  },
): Promise<SweepRule & { approval?: ApprovalRequest }> {
  return fetchApiJson<SweepRule & { approval?: ApprovalRequest }>('/api/cib/v1/liquidity/rules', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function evaluateSweepRuleApi(
  corporateId: string,
  actorId: string,
  ruleId: string,
): Promise<{
  triggered: boolean;
  surplus: number;
  execution?: SweepExecution;
  approval?: ApprovalRequest;
}> {
  return fetchApiJson(`/api/cib/v1/liquidity/rules/${encodeURIComponent(ruleId)}/evaluate`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export function createNotionalPoolApi(
  corporateId: string,
  actorId: string,
  payload: {
    name: string;
    baseCurrency: string;
    accountIds: string[];
    creditRateBps: number;
    debitRateBps: number;
  },
): Promise<NotionalPool> {
  return fetchApiJson<NotionalPool>('/api/cib/v1/liquidity/notional-pools', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function simulateNotionalPoolApi(
  corporateId: string,
  actorId: string,
  poolId: string,
  simulatedAdjustments: Record<string, number>,
): Promise<NotionalPoolSimulationResult> {
  return fetchApiJson<NotionalPoolSimulationResult>(
    `/api/cib/v1/liquidity/notional-pools/${encodeURIComponent(poolId)}/simulate`,
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify({ simulatedAdjustments }),
    },
  );
}

export function bookFxConversionDealApi(
  corporateId: string,
  actorId: string,
  payload: {
    dealType: 'SPOT' | 'FORWARD';
    sourceAccountId: string;
    targetAccountId: string;
    sellAmount: number;
    valueDate?: string;
  },
): Promise<{ deal: FxConversionDeal; approval: ApprovalRequest }> {
  return fetchApiJson<{ deal: FxConversionDeal; approval: ApprovalRequest }>(
    '/api/cib/v1/liquidity/fx/deals',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify(payload),
    },
  );
}

export function issueTradeInstrument(
  corporateId: string,
  actorId: string,
  payload: {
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
    aiDiscrepancyStatus?: 'CLEAR' | 'WARNING' | 'CRITICAL' | 'UNSCREENED';
    aiDiscrepancyNotes?: string[];
    asDraft?: boolean;
  },
): Promise<{
  instrument: TradeInstrument;
  approval: ApprovalRequest | null;
  facility?: TradeFacilityLimit;
}> {
  return fetchApiJson<{
    instrument: TradeInstrument;
    approval: ApprovalRequest | null;
    facility?: TradeFacilityLimit;
  }>('/api/cib/v1/trade/instruments', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function submitTradeDraftApi(
  corporateId: string,
  actorId: string,
  instrumentId: string,
): Promise<{
  instrument: TradeInstrument;
  approval: ApprovalRequest;
  facility: TradeFacilityLimit;
}> {
  return fetchApiJson(`/api/cib/v1/trade/instruments/${encodeURIComponent(instrumentId)}/submit`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export function attachTradeDocumentApi(
  corporateId: string,
  actorId: string,
  instrumentId: string,
  payload: {
    documentType: TradeDocumentRecord['documentType'];
    documentNumber: string;
    shipmentDate: string;
    portOfLoading: string;
    portOfDischarge: string;
    statedAmount: number;
    currency: string;
    summaryNotes: string;
  },
): Promise<TradeDocumentRecord> {
  return fetchApiJson(`/api/cib/v1/trade/instruments/${encodeURIComponent(instrumentId)}/documents`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function runTradeUcpCheckApi(
  corporateId: string,
  actorId: string,
  instrumentId: string,
): Promise<{ status: 'CLEAR' | 'WARNING' | 'CRITICAL'; notes: string[]; documentsChecked: number }> {
  return fetchApiJson(`/api/cib/v1/trade/instruments/${encodeURIComponent(instrumentId)}/ucp-check`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export function proposeTradeAmendmentApi(
  corporateId: string,
  actorId: string,
  instrumentId: string,
  payload: {
    proposedAmount: number;
    proposedExpiryDate: string;
    proposedIncoterms: string;
    proposedGoodsSummary: string;
    reason: string;
  },
): Promise<{
  amendment: TradeAmendment;
  approval: ApprovalRequest;
  facility: TradeFacilityLimit;
}> {
  return fetchApiJson(`/api/cib/v1/trade/instruments/${encodeURIComponent(instrumentId)}/amendments`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function lodgeTradeClaimApi(
  corporateId: string,
  actorId: string,
  instrumentId: string,
  payload: {
    claimAmount: number;
    claimantNote: string;
  },
): Promise<{ claim: TradeClaim; approval: ApprovalRequest }> {
  return fetchApiJson(`/api/cib/v1/trade/instruments/${encodeURIComponent(instrumentId)}/claims`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function closeTradeInstrumentApi(
  corporateId: string,
  actorId: string,
  instrumentId: string,
  action: 'expire' | 'settle',
): Promise<{
  instrument: TradeInstrument;
  facility: TradeFacilityLimit;
  releasedMarginAmount: number;
}> {
  return fetchApiJson(`/api/cib/v1/trade/instruments/${encodeURIComponent(instrumentId)}/${action}`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export function createApprovalPolicy(
  corporateId: string,
  actorId: string,
  payload: {
    name: string;
    domain: ApprovalPolicy['domain'];
    actionType?: string | null;
    currency?: string | null;
    sourceAccountId?: string | null;
    minAmountUsd: number;
    maxAmountUsd: number | null;
    twoStage: boolean;
    stage1Quorum?: number;
    slaMinutes?: number;
  },
  stepUpId?: string,
): Promise<ApprovalPolicy> {
  return fetchApiJson<ApprovalPolicy>('/api/cib/v1/admin/policies', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId, stepUpId ? { 'X-Step-Up-ID': stepUpId } : {}),
    body: JSON.stringify(payload),
  });
}

export function sweepExpiredApprovalsApi(
  corporateId: string,
  actorId: string,
): Promise<{ expiredCount: number }> {
  return fetchApiJson<{ expiredCount: number }>('/api/cib/v1/approvals/sweep-expired', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
  });
}

export function createApprovalDelegationApi(
  corporateId: string,
  actorId: string,
  payload: {
    delegateId: string;
    domain: ApprovalDomain | 'ALL';
    maxAmountUsd: number;
    durationHours: number;
  },
): Promise<ApprovalDelegation> {
  return fetchApiJson<ApprovalDelegation>('/api/cib/v1/approvals/delegations', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function revokeApprovalDelegationApi(
  corporateId: string,
  actorId: string,
  delegationId: string,
): Promise<ApprovalDelegation> {
  return fetchApiJson<ApprovalDelegation>(
    `/api/cib/v1/approvals/delegations/${encodeURIComponent(delegationId)}/revoke`,
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
    },
  );
}

export function verifyApprovalCallbackApi(
  corporateId: string,
  actorId: string,
  approvalId: string,
): Promise<{
  verified: boolean;
  approvalId: string;
  expectedPayloadHash: string;
  localEntityHash: string | null;
  signatureValid: boolean;
  payloadDigestValid: boolean;
}> {
  return fetchApiJson(`/api/cib/v1/approvals/${encodeURIComponent(approvalId)}/verify-callback`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export function fetchSpecMarkdown(slug: string): Promise<{ slug: string; title: string; content: string }> {
  return fetchApiJson<{ slug: string; title: string; content: string }>(
    `/api/cib/v1/specs/${encodeURIComponent(slug)}`,
  );
}

// --- 4 AI Endpoints ---

export function runAiCopilot(
  corporateId: string,
  actorId: string,
  message: string,
  history: Array<{ role: 'user' | 'model'; text: string }>,
): Promise<{ reply: string; toolsUsed: string[]; draftProposals?: CopilotDraftProposal[] }> {
  return fetchApiJson<{ reply: string; toolsUsed: string[]; draftProposals?: CopilotDraftProposal[] }>(
    '/api/cib/v1/ai/copilot',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify({ message, history }),
    },
    25000,
  );
}

export async function streamAiCopilot(
  corporateId: string,
  actorId: string,
  message: string,
  history: Array<{ role: 'user' | 'model'; text: string }>,
  callbacks: {
    onMeta?: (meta: { toolsUsed: string[]; draftProposals: CopilotDraftProposal[] }) => void;
    onChunk: (delta: string) => void;
  },
): Promise<void> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 35000);
  try {
    const response = await fetch('/api/cib/v1/ai/copilot/stream', {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify({ message, history }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errText = await response.text();
      let detail = `Treasury Copilot request failed (${response.status})`;
      try {
        const parsed = JSON.parse(errText) as { detail?: string; title?: string };
        detail = parsed.detail || parsed.title || detail;
      } catch {
        if (errText) detail = errText;
      }
      throw new Error(detail);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Streaming response body unavailable');
    }

    const decoder = new TextDecoder();
    let buffer = '';

    const processEventBlock = (block: string) => {
      const lines = block.split('\n');
      let eventType = 'message';
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      const dataStr = dataLines.join('\n');
      if (!dataStr) return;

      const parsed = JSON.parse(dataStr) as Record<string, unknown>;
      if (eventType === 'meta') {
        callbacks.onMeta?.({
          toolsUsed: Array.isArray(parsed.toolsUsed) ? parsed.toolsUsed.map(String) : [],
          draftProposals: Array.isArray(parsed.draftProposals)
            ? (parsed.draftProposals as CopilotDraftProposal[])
            : [],
        });
      } else if (eventType === 'chunk') {
        if (typeof parsed.text === 'string') {
          callbacks.onChunk(parsed.text);
        }
      } else if (eventType === 'error') {
        throw new Error(String(parsed.detail ?? 'AI stream interrupted'));
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIdx = buffer.indexOf('\n\n');
      while (sepIdx >= 0) {
        const block = buffer.slice(0, sepIdx).trim();
        buffer = buffer.slice(sepIdx + 2);
        if (block) processEventBlock(block);
        sepIdx = buffer.indexOf('\n\n');
      }
    }
    const trailing = buffer.trim();
    if (trailing) processEventBlock(trailing);
  } finally {
    window.clearTimeout(timeout);
  }
}

export function parsePaymentWithAi(
  corporateId: string,
  actorId: string,
  payload: { text?: string; fileDataBase64?: string; fileMimeType?: string },
): Promise<ParsedPaymentDraft> {
  return fetchApiJson<ParsedPaymentDraft>(
    '/api/cib/v1/ai/parse-payment',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify(payload),
    },
    25000,
  );
}

export function screenPaymentWithAi(
  corporateId: string,
  actorId: string,
  payload: {
    fromAccountId: string;
    toCountry: string;
    amount: number;
    beneficiaryName: string;
    beneficiaryIban: string;
    purpose: string;
  },
): Promise<AiRiskDossier> {
  return fetchApiJson<AiRiskDossier>(
    '/api/cib/v1/ai/screen-payment',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify(payload),
    },
    25000,
  );
}

export function predictLiquidityWithAi(
  corporateId: string,
  actorId: string,
): Promise<PredictiveLiquidityResult> {
  return fetchApiJson<PredictiveLiquidityResult>(
    '/api/cib/v1/ai/predict-sweeps',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify({}),
    },
    25000,
  );
}

export function screenTradeWithAi(
  corporateId: string,
  actorId: string,
  payload: {
    instrumentId?: string;
    instrumentType: 'LC' | 'BG';
    beneficiaryName: string;
    advisingBank: string;
    amount: number;
    currency: string;
    incoterms: string;
    expiryDate: string;
    goodsOrContractSummary: string;
  },
): Promise<{ status: 'CLEAR' | 'WARNING' | 'CRITICAL'; notes: string[] }> {
  return fetchApiJson<{ status: 'CLEAR' | 'WARNING' | 'CRITICAL'; notes: string[] }>(
    '/api/cib/v1/ai/screen-trade',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify(payload),
    },
    25000,
  );
}

// --- Phase 2: Identity, OIDC PKCE S256, MFA & Session Governance ---

export async function createPkcePair(): Promise<{ codeVerifier: string; codeChallenge: string }> {
  const bytes = new Uint8Array(32);
  window.crypto.getRandomValues(bytes);
  const toB64Url = (arr: Uint8Array) =>
    btoa(String.fromCharCode(...arr))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
  const codeVerifier = toB64Url(bytes) + toB64Url(bytes).slice(0, 12);
  const digest = await window.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(codeVerifier),
  );
  const codeChallenge = toB64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge };
}

export function fetchIdentityState(
  corporateId: string,
  actorId: string,
): Promise<import('./cib-types').IdentityOverview> {
  return fetchApiJson('/api/identity/v1/state', {
    headers: tenantHeaders(corporateId, actorId),
  });
}

export function claimIdentityPassphrase(
  corporateId: string,
  actorId: string,
  passphrase: string,
): Promise<{ claimed: boolean; email: string }> {
  return fetchApiJson('/api/identity/v1/credentials/claim', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ passphrase }),
  });
}

export function enrollTotpFactor(
  corporateId: string,
  actorId: string,
  deviceLabel: string,
): Promise<{
  factorId: string;
  otpauthUri: string;
  secretBase32: string;
  currentPreviewCode: string;
}> {
  return fetchApiJson('/api/identity/v1/mfa/enroll', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ deviceLabel }),
  });
}

export function verifyTotpFactor(
  corporateId: string,
  actorId: string,
  code: string,
): Promise<{ verified: boolean }> {
  return fetchApiJson('/api/identity/v1/mfa/verify', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ code }),
  });
}

export function registerPasskey(
  corporateId: string,
  actorId: string,
  deviceLabel: string,
): Promise<{ factorId: string; deviceLabel: string }> {
  return fetchApiJson('/api/identity/v1/mfa/passkey', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ deviceLabel }),
  });
}

export function startOidcAuthorize(payload: {
  email: string;
  passphrase: string;
  codeChallenge: string;
  state: string;
  nonce: string;
}): Promise<{ code: string; state: string; mfaRequired: boolean; mfaVerified: boolean }> {
  return fetchApiJson('/api/identity/v1/oauth2/authorize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function completeOidcMfaStep(payload: {
  code: string;
  totpCode?: string;
  usePasskey?: boolean;
}): Promise<{ mfaVerified: boolean }> {
  return fetchApiJson('/api/identity/v1/oauth2/mfa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function exchangeOidcTokens(payload: {
  grantType: 'authorization_code' | 'refresh_token';
  code?: string;
  codeVerifier?: string;
  refreshToken?: string;
  deviceLabel?: string;
}): Promise<{
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresInSeconds: number;
  sessionId: string;
  acr: string;
}> {
  return fetchApiJson('/api/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function revokeSessionById(
  corporateId: string,
  actorId: string,
  sessionId: string,
): Promise<void> {
  return fetchApiJson(`/api/identity/v1/sessions/${encodeURIComponent(sessionId)}/revoke`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
  });
}

export function rotateJwksKey(
  corporateId: string,
  actorId: string,
): Promise<{ keys: Array<{ kid: string; algorithm: string; status: string; rotatedAt: string }> }> {
  return fetchApiJson('/api/identity/v1/jwks/rotate', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
  });
}

export function toggleStepUpPolicy(
  corporateId: string,
  actorId: string,
  enabled: boolean,
): Promise<{ stepUpPolicyEnabled: boolean }> {
  return fetchApiJson('/api/identity/v1/step-up/policy', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ enabled }),
  });
}

export function issueStepUpChallenge(
  corporateId: string,
  actorId: string,
  purpose: string,
): Promise<{ id: string; purpose: string; expiresAtMs: number }> {
  return fetchApiJson('/api/identity/v1/step-up/challenge', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ purpose }),
  });
}

export function verifyStepUpChallenge(
  corporateId: string,
  actorId: string,
  payload: { challengeId: string; totpCode?: string; usePasskey?: boolean },
): Promise<{ id: string; verified: boolean; purpose: string }> {
  return fetchApiJson('/api/identity/v1/step-up/verify', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

// --- Phase 3: Corporate Admin, Department Tree, RBAC & Account Entitlements ---

export function fetchCorporateAdminOverview(
  corporateId: string,
  actorId: string,
): Promise<CorporateAdminOverview> {
  return fetchApiJson<CorporateAdminOverview>('/api/cib/v1/admin/overview', {
    headers: tenantHeaders(corporateId, actorId),
  });
}

export function createSubsidiaryEntity(
  corporateId: string,
  actorId: string,
  payload: { code: string; name: string; country: string; baseCurrency: string; cifReference: string },
): Promise<Corporate> {
  return fetchApiJson<Corporate>('/api/cib/v1/admin/entities', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function createDepartment(
  corporateId: string,
  actorId: string,
  payload: { parentDepartmentId: string | null; code: string; name: string; costCenter: string },
): Promise<Department> {
  return fetchApiJson<Department>('/api/cib/v1/admin/departments', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function updateDepartment(
  corporateId: string,
  actorId: string,
  departmentId: string,
  payload: { parentDepartmentId?: string | null; status?: 'ACTIVE' | 'INACTIVE' },
): Promise<Department> {
  return fetchApiJson<Department>(`/api/cib/v1/admin/departments/${encodeURIComponent(departmentId)}`, {
    method: 'PATCH',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function proposeMemberOnboarding(
  corporateId: string,
  actorId: string,
  payload: {
    name: string;
    email: string;
    title: string;
    role: Role;
    departmentId: string | null;
    approvalLimitUsd: number;
  },
): Promise<{ member: CorporateMember; proposal: AdminChangeProposal; approval: ApprovalRequest }> {
  return fetchApiJson('/api/cib/v1/admin/members', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function proposeMemberMutation(
  corporateId: string,
  actorId: string,
  targetMemberId: string,
  payload: {
    role?: Role;
    approvalLimitUsd?: number;
    departmentId?: string | null;
    status?: 'ACTIVE' | 'SUSPENDED';
  },
): Promise<{ proposal: AdminChangeProposal; approval: ApprovalRequest }> {
  return fetchApiJson(`/api/cib/v1/admin/members/${encodeURIComponent(targetMemberId)}`, {
    method: 'PATCH',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function proposeAccountLinkMutation(
  corporateId: string,
  actorId: string,
  payload: {
    memberId: string;
    accountId: string;
    permissions: AccountPermission[];
    status: 'ACTIVE' | 'REVOKED';
  },
): Promise<{ proposal: AdminChangeProposal; approval: ApprovalRequest }> {
  return fetchApiJson('/api/cib/v1/admin/account-links', {
    method: 'PUT',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

// --- Phase 10: WORM Audit Chain, Consolidated Reporting, Reactive SSE Alerts, CBA ISO 20022 & Outbox DLQ ---

export function verifyAuditChainApi(
  corporateId: string,
  actorId: string,
): Promise<import('./cib-types').AuditIntegrityReport> {
  return fetchApiJson('/api/cib/v1/audit/verify-chain', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export async function exportAuditTrailFile(
  corporateId: string,
  actorId: string,
  format: 'csv' | 'json',
): Promise<{ filename: string; content: string }> {
  const response = await fetch(`/api/cib/v1/audit/export?format=${format}`, {
    headers: tenantHeaders(corporateId, actorId),
  });
  if (!response.ok) {
    throw new Error(`Audit export failed (${response.status})`);
  }
  const content = await response.text();
  return {
    filename: `cib-audit-worm-${corporateId}.${format}`,
    content,
  };
}

export function fetchConsolidatedReportApi(
  corporateId: string,
  actorId: string,
): Promise<import('./cib-types').ConsolidatedCashReport> {
  return fetchApiJson('/api/cib/v1/reports/consolidated', {
    headers: tenantHeaders(corporateId, actorId),
  });
}

export async function exportComplianceReportCsvApi(
  corporateId: string,
  actorId: string,
): Promise<{ filename: string; content: string }> {
  const response = await fetch('/api/cib/v1/reports/compliance/export', {
    headers: tenantHeaders(corporateId, actorId),
  });
  if (!response.ok) {
    throw new Error(`Compliance report export failed (${response.status})`);
  }
  const content = await response.text();
  return {
    filename: `cib-consolidated-compliance-${corporateId}.csv`,
    content,
  };
}

export function dispatchCbaPostingApi(
  corporateId: string,
  actorId: string,
  paymentId: string,
  messageStandard: 'pacs.008' | 'pain.001',
): Promise<import('./cib-types').CbaPostingRecord> {
  return fetchApiJson('/api/cib/v1/cba/postings/dispatch', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ paymentId, messageStandard }),
  });
}

export function reconcileCbaPostingApi(
  corporateId: string,
  actorId: string,
  postingId: string,
  status: 'MATCHED' | 'FAILED',
): Promise<import('./cib-types').CbaPostingRecord> {
  return fetchApiJson(`/api/cib/v1/cba/postings/${encodeURIComponent(postingId)}/reconcile`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ status }),
  });
}

export function simulateOutboxDlqApi(
  corporateId: string,
  actorId: string,
  eventId: string,
  reason?: string,
): Promise<import('./cib-types').OutboxEventRecord> {
  return fetchApiJson(`/api/cib/v1/outbox/events/${encodeURIComponent(eventId)}/simulate-dlq`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ reason }),
  });
}

export function replayOutboxDlqApi(
  corporateId: string,
  actorId: string,
  eventId: string,
): Promise<{ event: import('./cib-types').OutboxEventRecord; idempotentDuplicate: boolean }> {
  return fetchApiJson(`/api/cib/v1/outbox/events/${encodeURIComponent(eventId)}/replay`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export function markNotificationReadApi(
  corporateId: string,
  actorId: string,
  notificationId: string,
): Promise<import('./cib-types').NotificationAlert> {
  return fetchApiJson(`/api/cib/v1/notifications/${encodeURIComponent(notificationId)}/read`, {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export function markAllNotificationsReadApi(
  corporateId: string,
  actorId: string,
): Promise<{
  updatedCount: number;
  notifications: import('./cib-types').NotificationAlert[];
  unreadCount: number;
}> {
  return fetchApiJson('/api/cib/v1/notifications/read-all', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({}),
  });
}

export function updateNotificationPreferencesApi(
  corporateId: string,
  actorId: string,
  payload: Partial<
    Pick<
      import('./cib-types').NotificationPreference,
      'pendingApprovals' | 'settlements' | 'highRiskAi' | 'liquidityBreaches'
    >
  >,
): Promise<import('./cib-types').NotificationPreference> {
  return fetchApiJson('/api/cib/v1/notifications/preferences', {
    method: 'PUT',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function subscribeNotificationStream(
  corporateId: string,
  actorId: string,
  callbacks: {
    onConnected?: () => void;
    onAlert: (alert: import('./cib-types').NotificationAlert) => void;
    onStatusChange?: (connected: boolean) => void;
  },
): () => void {
  const controller = new AbortController();
  let stopped = false;

  async function connect() {
    try {
      const response = await fetch('/api/bff/v1/notifications/stream', {
        method: 'GET',
        headers: tenantHeaders(corporateId, actorId),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        callbacks.onStatusChange?.(false);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const dispatchBlock = (block: string) => {
        const lines = block.split('\n');
        let eventType = 'message';
        const dataLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        const raw = dataLines.join('\n');
        if (!raw) return;
        const parsed = JSON.parse(raw) as unknown;
        if (eventType === 'connected') {
          callbacks.onStatusChange?.(true);
          callbacks.onConnected?.();
        } else if (eventType === 'alert') {
          callbacks.onAlert(parsed as import('./cib-types').NotificationAlert);
        }
      };

      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf('\n\n');
        while (idx >= 0) {
          const block = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 2);
          if (block) dispatchBlock(block);
          idx = buffer.indexOf('\n\n');
        }
      }
    } catch {
      if (!stopped) {
        callbacks.onStatusChange?.(false);
      }
    }
  }

  void connect();
  return () => {
    stopped = true;
    controller.abort();
    callbacks.onStatusChange?.(false);
  };
}

export function fetchCorporateFeatures(
  corporateId: string,
  actorId: string,
): Promise<{
  corporateId: string;
  featureFlags: import('./cib-types').CorporateFeatureFlag[];
  presets: import('./cib-types').FeatureFlagPresetInfo[];
}> {
  return fetchApiJson('/api/cib/v1/admin/features', {
    headers: tenantHeaders(corporateId, actorId),
  });
}

export function updateCorporateFeatureFlagApi(
  corporateId: string,
  actorId: string,
  featureKey: import('./cib-types').CorporateFeatureKey,
  enabled: boolean,
): Promise<{
  corporateId: string;
  featureFlags: import('./cib-types').CorporateFeatureFlag[];
}> {
  return fetchApiJson(`/api/cib/v1/admin/features/${encodeURIComponent(featureKey)}`, {
    method: 'PUT',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ enabled }),
  });
}

export function applyCorporateFeaturePresetApi(
  corporateId: string,
  actorId: string,
  presetId: import('./cib-types').FeatureFlagPresetId,
): Promise<{
  corporateId: string;
  featureFlags: import('./cib-types').CorporateFeatureFlag[];
}> {
  return fetchApiJson('/api/cib/v1/admin/features/preset', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify({ presetId }),
  });
}



