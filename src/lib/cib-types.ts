export type Role = 'CORP_ADMIN' | 'TREASURER' | 'MAKER' | 'CHECKER' | 'VIEWER';

export type ApprovalDomain =
  | 'PAYMENT'
  | 'LIQUIDITY_SWEEP'
  | 'TRADE_LC'
  | 'TRADE_BG'
  | 'VAM_STRUCTURE'
  | 'ADMIN_POLICY';

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type SanctionsStatus = 'CLEAR' | 'REVIEW' | 'HIT';

export interface Market {
  code: string;
  name: string;
  region: string;
  currency: string;
}

export interface FxRate {
  currency: string;
  usdPerUnit: number;
  spreadBps: number;
  updatedAt: string;
}

export interface Corporate {
  id: string;
  code: string;
  name: string;
  country: string;
  baseCurrency: string;
  cifReference: string;
  status: 'ACTIVE' | 'SUSPENDED';
}

export interface CorporateMember {
  id: string;
  corporateId: string;
  name: string;
  email: string;
  title: string;
  role: Role;
  approvalLimitUsd: number;
  status: 'ACTIVE' | 'SUSPENDED';
}

export interface Account {
  id: string;
  corporateId: string;
  accountNumber: string;
  iban: string;
  name: string;
  bankName: string;
  country: string;
  currency: string;
  accountType: 'MASTER_OPERATING' | 'CONCENTRATION_POOL' | 'NOSTRO_SETTLEMENT';
  ledgerBalance: number;
  availableBalance: number;
  holdAmount: number;
  updatedAt: string;
}

export interface VirtualAccount {
  id: string;
  corporateId: string;
  masterAccountId: string;
  parentVirtualId: string | null;
  virtualIban: string;
  name: string;
  businessUnit: string;
  currency: string;
  allocatedBalance: number;
  autoReconcileTag: string;
  status: 'ACTIVE' | 'PENDING_APPROVAL' | 'CLOSED';
  createdAt: string;
}

export interface LedgerEntry {
  id: string;
  corporateId: string;
  accountId: string;
  virtualAccountId: string | null;
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  currency: string;
  reference: string;
  description: string;
  createdAt: string;
}

export interface AiRiskDossier {
  riskScore: number;
  riskLevel: RiskLevel;
  sanctionsStatus: SanctionsStatus;
  flags: string[];
  summaryRationale: string;
  screenedAt: string;
}

export interface PaymentOrder {
  id: string;
  corporateId: string;
  idempotencyKey: string;
  fromAccountId: string;
  fromCountry: string;
  toCountry: string;
  type: 'DEMO_DOMESTIC' | 'DEMO_CROSS_BORDER' | 'PAYROLL_BATCH' | 'BILL_PAYMENT';
  amount: number;
  currency: string;
  amountUsdEq: number;
  beneficiaryName: string;
  beneficiaryIban: string;
  purpose: string;
  status: 'PENDING_APPROVAL' | 'SETTLED' | 'REJECTED';
  makerId: string;
  makerName: string;
  checkerId: string | null;
  checkerName: string | null;
  approvalRequestId: string | null;
  aiRiskDossier: AiRiskDossier | null;
  createdAt: string;
  updatedAt: string;
}

export interface SweepRule {
  id: string;
  corporateId: string;
  name: string;
  ruleType: 'ZERO_BALANCE' | 'TARGET_THRESHOLD' | 'CROSS_CURRENCY_FX';
  sourceAccountId: string;
  targetAccountId: string;
  thresholdAmount: number;
  currency: string;
  frequency: 'INTRADAY' | 'END_OF_DAY';
  status: 'ACTIVE' | 'PAUSED';
  lastExecutedAt: string | null;
}

export interface SweepExecution {
  id: string;
  corporateId: string;
  ruleId: string | null;
  sourceAccountId: string;
  targetAccountId: string;
  sourceAmount: number;
  sourceCurrency: string;
  targetAmount: number;
  targetCurrency: string;
  fxRateApplied: number;
  aiRecommended: boolean;
  rationale: string;
  status: 'PENDING_APPROVAL' | 'EXECUTED' | 'REJECTED';
  makerId: string;
  approvalRequestId: string | null;
  createdAt: string;
}

