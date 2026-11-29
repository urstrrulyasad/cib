import { fetchApiJson } from './api-error';
import { createRequestIdentity, RequestIdentityUnavailableError } from './request-identity';
import type {
  AiRiskDossier,
  ApprovalPolicy,
  ApprovalRequest,
  BootstrapPayload,
  ParsedPaymentDraft,
  PaymentOrder,
  PredictiveLiquidityResult,
  SweepExecution,
  SweepRule,
  TradeInstrument,
  VirtualAccount,
  WorkspacePayload,
} from './cib-types';

function tenantHeaders(corporateId: string, actorId: string, extra: Record<string, string> = {}): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'x-corporate-id': corporateId,
    'x-actor-id': actorId,
    ...extra,
  };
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

export function submitCibPayment(
  corporateId: string,
  actorId: string,
  idempotencyKey: string,
  payload: {
    fromAccountId: string;
    toCountry: string;
    type: PaymentOrder['type'];
    amount: number;
    beneficiaryName: string;
    beneficiaryIban: string;
    purpose: string;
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
): Promise<ApprovalRequest> {
  return fetchApiJson<ApprovalRequest>(
    `/api/cib/v1/approvals/${encodeURIComponent(approvalId)}/decision`,
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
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
  },
): Promise<SweepRule> {
  return fetchApiJson<SweepRule>('/api/cib/v1/liquidity/rules', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
  });
}

export function issueTradeInstrument(
  corporateId: string,
  actorId: string,
  payload: {
    instrumentType: 'LC' | 'BG';
    beneficiaryName: string;
    advisingBank: string;
    amount: number;
    currency: string;
    incoterms: string;
    expiryDate: string;
    goodsOrContractSummary: string;
    aiDiscrepancyStatus?: 'CLEAR' | 'WARNING' | 'CRITICAL' | 'UNSCREENED';
    aiDiscrepancyNotes?: string[];
  },
): Promise<{ instrument: TradeInstrument; approval: ApprovalRequest }> {
  return fetchApiJson<{ instrument: TradeInstrument; approval: ApprovalRequest }>(
    '/api/cib/v1/trade/instruments',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify(payload),
    },
  );
}

export function createApprovalPolicy(
  corporateId: string,
  actorId: string,
  payload: {
    name: string;
    domain: ApprovalPolicy['domain'];
    minAmountUsd: number;
    maxAmountUsd: number | null;
    twoStage: boolean;
  },
): Promise<ApprovalPolicy> {
  return fetchApiJson<ApprovalPolicy>('/api/cib/v1/admin/policies', {
    method: 'POST',
    headers: tenantHeaders(corporateId, actorId),
    body: JSON.stringify(payload),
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
): Promise<{ reply: string; toolsUsed: string[] }> {
  return fetchApiJson<{ reply: string; toolsUsed: string[] }>(
    '/api/cib/v1/ai/copilot',
    {
      method: 'POST',
      headers: tenantHeaders(corporateId, actorId),
      body: JSON.stringify({ message, history }),
    },
    25000,
  );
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
