import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DomainHttpError } from './approval-engine.ts';
import {
  accounts,
  approvalRequests,
  auditEvents,
  cbaPostings,
  corporates,
  idempotentOutboxConsumers,
  ledgerEntries,
  members,
  notificationAlerts,
  notificationPreferences,
  outboxEvents,
  payments,
  toUsdEquivalent,
} from './store.ts';
import type {
  Account,
  AuditEvent,
  AuditIntegrityReport,
  CbaPostingRecord,
  CorporateMember,
  NotificationAlert,
  NotificationCategory,
  NotificationPreference,
  OutboxEventRecord,
  PaymentOrder,
  Role,
} from './types.ts';

const GENESIS_AUDIT_HASH = '0'.repeat(64);
const SENSITIVE_KEY_PATTERN =
  /password|passphrase|secret|token|authorization|apikey|totp|otp|privatekey|credential|cvv|pin/i;

const notificationEmitter = new EventEmitter();
notificationEmitter.setMaxListeners(100);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeCsvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return `"${s.replace(/"/g, '""')}"`;
}

function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 1) return '[REDACTED_EMAIL]';
  return `${email[0]}***${email.slice(at)}`;
}

function maskAccountRef(ref: string): string {
  const clean = ref.trim();
  if (clean.length <= 6) return '***';
  return `${clean.slice(0, 4)}****${clean.slice(-4)}`;
}

/**
 * REQ-P10-001 (AC-2): Redact secrets, tokens, passphrases, and raw PII from audit snapshots.
 */