export interface TradeInstrument {
  id: string;
  corporateId: string;
  instrumentType: 'LC' | 'BG';
  referenceCode: string;
  beneficiaryName: string;
  advisingBank: string;
  amount: number;
  currency: string;
  amountUsdEq: number;
  incoterms: string;
  expiryDate: string;
  goodsOrContractSummary: string;
  aiDiscrepancyStatus: 'CLEAR' | 'WARNING' | 'CRITICAL' | 'UNSCREENED';
  aiDiscrepancyNotes: string[];
  status: 'PENDING_APPROVAL' | 'ISSUED' | 'REJECTED';
  makerId: string;
  approvalRequestId: string | null;
  createdAt: string;
}

export interface ApprovalStagePolicy {
  stageOrder: number;
  stageName: string;
  requiredRole: Role;
  minQuorum: number;
}

export interface ApprovalPolicy {
  id: string;
  corporateId: string;
  name: string;
  domain: ApprovalDomain | 'ALL';
  minAmountUsd: number;
  maxAmountUsd: number | null;
  stages: ApprovalStagePolicy[];
  active: boolean;
}

export interface ApprovalDecisionRecord {
  stageOrder: number;
  actorId: string;
  actorName: string;
  actorRole: Role;
  action: 'APPROVE' | 'REJECT';
  comment: string;
  decidedAt: string;
}

export interface ApprovalRequest {
  id: string;
  corporateId: string;
  domain: ApprovalDomain;
  action: string;
  entityId: string;
  summary: string;
  amount: number;
  currency: string;
  amountUsdEq: number;
  payloadHash: string;
  policyId: string;
  policyName: string;
  stages: ApprovalStagePolicy[];
  currentStageOrder: number;
  decisions: ApprovalDecisionRecord[];
  status: 'IN_REVIEW' | 'APPROVED' | 'REJECTED';
  makerId: string;
  makerName: string;
  aiRiskDossier: AiRiskDossier | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEvent {
  id: string;
  corporateId: string;
  actorId: string;
  actorName: string;
  action: string;
  resourceType: string;
  resourceId: string;
  correlationId: string;
  summary: string;
  createdAt: string;
}

export interface BootstrapPayload {
  corporates: Corporate[];
  members: CorporateMember[];
  markets: Market[];
  fxRates: FxRate[];
  specs: Array<{ slug: string; title: string }>;
  aiConfigured: boolean;
}

export interface WorkspacePayload {
  corporate: Corporate;
  actor: CorporateMember;
  corpMembers: CorporateMember[];
  kpis: {
    totalCashUsd: number;
    totalAvailableUsd: number;
    pendingApprovalsCount: number;
    activeVamCount: number;
  };
  accounts: Account[];
  virtualAccounts: VirtualAccount[];
  ledgerEntries: LedgerEntry[];
  payments: PaymentOrder[];
  sweepRules: SweepRule[];
  sweepExecutions: SweepExecution[];
  tradeInstruments: TradeInstrument[];
  approvalPolicies: ApprovalPolicy[];
  approvalRequests: ApprovalRequest[];
  auditEvents: AuditEvent[];
}

export interface ParsedPaymentDraft {
  fromCountry: string;
  toCountry: string;
  currency: string;
  amount: number;
  beneficiaryName: string;
  beneficiaryIban: string;
  type: 'DEMO_DOMESTIC' | 'DEMO_CROSS_BORDER';
  purpose: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  warnings: string[];
}

export interface SweepProposal {
  title: string;
  sourceAccountId: string;
  targetAccountId: string;
  sourceAmount: number;
  sourceCurrency: string;
  targetCurrency: string;
  estimatedAnnualBenefitUsd: number;
  rationale: string;
}

export interface PredictiveLiquidityResult {
  net30dProjectionUsd: number;
  idleCashIdentifiedUsd: number;
  forecastSummary: string;
  proposals: SweepProposal[];
}
