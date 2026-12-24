export type Role = 'CORP_ADMIN' | 'TREASURER' | 'MAKER' | 'CHECKER' | 'AUDITOR' | 'VIEWER';

export type ApprovalDomain =
  | 'PAYMENT'
  | 'BENEFICIARY'
  | 'PAYROLL_BATCH'
  | 'BILL_PAYMENT'
  | 'LIQUIDITY_SWEEP'
  | 'TRADE_LC'
  | 'TRADE_BG'
  | 'VAM_STRUCTURE'
  | 'ADMIN_POLICY'
  | 'ADMIN_GOVERNANCE';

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

export type AccountPermission =
  | 'VIEW_BALANCE'
  | 'INITIATE_PAYMENT'
  | 'APPROVE_PAYMENT'
  | 'MANAGE_VAM'
  | 'INITIATE_SWEEP';

export interface Corporate {
  id: string;
  parentCorporateId?: string | null;
  entityTier?: 'HOLDING' | 'SUBSIDIARY';
  code: string;
  name: string;
  country: string;
  baseCurrency: string;
  cifReference: string;
  status: 'ACTIVE' | 'SUSPENDED';
  version?: number;
}

export interface Department {
  id: string;
  corporateId: string;
  parentDepartmentId: string | null;
  code: string;
  name: string;
  costCenter: string;
  status: 'ACTIVE' | 'INACTIVE';
  version: number;
  createdAt: string;
}

export interface CorporateMember {
  id: string;
  corporateId: string;
  subjectId?: string;
  departmentId?: string | null;
  name: string;
  email: string;
  title: string;
  role: Role;
  approvalLimitUsd: number;
  status: 'ACTIVE' | 'PENDING_APPROVAL' | 'SUSPENDED';
  version?: number;
}

export interface Account {
  id: string;
  corporateId: string;
  accountNumber: string;
  iban: string;
  bic?: string;
  name: string;
  bankName: string;
  country: string;
  currency: string;
  accountType: 'MASTER_OPERATING' | 'CONCENTRATION_POOL' | 'NOSTRO_SETTLEMENT';
  ledgerBalance: number;
  availableBalance: number;
  holdAmount: number;
  version?: number;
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
  status: 'ACTIVE' | 'PENDING_APPROVAL' | 'CLOSE_PENDING' | 'CLOSED';
  version?: number;
  createdAt: string;
}

export interface LedgerEntry {
  id: string;
  corporateId: string;
  accountId: string;
  virtualAccountId: string | null;
  entryGroupId?: string;
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  currency: string;
  balanceAfter?: number;
  reference: string;
  description: string;
  createdAt: string;
}

export interface ReceivableInvoice {
  id: string;
  corporateId: string;
  virtualAccountId: string;
  invoiceNumber: string;
  customerName: string;
  currency: string;
  expectedAmount: number;
  paidAmount: number;
  status: 'OPEN' | 'PARTIAL' | 'RECONCILED';
  matchedEntryId: string | null;
  dueDate: string;
  reconciledAt: string | null;
  createdAt: string;
}

export interface StatementQueryResponse {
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
}

export interface AiRiskDossier {
  riskScore: number;
  riskLevel: RiskLevel;
  sanctionsStatus: SanctionsStatus;
  flags: string[];
  summaryRationale: string;
  screenedAt: string;
}

