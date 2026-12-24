import { planCash,previewErp,statementRows } from './treasury-workbench.ts';
import { authMode, createPilotIdentityRouter, pilotToken, pilotSession, sameOrigin, type PilotIdentityConfig } from './pilot-auth.ts';
import { type DurableState } from './durable-state.ts';
import { positiveMoney } from './money.ts';
import { countryPacks } from './country-packs.ts';
import { reconcileStatement } from './reconciliation.ts';
import crypto from 'node:crypto';
import { aiModelConfigured } from './ai-provider.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  createReceivableInvoice,
  exportAccountStatement,
  getEntitledAccounts,
  postReceivableCredit,
  provisionVirtualAccount,
  queryAccountStatements,
  requestCloseVirtualAccount,
  reservePaymentHoldAtomic,
} from './account-service.ts';
import {
  parsePaymentInstruction,
  predictLiquidityAndSweeps,
  runTreasuryCopilot,
  screenPaymentRisk,
  screenTradeDiscrepancy,
  streamTreasuryCopilot,
  strictAiAccounts,
} from './ai-service.ts';
import {
  computeCanonicalDomainHash,
  computePayloadHash,
  createApprovalDelegation,
  DomainHttpError,
  getApprovalEngineOverview,
  processApprovalDecision,
  recordAuditEvent,
  registerAdminGovernanceHandler,
  revokeApprovalDelegation,
  submitToApprovalEngine,
  sweepExpiredApprovals,
  verifyApprovalCallback,
} from './approval-engine.ts';
import {
  aggregateTreasuryOverview,
  issueBffSession,
  revokeBffSession,
  verifyBffSession,
} from './bff-aggregator.ts';
import {
  applyAdminGovernanceDecision,
  assertAccountPermission,
  createDepartment,
  createSubsidiaryEntity,
  getCorporateAdminOverview,
  isMemberSnapshotRevoked,
  stageAccountLinkMutation,
  stageCorporateSuspension,
  stageMemberMutation,
  stageMemberOnboarding,
  updateCorporateEntity,
  updateDepartment,
} from './corporate-admin-service.ts';
import {
  edgeGatewayIngress,
  GATEWAY_PAYLOAD_CAPS,
  sendProblemDetails,
  tieredBoundedJsonParser,
} from './edge-gateway.ts';
import {
  applyCorporateFeaturePreset,
  assertCorporateFeatureEnabled,
  FEATURE_PRESETS,
  getCorporateFeatureFlags,
  isCorporateFeatureEnabled,
  updateCorporateFeatureFlag,
} from './feature-flag-db.ts';
import {
  assertStepUpIfRequired,
  claimOrSetPassphrase,
  completeOidcMfa,
  enrollTotpMfa,
  exchangeOidcToken,
  getIdentityOverview,
  getJwksDocument,
  IdentityError,
  introspectOpaqueToken,
  issueStepUpChallenge,
  registerPasskeyFactor,
  revokeIdentitySession,
  rotateSigningKey,
  setCorporateStepUpPolicy,
  startOidcAuthorization,
  verifyEnrolledTotp,
  verifyStepUpChallenge,
} from './identity-service.ts';
import {
  bookFxConversionDeal,
  createApprovalGatedSweepRule,
  createNotionalPool,
  evaluateSweepRule,
  simulateNotionalPool,
} from './liquidity-service.ts';
import {
  applyPaymentClearingCallback,
  createLockedPaymentQuote,
  listCorporateBeneficiaries,
  registerBeneficiary,
  stageBeneficiaryStatusChange,
  submitBillPayment,
  submitPayrollBatch,
} from './payment-factory-service.ts';
import {
  buildConsolidatedCashReport,
  dispatchCbaIso20022Posting,
  exportAuditTrailCsv,
  exportConsolidatedComplianceCsv,
  getNotificationPreferences,
  listCbaPostings,
  listCorporateOutboxEvents,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  reconcileCbaPosting,
  replayDeadLetterOutboxEvent,
  simulateOutboxDeadLetter,
  subscribeCorporateNotifications,
  updateNotificationPreferences,
  verifyAuditHashChain,
} from './phase10-service.ts';
import {
  accounts,
  approvalDelegations,
  approvalPolicies,
  approvalRequests,
  auditEvents,
  beneficiaries,
  billPayments,
  convertCurrency,
  corporates,
  FX_RATES,
  fxConversionDeals,
  idempotencyDigests,
  idempotencyPayments,
  intercompanyLoans,
  ledgerEntries,
  lockedQuotes,
  MARKETS,
  members,
  notionalPools,
  payments,
  payrollBatches,
  receivableInvoices,
  sadadBillers,
  sweepExecutions,
  sweepRules,
  toUsdEquivalent,
  tradeAmendments,
  tradeClaims,
  tradeDocuments,
  tradeInstruments,
  virtualAccounts,
} from './store.ts';
import {
  attachTradeDocument,
  closeTradeInstrument,
  createTradeInstrument,
  getTradeFacilitySummary,
  lodgeTradeClaim,
  proposeTradeAmendment,
  runUcp600RuleCheck,
  submitTradeInstrumentDraft,
} from './trade-finance-service.ts';
import type {
  AccountPermission,
  ApprovalDomain,
  BeneficiaryRecord,
  CorporateMember,
  PaymentOrder,
  Role,
  SweepExecution,
  TradeDocumentRecord,
  TradeInstrumentSubType,
} from './types.ts';

registerAdminGovernanceHandler(applyAdminGovernanceDecision);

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

export const sendProblem = sendProblemDetails;

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return null;
  return trimmed.slice(7).trim() || null;
}

function resolveTenantContext(req: Request): { corporateId: string; actor: CorporateMember } {
  const headerCorpId =
    typeof req.headers['x-corporate-id'] === 'string' ? req.headers['x-corporate-id'].trim() : '';
  const queryCorpId =
    typeof req.query?.corporateId === 'string' ? req.query.corporateId.trim() : '';
  const bodyObj =
    req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : null;
  const bodyCorpId =
    bodyObj && typeof bodyObj.corporateId === 'string' ? bodyObj.corporateId.trim() : '';

  // REQ-P1-003 & REQ-P3-006: Bearer BFF session resolves tenant/actor server-side and rejects cross-tenant probes
  const mode=authMode();
  const bearerToken = mode==='oidc'?pilotToken(req):extractBearerToken(req);
  if ((mode==='oidc'||req.path.startsWith('/cib/v1/ai')) && bearerToken === null) {
    throw new DomainHttpError(401, 'An active session is required');
  }
  if (bearerToken !== null) {
    const session = verifyBffSession(bearerToken,mode);
    if (!session) {
      throw new DomainHttpError(401, 'BFF session token is missing, invalid, or expired');
    }
    if (
      (headerCorpId && headerCorpId !== session.corporateId) ||
      (queryCorpId && queryCorpId !== session.corporateId) ||
      (bodyCorpId && bodyCorpId !== session.corporateId) ||
      (typeof req.headers['x-actor-id'] === 'string' && req.headers['x-actor-id'] !== session.actorId)
    ) {
      throw new DomainHttpError(404, 'Corporate workspace unavailable');
    }
    const corporate = corporates.find((c) => c.id === session.corporateId && c.status === 'ACTIVE');
    const actor = members.find(
      (m) => m.id === session.actorId && m.corporateId === session.corporateId && m.status === 'ACTIVE',
    );
    if (!corporate || !actor || isMemberSnapshotRevoked(corporate.id, actor.id)) {
      throw new DomainHttpError(403, 'Session corporate membership is suspended or inactive');
    }
    return { corporateId: corporate.id, actor };
  }

  const requestedCorpId = headerCorpId || 'corp-gulf';
  if (
    (queryCorpId && queryCorpId !== requestedCorpId) ||
    (bodyCorpId && bodyCorpId !== requestedCorpId)
  ) {
    throw new DomainHttpError(404, 'Corporate workspace unavailable');
  }

  const corporate = corporates.find((c) => c.id === requestedCorpId && c.status === 'ACTIVE');
  if (!corporate) {
    throw new DomainHttpError(404, 'Corporate entity not found or suspended');
  }

  const requestedActorId =
    typeof req.headers['x-actor-id'] === 'string' ? req.headers['x-actor-id'].trim() : '';
  const corpMembers = members.filter((m) => m.corporateId === corporate.id && m.status === 'ACTIVE');
  const actor = requestedActorId
    ? corpMembers.find((m) => m.id === requestedActorId)
    : corpMembers[0];

  if (!actor || isMemberSnapshotRevoked(corporate.id, actor.id)) {
    throw new DomainHttpError(403, 'Active corporate membership required for requested entity');
  }
  return { corporateId: corporate.id, actor };
}

function paramStr(raw: string | string[] | undefined): string {
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
}