export function redactAuditPayload(
  payload: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = '[REDACTED]';
    } else if (/email/i.test(key) && typeof value === 'string') {
      result[key] = maskEmail(value);
    } else if (/iban|accountNumber|beneficiaryIban/i.test(key) && typeof value === 'string') {
      result[key] = maskAccountRef(value);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      result[key] = redactAuditPayload(value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function computeAuditEventHash(params: {
  prevEventHash: string;
  chainIndex: number;
  corporateId: string;
  id: string;
  action: string;
  resourceType: string;
  resourceId: string;
  correlationId: string;
  summary: string;
  createdAt: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      [
        params.prevEventHash,
        String(params.chainIndex),
        params.corporateId,
        params.id,
        params.action,
        params.resourceType,
        params.resourceId,
        params.correlationId,
        params.summary,
        params.createdAt,
      ].join('|'),
      'utf8',
    )
    .digest('hex');
}

/**
 * REQ-P10-001: Append-only, hash-chained WORM audit event recorder.
 */
export function appendChainedAuditEvent(params: {
  corporateId: string;
  actorId: string;
  actorName: string;
  action: string;
  resourceType: string;
  resourceId: string;
  correlationId: string;
  beforePayload?: Record<string, unknown> | null;
  afterPayload?: Record<string, unknown> | null;
  summary: string;
}): AuditEvent {
  const corpEvents = auditEvents.filter((e) => e.corporateId === params.corporateId);
  const tail = corpEvents.reduce<AuditEvent | null>((best, curr) => {
    if (!best) return curr;
    return (curr.chainIndex ?? 0) >= (best.chainIndex ?? 0) ? curr : best;
  }, null);

  const chainIndex = (tail?.chainIndex ?? 0) + 1;
  const prevEventHash = tail?.eventHash ?? GENESIS_AUDIT_HASH;
  const id = `aud-${crypto.randomUUID().slice(0, 8)}`;
  const createdAt = new Date().toISOString();
  const actorMember = members.find(
    (m) => m.id === params.actorId && m.corporateId === params.corporateId,
  );

  const eventHash = computeAuditEventHash({
    prevEventHash,
    chainIndex,
    corporateId: params.corporateId,
    id,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    correlationId: params.correlationId,
    summary: params.summary,
    createdAt,
  });

  const record: AuditEvent = {
    id,
    corporateId: params.corporateId,
    actorId: params.actorId,
    actorSubjectId: actorMember?.subjectId ?? params.actorId,
    actorName: params.actorName,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    correlationId: params.correlationId,
    beforeRedacted: redactAuditPayload(params.beforePayload),
    afterRedacted: redactAuditPayload(params.afterPayload),
    summary: params.summary,
    chainIndex,
    prevEventHash,
    eventHash,
    createdAt,
  };

  auditEvents.unshift(record);
  return record;
}

/**
 * REQ-P10-001 (AC-2): Verifies sequential SHA-256 hash chain integrity for a corporate's WORM audit ledger.
 */
export function verifyAuditHashChain(corporateId: string): AuditIntegrityReport {
  const ordered = auditEvents
    .filter((e) => e.corporateId === corporateId)
    .sort((a, b) => (a.chainIndex ?? 0) - (b.chainIndex ?? 0));

  let expectedPrev = GENESIS_AUDIT_HASH;
  for (const evt of ordered) {
    const idx = evt.chainIndex ?? 0;
    const expectedHash = computeAuditEventHash({
      prevEventHash: expectedPrev,
      chainIndex: idx,
      corporateId: evt.corporateId,
      id: evt.id,
      action: evt.action,
      resourceType: evt.resourceType,
      resourceId: evt.resourceId,
      correlationId: evt.correlationId,
      summary: evt.summary,
      createdAt: evt.createdAt,
    });
    if (evt.prevEventHash !== expectedPrev || evt.eventHash !== expectedHash) {
      return {
        corporateId,
        valid: false,
        checkedCount: ordered.length,
        headHash: expectedPrev,
        brokenEventId: evt.id,
        verifiedAt: new Date().toISOString(),
      };
    }
    expectedPrev = evt.eventHash;
  }

  return {
    corporateId,
    valid: true,
    checkedCount: ordered.length,
    headHash: expectedPrev,
    brokenEventId: null,
    verifiedAt: new Date().toISOString(),
  };
}

export function exportAuditTrailCsv(corporateId: string): {
  filename: string;
  contentType: string;
  body: string;
} {
  const rows = auditEvents.filter((e) => e.corporateId === corporateId);
  const header =
    'id,chain_index,actor_subject_id,actor_name,action,resource_type,resource_id,correlation_id,summary,prev_event_hash,event_hash,occurred_at\n';
  const lines = rows.map((e) =>
    [
      e.id,
      e.chainIndex ?? '',
      e.actorSubjectId ?? e.actorId,
      e.actorName,
      e.action,
      e.resourceType,
      e.resourceId,
      e.correlationId,
      e.summary,
      e.prevEventHash ?? '',
      e.eventHash ?? '',
      e.createdAt,
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return {
    filename: `cib-audit-worm-${corporateId}.csv`,
    contentType: 'text/csv; charset=utf-8',
    body: header + lines.join('\n') + '\n',
  };
}

// --- REQ-P10-003: Reactive SSE Notifications Hub & Preferences ---

export function getNotificationPreferences(
  corporateId: string,
  actorId: string,
): NotificationPreference {
  const existing = notificationPreferences.find(
    (p) => p.corporateId === corporateId && p.actorId === actorId,
  );
  if (existing) return existing;
  return {
    corporateId,
    actorId,
    pendingApprovals: true,
    settlements: true,
    highRiskAi: true,
    liquidityBreaches: true,
    updatedAt: new Date().toISOString(),
  };
}

export function updateNotificationPreferences(params: {
  corporateId: string;
  actor: CorporateMember;
  pendingApprovals?: boolean;
  settlements?: boolean;
  highRiskAi?: boolean;
  liquidityBreaches?: boolean;
}): NotificationPreference {
  let existing = notificationPreferences.find(
    (p) => p.corporateId === params.corporateId && p.actorId === params.actor.id,
  );
  const now = new Date().toISOString();
  if (!existing) {
    existing = {
      corporateId: params.corporateId,
      actorId: params.actor.id,
      pendingApprovals: params.pendingApprovals ?? true,
      settlements: params.settlements ?? true,
      highRiskAi: params.highRiskAi ?? true,
      liquidityBreaches: params.liquidityBreaches ?? true,
      updatedAt: now,
    };
    notificationPreferences.unshift(existing);
  } else {
    if (typeof params.pendingApprovals === 'boolean') {
      existing.pendingApprovals = params.pendingApprovals;
    }
    if (typeof params.settlements === 'boolean') {
      existing.settlements = params.settlements;
    }
    if (typeof params.highRiskAi === 'boolean') {
      existing.highRiskAi = params.highRiskAi;
    }
    if (typeof params.liquidityBreaches === 'boolean') {
      existing.liquidityBreaches = params.liquidityBreaches;
    }
    existing.updatedAt = now;
  }
  return existing;
}

function isCategoryEnabledForActor(
  pref: NotificationPreference,
  category: NotificationCategory,
): boolean {
  if (category === 'PENDING_APPROVAL') return pref.pendingApprovals;
  if (category === 'SETTLEMENT') return pref.settlements;
  if (category === 'HIGH_RISK_AI') return pref.highRiskAi;
  if (category === 'LIQUIDITY_BREACH') return pref.liquidityBreaches;
  return true;
}

export function emitCorporateNotification(params: {
  corporateId: string;
  targetRole: Role | 'ALL';
  category: NotificationCategory;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  message: string;
  resourceType: string;
  resourceId: string;
  correlationId: string;
}): NotificationAlert {
  const alert: NotificationAlert = {
    id: `ntf-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    targetRole: params.targetRole,
    category: params.category,
    severity: params.severity,
    title: params.title,
    message: params.message,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    correlationId: params.correlationId,
    readByActorIds: [],
    createdAt: new Date().toISOString(),
  };

  notificationAlerts.unshift(alert);
  if (notificationAlerts.length > 300) {
    notificationAlerts.length = 300;
  }

  notificationEmitter.emit(`corp:${params.corporateId}`, alert);
  return alert;
}

export function subscribeCorporateNotifications(
  corporateId: string,
  actorId: string,
  onAlert: (alert: NotificationAlert) => void,
): () => void {
  const eventKey = `corp:${corporateId}`;
  const handler = (alert: NotificationAlert) => {
    const pref = getNotificationPreferences(corporateId, actorId);
    if (!isCategoryEnabledForActor(pref, alert.category)) return;
    onAlert(alert);
  };
  notificationEmitter.on(eventKey, handler);
  return () => {
    notificationEmitter.off(eventKey, handler);
  };
}

export function listNotifications(corporateId: string, actorId: string): {
  notifications: Array<NotificationAlert & { read: boolean }>;
  unreadCount: number;
  preferences: NotificationPreference;
} {
  const pref = getNotificationPreferences(corporateId, actorId);
  const items = notificationAlerts
    .filter((n) => n.corporateId === corporateId)
    .slice(0, 60)
    .map((n) => ({
      ...n,
      read: n.readByActorIds.includes(actorId),
    }));

  const unreadCount = items.filter((n) => !n.read).length;
  return { notifications: items, unreadCount, preferences: pref };
}

export function markNotificationRead(
  corporateId: string,
  actorId: string,
  notificationId: string,
): NotificationAlert {
  const alert = notificationAlerts.find(
    (n) => n.corporateId === corporateId && n.id === notificationId,
  );
  if (!alert) {
    throw new DomainHttpError(404, 'Notification alert not found');
  }
  if (!alert.readByActorIds.includes(actorId)) {
    alert.readByActorIds.push(actorId);
  }
  return alert;
}

export function markAllNotificationsRead(corporateId: string, actorId: string): number {
  let count = 0;
  for (const n of notificationAlerts) {
    if (n.corporateId === corporateId && !n.readByActorIds.includes(actorId)) {
      n.readByActorIds.push(actorId);
      count += 1;
    }
  }
  return count;
}

// --- REQ-P10-005: Unified Transactional Outbox & Dead-Letter Replay ---

export function appendUnifiedOutboxEvent(params: {
  corporateId: string;
  aggregateType: string;
  aggregateId: string;
  eventType: OutboxEventRecord['eventType'];
  payload: Record<string, unknown>;
  correlationId: string;
}): OutboxEventRecord {
  const sameCorpCount = outboxEvents.filter((e) => e.corporateId === params.corporateId).length;
  const record: OutboxEventRecord = {
    id: `obx-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    aggregateType: params.aggregateType,
    aggregateId: params.aggregateId,
    eventType: params.eventType,
    eventVersion: sameCorpCount + 1,
    payload: redactAuditPayload(params.payload) ?? {},
    correlationId: params.correlationId,
    status: 'PUBLISHED',
    retryCount: 0,
    lastError: null,
    replayedAt: null,
    createdAt: new Date().toISOString(),
  };
  outboxEvents.unshift(record);
  if (outboxEvents.length > 400) {
    outboxEvents.length = 400;
  }
  return record;
}

export function listCorporateOutboxEvents(corporateId: string): OutboxEventRecord[] {
  return outboxEvents.filter((e) => e.corporateId === corporateId).slice(0, 120);
}

export function simulateOutboxDeadLetter(params: {
  corporateId: string;
  actor: CorporateMember;
  eventId: string;
  reason?: string;
  correlationId: string;
}): OutboxEventRecord {
  if (!['CORP_ADMIN', 'TREASURER', 'CHECKER'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot inspect or quarantine integration outbox events');
  }
  const ev = outboxEvents.find(
    (e) => e.id === params.eventId && e.corporateId === params.corporateId,
  );
  if (!ev) {
    throw new DomainHttpError(404, 'Outbox event not found for corporate entity');
  }
  const failureReason =
    params.reason?.trim() || 'Downstream clearing topic broker ACK timeout (simulated DLQ test)';
  ev.status = 'DEAD_LETTER';
  ev.retryCount = (ev.retryCount ?? 0) + 1;
  ev.lastError = failureReason;

  appendChainedAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'OUTBOX_MOVED_TO_DLQ',
    resourceType: 'OUTBOX_EVENT',
    resourceId: ev.id,
    correlationId: params.correlationId,
    afterPayload: { status: 'DEAD_LETTER', retryCount: ev.retryCount },
    summary: `Moved outbox event ${ev.id} (${ev.eventType}) to Dead-Letter Queue: ${failureReason}`,
  });

  emitCorporateNotification({
    corporateId: params.corporateId,
    targetRole: 'TREASURER',
    category: 'OUTBOX_DLQ',
    severity: 'WARNING',
    title: 'Integration Outbox Event Quarantined in DLQ',
    message: `Event ${ev.eventType} (${ev.aggregateId}) moved to DLQ and awaits replay.`,
    resourceType: 'OUTBOX_EVENT',
    resourceId: ev.id,
    correlationId: params.correlationId,
  });

  return ev;
}

export function replayDeadLetterOutboxEvent(params: {
  corporateId: string;
  actor: CorporateMember;
  eventId: string;
  correlationId: string;
}): { event: OutboxEventRecord; idempotentDuplicate: boolean } {
  if (!['CORP_ADMIN', 'TREASURER', 'CHECKER'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot replay Dead-Letter Queue events');
  }
  const ev = outboxEvents.find(
    (e) => e.id === params.eventId && e.corporateId === params.corporateId,
  );
  if (!ev) {
    throw new DomainHttpError(404, 'Outbox event not found for corporate entity');
  }

  const consumerKey = `dlq-relay:${params.corporateId}:${ev.id}:${ev.retryCount ?? 0}`;
  const alreadyProcessed = ev.status === 'PUBLISHED' && idempotentOutboxConsumers.has(consumerKey);
  if (alreadyProcessed) {
    return { event: ev, idempotentDuplicate: true };
  }

  idempotentOutboxConsumers.add(consumerKey);
  const now = new Date().toISOString();
  ev.status = 'PUBLISHED';
  ev.lastError = null;
  ev.replayedAt = now;

  appendChainedAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'OUTBOX_DLQ_REPLAYED',
    resourceType: 'OUTBOX_EVENT',
    resourceId: ev.id,
    correlationId: params.correlationId,
    afterPayload: { status: 'PUBLISHED', replayedAt: now },
    summary: `Replayed DLQ event ${ev.id} (${ev.eventType}) with idempotent consumer guard`,
  });

  return { event: ev, idempotentDuplicate: false };
}

// --- REQ-P10-004: Core Banking Adapter (ISO 20022 pacs.008 / pain.001) ---

export function buildIso20022MessageXml(params: {
  messageStandard: 'pacs.008' | 'pain.001';
  dispatchRef: string;
  payment: PaymentOrder;
  debtorIban: string;
  debtorBic: string;
}): string {
  const now = new Date().toISOString();
  const amtStr = params.payment.amount.toFixed(2);
  if (params.messageStandard === 'pain.001') {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${escapeXml(params.dispatchRef)}</MsgId>
      <CreDtTm>${escapeXml(now)}</CreDtTm>
      <NbOfTxs>1</NbOfTxs>
      <CtrlSum>${amtStr}</CtrlSum>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${escapeXml(params.payment.id)}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <DbtrAcct><Id><IBAN>${escapeXml(params.debtorIban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><BICFI>${escapeXml(params.debtorBic)}</BICFI></FinInstnId></DbtrAgt>
      <CdtTrfTxInf>
        <PmtId><EndToEndId>${escapeXml(params.payment.id.toUpperCase())}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="${escapeXml(params.payment.currency)}">${amtStr}</InstdAmt></Amt>
        <ChrgBr>${escapeXml(params.payment.chargeBearer ?? 'OUR')}</ChrgBr>
        <Cdtr><Nm>${escapeXml(params.payment.beneficiaryName)}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${escapeXml(params.payment.beneficiaryIban)}</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>${escapeXml(params.payment.purpose)}</Ustrd></RmtInf>
      </CdtTrfTxInf>
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.10">
  <FIToFICstmrCdtTrf>
    <GrpHdr>
      <MsgId>${escapeXml(params.dispatchRef)}</MsgId>
      <CreDtTm>${escapeXml(now)}</CreDtTm>
      <NbOfTxs>1</NbOfTxs>
      <SttlmInf><SttlmMtd>CLRG</SttlmMtd></SttlmInf>
    </GrpHdr>
    <CdtTrfTxInf>
      <PmtId>
        <InstrId>${escapeXml(params.payment.id)}</InstrId>
        <EndToEndId>${escapeXml(params.payment.id.toUpperCase())}</EndToEndId>
        <TxId>${escapeXml(params.dispatchRef)}</TxId>
      </PmtId>
      <IntrBkSttlmAmt Ccy="${escapeXml(params.payment.currency)}">${amtStr}</IntrBkSttlmAmt>
      <ChrgBr>${escapeXml(params.payment.chargeBearer ?? 'OUR')}</ChrgBr>
      <DbtrAcct><Id><IBAN>${escapeXml(params.debtorIban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><BICFI>${escapeXml(params.debtorBic)}</BICFI></FinInstnId></DbtrAgt>
      <Cdtr><Nm>${escapeXml(params.payment.beneficiaryName)}</Nm></Cdtr>
      <CdtrAcct><Id><IBAN>${escapeXml(params.payment.beneficiaryIban)}</IBAN></Id></CdtrAcct>
      <RmtInf><Ustrd>${escapeXml(params.payment.purpose)}</Ustrd></RmtInf>
    </CdtTrfTxInf>
  </FIToFICstmrCdtTrf>
</Document>
`;
}

export function dispatchCbaIso20022Posting(params: {
  corporateId: string;
  payment: PaymentOrder;
  messageStandard?: 'pacs.008' | 'pain.001';
  reconciliationStatus?: 'PENDING' | 'MATCHED';
  correlationId: string;
}): CbaPostingRecord {
  const standard =
    params.messageStandard ?? (params.payment.type === 'DEMO_DOMESTIC' ? 'pain.001' : 'pacs.008');
  const existing = cbaPostings.find(
    (c) =>
      c.corporateId === params.corporateId &&
      c.paymentId === params.payment.id &&
      c.messageStandard === standard,
  );
  if (existing) {
    return existing;
  }

  const debtor = accounts.find((a) => a.id === params.payment.fromAccountId);
  const dispatchRef =
    params.payment.cbaDispatchRef || `CBA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const xml = buildIso20022MessageXml({
    messageStandard: standard,
    dispatchRef,
    payment: params.payment,
    debtorIban: debtor?.iban ?? 'AE070331234567890123456',
    debtorBic: debtor?.bic ?? 'EBILAEADXXX',
  });
  const now = new Date().toISOString();
  const status =
    params.reconciliationStatus ??
    (params.payment.status === 'SETTLED' ? 'MATCHED' : 'PENDING');

  const record: CbaPostingRecord = {
    id: `cba-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    paymentId: params.payment.id,
    idempotencyKey: `${params.payment.id}:${standard}`,
    messageStandard: standard,
    dispatchRef,
    amount: params.payment.amount,
    currency: params.payment.currency,
    debtorIban: debtor?.iban ?? 'UNKNOWN',
    creditorName: params.payment.beneficiaryName,
    creditorIban: params.payment.beneficiaryIban,
    reconciliationStatus: status,
    iso20022Xml: xml,
    createdAt: now,
    reconciledAt: status === 'MATCHED' ? now : null,
  };

  cbaPostings.unshift(record);
  appendUnifiedOutboxEvent({
    corporateId: params.corporateId,
    aggregateType: 'CBA_POSTING',
    aggregateId: record.id,
    eventType: 'CbaIso20022Dispatched',
    payload: {
      paymentId: params.payment.id,
      dispatchRef,
      messageStandard: standard,
      reconciliationStatus: status,
    },
    correlationId: params.correlationId,
  });

  return record;
}

export function reconcileCbaPosting(params: {
  corporateId: string;
  actor: CorporateMember;
  postingId: string;
  status: 'MATCHED' | 'FAILED';
  correlationId: string;
}): CbaPostingRecord {
  if (!['CHECKER', 'TREASURER', 'CORP_ADMIN'].includes(params.actor.role)) {
    throw new DomainHttpError(403, 'Role cannot reconcile Core Banking Adapter postings');
  }
  const posting = cbaPostings.find(
    (c) => c.id === params.postingId && c.corporateId === params.corporateId,
  );
  if (!posting) {
    throw new DomainHttpError(404, 'Core Banking posting record not found');
  }
  const now = new Date().toISOString();
  posting.reconciliationStatus = params.status;
  posting.reconciledAt = now;

  appendChainedAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: params.status === 'MATCHED' ? 'CBA_POSTING_RECONCILED' : 'CBA_POSTING_FAILED',
    resourceType: 'CBA_POSTING',
    resourceId: posting.id,
    correlationId: params.correlationId,
    afterPayload: {
      paymentId: posting.paymentId,
      dispatchRef: posting.dispatchRef,
      reconciliationStatus: posting.reconciliationStatus,
    },
    summary: `Core Banking posting ${posting.dispatchRef} (${posting.messageStandard}) marked ${params.status}`,
  });

  return posting;
}

export function listCbaPostings(corporateId: string): CbaPostingRecord[] {
  return cbaPostings.filter((c) => c.corporateId === corporateId);
}

// --- REQ-P10-002: Consolidated Cash Position & Approval Compliance Reporting ---

export function buildConsolidatedCashReport(params: {
  corporateId: string;
  actor: CorporateMember;
  entitledAccounts: Account[];
}) {
  const corporate = corporates.find((c) => c.id === params.corporateId);
  const byCurrencyMap = new Map<
    string,
    {
      currency: string;
      accountCount: number;
      totalLedger: number;
      totalAvailable: number;
      totalHold: number;
      usdEquivalent: number;
    }
  >();

  for (const acc of params.entitledAccounts) {
    const existing = byCurrencyMap.get(acc.currency);
    const usdEq = toUsdEquivalent(acc.ledgerBalance, acc.currency);
    if (existing) {
      existing.accountCount += 1;
      existing.totalLedger = round2(existing.totalLedger + acc.ledgerBalance);
      existing.totalAvailable = round2(existing.totalAvailable + acc.availableBalance);
      existing.totalHold = round2(existing.totalHold + acc.holdAmount);
      existing.usdEquivalent = round2(existing.usdEquivalent + usdEq);
    } else {
      byCurrencyMap.set(acc.currency, {
        currency: acc.currency,
        accountCount: 1,
        totalLedger: round2(acc.ledgerBalance),
        totalAvailable: round2(acc.availableBalance),
        totalHold: round2(acc.holdAmount),
        usdEquivalent: round2(usdEq),
      });
    }
  }

  const corpApprovals = approvalRequests.filter((r) => r.corporateId === params.corporateId);
  const approvalCompliance = {
    totalWorkflows: corpApprovals.length,
    approvedCount: corpApprovals.filter((r) => r.status === 'APPROVED').length,
    rejectedCount: corpApprovals.filter((r) => r.status === 'REJECTED').length,
    expiredCount: corpApprovals.filter((r) => r.status === 'EXPIRED').length,
    inReviewCount: corpApprovals.filter((r) => r.status === 'IN_REVIEW').length,
    hmacVerifiedCount: corpApprovals.filter((r) => r.callbackVerified).length,
    tamperAlertCount: corpApprovals.filter((r) => r.tamperDetected).length,
  };

  const integrity = verifyAuditHashChain(params.corporateId);
  const corpPayments = payments.filter((p) => p.corporateId === params.corporateId);
  const corpPostings = cbaPostings.filter((c) => c.corporateId === params.corporateId);
  const corpOutbox = outboxEvents.filter((o) => o.corporateId === params.corporateId);

  return {
    corporateId: params.corporateId,
    corporateName: corporate?.name ?? params.corporateId,
    generatedAt: new Date().toISOString(),
    generatedBy: `${params.actor.name} (${params.actor.role})`,
    entitledAccountCount: params.entitledAccounts.length,
    totalCashUsd: round2(
      Array.from(byCurrencyMap.values()).reduce((sum, row) => sum + row.usdEquivalent, 0),
    ),
    currencyPositions: Array.from(byCurrencyMap.values()).sort(
      (a, b) => b.usdEquivalent - a.usdEquivalent,
    ),
    approvalCompliance,
    settlementSummary: {
      totalPayments: corpPayments.length,
      settledPayments: corpPayments.filter((p) => p.status === 'SETTLED').length,
      sentToCbaCount: corpPayments.filter((p) => p.status === 'SENT_TO_CBA').length,
      cbaMessagesGenerated: corpPostings.length,
      cbaMatchedCount: corpPostings.filter((c) => c.reconciliationStatus === 'MATCHED').length,
    },
    outboxSummary: {
      totalEvents: corpOutbox.length,
      publishedCount: corpOutbox.filter((o) => (o.status ?? 'PUBLISHED') === 'PUBLISHED').length,
      deadLetterCount: corpOutbox.filter((o) => o.status === 'DEAD_LETTER').length,
    },
    auditIntegrity: integrity,
    recentLedgerCount: ledgerEntries.filter((l) => l.corporateId === params.corporateId).length,
  };
}

export function exportConsolidatedComplianceCsv(params: {
  corporateId: string;
  actor: CorporateMember;
  entitledAccounts: Account[];
}): { filename: string; contentType: string; body: string } {
  const report = buildConsolidatedCashReport(params);
  const lines: string[] = [
    'section,key,currency,amount_native,amount_usd_eq,status,detail',
  ];
  for (const pos of report.currencyPositions) {
    lines.push(
      [
        'CASH_POSITION',
        `${pos.accountCount} accounts`,
        pos.currency,
        pos.totalLedger,
        pos.usdEquivalent,
        'ACTIVE',
        `Available=${pos.totalAvailable}; Hold=${pos.totalHold}`,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  const corpApprovals = approvalRequests.filter((r) => r.corporateId === params.corporateId);
  for (const req of corpApprovals.slice(0, 100)) {
    lines.push(
      [
        'APPROVAL_COMPLIANCE',
        req.id,
        req.currency,
        req.amount,
        req.amountUsdEq,
        req.status,
        `${req.domain}:${req.action} | HMAC=${req.callbackVerified ? 'VERIFIED' : 'PENDING'} | Policy=${req.policyName}`,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return {
    filename: `cib-consolidated-compliance-${params.corporateId}.csv`,
    contentType: 'text/csv; charset=utf-8',
    body: lines.join('\n') + '\n',
  };
}