export interface BeneficiaryRecord {
  id: string;
  corporateId: string;
  shortCode: string;
  name: string;
  category: 'VENDOR' | 'SUBSIDIARY' | 'UTILITY' | 'TAX_AUTHORITY';
  country: string;
  currency: string;
  bankName: string;
  bic: string;
  iban: string;
  sanctionsStatus: SanctionsStatus;
  status: 'PENDING_APPROVAL' | 'ACTIVE' | 'SUSPENDED' | 'REJECTED';
  makerId: string;
  makerName: string;
  approvalRequestId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentQuote {
  quoteId: string;
  actorId?: string;
  corporateId: string;
  fromAccountId: string;
  toCountry: string;
  rail: PaymentOrder['type'];
  chargeBearer: 'OUR' | 'SHA' | 'BEN';
  principalAmount: number;
  sourceCurrency: string;
  settlementCurrency: string;
  fxRate: number;
  fxSpreadBps: number;
  railFee: number;
  correspondentFee: number;
  totalFee: number;
  totalDebitAmount: number;
  beneficiaryReceivesAmount: number;
  expiresAt: string;
}

export interface PayrollBatchItem {
  employeeId: string;
  employeeName: string;
  iban: string;
  bankCode: string;
  salaryAmount: number;
  allowanceAmount: number;
  netPay: number;
  status: 'VALIDATED' | 'SETTLED' | 'REJECTED';
}

export interface PayrollBatch {
  id: string;
  corporateId: string;
  idempotencyKey: string;
  batchReference: string;
  payPeriod: string;
  fromAccountId: string;
  currency: string;
  totalAmount: number;
  employeeCount: number;
  sifFileName: string;
  sifChecksum: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'SENT_TO_CBA' | 'SETTLED' | 'REJECTED';
  items: PayrollBatchItem[];
  makerId: string;
  makerName: string;
  approvalRequestId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SadadBiller {
  billerCode: string;
  billerName: string;
  category: 'UTILITY' | 'TAX_AUTHORITY' | 'TELECOM' | 'CUSTOMS';
  country: string;
  currency: string;
}

export interface BillPaymentOrder {
  id: string;
  corporateId: string;
  idempotencyKey: string;
  billerCode: string;
  billerName: string;
  subscriberAccount: string;
  fromAccountId: string;
  amount: number;
  currency: string;
  status: 'PENDING_APPROVAL' | 'SETTLED' | 'REJECTED';
  makerId: string;
  makerName: string;
  approvalRequestId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentStateTransition {
  state: string;
  at: string;
  note: string;
}

export interface PaymentOrder {
  id: string;
  corporateId: string;
  idempotencyKey: string;
  fromAccountId: string;
  fromVirtualAccountId?: string | null;
  beneficiaryId?: string | null;
  fromCountry: string;
  toCountry: string;
  type: 'DEMO_DOMESTIC' | 'DEMO_CROSS_BORDER' | 'PAYROLL_BATCH' | 'BILL_PAYMENT';
  amount: number;
  feeAmount?: number;
  chargeBearer?: 'OUR' | 'SHA' | 'BEN';
  quoteId?: string | null;
  fxRateApplied?: number | null;
  currency: string;
  amountUsdEq: number;
  beneficiaryName: string;
  beneficiaryIban: string;
  purpose: string;
  status:
    | 'DRAFT'
    | 'AI_SCREENED'
    | 'PENDING_APPROVAL'
    | 'APPROVED'
    | 'SENT_TO_CBA'
    | 'SETTLED'
    | 'REJECTED'
    | 'FAILED';
  deferredClearing?: boolean;
  cbaDispatchRef?: string | null;
  stateHistory?: PaymentStateTransition[];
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
  cutoffWindow?: string;
  intercompanyTracked?: boolean;
  status: 'ACTIVE' | 'PAUSED' | 'PENDING_APPROVAL' | 'REJECTED';
  approvalRequestId?: string | null;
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
  fxSpreadBps?: number;
  aiRecommended: boolean;
  intercompanyTracked?: boolean;
  rationale: string;
  status: 'PENDING_APPROVAL' | 'EXECUTED' | 'REJECTED';
  makerId: string;
  approvalRequestId: string | null;
  createdAt: string;
}

export interface NotionalPool {
  id: string;
  corporateId: string;
  name: string;
  baseCurrency: string;
  accountIds: string[];
  creditRateBps: number;
  debitRateBps: number;
  status: 'ACTIVE' | 'PAUSED';
  createdAt: string;
}

export interface NotionalPoolParticipantRow {
  accountId: string;
  accountName: string;
  currency: string;
  originalBalance: number;
  offsetAdjustmentBase: number;
  netPositionBase: number;
  role: 'CREDITOR' | 'BORROWER';
}

export interface NotionalPoolSimulationResult {
  poolId: string;
  poolName: string;
  baseCurrency: string;
  grossPositiveBase: number;
  grossNegativeBase: number;
  netPoolPositionBase: number;
  matchedOffsetBase: number;
  creditRateBps: number;
  debitRateBps: number;
  annualInterestSavingsBase: number;
  annualInterestSavingsUsd: number;
  participantRows: NotionalPoolParticipantRow[];
}

export interface IntercompanyLoan {
  id: string;
  corporateId: string;
  sweepExecutionId: string;
  lenderAccountId: string;
  lenderAccountName: string;
  borrowerAccountId: string;
  borrowerAccountName: string;
  principalAmount: number;
  currency: string;
  interestRateBps: number;
  status: 'OPEN' | 'SETTLED';
  createdAt: string;
}

export interface FxConversionDeal {
  id: string;
  corporateId: string;
  dealType: 'SPOT' | 'FORWARD';
  sourceAccountId: string;
  targetAccountId: string;
  sellAmount: number;
  sellCurrency: string;
  buyAmount: number;
  buyCurrency: string;
  lockedRate: number;
  spreadBps: number;
  valueDate: string;
  status: 'PENDING_APPROVAL' | 'EXECUTED' | 'REJECTED';
  makerId: string;
  makerName: string;
  approvalRequestId: string | null;
  createdAt: string;
}

export type TradeInstrumentSubType =
  | 'DOCUMENTARY_LC'
  | 'STANDBY_LC'
  | 'BID_BOND'
  | 'PERFORMANCE_GUARANTEE'
  | 'ADVANCE_PAYMENT_GUARANTEE';

export interface TradeInstrument {
  id: string;
  corporateId: string;
  instrumentType: 'LC' | 'BG';
  subType?: TradeInstrumentSubType;
  lcDirection?: 'IMPORT' | 'EXPORT';
  referenceCode: string;
  beneficiaryName: string;
  advisingBank: string;
  amount: number;
  currency: string;
  amountUsdEq: number;
  incoterms: string;
  expiryDate: string;
  goodsOrContractSummary: string;
  marginAccountId?: string | null;
  marginRequirementPct?: number;
  marginHoldAmount?: number;
  aiDiscrepancyStatus: 'CLEAR' | 'WARNING' | 'CRITICAL' | 'UNSCREENED';
  aiDiscrepancyNotes: string[];
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'ISSUED' | 'SETTLED' | 'EXPIRED' | 'REJECTED';
  makerId: string;
  approvalRequestId: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface TradeFacilityLimit {
  corporateId: string;
  totalLimitUsd: number;
  defaultMarginPct: number;
  utilizedUsd: number;
  availableUsd: number;
  totalMarginHeldUsd: number;
  updatedAt: string;
}

export interface TradeDocumentRecord {
  id: string;
  corporateId: string;
  instrumentId: string;
  documentType: 'COMMERCIAL_INVOICE' | 'BILL_OF_LADING' | 'PACKING_LIST' | 'INSURANCE_CERT';
  documentNumber: string;
  shipmentDate: string;
  portOfLoading: string;
  portOfDischarge: string;
  statedAmount: number;
  currency: string;
  summaryNotes: string;
  createdAt: string;
}

export interface TradeAmendment {
  id: string;
  corporateId: string;
  instrumentId: string;
  referenceCode: string;
  instrumentType: 'LC' | 'BG';
  proposedAmount: number;
  proposedExpiryDate: string;
  proposedIncoterms: string;
  proposedGoodsSummary: string;
  deltaAmountUsdEq: number;
  deltaMarginHold: number;
  reason: string;
  status: 'PENDING_APPROVAL' | 'APPLIED' | 'REJECTED';
  makerId: string;
  makerName: string;
  approvalRequestId: string | null;
  createdAt: string;
}

export interface TradeClaim {
  id: string;
  corporateId: string;
  instrumentId: string;
  referenceCode: string;
  instrumentType: 'LC' | 'BG';
  claimReference: string;
  claimAmount: number;
  currency: string;
  claimantNote: string;
  status: 'PENDING_APPROVAL' | 'SETTLED' | 'REJECTED';
  makerId: string;
  makerName: string;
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
  actionType?: string | null;
  currency?: string | null;
  sourceAccountId?: string | null;
  minAmountUsd: number;
  maxAmountUsd: number | null;
  stages: ApprovalStagePolicy[];
  slaMinutes?: number;
  active: boolean;
}

export interface ApprovalPolicySnapshot {
  policyId: string;
  policyName: string;
  matchedDomain: ApprovalDomain | 'ALL';
  actionType: string | null;
  currency: string | null;
  sourceAccountId: string | null;
  minAmountUsd: number;
  maxAmountUsd: number | null;
  slaMinutes: number;
  capturedAt: string;
  stages: ApprovalStagePolicy[];
}

export interface ApprovalDecisionRecord {
  stageOrder: number;
  actorId: string;
  actorName: string;
  actorRole: Role;
  delegatedFromId?: string | null;
  action: 'APPROVE' | 'REJECT';
  comment: string;
  decidedAt: string;
}

export interface ApprovalDelegation {
  id: string;
  corporateId: string;
  delegatorId: string;
  delegatorName: string;
  delegateId: string;
  delegateName: string;
  domain: ApprovalDomain | 'ALL';
  maxAmountUsd: number;
  expiresAt: string;
  active: boolean;
  createdAt: string;
}

export interface ApprovalRequest {
  id: string;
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
  policyId: string;
  policyName: string;
  policySnapshot?: ApprovalPolicySnapshot;
  stages: ApprovalStagePolicy[];
  currentStageOrder: number;
  decisions: ApprovalDecisionRecord[];
  status: 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
  makerId: string;
  makerName: string;
  slaMinutes?: number;
  expiresAt?: string;
  decisionSignature?: string | null;
  callbackVerified?: boolean;
  tamperDetected?: boolean;
  aiRiskDossier: AiRiskDossier | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEvent {
  id: string;
  corporateId: string;
  actorId: string;
  actorSubjectId?: string;
  actorName: string;
  action: string;
  resourceType: string;
  resourceId: string;
  correlationId: string;
  beforeRedacted?: Record<string, unknown> | null;
  afterRedacted?: Record<string, unknown> | null;
  summary: string;
  chainIndex?: number;
  prevEventHash?: string;
  eventHash?: string;
  createdAt: string;
}

export interface AuditIntegrityReport {
  corporateId: string;
  valid: boolean;
  checkedCount: number;
  headHash: string;
  brokenEventId: string | null;
  verifiedAt: string;
}

export interface CbaPostingRecord {
  id: string;
  corporateId: string;
  paymentId: string;
  idempotencyKey: string;
  messageStandard: 'pacs.008' | 'pain.001';
  dispatchRef: string;
  amount: number;
  currency: string;
  debtorIban: string;
  creditorName: string;
  creditorIban: string;
  reconciliationStatus: 'PENDING' | 'MATCHED' | 'FAILED';
  iso20022Xml: string;
  createdAt: string;
  reconciledAt: string | null;
}

export type NotificationCategory =
  | 'PENDING_APPROVAL'
  | 'SETTLEMENT'
  | 'HIGH_RISK_AI'
  | 'LIQUIDITY_BREACH'
  | 'OUTBOX_DLQ';

export interface NotificationAlert {
  id: string;
  corporateId: string;
  targetRole: Role | 'ALL';
  category: NotificationCategory;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  message: string;
  resourceType: string;
  resourceId: string;
  correlationId: string;
  read?: boolean;
  createdAt: string;
}

export interface NotificationPreference {
  corporateId: string;
  actorId: string;
  pendingApprovals: boolean;
  settlements: boolean;
  highRiskAi: boolean;
  liquidityBreaches: boolean;
  updatedAt: string;
}

export interface ConsolidatedCashReport {
  corporateId: string;
  corporateName: string;
  generatedAt: string;
  generatedBy: string;
  entitledAccountCount: number;
  totalCashUsd: number;
  currencyPositions: Array<{
    currency: string;
    accountCount: number;
    totalLedger: number;
    totalAvailable: number;
    totalHold: number;
    usdEquivalent: number;
  }>;
  approvalCompliance: {
    totalWorkflows: number;
    approvedCount: number;
    rejectedCount: number;
    expiredCount: number;
    inReviewCount: number;
    hmacVerifiedCount: number;
    tamperAlertCount: number;
  };
  settlementSummary: {
    totalPayments: number;
    settledPayments: number;
    sentToCbaCount: number;
    cbaMessagesGenerated: number;
    cbaMatchedCount: number;
  };
  outboxSummary: {
    totalEvents: number;
    publishedCount: number;
    deadLetterCount: number;
  };
  auditIntegrity: AuditIntegrityReport;
  recentLedgerCount: number;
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
  receivableInvoices?: ReceivableInvoice[];
  beneficiaries?: BeneficiaryRecord[];
  payrollBatches?: PayrollBatch[];
  billers?: SadadBiller[];
  billPayments?: BillPaymentOrder[];
  ledgerEntries: LedgerEntry[];
  payments: PaymentOrder[];
  sweepRules: SweepRule[];
  sweepExecutions: SweepExecution[];
  notionalPools?: NotionalPool[];
  intercompanyLoans?: IntercompanyLoan[];
  fxConversionDeals?: FxConversionDeal[];
  tradeInstruments: TradeInstrument[];
  tradeFacility?: TradeFacilityLimit;
  tradeDocuments?: TradeDocumentRecord[];
  tradeAmendments?: TradeAmendment[];
  tradeClaims?: TradeClaim[];
  approvalPolicies: ApprovalPolicy[];
  approvalRequests: ApprovalRequest[];
  approvalDelegations?: ApprovalDelegation[];
  auditEvents: AuditEvent[];
  auditIntegrity?: AuditIntegrityReport;
  cbaPostings?: CbaPostingRecord[];
  outboxEvents?: OutboxEventRecord[];
  notifications?: {
    notifications: NotificationAlert[];
    unreadCount: number;
    preferences: NotificationPreference;
  };
  featureFlags?: CorporateFeatureFlag[];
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

export interface CopilotDraftProposal {
  kind: 'PAYMENT' | 'SWEEP';
  title: string;
  summary: string;
  fields: Record<string, string | number>;
}

export interface IdentityOverview {
  corporateName: string;
  actorProfile: {
    id: string;
    name: string;
    email: string;
    role: Role;
    passphraseConfigured: boolean;
    authEpoch: number;
    factors: Array<{
      id: string;
      factorType: 'TOTP' | 'WEBAUTHN';
      deviceLabel: string;
      verified: boolean;
      createdAt: string;
    }>;
  };
  stepUpPolicyEnabled: boolean;
  sessions: Array<{
    id: string;
    userId: string;
    actorName: string;
    corporateId: string;
    familyId: string;
    authEpoch: number;
    acr: string;
    amr: string[];
    deviceLabel: string;
    revoked: boolean;
    createdAt: string;
  }>;
  signingKeys: Array<{
    kid: string;
    algorithm: string;
    status: string;
    rotatedAt: string;
  }>;
  securityEvents: Array<{
    id: string;
    corporateId: string;
    userId: string | null;
    eventType: string;
    outcome: 'SUCCESS' | 'DENIED' | 'REVOKED';
    correlationId: string;
    detail: string;
    createdAt: string;
  }>;
}

export interface AccountLink {
  id: string;
  corporateId: string;
  memberId: string;
  accountId: string;
  accountKind: 'PHYSICAL' | 'VIRTUAL';
  permissions: AccountPermission[];
  status: 'ACTIVE' | 'REVOKED';
  version: number;
  updatedAt: string;
}

export interface AdminChangeProposal {
  id: string;
  corporateId: string;
  changeType: 'ONBOARD_MEMBER' | 'UPDATE_MEMBER' | 'UPDATE_ACCOUNT_LINK' | 'SUSPEND_CORPORATE';
  targetId: string;
  summary: string;
  payload: Record<string, unknown>;
  status: 'PENDING_APPROVAL' | 'APPLIED' | 'REJECTED';
  approvalRequestId: string | null;
  makerId: string;
  makerName: string;
  createdAt: string;
}

export interface OutboxEventRecord {
  id: string;
  corporateId: string;
  aggregateType: string;
  aggregateId: string;
  eventType:
    | 'CorporateUpdated'
    | 'EntitlementChanged'
    | 'PaymentApproved'
    | 'PaymentSettled'
    | 'PaymentRejected'
    | 'ApprovalWorkflowStarted'
    | 'ApprovalExecuted'
    | 'TradeIssued'
    | 'SweepExecuted'
    | 'CbaIso20022Dispatched'
    | 'DomainAuditRecorded'
    | 'CorporateFeatureUpdated';
  eventVersion: number;
  payload: Record<string, unknown>;
  correlationId: string;
  status?: 'PUBLISHED' | 'PENDING' | 'DEAD_LETTER';
  retryCount?: number;
  lastError?: string | null;
  replayedAt?: string | null;
  createdAt: string;
}

export type CorporateFeatureKey =
  | 'MENU_ACCOUNTS_VAM'
  | 'FEAT_VAM_HIERARCHY'
  | 'MENU_PAYMENTS'
  | 'FEAT_PAYROLL_BATCHES'
  | 'FEAT_BILL_PAYMENTS'
  | 'MENU_APPROVALS'
  | 'MENU_LIQUIDITY_FX'
  | 'FEAT_NOTIONAL_POOLING_FX'
  | 'MENU_TRADE_FINANCE'
  | 'MENU_AI_STUDIO'
  | 'FEAT_AI_COPILOT_DRAWER'
  | 'MENU_OPS_AUDIT_REPORTS'
  | 'FEAT_CBA_ISO20022'
  | 'MENU_IDENTITY_MFA'
  | 'MENU_ARCHITECTURE_SPECS';

export type CorporateFeatureCategory = 'MENU_MODULE' | 'SUB_FEATURE';

export type FeatureFlagPresetId =
  | 'FULL_ENTERPRISE'
  | 'CORE_CASH_PAYMENTS'
  | 'LEAN_SME_TREASURY';

export interface CorporateFeatureFlag {
  corporateId: string;
  featureKey: CorporateFeatureKey;
  menuKey: string;
  category: CorporateFeatureCategory;
  displayName: string;
  description: string;
  parentFeatureKey: CorporateFeatureKey | null;
  enabled: boolean;
  coreRequired: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface FeatureFlagPresetInfo {
  id: FeatureFlagPresetId;
  label: string;
  description: string;
  disabledKeys: CorporateFeatureKey[];
}

export interface CorporateAdminOverview {
  entities: Corporate[];
  departments: Department[];
  members: CorporateMember[];
  accountLinks: AccountLink[];
  pendingAdminChanges: AdminChangeProposal[];
  outboxEvents: OutboxEventRecord[];
  entitlementSnapshotVersion: number;
  featureFlags?: CorporateFeatureFlag[];
}