export function createCibApiRouter(options: {identity?:PilotIdentityConfig;state?:DurableState} = {}): express.Router {
  if(authMode()==='oidc' && (!options.identity||!options.state))throw new Error('OIDC pilot requires identity and durable state');
  const router = express.Router();

  // Phase 1 Edge Gateway Ingress + Route-Tiered Bounded JSON Deserialization
  router.use(edgeGatewayIngress);
  router.use(tieredBoundedJsonParser);
  router.use('/auth/v1',createPilotIdentityRouter(options.identity));
  // Explicit allowlist in authenticated mode; legacy identity/admin/clearing commands are demo-only.
  router.use((req,res,next)=>{
    if(authMode()!=='oidc')return next();
    if(req.method==='GET' && req.path==='/platform/capabilities')return next();
    const reads=new Set(['/pilot/v1/workspace','/pilot/v1/countries','/pilot/v1/statement','/pilot/v1/journal']);
    const writes=new Set(['/cib/v1/payments/quote','/cib/v1/payments','/cib/v1/ai/copilot','/cib/v1/ai/parse-payment','/pilot/v1/reconcile','/pilot/v1/cash-plan','/pilot/v1/erp-preview']);
    const decision=req.method==='POST'&&/^\/cib\/v1\/approvals\/[^/]+\/decision$/.test(req.path);
    if(!((req.method==='GET'&&reads.has(req.path))||(req.method==='POST'&&writes.has(req.path))||decision)){
      throw new DomainHttpError(404,'Module not available in authenticated pilot mode');
    }
    resolveTenantContext(req);
    if(req.method==='POST'&&!sameOrigin(req,options.identity!.origin))throw new DomainHttpError(403,'Same-origin request required');
    if(!options.state!.isHealthy())throw new DomainHttpError(503,'Banking storage unavailable');
    if((decision||req.path==='/cib/v1/payments')&&Date.now()-(pilotSession(req)?.authTimeMs??0)>300000)throw new DomainHttpError(403,'Recent organization MFA required. Sign out and sign in again.');
    if(decision||req.path==='/cib/v1/payments'||req.path==='/cib/v1/payments/quote')return options.state!.protect(req,res,next);
    next();
  });
  // Synthetic country coverage, no network connector or scheme membership.
  router.get('/pilot/v1/countries',(req,res)=>{
    if(authMode()==='demo'&&!extractBearerToken(req))throw new DomainHttpError(401,'Session required');
    resolveTenantContext(req);res.json(countryPacks);
  });
  router.get('/pilot/v1/workspace',(req,res)=>{
    if(authMode()==='demo'&&!extractBearerToken(req))throw new DomainHttpError(401,'Session required');
    const {corporateId,actor}=resolveTenantContext(req);
    const visible=isCorporateFeatureEnabled(corporateId,'MENU_ACCOUNTS_VAM')?strictAiAccounts(corporateId,actor.id):[];
    const ids=new Set(visible.map(a=>a.id));
    const debitIds=new Set(strictAiAccounts(corporateId,actor.id,'INITIATE_PAYMENT').map(a=>a.id));
    const reviewIds=new Set(strictAiAccounts(corporateId,actor.id,'APPROVE_PAYMENT').map(a=>a.id));
    const paymentEnabled=isCorporateFeatureEnabled(corporateId,'MENU_PAYMENTS');
    const availablePayments=paymentEnabled?payments.filter(p=>p.corporateId===corporateId&&ids.has(p.fromAccountId)):[];
    const approvalIds=new Set(availablePayments.map(p=>p.id));
    res.json({
      corporate:corporates.find(c=>c.id===corporateId),actor:{id:actor.id,name:actor.name,role:actor.role},
      accounts:visible.map(a=>({...a,canDebit:debitIds.has(a.id),canApprove:reviewIds.has(a.id)})),
      beneficiaries:paymentEnabled?beneficiaries.filter(b=>b.corporateId===corporateId&&b.status==='ACTIVE'&&b.sanctionsStatus==='CLEAR').map(b=>({id:b.id,name:b.name,country:b.country,currency:b.currency,accountSuffix:b.iban.slice(-4)})):[],
      payments:availablePayments.map(p=>({id:p.id,beneficiaryName:p.beneficiaryName,amount:p.amount,currency:p.currency,status:p.status,createdAt:p.createdAt,fromAccountId:p.fromAccountId,approvalRequestId:p.approvalRequestId})),
      approvals:approvalRequests.filter(a=>a.corporateId===corporateId&&a.domain==='PAYMENT'&&approvalIds.has(a.entityId)).map(a=>({id:a.id,summary:a.summary,amount:a.amount,currency:a.currency,status:a.status,expiresAt:a.expiresAt,canDecide:a.status==='IN_REVIEW'&&Date.parse(a.expiresAt)>Date.now()&&!!a.sourceAccountId&&reviewIds.has(a.sourceAccountId)&&a.makerId!==actor.id&&a.stages.some(s=>s.stageOrder===a.currentStageOrder&&(s.requiredRole===actor.role||(s.requiredRole==='CHECKER'&&actor.role==='TREASURER')))})),
      aiConfigured:aiModelConfigured(),assistantEnabled:isCorporateFeatureEnabled(corporateId,'FEAT_AI_COPILOT_DRAWER'),paymentEnabled,
    });
  });
  router.post('/pilot/v1/reconcile',(req,res)=>{
    if(authMode()==='demo'&&!extractBearerToken(req))throw new DomainHttpError(401,'Session required');
    const {corporateId,actor}=resolveTenantContext(req);
    assertCorporateFeatureEnabled(corporateId,'MENU_ACCOUNTS_VAM');
    const body=req.body as Record<string,unknown>;
    const result=reconcileStatement(corporateId,actor,String(body.accountId??''),body.rows);
    res.json(result);
  });


  router.post('/pilot/v1/cash-plan',(req,res)=>{
    if(authMode()==='demo'&&!extractBearerToken(req))throw new DomainHttpError(401,'Session required');
    const {corporateId,actor}=resolveTenantContext(req);
    assertCorporateFeatureEnabled(corporateId,'MENU_ACCOUNTS_VAM');
    res.json(planCash(corporateId,actor.id,req.body?.accountId,req.body?.rows));
  });
  router.post('/pilot/v1/erp-preview',(req,res)=>{
    if(authMode()==='demo'&&!extractBearerToken(req))throw new DomainHttpError(401,'Session required');
    const {corporateId,actor}=resolveTenantContext(req);
    assertCorporateFeatureEnabled(corporateId,'MENU_PAYMENTS');
    res.json(previewErp(corporateId,actor,req.body?.rows));
  });
  router.get('/pilot/v1/statement',(req,res)=>{
    if(authMode()==='demo'&&!extractBearerToken(req))throw new DomainHttpError(401,'Session required');
    const {corporateId,actor}=resolveTenantContext(req);
    assertCorporateFeatureEnabled(corporateId,'MENU_ACCOUNTS_VAM');
    res.json(statementRows(corporateId,actor.id,req.query.accountId));
  });
  router.get('/pilot/v1/journal',(req,res)=>{
    const {corporateId,actor}=resolveTenantContext(req);
    assertCorporateFeatureEnabled(corporateId,'MENU_ACCOUNTS_VAM');
    if(!options.state)throw new DomainHttpError(404,'Durable journal is available in authenticated mode');
    const account=strictAiAccounts(corporateId,actor.id).find(a=>a.id===req.query.accountId);
    if(!account)throw new DomainHttpError(403,'Account entitlement required');
    res.json(options.state.journal(corporateId,account.id));
  });

  // Corporate DB-Backed Module & Feature Flag Enforcement (Fail-Closed)
  router.use((req: Request, _res: Response, next: NextFunction) => {
    const p = req.path;
    const gate = (featureKey: Parameters<typeof assertCorporateFeatureEnabled>[1]) => {
      const { corporateId } = resolveTenantContext(req);
      assertCorporateFeatureEnabled(corporateId, featureKey);
    };

    if (p.startsWith('/cib/v1/accounts/virtual') || p.startsWith('/cib/v1/accounts/receivables')) {
      gate('FEAT_VAM_HIERARCHY');
    } else if (p.startsWith('/cib/v1/accounts')) {
      gate('MENU_ACCOUNTS_VAM');
    } else if (p.startsWith('/cib/v1/payroll')) {
      gate('FEAT_PAYROLL_BATCHES');
    } else if (p.startsWith('/cib/v1/bills')) {
      gate('FEAT_BILL_PAYMENTS');
    } else if (p.startsWith('/cib/v1/payments') || p.startsWith('/cib/v1/beneficiaries')) {
      gate('MENU_PAYMENTS');
    } else if (p.startsWith('/cib/v1/liquidity/notional-pools') || p.startsWith('/cib/v1/liquidity/fx')) {
      gate('FEAT_NOTIONAL_POOLING_FX');
    } else if (p.startsWith('/cib/v1/liquidity')) {
      gate('MENU_LIQUIDITY_FX');
    } else if (p.startsWith('/cib/v1/trade')) {
      gate('MENU_TRADE_FINANCE');
    } else if (p.startsWith('/cib/v1/ai/copilot')) {
      gate('FEAT_AI_COPILOT_DRAWER');
    } else if (p.startsWith('/cib/v1/ai')) {
      gate('MENU_AI_STUDIO');
    } else if (p.startsWith('/cib/v1/cba') || p.startsWith('/cib/v1/outbox')) {
      gate('FEAT_CBA_ISO20022');
    } else if (
      p.startsWith('/cib/v1/audit') ||
      p.startsWith('/cib/v1/reports') ||
      p.startsWith('/cib/v1/notifications')
    ) {
      gate('MENU_OPS_AUDIT_REPORTS');
    } else if (p.startsWith('/cib/v1/specs')) {
      gate('MENU_ARCHITECTURE_SPECS');
    } else if (
      p.startsWith('/identity/v1/mfa') ||
      p.startsWith('/identity/v1/sessions') ||
      p.startsWith('/identity/v1/jwks')
    ) {
      gate('MENU_IDENTITY_MFA');
    }
    next();
  });

  // REQ-P1-005: Platform Capabilities Endpoint (no internal hostnames or topology)
  router.get('/platform/capabilities', (_req: Request, res: Response) => {
    if(authMode()==='oidc'){res.json({product:'CIB Nexus',simulationOnly:true,authenticationEnabled:true,bankConnectivityEnabled:false,mode:'oidc',modules:['accounts','payments','approvals','reconciliation','assistant'],aiEnabled:aiModelConfigured()});return;}
    res.json({
      product: 'CIB Nexus',
      activePhase: 10,
      phase: 10,
      authenticationEnabled: authMode()==='oidc', // Externally authenticated synthetic pilot only.
      simulationOnly: true,
      paymentsEnabled: true,
      approvalsEnabled: true,
      businessAuditEnabled: true, // In-memory simulation, not durable evidence.
      bankConnectivityEnabled: false,
      aiEnabled: aiModelConfigured(),
      gateway: {
        singleEdgeEntry: true,
        standardPayloadCapBytes: GATEWAY_PAYLOAD_CAPS.STANDARD_COMMAND_BYTES,
        bulkPayloadCapBytes: GATEWAY_PAYLOAD_CAPS.BULK_OR_COPILOT_BYTES,
        multipartAiCapBytes: GATEWAY_PAYLOAD_CAPS.AI_INVOICE_MULTIPART_BYTES,
      },
      bff: {
        reactiveFanOut: true,
        opaqueSessionRelay: true,
        fixedOriginAllowlist: true,
      },
      identity: {
        oidcPkceS256: true,
        mfaTotpEnvelopeEncrypted: true,
        webauthnPasskeys: true,
        refreshTokenFamilyRotation: true,
        stepUpAuth: true,
      },
      corporateAdmin: {
        multiEntityMaster: true,
        departmentTreeCycleGuard: true,
        granularAccountLinks: true,
        dualControlAdminMutations: true,
        outboxEvents: true,
        dbFeatureFlags: true,
      },
      approvalEngine: {
        reusableStarterContract: true,
        multiLevelQuorum: true,
        hmacSignedCallbacks: true,
        tamperDigestVerification: true,
        slaExpiryAndDelegations: true,
      },
      accountsVam: {
        multiCurrencyAccounts: true,
        hierarchicalVamTree: true,
        cumulativeVamInvariant: true,
        autoReceivableReconciliation: true,
        atomicDoubleEntryHolds: true,
        camt053AndMt940Exports: true,
      },
      paymentsFactory: {
        unifiedRails: true,
        beneficiaryAllowlist: true,
        preSubmitPricingQuotes: true,
        payrollBatchValidation: true,
        regionalBillers: true,
        cbaClearingCallbacks: true,
      },
      liquidityFx: {
        automatedSweepStructures: true,
        notionalPoolingSimulation: true,
        intercompanyLoanTracking: true,
        fxSpotAndForwardDesk: true,
        approvalGatedRulesAndSweeps: true,
      },
      tradeFinance: {
        lcIssuanceAndAmendments: true,
        bankGuaranteesAndClaims: true,
        documentVaultAndUcp600Screening: true,
        creditFacilityAndMarginHolds: true,
      },
      aiIntelligence: {
        copilotSseStreaming: true,
        groundedToolCalling: false, // No LLM tool executions.
        localIntentClassification: aiModelConfigured(),
        textDraftExtraction: aiModelConfigured(),
        invoiceMultimodalParser: false,
        fraudSanctionsScreening: false,
        illustrativeRiskReview: true,
        predictiveLiquiditySweeps: false,
        availableCashSnapshot: true,
      },
      enterpriseOps: {
        immutableAuditHashChain: true,
        piiRedactedAudit: true,
        regulatoryReportingExports: true,
        reactiveSseNotifications: true,
        coreBankingIso20022: true,
        transactionalOutboxDlq: true,
      },
    });
  });

  // --- Phase 2: Identity, OIDC PKCE, MFA, Refresh Rotation, JWKS & Step-Up Routes ---

  router.get('/identity/v1/state', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    res.json(getIdentityOverview(corporateId, actor));
  });

  router.post('/identity/v1/credentials/claim', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const passphrase = String(body.passphrase ?? '');
    res.status(201).json(claimOrSetPassphrase({ corporateId, actor, passphrase, correlationId }));
  });

  router.post('/identity/v1/mfa/enroll', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const deviceLabel = String(body.deviceLabel ?? 'Corporate Authenticator').trim();
    res.status(201).json(enrollTotpMfa({ corporateId, actor, deviceLabel, correlationId }));
  });

  router.post('/identity/v1/mfa/verify', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json(verifyEnrolledTotp({ corporateId, actor, code: String(body.code ?? ''), correlationId }));
  });

  router.post('/identity/v1/mfa/passkey', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const deviceLabel = String(body.deviceLabel ?? 'Corporate YubiKey / Passkey').trim();
    res.status(201).json(registerPasskeyFactor({ corporateId, actor, deviceLabel, correlationId }));
  });

  router.post('/identity/v1/oauth2/authorize', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json(
      startOidcAuthorization({
        email: String(body.email ?? ''),
        passphrase: String(body.passphrase ?? ''),
        clientId: String(body.clientId ?? 'cib-channel-bff'),
        codeChallenge: String(body.codeChallenge ?? ''),
        state: String(body.state ?? ''),
        nonce: String(body.nonce ?? ''),
        correlationId,
      }),
    );
  });

  router.post('/identity/v1/oauth2/mfa', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json(
      completeOidcMfa({
        code: String(body.code ?? ''),
        totpCode: typeof body.totpCode === 'string' ? body.totpCode : undefined,
        usePasskey: Boolean(body.usePasskey),
        correlationId,
      }),
    );
  });

  router.post('/identity/v1/oauth2/token', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json(
      exchangeOidcToken({
        grantType: String(body.grantType ?? 'authorization_code'),
        code: typeof body.code === 'string' ? body.code : undefined,
        codeVerifier: typeof body.codeVerifier === 'string' ? body.codeVerifier : undefined,
        refreshToken: typeof body.refreshToken === 'string' ? body.refreshToken : undefined,
        deviceLabel: typeof body.deviceLabel === 'string' ? body.deviceLabel : undefined,
        correlationId,
      }),
    );
  });

  router.post('/identity/v1/oauth2/introspect', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json(introspectOpaqueToken(String(body.token ?? '')));
  });

  router.get('/identity/v1/oauth2/jwks', (_req: Request, res: Response) => {
    res.json(getJwksDocument());
  });

  router.post('/identity/v1/jwks/rotate', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    res.json({ keys: rotateSigningKey({ corporateId, actor, correlationId }) });
  });

  router.post('/identity/v1/sessions/:id/revoke', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    revokeIdentitySession({
      corporateId,
      sessionId: paramStr(req.params.id),
      actor,
      correlationId,
    });
    res.status(204).end();
  });

  router.post('/identity/v1/step-up/challenge', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.status(201).json(
      issueStepUpChallenge({
        corporateId,
        actor,
        purpose: String(body.purpose ?? 'PRIVILEGED_ACTION'),
        correlationId,
      }),
    );
  });

  router.post('/identity/v1/step-up/verify', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json(
      verifyStepUpChallenge({
        corporateId,
        actor,
        challengeId: String(body.challengeId ?? ''),
        totpCode: typeof body.totpCode === 'string' ? body.totpCode : undefined,
        usePasskey: Boolean(body.usePasskey),
        correlationId,
      }),
    );
  });

  router.post('/identity/v1/step-up/policy', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const enabled = setCorporateStepUpPolicy({
      corporateId,
      actor,
      enabled: Boolean(body.enabled),
      correlationId,
    });
    res.json({ stepUpPolicyEnabled: enabled });
  });

  // REQ-P1-003: Opaque BFF Session Issuance, Introspection & Revocation
  router.post('/bff/v1/session/issue', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const corporateId = String(body.corporateId ?? '').trim();
    const actorId = String(body.actorId ?? '').trim();
    const issued = issueBffSession(corporateId, actorId);
    if (!issued) {
      throw new DomainHttpError(403, 'Invalid corporate entity or inactive corporate member');
    }
    res.status(201).json(issued);
  });

  router.get('/bff/v1/session', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const session = token ? verifyBffSession(token) : null;
    if (!session) {
      throw new DomainHttpError(401, 'Valid BFF session Bearer token is required');
    }
    res.json({
      sessionId: session.sessionId,
      corporateId: session.corporateId,
      actorId: session.actorId,
      role: session.role,
      issuedAt: session.issuedAt,
      expiresAt: session.expiresAt,
    });
  });

  router.post('/bff/v1/session/revoke', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (token) revokeBffSession(token);
    res.status(204).end();
  });

  // REQ-P1-002: Parallel Fan-Out Treasury Overview Aggregator
  router.get('/bff/v1/treasury/overview', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { corporateId } = resolveTenantContext(req);
      const overview = await aggregateTreasuryOverview(corporateId);
      res.json(overview);
    } catch (err) {
      next(err);
    }
  });

  // Bootstrap metadata: active corporates, active members, markets, FX rates, specs catalog
  router.get('/cib/v1/bootstrap', (_req: Request, res: Response) => {
    res.json({
      corporates: corporates.filter((c) => c.status === 'ACTIVE'),
      members: members.filter((m) => m.status === 'ACTIVE'),
      markets: MARKETS,
      fxRates: FX_RATES,
      specs: SPEC_FILES.map(({ slug, title }) => ({ slug, title })),
      aiConfigured: aiModelConfigured(),
    });
  });

  // Scoped corporate workspace state
  router.get('/cib/v1/workspace', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    sweepExpiredApprovals(corporateId, correlationId);
    const corpAccounts = getEntitledAccounts(corporateId, actor);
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
      receivableInvoices: receivableInvoices.filter((inv) => inv.corporateId === corporateId),
      beneficiaries: beneficiaries.filter((b) => b.corporateId === corporateId),
      payrollBatches: payrollBatches.filter((b) => b.corporateId === corporateId),
      billers: sadadBillers,
      billPayments: billPayments.filter((b) => b.corporateId === corporateId),
      ledgerEntries: ledgerEntries.filter((l) => l.corporateId === corporateId).slice(0, 60),
      payments: payments.filter((p) => p.corporateId === corporateId),
      sweepRules: sweepRules.filter((s) => s.corporateId === corporateId),
      sweepExecutions: sweepExecutions.filter((s) => s.corporateId === corporateId),
      notionalPools: notionalPools.filter((p) => p.corporateId === corporateId),
      intercompanyLoans: intercompanyLoans.filter((l) => l.corporateId === corporateId),
      fxConversionDeals: fxConversionDeals.filter((d) => d.corporateId === corporateId),
      tradeInstruments: tradeInstruments.filter((t) => t.corporateId === corporateId),
      tradeFacility: getTradeFacilitySummary(corporateId),
      tradeDocuments: tradeDocuments.filter((d) => d.corporateId === corporateId),
      tradeAmendments: tradeAmendments.filter((a) => a.corporateId === corporateId),
      tradeClaims: tradeClaims.filter((c) => c.corporateId === corporateId),
      approvalPolicies: approvalPolicies.filter((p) => p.corporateId === corporateId),
      approvalRequests: approvalRequests.filter((r) => r.corporateId === corporateId),
      approvalDelegations: approvalDelegations.filter((d) => d.corporateId === corporateId),
      auditEvents: auditEvents.filter((e) => e.corporateId === corporateId).slice(0, 80),
      auditIntegrity: verifyAuditHashChain(corporateId),
      cbaPostings: listCbaPostings(corporateId),
      outboxEvents: listCorporateOutboxEvents(corporateId),
      notifications: listNotifications(corporateId, actor.id),
      featureFlags: getCorporateFeatureFlags(corporateId),
    });
  });

  // --- Phase 5: Accounts, Real-Time Double-Entry Ledger, VAM & Statements ---

  router.get('/cib/v1/accounts', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const entitledAccounts = getEntitledAccounts(corporateId, actor);
    const entitledIds = new Set(entitledAccounts.map((a) => a.id));
    res.json({
      accounts: entitledAccounts,
      virtualAccounts: virtualAccounts.filter(
        (v) => v.corporateId === corporateId && entitledIds.has(v.masterAccountId),
      ),
      receivableInvoices: receivableInvoices.filter((inv) => inv.corporateId === corporateId),
    });
  });

  // Create Virtual IBAN (VAM) with cumulative liquidity invariant & multi-tier parent validation
  router.post('/cib/v1/accounts/virtual', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const vam = provisionVirtualAccount({
      corporateId,
      actor,
      masterAccountId: String(body.masterAccountId ?? ''),
      parentVirtualId:
        typeof body.parentVirtualId === 'string' && body.parentVirtualId.trim()
          ? body.parentVirtualId.trim()
          : null,
      name: String(body.name ?? ''),
      businessUnit: String(body.businessUnit ?? ''),
      autoReconcileTag: String(body.autoReconcileTag ?? ''),
      allocatedBalance: Number(body.allocatedBalance) || 0,
      correlationId,
    });
    res.status(201).json(vam);
  });

  // Close Virtual IBAN (VAM) -> immediate close if zero balance, or dual-control approval if funded
  router.post('/cib/v1/accounts/virtual/:id/close', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const result = requestCloseVirtualAccount({
      corporateId,
      actor,
      virtualAccountId: paramStr(req.params.id),
      correlationId,
    });
    res.status(result.approvalId ? 202 : 200).json(result);
  });

  // Register Receivable Invoice for VAM auto-reconciliation
  router.post('/cib/v1/accounts/receivables/invoices', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const invoice = createReceivableInvoice({
      corporateId,
      actor,
      virtualAccountId: String(body.virtualAccountId ?? ''),
      invoiceNumber: String(body.invoiceNumber ?? ''),
      customerName: String(body.customerName ?? ''),
      expectedAmount: Number(body.expectedAmount) || 0,
      dueDate: String(body.dueDate ?? '2026-12-31'),
      correlationId,
    });
    res.status(201).json(invoice);
  });

  // Post Inbound Collection Credit to a VAM with Auto-Reconciliation & Double-Entry Ledger Posting
  router.post('/cib/v1/accounts/receivables/credit', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = postReceivableCredit({
      corporateId,
      actor,
      virtualAccountId: String(body.virtualAccountId ?? ''),
      amount: Number(body.amount) || 0,
      reference: String(body.reference ?? ''),
      description: String(body.description ?? ''),
      correlationId,
    });
    res.status(201).json(result);
  });

  // Account Statements Query + VAM Balance Roll-up
  router.get('/cib/v1/accounts/statements', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const accountId = typeof req.query.accountId === 'string' ? req.query.accountId.trim() : undefined;
    const virtualAccountId =
      typeof req.query.virtualAccountId === 'string' ? req.query.virtualAccountId.trim() : undefined;
    const fromDate = typeof req.query.from === 'string' ? req.query.from.trim() : undefined;
    const toDate = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    res.json(
      queryAccountStatements({
        corporateId,
        actor,
        accountId: accountId || undefined,
        virtualAccountId: virtualAccountId || undefined,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        q,
      }),
    );
  });

  // Account Statement Export (ISO 20022 camt.053.001.08 XML or SWIFT MT940)
  router.get('/cib/v1/accounts/statements/export', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const accountId = typeof req.query.accountId === 'string' ? req.query.accountId.trim() : '';
    if (!accountId) {
      throw new DomainHttpError(400, 'accountId query parameter is required');
    }
    const format = req.query.format === 'mt940' ? 'mt940' : 'camt053';
    const fromDate = typeof req.query.from === 'string' ? req.query.from.trim() : undefined;
    const toDate = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;

    const exported = exportAccountStatement({
      corporateId,
      actor,
      accountId,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      format,
    });
    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.send(exported.body);
  });

  // --- Phase 6: Beneficiaries, Pricing/FX Quotes, Payments Factory, Payroll & Regional Rails ---

  router.get('/cib/v1/beneficiaries', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    res.json({ beneficiaries: listCorporateBeneficiaries(corporateId) });
  });

  router.post('/cib/v1/beneficiaries', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const cat = String(body.category ?? 'VENDOR').toUpperCase();
    const category: BeneficiaryRecord['category'] =
      cat === 'SUBSIDIARY' || cat === 'UTILITY' || cat === 'TAX_AUTHORITY' ? cat : 'VENDOR';
    const result = registerBeneficiary({
      corporateId,
      actor,
      shortCode: String(body.shortCode ?? ''),
      name: String(body.name ?? ''),
      category,
      country: String(body.country ?? ''),
      currency: String(body.currency ?? 'USD'),
      bankName: String(body.bankName ?? ''),
      bic: String(body.bic ?? ''),
      iban: String(body.iban ?? ''),
      correlationId,
    });
    res.status(201).json(result);
  });

  router.post('/cib/v1/beneficiaries/:id/status', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const action = body.action === 'SUSPEND' ? 'SUSPEND' : 'ACTIVATE';
    const result = stageBeneficiaryStatusChange({
      corporateId,
      actor,
      beneficiaryId: paramStr(req.params.id),
      action,
      correlationId,
    });
    res.status(202).json(result);
  });

  router.post('/cib/v1/payments/quote', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const account = strictAiAccounts(corporateId, actor.id, 'INITIATE_PAYMENT').find(a=>a.id===String(body.fromAccountId ?? ''));
    if (!account || !strictAiAccounts(corporateId, actor.id).some(a=>a.id===account.id)) throw new DomainHttpError(403, 'An entitled debit account is required');
    const destination = String(body.toCountry ?? '').toUpperCase();
    const type: PaymentOrder['type'] = account.country === destination ? 'DEMO_DOMESTIC' : 'DEMO_CROSS_BORDER';
    const bearerRaw = String(body.chargeBearer ?? 'OUR').toUpperCase();
    const chargeBearer: 'OUR' | 'SHA' | 'BEN' =
      bearerRaw === 'SHA' || bearerRaw === 'BEN' ? bearerRaw : 'OUR';
    const quote = createLockedPaymentQuote({
      corporateId,
      actorId:actor.id,
      fromAccountId: String(body.fromAccountId ?? ''),
      toCountry: String(body.toCountry ?? ''),
      type,
      amount: positiveMoney(body.amount,account.currency),
      chargeBearer,
    });
    res.status(201).json(quote);
  });

  router.post('/cib/v1/payments/:id/clearing-callback', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const outcome = body.outcome === 'FAILED' ? 'FAILED' : 'SETTLED';
    const updated = applyPaymentClearingCallback({
      corporateId,
      actor,
      paymentId: paramStr(req.params.id),
      outcome,
      clearingReference: typeof body.clearingReference === 'string' ? body.clearingReference : undefined,
      correlationId,
    });
    res.json(updated);
  });

  router.post('/cib/v1/payroll/batches', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const keyHeader = req.headers['idempotency-key'];
    const idempotencyKey = typeof keyHeader === 'string' ? keyHeader.trim() : '';
    if (!IDEMPOTENCY_REGEX.test(idempotencyKey)) {
      throw new DomainHttpError(400, 'Valid Idempotency-Key header is required');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = submitPayrollBatch({
      corporateId,
      actor,
      idempotencyKey,
      fromAccountId: String(body.fromAccountId ?? ''),
      batchReference: String(body.batchReference ?? ''),
      payPeriod: String(body.payPeriod ?? '2026-11'),
      csvText: String(body.csvText ?? ''),
      correlationId,
    });
    res.status(201).json(result);
  });

  router.get('/cib/v1/bills/billers', (_req: Request, res: Response) => {
    res.json({ billers: sadadBillers });
  });

  router.post('/cib/v1/bills/pay', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const keyHeader = req.headers['idempotency-key'];
    const idempotencyKey = typeof keyHeader === 'string' ? keyHeader.trim() : '';
    if (!IDEMPOTENCY_REGEX.test(idempotencyKey)) {
      throw new DomainHttpError(400, 'Valid Idempotency-Key header is required');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = submitBillPayment({
      corporateId,
      actor,
      idempotencyKey,
      fromAccountId: String(body.fromAccountId ?? ''),
      billerCode: String(body.billerCode ?? ''),
      subscriberAccount: String(body.subscriberAccount ?? ''),
      amount: Number(body.amount) || 0,
      correlationId,
    });
    res.status(201).json(result);
  });

  // Submit Payment Order (with Cryptographic Idempotency, Beneficiary Allowlist, Quote Locking, Atomic VAM/Physical Holds, AI Risk Dossier, and Approval Engine)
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
    const fromVirtualAccountId =
      typeof body.fromVirtualAccountId === 'string' && body.fromVirtualAccountId.trim()
        ? body.fromVirtualAccountId.trim()
        : null;
    const beneficiaryId =
      typeof body.beneficiaryId === 'string' && body.beneficiaryId.trim()
        ? body.beneficiaryId.trim()
        : null;

    const previewAccount = accounts.find((a) => a.id === fromAccountId && a.corporateId === corporateId);
    if (!previewAccount) {
      throw new DomainHttpError(400, 'Select a valid corporate debit account');
    }
    assertAccountPermission({
      corporateId,
      actor,
      accountId: previewAccount.id,
      permission: 'INITIATE_PAYMENT',
    });

    let allowlistBen: BeneficiaryRecord | null = null;
    if (beneficiaryId) {
      allowlistBen =
        beneficiaries.find((b) => b.id === beneficiaryId && b.corporateId === corporateId) ?? null;
      if (!allowlistBen) {
        throw new DomainHttpError(404, 'Selected allowlist beneficiary not found');
      }
      if (allowlistBen.status !== 'ACTIVE' || (authMode()==='oidc' && allowlistBen.sanctionsStatus!=='CLEAR')) {
        throw new DomainHttpError(
          409,
          `Beneficiary "${allowlistBen.name}" is ${allowlistBen.status} and cannot receive payments until approved`,
        );
      }
    }

    const toCountry = String(body.toCountry ?? allowlistBen?.country ?? '').trim().toUpperCase();
    const targetMarket = MARKETS.find((m) => m.code === toCountry);
    if (!targetMarket) {
      throw new DomainHttpError(400, 'Unknown destination market');
    }

    const normalizedAmount=positiveMoney(body.amount,previewAccount.currency);

    const beneficiaryName = String(body.beneficiaryName ?? allowlistBen?.name ?? '').trim();
    const beneficiaryIban = String(body.beneficiaryIban ?? allowlistBen?.iban ?? '').trim();
    const purpose = String(body.purpose ?? '').trim() || 'Corporate settlement';
    const typeRaw = String(body.type ?? '');
    if (typeRaw === 'PAYROLL_BATCH' || typeRaw === 'BILL_PAYMENT') throw new DomainHttpError(400, 'Use the dedicated payroll or bill payment workflow');
    const type: PaymentOrder['type'] = previewAccount.country === toCountry ? 'DEMO_DOMESTIC' : 'DEMO_CROSS_BORDER';

    if (!beneficiaryName || !ALIAS_REGEX.test(beneficiaryName)) {
      throw new DomainHttpError(400, 'Provide a valid beneficiary name');
    }
    if (!beneficiaryIban || beneficiaryIban.length < 4 || beneficiaryIban.length > 34) {
      throw new DomainHttpError(400, 'Provide a valid beneficiary IBAN / account reference');
    }

    if (allowlistBen && (allowlistBen.iban.toUpperCase() !== beneficiaryIban.toUpperCase() ||
        allowlistBen.name.toLowerCase() !== beneficiaryName.toLowerCase() || allowlistBen.country !== toCountry ||
        allowlistBen.sanctionsStatus === 'HIT')) {
      throw new DomainHttpError(409, 'Beneficiary details do not match the approved record or require review');
    }

    const chargeBearerRaw = String(body.chargeBearer ?? 'OUR').toUpperCase();
    const chargeBearer: 'OUR' | 'SHA' | 'BEN' =
      chargeBearerRaw === 'SHA' || chargeBearerRaw === 'BEN' ? chargeBearerRaw : 'OUR';
    const quoteId =
      typeof body.quoteId === 'string' && body.quoteId.trim() ? body.quoteId.trim() : null;

    if(authMode()==='oidc'&&!strictAiAccounts(corporateId,actor.id).some(a=>a.id===fromAccountId))throw new DomainHttpError(403,'Debit account visibility required');
    if(authMode()==='oidc'&&(typeof body.purpose!=='string'||!body.purpose.trim()||body.purpose.trim().length>140))throw new DomainHttpError(400,'Enter a payment purpose up to 140 characters');
    if(authMode()==='oidc'&&(!beneficiaryId||!quoteId||fromVirtualAccountId||body.deferredClearing||body.slaMinutesOverride!==undefined))throw new DomainHttpError(400,'Pilot requires an approved beneficiary, locked quote and physical account');
    let feeAmount = 0;
    let fxRateApplied: number | null = null;
    // REQ-P6-002: Cryptographic SHA-256 request digest check for idempotent replay vs 409 Conflict
    const requestDigest = computePayloadHash({
      fromAccountId: previewAccount.id,
      fromVirtualAccountId,
      beneficiaryId,
      toCountry,
      type,
      amount: normalizedAmount,
      beneficiaryName,
      beneficiaryIban,
      purpose,
      chargeBearer,
      quoteId,
    });
    const scopedKey = `${corporateId}:payment:${actor.id}:${idempotencyKey}`;
    const priorDigestRecord = idempotencyDigests.get(scopedKey);
    const replay = idempotencyPayments.get(scopedKey);
    if (priorDigestRecord || replay) {
      if (priorDigestRecord && priorDigestRecord.digest !== requestDigest) {
        throw new DomainHttpError(409, 'Idempotency key already used for different payment data');
      }
      if (
        !priorDigestRecord &&
        replay &&
        (replay.fromAccountId !== previewAccount.id ||
          (replay.fromVirtualAccountId ?? null) !== fromVirtualAccountId ||
          replay.toCountry !== toCountry ||
          replay.amount !== normalizedAmount ||
          replay.beneficiaryName !== beneficiaryName ||
          replay.beneficiaryIban !== beneficiaryIban)
      ) {
        throw new DomainHttpError(409, 'Idempotency key already used for different payment data');
      }
      res.status(200).json(priorDigestRecord?.response ?? replay);
      return;
    }

    if (quoteId) {
      const lockedQuote = lockedQuotes.get(`${corporateId}:${quoteId}`);
      if (!lockedQuote || (authMode()==='oidc' && lockedQuote.actorId!==actor.id) || (lockedQuote.actorId && lockedQuote.actorId!==actor.id)) {
        throw new DomainHttpError(404, 'Locked FX/fee quote not found');
      }
      if (Date.parse(lockedQuote.expiresAt) <= Date.now()) {
        throw new DomainHttpError(409, 'Locked FX/fee quote has expired; request a fresh quote');
      }
      if (
        lockedQuote.fromAccountId !== previewAccount.id ||
        lockedQuote.toCountry !== toCountry ||
        lockedQuote.principalAmount !== normalizedAmount || lockedQuote.chargeBearer !== chargeBearer || lockedQuote.rail !== type
      ) {
        throw new DomainHttpError(409, 'Locked quote parameters do not match submitted payment');
      }
      if (payments.some(p=>p.corporateId===corporateId&&p.quoteId===quoteId))throw new DomainHttpError(409,'Quote already used');
      feeAmount = lockedQuote.totalFee;
      fxRateApplied = lockedQuote.fxRate;
    }

    // Ignore any browser-supplied AI verdict. Only a server-generated illustrative dossier is recorded.
    const aiRiskDossier = screenPaymentRisk({corporateId, fromCountry: previewAccount.country, toCountry,
      currency: previewAccount.currency, amount: normalizedAmount, beneficiaryName, beneficiaryIban, purpose});
    if (aiRiskDossier.sanctionsStatus === 'HIT') throw new DomainHttpError(409, 'Stored beneficiary risk hit requires review');

    const expectedVersion =
      body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined;
    const feeHold = chargeBearer === 'BEN' ? 0 : feeAmount;
    const { account: fromAccount, virtualAccount: sourceVam } = reservePaymentHoldAtomic({
      corporateId,
      actor,
      fromAccountId: previewAccount.id,
      fromVirtualAccountId,
      amount: normalizedAmount,
      feeAmount: feeHold,
      expectedVersion,
    });

    const amountUsdEq = toUsdEquivalent(normalizedAmount, fromAccount.currency);


    const now = new Date().toISOString();
    const paymentId = `pay-${crypto.randomUUID()}`;
    const deferredClearing = authMode()==='oidc' || Boolean(body.deferredClearing);
    const payment: PaymentOrder = {
      id: paymentId,
      corporateId,
      idempotencyKey,
      fromAccountId: fromAccount.id,
      ...(sourceVam ? { fromVirtualAccountId: sourceVam.id } : {}),
      ...(allowlistBen ? { beneficiaryId: allowlistBen.id } : {}),
      fromCountry: fromAccount.country,
      toCountry,
      type,
      amount: normalizedAmount,
      ...(feeAmount > 0 ? { feeAmount } : {}),
      chargeBearer,
      ...(quoteId ? { quoteId, fxRateApplied } : {}),
      currency: fromAccount.currency,
      amountUsdEq,
      beneficiaryName,
      beneficiaryIban,
      purpose,
      status: 'PENDING_APPROVAL',
      ...(deferredClearing ? { deferredClearing: true } : {}),
      cbaDispatchRef: null,
      stateHistory: [
        { state: 'DRAFT', at: now, note: `Drafted by ${actor.name}` },
        {
          state: 'AI_SCREENED',
          at: now,
          note: aiRiskDossier
            ? `Demo review score ${aiRiskDossier.riskScore}/100 (${aiRiskDossier.sanctionsStatus})`
            : 'Pre-submit allowlist & rule screen passed',
        },
        { state: 'PENDING_APPROVAL', at: now, note: 'Funds reserved; routed to Approval Engine' },
      ],
      makerId: actor.id,
      makerName: actor.name,
      checkerId: null,
      checkerName: null,
      approvalRequestId: null,
      aiRiskDossier,
      createdAt: now,
      updatedAt: now,
    };

    const slaOverrideRaw = Number(body.slaMinutesOverride);
    const slaMinutesOverride =
      Number.isFinite(slaOverrideRaw) && slaOverrideRaw > 0 ? Math.min(10080, slaOverrideRaw) : undefined;

    const approval = submitToApprovalEngine({
      corporateId,
      domain: 'PAYMENT',
      action: 'EXECUTE_PAYMENT',
      entityId: payment.id,
      sourceAccountId: payment.fromAccountId,
      summary: `${type} ${normalizedAmount.toLocaleString()} ${fromAccount.currency} to ${beneficiaryName} (${fromAccount.country} → ${toCountry})${
        sourceVam ? ` from VAM ${sourceVam.virtualIban}` : ''
      }`,
      amount: normalizedAmount,
      currency: fromAccount.currency,
      amountUsdEq,
      payloadHash: computeCanonicalDomainHash('PAYMENT', payment),
      maker: actor,
      aiRiskDossier,
      slaMinutesOverride,
      correlationId,
    });

    payment.approvalRequestId = approval.id;
    payments.unshift(payment);
    idempotencyPayments.set(scopedKey, payment);
    idempotencyDigests.set(scopedKey, { digest: requestDigest, response: { payment, approval } });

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
    assertAccountPermission({
      corporateId,
      actor,
      accountId: src.id,
      permission: 'INITIATE_SWEEP',
    });

    const sourceAmount = Math.round(Number(body.sourceAmount) * 100) / 100;
    if (!Number.isFinite(sourceAmount) || sourceAmount <= 0 || sourceAmount > src.availableBalance) {
      throw new DomainHttpError(400, 'Invalid sweep amount or exceeds source available balance');
    }

    const { targetAmount, rate } = convertCurrency(sourceAmount, src.currency, dst.currency);
    const fxSpreadBps =
      src.currency === dst.currency
        ? 0
        : FX_RATES.find((r) => r.currency === dst.currency)?.spreadBps ?? 5;
    const intercompanyTracked = Boolean(body.intercompanyTracked || src.country !== dst.country);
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
      fxSpreadBps,
      aiRecommended: Boolean(body.aiRecommended),
      intercompanyTracked,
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
      sourceAccountId: src.id,
      summary: `Sweep ${sourceAmount.toLocaleString()} ${src.currency} (${src.name}) → ${targetAmount.toLocaleString()} ${dst.currency} (${dst.name})`,
      amount: sourceAmount,
      currency: src.currency,
      amountUsdEq,
      payloadHash: computeCanonicalDomainHash('LIQUIDITY_SWEEP', execution),
      maker: actor,
      correlationId,
    });

    execution.approvalRequestId = approval.id;
    sweepExecutions.unshift(execution);
    res.status(201).json({ execution, approval });
  });

  // Create Automated Sweep Rule (Approval-Gated per REQ-P7-006)
  router.post('/cib/v1/liquidity/rules', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ruleType: 'ZERO_BALANCE' | 'TARGET_THRESHOLD' | 'CROSS_CURRENCY_FX' =
      body.ruleType === 'ZERO_BALANCE'
        ? 'ZERO_BALANCE'
        : body.ruleType === 'CROSS_CURRENCY_FX'
          ? 'CROSS_CURRENCY_FX'
          : 'TARGET_THRESHOLD';

    const { rule, approval } = createApprovalGatedSweepRule({
      corporateId,
      actor,
      name: String(body.name ?? ''),
      ruleType,
      sourceAccountId: String(body.sourceAccountId ?? ''),
      targetAccountId: String(body.targetAccountId ?? ''),
      thresholdAmount: Number(body.thresholdAmount) || 0,
      frequency: body.frequency === 'INTRADAY' ? 'INTRADAY' : 'END_OF_DAY',
      cutoffWindow: typeof body.cutoffWindow === 'string' ? body.cutoffWindow : undefined,
      intercompanyTracked: Boolean(body.intercompanyTracked),
      correlationId,
    });
    res.status(201).json({ ...rule, approval });
  });

  // Phase 7: Evaluate Active Sweep Rule (ZBA/Threshold Surplus Calculation -> Approval Engine)
  router.post('/cib/v1/liquidity/rules/:id/evaluate', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const result = evaluateSweepRule({
      corporateId,
      actor,
      ruleId: paramStr(req.params.id),
      correlationId,
    });
    res.status(result.triggered ? 201 : 200).json(result);
  });

  // Phase 7: Notional Pooling Structures & Interest Offset Simulation
  router.get('/cib/v1/liquidity/notional-pools', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    res.json({
      notionalPools: notionalPools.filter((p) => p.corporateId === corporateId),
      intercompanyLoans: intercompanyLoans.filter((l) => l.corporateId === corporateId),
    });
  });

  router.post('/cib/v1/liquidity/notional-pools', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const pool = createNotionalPool({
      corporateId,
      actor,
      name: String(body.name ?? ''),
      baseCurrency: String(body.baseCurrency ?? 'USD'),
      accountIds: Array.isArray(body.accountIds) ? body.accountIds.map(String) : [],
      creditRateBps: Number(body.creditRateBps ?? 315),
      debitRateBps: Number(body.debitRateBps ?? 665),
      correlationId,
    });
    res.status(201).json(pool);
  });

  router.post('/cib/v1/liquidity/notional-pools/:id/simulate', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const adjustmentsRaw =
      body.simulatedAdjustments && typeof body.simulatedAdjustments === 'object'
        ? (body.simulatedAdjustments as Record<string, unknown>)
        : {};
    const simulatedAdjustments: Record<string, number> = {};
    for (const [k, v] of Object.entries(adjustmentsRaw)) {
      const n = Number(v);
      if (Number.isFinite(n)) simulatedAdjustments[k] = n;
    }
    const sim = simulateNotionalPool({
      corporateId,
      poolId: paramStr(req.params.id),
      simulatedAdjustments,
    });
    res.json(sim);
  });

  // Phase 7: Treasury FX Spot/Forward Desk & Dual-Control Conversion Deals
  router.get('/cib/v1/liquidity/fx/rates', (_req: Request, res: Response) => {
    res.json({ fxRates: FX_RATES });
  });

  router.post('/cib/v1/liquidity/fx/deals', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = bookFxConversionDeal({
      corporateId,
      actor,
      dealType: body.dealType === 'FORWARD' ? 'FORWARD' : 'SPOT',
      sourceAccountId: String(body.sourceAccountId ?? ''),
      targetAccountId: String(body.targetAccountId ?? ''),
      sellAmount: Number(body.sellAmount) || 0,
      valueDate: typeof body.valueDate === 'string' ? body.valueDate : undefined,
      correlationId,
    });
    res.status(201).json(result);
  });

  // Phase 8: Trade Facilities, LC/BG Draft-Approval Lifecycle, Document Vault, UCP 600 Checks, Amendments & Claims
  router.get('/cib/v1/trade/facilities', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    res.json({
      facility: getTradeFacilitySummary(corporateId),
      instruments: tradeInstruments.filter((t) => t.corporateId === corporateId),
      documents: tradeDocuments.filter((d) => d.corporateId === corporateId),
      amendments: tradeAmendments.filter((a) => a.corporateId === corporateId),
      claims: tradeClaims.filter((c) => c.corporateId === corporateId),
    });
  });

  // Create Trade Finance Instrument (Draft or Submit -> Approval Engine)
  router.post('/cib/v1/trade/instruments', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const validSubTypes: TradeInstrumentSubType[] = [
      'DOCUMENTARY_LC',
      'STANDBY_LC',
      'BID_BOND',
      'PERFORMANCE_GUARANTEE',
      'ADVANCE_PAYMENT_GUARANTEE',
    ];
    const subType = validSubTypes.includes(body.subType as TradeInstrumentSubType)
      ? (body.subType as TradeInstrumentSubType)
      : undefined;

    const result = createTradeInstrument({
      corporateId,
      actor,
      instrumentType: body.instrumentType === 'BG' ? 'BG' : 'LC',
      subType,
      lcDirection: body.lcDirection === 'EXPORT' ? 'EXPORT' : 'IMPORT',
      beneficiaryName: String(body.beneficiaryName ?? ''),
      advisingBank: String(body.advisingBank ?? ''),
      amount: Number(body.amount) || 0,
      currency: String(body.currency ?? 'USD'),
      incoterms: String(body.incoterms ?? 'CIF'),
      expiryDate: String(body.expiryDate ?? '2027-06-30'),
      goodsOrContractSummary: String(body.goodsOrContractSummary ?? ''),
      marginAccountId:
        typeof body.marginAccountId === 'string' && body.marginAccountId.trim()
          ? body.marginAccountId.trim()
          : undefined,
      marginRequirementPct:
        body.marginRequirementPct !== undefined ? Number(body.marginRequirementPct) : undefined,
      aiDiscrepancyStatus: 'UNSCREENED',
      aiDiscrepancyNotes: [], // Never accept a browser-supplied compliance verdict.
      asDraft: Boolean(body.asDraft),
      correlationId,
    });
    res.status(201).json(result);
  });

  router.post('/cib/v1/trade/instruments/:id/submit', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const result = submitTradeInstrumentDraft({
      corporateId,
      actor,
      instrumentId: paramStr(req.params.id),
      correlationId,
    });
    res.json(result);
  });

  router.post('/cib/v1/trade/instruments/:id/documents', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const validDocTypes: TradeDocumentRecord['documentType'][] = [
      'COMMERCIAL_INVOICE',
      'BILL_OF_LADING',
      'PACKING_LIST',
      'INSURANCE_CERT',
    ];
    const docType = validDocTypes.includes(body.documentType as TradeDocumentRecord['documentType'])
      ? (body.documentType as TradeDocumentRecord['documentType'])
      : 'COMMERCIAL_INVOICE';

    const doc = attachTradeDocument({
      corporateId,
      actor,
      instrumentId: paramStr(req.params.id),
      documentType: docType,
      documentNumber: String(body.documentNumber ?? ''),
      shipmentDate: String(body.shipmentDate ?? ''),
      portOfLoading: String(body.portOfLoading ?? ''),
      portOfDischarge: String(body.portOfDischarge ?? ''),
      statedAmount: Number(body.statedAmount) || 0,
      currency: String(body.currency ?? 'USD'),
      summaryNotes: String(body.summaryNotes ?? ''),
      correlationId,
    });
    res.status(201).json(doc);
  });

  router.post('/cib/v1/trade/instruments/:id/ucp-check', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const instrumentId = paramStr(req.params.id);
    const instrument = tradeInstruments.find(
      (t) => t.id === instrumentId && t.corporateId === corporateId,
    );
    if (!instrument) {
      throw new DomainHttpError(404, 'Trade instrument not found');
    }
    const result = runUcp600RuleCheck({
      corporateId,
      instrumentId: instrument.id,
      instrumentType: instrument.instrumentType,
      amount: instrument.amount,
      currency: instrument.currency,
      incoterms: instrument.incoterms,
      expiryDate: instrument.expiryDate,
      goodsOrContractSummary: instrument.goodsOrContractSummary,
      actor,
      correlationId,
    });
    res.json(result);
  });

  router.post('/cib/v1/trade/instruments/:id/amendments', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = proposeTradeAmendment({
      corporateId,
      actor,
      instrumentId: paramStr(req.params.id),
      proposedAmount: Number(body.proposedAmount) || 0,
      proposedExpiryDate: String(body.proposedExpiryDate ?? ''),
      proposedIncoterms: String(body.proposedIncoterms ?? ''),
      proposedGoodsSummary: String(body.proposedGoodsSummary ?? ''),
      reason: String(body.reason ?? ''),
      correlationId,
    });
    res.status(201).json(result);
  });

  router.post('/cib/v1/trade/instruments/:id/claims', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = lodgeTradeClaim({
      corporateId,
      actor,
      instrumentId: paramStr(req.params.id),
      claimAmount: Number(body.claimAmount) || 0,
      claimantNote: String(body.claimantNote ?? ''),
      correlationId,
    });
    res.status(201).json(result);
  });

  router.post('/cib/v1/trade/instruments/:id/expire', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const result = closeTradeInstrument({
      corporateId,
      actor,
      instrumentId: paramStr(req.params.id),
      terminalStatus: 'EXPIRED',
      correlationId,
    });
    res.json(result);
  });

  router.post('/cib/v1/trade/instruments/:id/settle', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const result = closeTradeInstrument({
      corporateId,
      actor,
      instrumentId: paramStr(req.params.id),
      terminalStatus: 'SETTLED',
      correlationId,
    });
    res.json(result);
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
    const stepUpHeader = typeof req.headers['x-step-up-id'] === 'string' ? req.headers['x-step-up-id'].trim() : null;
    const targetApproval = approvalRequests.find(
      (r) => r.id === approvalId && r.corporateId === corporateId,
    );
    if(authMode()==='oidc'){
      assertCorporateFeatureEnabled(corporateId,'MENU_APPROVALS');
      if(!targetApproval||targetApproval.domain!=='PAYMENT'||!targetApproval.sourceAccountId)throw new DomainHttpError(404,'Payment approval unavailable');
      if(!strictAiAccounts(corporateId,actor.id,'APPROVE_PAYMENT').some(a=>a.id===targetApproval.sourceAccountId))throw new DomainHttpError(403,'Approval account entitlement required');
      if(!strictAiAccounts(corporateId,actor.id).some(a=>a.id===targetApproval.sourceAccountId))throw new DomainHttpError(403,'Account visibility required');
    }
    if (targetApproval && targetApproval.makerId === actor.id && targetApproval.status === 'IN_REVIEW') {
      throw new DomainHttpError(
        409,
        'Separation of duties violation: the maker who initiated this instruction cannot approve or reject it. Switch persona to a Checker or Treasurer.',
      );
    }
    if (action === 'APPROVE') {
      if (targetApproval?.domain === 'PAYMENT') {
        const linkedPayment = payments.find(
          (p) => p.id === targetApproval.entityId && p.corporateId === corporateId,
        );
        if (linkedPayment) {
          assertAccountPermission({
            corporateId,
            actor,
            accountId: linkedPayment.fromAccountId,
            permission: 'APPROVE_PAYMENT',
          });
        }
      } else if (targetApproval?.domain === 'PAYROLL_BATCH') {
        const linkedBatch = payrollBatches.find(
          (b) => b.id === targetApproval.entityId && b.corporateId === corporateId,
        );
        if (linkedBatch) {
          assertAccountPermission({
            corporateId,
            actor,
            accountId: linkedBatch.fromAccountId,
            permission: 'APPROVE_PAYMENT',
          });
        }
      } else if (targetApproval?.domain === 'BILL_PAYMENT') {
        const linkedBill = billPayments.find(
          (b) => b.id === targetApproval.entityId && b.corporateId === corporateId,
        );
        if (linkedBill) {
          assertAccountPermission({
            corporateId,
            actor,
            accountId: linkedBill.fromAccountId,
            permission: 'APPROVE_PAYMENT',
          });
        }
      }
      if(authMode()==='demo')assertStepUpIfRequired({
        corporateId,
        actor,
        purpose: 'HIGH_VALUE_APPROVAL',
        challengeId: stepUpHeader,
      });
    }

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

  // Phase 4: Central Approval Engine Overview, SLA Sweep, Delegations & Callback Digest Verification
  router.get('/cib/v1/approvals/overview', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId } = resolveTenantContext(req);
    sweepExpiredApprovals(corporateId, correlationId);
    res.json(getApprovalEngineOverview(corporateId));
  });

  router.post('/cib/v1/approvals/sweep-expired', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId } = resolveTenantContext(req);
    const expiredCount = sweepExpiredApprovals(corporateId, correlationId);
    res.json({ expiredCount });
  });

  router.post('/cib/v1/approvals/delegations', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const delegation = createApprovalDelegation({
      corporateId,
      delegator: actor,
      delegateId: String(body.delegateId ?? ''),
      domain: (typeof body.domain === 'string' && body.domain ? body.domain : 'ALL') as
        | ApprovalDomain
        | 'ALL',
      maxAmountUsd: Number(body.maxAmountUsd ?? 0),
      durationHours: Number(body.durationHours ?? 24),
      correlationId,
    });
    res.status(201).json(delegation);
  });

  router.post('/cib/v1/approvals/delegations/:id/revoke', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const updated = revokeApprovalDelegation({
      corporateId,
      delegationId: paramStr(req.params.id),
      actor,
      correlationId,
    });
    res.json(updated);
  });

  router.post('/cib/v1/approvals/:id/verify-callback', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const verification = verifyApprovalCallback({
      corporateId,
      approvalId: paramStr(req.params.id),
      actor,
      candidatePayloadHash:
        typeof body.candidatePayloadHash === 'string' ? body.candidatePayloadHash : undefined,
      candidateSignature:
        typeof body.candidateSignature === 'string' ? body.candidateSignature : undefined,
      correlationId,
    });
    res.json(verification);
  });

  // Corporate Admin: Create Approval Matrix Policy
  router.post('/cib/v1/admin/policies', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    if (!['CORP_ADMIN', 'TREASURER'].includes(actor.role)) {
      throw new DomainHttpError(403, 'Only Corporate Admin or Treasurer can configure approval policies');
    }
    const stepUpHeader = typeof req.headers['x-step-up-id'] === 'string' ? req.headers['x-step-up-id'].trim() : null;
    assertStepUpIfRequired({
      corporateId,
      actor,
      purpose: 'APPROVAL_POLICY_EDIT',
      challengeId: stepUpHeader,
    });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = String(body.name ?? '').trim();
    const minAmountUsd = Math.max(0, Number(body.minAmountUsd) || 0);
    const maxAmountUsd =
      body.maxAmountUsd === null || body.maxAmountUsd === '' || body.maxAmountUsd === undefined
        ? null
        : Math.max(minAmountUsd, Number(body.maxAmountUsd));
    const twoStage = Boolean(body.twoStage);
    const domain = (typeof body.domain === 'string' ? body.domain : 'ALL') as ApprovalDomain | 'ALL';
    const actionType =
      typeof body.actionType === 'string' && body.actionType.trim()
        ? body.actionType.trim().toUpperCase()
        : null;
    const currency =
      typeof body.currency === 'string' && body.currency.trim().length === 3
        ? body.currency.trim().toUpperCase()
        : null;
    const sourceAccountId =
      typeof body.sourceAccountId === 'string' && body.sourceAccountId.trim()
        ? body.sourceAccountId.trim()
        : null;
    const stage1Quorum = Math.min(3, Math.max(1, Math.round(Number(body.stage1Quorum) || 1)));
    const slaMinutes = Math.min(10080, Math.max(1, Math.round(Number(body.slaMinutes) || 1440)));

    if (!name) {
      throw new DomainHttpError(400, 'Policy name is required');
    }

    const stages = twoStage
      ? [
          {
            stageOrder: 1,
            stageName: 'Level 1 Finance Checker',
            requiredRole: 'CHECKER' as Role,
            minQuorum: stage1Quorum,
          },
          {
            stageOrder: 2,
            stageName: 'Level 2 Treasury Director',
            requiredRole: 'TREASURER' as Role,
            minQuorum: 1,
          },
        ]
      : [
          {
            stageOrder: 1,
            stageName: 'Checker Sign-off',
            requiredRole: 'CHECKER' as Role,
            minQuorum: stage1Quorum,
          },
        ];

    const policy = {
      id: `pol-${crypto.randomUUID().slice(0, 8)}`,
      corporateId,
      name,
      domain,
      actionType,
      currency,
      sourceAccountId,
      minAmountUsd,
      maxAmountUsd,
      stages,
      slaMinutes,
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
      summary: `Added approval matrix rule "${policy.name}" (${stages.length} stage${stages.length > 1 ? 's' : ''}, Q1=${stage1Quorum}, SLA=${slaMinutes}m)`,
    });

    res.status(201).json(policy);
  });

  // --- Phase 3: Corporate Admin, Hierarchy, RBAC & Account Entitlements Routes ---

  router.get('/cib/v1/admin/overview', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    res.json({
      ...getCorporateAdminOverview(corporateId),
      featureFlags: getCorporateFeatureFlags(corporateId),
    });
  });

  router.get('/cib/v1/admin/features', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    res.json({
      corporateId,
      featureFlags: getCorporateFeatureFlags(corporateId),
      presets: Object.entries(FEATURE_PRESETS).map(([id, meta]) => ({
        id,
        label: meta.label,
        description: meta.description,
        disabledKeys: Array.from(meta.disabled),
      })),
    });
  });

  router.put('/cib/v1/admin/features/:featureKey', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.enabled !== 'boolean') {
      throw new DomainHttpError(400, 'Request body must include boolean "enabled"');
    }
    const updated = updateCorporateFeatureFlag({
      corporateId,
      actor,
      featureKey: paramStr(req.params.featureKey),
      enabled: body.enabled,
      correlationId,
    });
    res.json({ corporateId, featureFlags: updated });
  });

  router.post('/cib/v1/admin/features/preset', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const updated = applyCorporateFeaturePreset({
      corporateId,
      actor,
      presetId: String(body.presetId ?? ''),
      correlationId,
    });
    res.json({ corporateId, featureFlags: updated });
  });

  router.post('/cib/v1/admin/entities', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const subsidiary = createSubsidiaryEntity({
      parentCorporateId: corporateId,
      actor,
      code: String(body.code ?? ''),
      name: String(body.name ?? ''),
      country: String(body.country ?? ''),
      baseCurrency: String(body.baseCurrency ?? ''),
      cifReference: String(body.cifReference ?? ''),
      correlationId,
    });
    res.status(201).json(subsidiary);
  });

  router.patch('/cib/v1/admin/entities/:id', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const updated = updateCorporateEntity({
      corporateId,
      targetEntityId: paramStr(req.params.id),
      actor,
      name: typeof body.name === 'string' ? body.name : undefined,
      baseCurrency: typeof body.baseCurrency === 'string' ? body.baseCurrency : undefined,
      correlationId,
    });
    res.json(updated);
  });

  router.post('/cib/v1/admin/entities/:id/suspend', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const result = stageCorporateSuspension({
      corporateId,
      targetEntityId: paramStr(req.params.id),
      actor,
      correlationId,
    });
    res.status(202).json(result);
  });

  router.post('/cib/v1/admin/departments', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const dept = createDepartment({
      corporateId,
      actor,
      parentDepartmentId:
        typeof body.parentDepartmentId === 'string' && body.parentDepartmentId.trim()
          ? body.parentDepartmentId.trim()
          : null,
      code: String(body.code ?? ''),
      name: String(body.name ?? ''),
      costCenter: String(body.costCenter ?? ''),
      correlationId,
    });
    res.status(201).json(dept);
  });

  router.patch('/cib/v1/admin/departments/:id', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const dept = updateDepartment({
      corporateId,
      departmentId: paramStr(req.params.id),
      actor,
      parentDepartmentId:
        body.parentDepartmentId === undefined
          ? undefined
          : body.parentDepartmentId === null || body.parentDepartmentId === ''
            ? null
            : String(body.parentDepartmentId),
      status:
        body.status === 'ACTIVE' || body.status === 'INACTIVE' ? body.status : undefined,
      correlationId,
    });
    res.json(dept);
  });

  router.post('/cib/v1/admin/members', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = stageMemberOnboarding({
      corporateId,
      actor,
      name: String(body.name ?? ''),
      email: String(body.email ?? ''),
      title: String(body.title ?? ''),
      role: String(body.role ?? 'VIEWER') as Role,
      departmentId:
        typeof body.departmentId === 'string' && body.departmentId.trim()
          ? body.departmentId.trim()
          : null,
      approvalLimitUsd: Number(body.approvalLimitUsd ?? 0),
      correlationId,
    });
    res.status(202).json(result);
  });

  router.patch('/cib/v1/admin/members/:id', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = stageMemberMutation({
      corporateId,
      actor,
      targetMemberId: paramStr(req.params.id),
      role: typeof body.role === 'string' ? (body.role as Role) : undefined,
      approvalLimitUsd:
        body.approvalLimitUsd !== undefined ? Number(body.approvalLimitUsd) : undefined,
      departmentId:
        body.departmentId === undefined
          ? undefined
          : body.departmentId === null || body.departmentId === ''
            ? null
            : String(body.departmentId),
      status:
        body.status === 'ACTIVE' || body.status === 'SUSPENDED' ? body.status : undefined,
      correlationId,
    });
    res.status(202).json(result);
  });

  router.put('/cib/v1/admin/account-links', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const permissions = Array.isArray(body.permissions)
      ? (body.permissions.map(String) as AccountPermission[])
      : [];
    const result = stageAccountLinkMutation({
      corporateId,
      actor,
      memberId: String(body.memberId ?? ''),
      accountId: String(body.accountId ?? ''),
      permissions,
      status: body.status === 'REVOKED' ? 'REVOKED' : 'ACTIVE',
      correlationId,
    });
    res.status(202).json(result);
  });

  // --- Phase 10: WORM Audit Chain, Regulatory Reporting, Reactive SSE Alerts, CBA ISO 20022 & Outbox DLQ ---

  router.get('/cib/v1/audit/events', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    const limit = Math.max(1, Math.min(250, Number(req.query.limit) || 100));
    res.json({
      corporateId,
      events: auditEvents.filter((e) => e.corporateId === corporateId).slice(0, limit),
      integrity: verifyAuditHashChain(corporateId),
    });
  });

  router.post('/cib/v1/audit/verify-chain', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    res.json(verifyAuditHashChain(corporateId));
  });

  router.get('/cib/v1/audit/export', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    const format = String(req.query.format ?? 'csv').toLowerCase();
    if (format === 'json') {
      const integrity = verifyAuditHashChain(corporateId);
      const events = auditEvents.filter((e) => e.corporateId === corporateId);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="cib-audit-worm-${corporateId}.json"`,
      );
      res.json({ corporateId, integrity, events });
      return;
    }
    const exported = exportAuditTrailCsv(corporateId);
    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.send(exported.body);
  });

  router.get('/cib/v1/reports/consolidated', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const entitledAccounts = getEntitledAccounts(corporateId, actor);
    res.json(buildConsolidatedCashReport({ corporateId, actor, entitledAccounts }));
  });

  router.get('/cib/v1/reports/compliance/export', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const entitledAccounts = getEntitledAccounts(corporateId, actor);
    const exported = exportConsolidatedComplianceCsv({ corporateId, actor, entitledAccounts });
    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.send(exported.body);
  });

  // REQ-P10-003: Reactive SSE Notifications Stream (< 1s event push)
  router.get('/bff/v1/notifications/stream', (req: Request, res: Response) => {
    const correlationId = (res.locals.correlationId as string) || crypto.randomUUID();
    const { corporateId, actor } = resolveTenantContext(req);

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const initial = listNotifications(corporateId, actor.id);
    writeEvent('connected', {
      corporateId,
      actorId: actor.id,
      unreadCount: initial.unreadCount,
      correlationId,
    });

    const unsubscribe = subscribeCorporateNotifications(corporateId, actor.id, (alert) => {
      writeEvent('alert', { ...alert, read: false });
    });

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  });

  router.get('/cib/v1/notifications', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    res.json(listNotifications(corporateId, actor.id));
  });

  router.post('/cib/v1/notifications/read-all', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const updatedCount = markAllNotificationsRead(corporateId, actor.id);
    res.json({ updatedCount, ...listNotifications(corporateId, actor.id) });
  });

  router.post('/cib/v1/notifications/:id/read', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const updated = markNotificationRead(corporateId, actor.id, paramStr(req.params.id));
    res.json(updated);
  });

  router.put('/cib/v1/notifications/preferences', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const prefs = updateNotificationPreferences({
      corporateId,
      actor,
      pendingApprovals:
        typeof body.pendingApprovals === 'boolean' ? body.pendingApprovals : undefined,
      settlements: typeof body.settlements === 'boolean' ? body.settlements : undefined,
      highRiskAi: typeof body.highRiskAi === 'boolean' ? body.highRiskAi : undefined,
      liquidityBreaches:
        typeof body.liquidityBreaches === 'boolean' ? body.liquidityBreaches : undefined,
    });
    res.json(prefs);
  });

  router.get('/cib/v1/notifications/preferences', (req: Request, res: Response) => {
    const { corporateId, actor } = resolveTenantContext(req);
    res.json(getNotificationPreferences(corporateId, actor.id));
  });

  router.get('/cib/v1/cba/postings', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    res.json({ corporateId, postings: listCbaPostings(corporateId) });
  });

  router.post('/cib/v1/cba/postings/dispatch', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    if (!['CHECKER', 'TREASURER', 'CORP_ADMIN', 'MAKER'].includes(actor.role)) {
      throw new DomainHttpError(403, 'Role cannot inspect or dispatch ISO 20022 core postings');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const paymentId = String(body.paymentId ?? '').trim();
    const payment = payments.find((p) => p.id === paymentId && p.corporateId === corporateId);
    if (!payment) {
      throw new DomainHttpError(404, 'Payment order not found');
    }
    if (payment.status !== 'SETTLED' && payment.status !== 'SENT_TO_CBA' && payment.status !== 'APPROVED') {
      throw new DomainHttpError(
        409,
        `Payment ${payment.id} must be approved before generating Core Banking ISO 20022 dispatch`,
      );
    }
    const std = body.messageStandard === 'pain.001' ? 'pain.001' : 'pacs.008';
    const posting = dispatchCbaIso20022Posting({
      corporateId,
      payment,
      messageStandard: std,
      correlationId,
    });
    res.status(201).json(posting);
  });

  router.post('/cib/v1/cba/postings/:id/reconcile', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const status = body.status === 'FAILED' ? 'FAILED' : 'MATCHED';
    const posting = reconcileCbaPosting({
      corporateId,
      actor,
      postingId: paramStr(req.params.id),
      status,
      correlationId,
    });
    res.json(posting);
  });

  router.get('/cib/v1/outbox/events', (req: Request, res: Response) => {
    const { corporateId } = resolveTenantContext(req);
    res.json({ corporateId, events: listCorporateOutboxEvents(corporateId) });
  });

  router.post('/cib/v1/outbox/events/:id/simulate-dlq', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ev = simulateOutboxDeadLetter({
      corporateId,
      actor,
      eventId: paramStr(req.params.id),
      reason: typeof body.reason === 'string' ? body.reason : undefined,
      correlationId,
    });
    res.json(ev);
  });

  router.post('/cib/v1/outbox/events/:id/replay', (req: Request, res: Response) => {
    const correlationId = res.locals.correlationId as string;
    const { corporateId, actor } = resolveTenantContext(req);
    const result = replayDeadLetterOutboxEvent({
      corporateId,
      actor,
      eventId: paramStr(req.params.id),
      correlationId,
    });
    res.json(result);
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
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message || message.length > 2000) {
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
        actorId: actor.id,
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

  // Phase 9: Server-Sent Events (SSE) Streaming Copilot Endpoint (REQ-P9-002, REQ-P9-011)
  router.post('/cib/v1/ai/copilot/stream', async (req: Request, res: Response, next: NextFunction) => {
    const correlationId = (res.locals.correlationId as string) || crypto.randomUUID();
    try {
      const { corporateId, actor } = resolveTenantContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message || message.length > 2000) {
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

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const writeSse = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      await streamTreasuryCopilot(
        {
          corporateId,
          actorId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
          message,
          history,
        },
        {
          onMeta: (meta) => writeSse('meta', meta),
          onChunk: (text) => writeSse('chunk', { text }),
        },
      );

      writeSse('done', { correlationId });
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        next(err);
        return;
      }
      const status = err instanceof DomainHttpError ? err.status : 503;
      const detail = err instanceof Error ? err.message : 'AI stream interrupted';
      res.write(`event: error\ndata: ${JSON.stringify({ status, detail, correlationId })}\n\n`);
      res.end();
    }
  });

  router.post('/cib/v1/ai/parse-payment', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { corporateId, actor } = resolveTenantContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === 'string' ? body.text : undefined;
      const fileDataBase64 = typeof body.fileDataBase64 === 'string' ? body.fileDataBase64 : undefined;
      const fileMimeType = typeof body.fileMimeType === 'string' ? body.fileMimeType : undefined;
      if (!text?.trim() && !fileDataBase64) {
        throw new DomainHttpError(400, 'Provide natural-language instruction text');
      }
      const draft = await parsePaymentInstruction({
        corporateId, actorId: actor.id,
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
      const { corporateId, actor } = resolveTenantContext(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const fromAccount = strictAiAccounts(corporateId, actor.id, 'VIEW_BALANCE').find(
        (a) => a.id === String(body.fromAccountId ?? ''),
      );
      if (!fromAccount) throw new DomainHttpError(403, 'An entitled source account is required');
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
      const { corporateId, actor } = resolveTenantContext(req);
      const result = await predictLiquidityAndSweeps(corporateId, actor.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/cib/v1/ai/screen-trade', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { corporateId, actor } = resolveTenantContext(req);
      if (!['CORP_ADMIN','TREASURER','AUDITOR','MAKER','CHECKER'].includes(actor.role)) throw new DomainHttpError(403, 'Trade review role required');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const instrumentId = typeof body.instrumentId === 'string' ? body.instrumentId.trim() : '';
      if (instrumentId && !tradeInstruments.some(t => t.id === instrumentId && t.corporateId === corporateId)) throw new DomainHttpError(404, 'Trade instrument not found');
      const attachedDocs = instrumentId
        ? tradeDocuments.filter((d) => d.corporateId === corporateId && d.instrumentId === instrumentId)
        : [];
      const result = await screenTradeDiscrepancy({
        instrumentType: body.instrumentType === 'BG' ? 'BG' : 'LC',
        beneficiaryName: String(body.beneficiaryName ?? ''),
        advisingBank: String(body.advisingBank ?? ''),
        amount: Number(body.amount) || 0,
        currency: String(body.currency ?? 'USD'),
        incoterms: String(body.incoterms ?? 'CIF'),
        expiryDate: String(body.expiryDate ?? '2027-06-30'),
        goodsOrContractSummary: String(body.goodsOrContractSummary ?? ''),
        documents: attachedDocs,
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
    if (err instanceof DomainHttpError || err instanceof IdentityError) {
      sendProblem(res, err.status, err.message, correlationId);
      return;
    }
    console.error('Unhandled API failure:', err instanceof Error ? err.message : 'unknown');
    sendProblem(res, 500, 'Unexpected server error; inspect correlation reference', correlationId);
  });

  return router;
}
