import crypto from 'node:crypto';
import {
  computePayloadHash,
  DomainHttpError,
  recordAuditEvent,
  submitToApprovalEngine,
} from './approval-engine.ts';
import {
  revokeBffSessionsForActor,
  revokeBffSessionsForCorporate,
} from './bff-aggregator.ts';
import {
  ensureCredentialForMember,
  revokeSessionsForActor,
  revokeSessionsForCorporate,
} from './identity-service.ts';
import {
  accountLinks,
  accounts,
  corporates,
  departments,
  members,
  outboxEvents,
  pendingAdminChanges,
  virtualAccounts,
} from './store.ts';
import type {
  AccountLink,
  AccountPermission,
  AdminChangeProposal,
  ApprovalRequest,
  Corporate,
  CorporateMember,
  Department,
  Role,
} from './types.ts';

const VALID_ROLES: ReadonlySet<Role> = new Set([
  'CORP_ADMIN',
  'TREASURER',
  'MAKER',
  'CHECKER',
  'AUDITOR',
  'VIEWER',
]);

const VALID_PERMISSIONS: ReadonlySet<AccountPermission> = new Set([
  'VIEW_BALANCE',
  'INITIATE_PAYMENT',
  'APPROVE_PAYMENT',
  'MANAGE_VAM',
  'INITIATE_SWEEP',
]);

// REQ-P3-007: Cached entitlement snapshot state invalidated immediately on suspension
const memberSnapshotCache = new Map<
  string,
  { version: number; revoked: boolean; updatedAt: string }
>();
const corporateSnapshotVersions = new Map<string, number>();

export function getCorporateSnapshotVersion(corporateId: string): number {
  return corporateSnapshotVersions.get(corporateId) ?? 1;
}

export function isMemberSnapshotRevoked(corporateId: string, memberId: string): boolean {
  const entry = memberSnapshotCache.get(`${corporateId}:${memberId}`);
  return Boolean(entry?.revoked);
}

function appendOutbox(params: {
  corporateId: string;
  aggregateType: string;
  aggregateId: string;
  eventType: 'CorporateUpdated' | 'EntitlementChanged';
  payload: Record<string, unknown>;
  correlationId: string;
}): void {
  const prevVersion = corporateSnapshotVersions.get(params.corporateId) ?? 1;
  corporateSnapshotVersions.set(params.corporateId, prevVersion + 1);

  outboxEvents.unshift({
    id: `obx-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    aggregateType: params.aggregateType,
    aggregateId: params.aggregateId,
    eventType: params.eventType,
    eventVersion: prevVersion + 1,
    payload: params.payload,
    correlationId: params.correlationId,
    status: 'PUBLISHED',
    retryCount: 0,
    lastError: null,
    replayedAt: null,
    createdAt: new Date().toISOString(),
  });
}

export function propagateMemberSuspension(
  corporateId: string,
  member: CorporateMember,
  correlationId: string,
): void {
  const key = `${corporateId}:${member.id}`;
  const prev = memberSnapshotCache.get(key)?.version ?? 1;
  memberSnapshotCache.set(key, {
    version: prev + 1,
    revoked: true,
    updatedAt: new Date().toISOString(),
  });
  revokeBffSessionsForActor(member.id);
  revokeSessionsForActor({
    corporateId,
    userId: member.id,
    correlationId,
    reason: `Member ${member.name} suspended; active sessions and entitlement cache invalidated`,
  });
}

export function propagateCorporateSuspension(corporateId: string, correlationId: string): void {
  for (const m of members.filter((x) => x.corporateId === corporateId)) {
    const key = `${corporateId}:${m.id}`;
    const prev = memberSnapshotCache.get(key)?.version ?? 1;
    memberSnapshotCache.set(key, {
      version: prev + 1,
      revoked: true,
      updatedAt: new Date().toISOString(),
    });
  }
  revokeBffSessionsForCorporate(corporateId);
  revokeSessionsForCorporate({
    corporateId,
    correlationId,
    reason: `Corporate entity ${corporateId} suspended; all corporate sessions revoked`,
  });
}

function clearMemberRevocationSnapshot(corporateId: string, memberId: string): void {
  const key = `${corporateId}:${memberId}`;
  const prev = memberSnapshotCache.get(key)?.version ?? 1;
  memberSnapshotCache.set(key, {
    version: prev + 1,
    revoked: false,
    updatedAt: new Date().toISOString(),
  });
}

function requireAdminOrTreasurer(actor: CorporateMember): void {
  if (actor.role !== 'CORP_ADMIN' && actor.role !== 'TREASURER') {
    throw new DomainHttpError(
      403,
      'Corporate Admin or Treasurer role required for governance changes',
    );
  }
}

/**
 * REQ-P3-004: Granular account entitlement assertion across physical & virtual accounts.
 */
export function assertAccountPermission(params: {
  corporateId: string;
  actor: CorporateMember;
  accountId: string;
  permission: AccountPermission;
}): void {
  if (isMemberSnapshotRevoked(params.corporateId, params.actor.id)) {
    throw new DomainHttpError(403, 'Entitlement snapshot revoked; re-authentication required');
  }

  const link = accountLinks.find(
    (l) =>
      l.corporateId === params.corporateId &&
      l.memberId === params.actor.id &&
      l.accountId === params.accountId,
  );
  if (!link) {
    // Allow fallback for newly created VAMs linked to an authorized master account unless restricted
    const vam = virtualAccounts.find(
      (v) => v.id === params.accountId && v.corporateId === params.corporateId,
    );
    if (vam) {
      const masterLink = accountLinks.find(
        (l) =>
          l.corporateId === params.corporateId &&
          l.memberId === params.actor.id &&
          l.accountId === vam.masterAccountId,
      );
      if (masterLink) {
        if (masterLink.status !== 'ACTIVE' || !masterLink.permissions.includes(params.permission)) {
          throw new DomainHttpError(
            403,
            `Account entitlement "${params.permission}" is not granted for ${params.actor.name}`,
          );
        }
        return;
      }
    }
    throw new DomainHttpError(403, 'Account entitlement is not granted');
  }

  if (link.status !== 'ACTIVE' || !link.permissions.includes(params.permission)) {
    throw new DomainHttpError(
      403,
      `Account entitlement "${params.permission}" is revoked or missing on account ${params.accountId}`,
    );
  }
}

/**
 * REQ-P3-001: Multi-entity corporate hierarchy & subsidiary provisioning.
 */
export function createSubsidiaryEntity(params: {
  parentCorporateId: string;
  actor: CorporateMember;
  code: string;
  name: string;
  country: string;
  baseCurrency: string;
  cifReference: string;
  correlationId: string;
}): Corporate {
  requireAdminOrTreasurer(params.actor);

  const code = params.code.trim().toUpperCase();
  const name = params.name.trim();
  const country = params.country.trim().toUpperCase();
  const baseCurrency = params.baseCurrency.trim().toUpperCase();
  const cifReference = params.cifReference.trim().toUpperCase();

  if (!code || !name || country.length !== 2 || baseCurrency.length !== 3 || !cifReference) {
    throw new DomainHttpError(
      400,
      'Provide valid subsidiary code, legal name, 2-letter country, 3-letter currency, and CIF reference',
    );
  }
  if (corporates.some((c) => c.code === code || c.cifReference === cifReference)) {
    throw new DomainHttpError(409, 'Corporate code or CIF reference already exists');
  }

  const subsidiary: Corporate = {
    id: `corp-${crypto.randomUUID().slice(0, 8)}`,
    parentCorporateId: params.parentCorporateId,
    entityTier: 'SUBSIDIARY',
    code,
    name,
    country,
    baseCurrency,
    cifReference,
    status: 'ACTIVE',
    version: 1,
  };
  corporates.push(subsidiary);

  recordAuditEvent({
    corporateId: params.parentCorporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'SUBSIDIARY_CREATED',
    resourceType: 'CORPORATE',
    resourceId: subsidiary.id,
    correlationId: params.correlationId,
    summary: `Registered subsidiary ${subsidiary.name} (${subsidiary.code}, ${subsidiary.country}/${subsidiary.baseCurrency})`,
  });

  appendOutbox({
    corporateId: params.parentCorporateId,
    aggregateType: 'CORPORATE',
    aggregateId: subsidiary.id,
    eventType: 'CorporateUpdated',
    payload: {
      action: 'SUBSIDIARY_CREATED',
      subsidiaryId: subsidiary.id,
      parentCorporateId: params.parentCorporateId,
      code: subsidiary.code,
    },
    correlationId: params.correlationId,
  });

  return subsidiary;
}

export function updateCorporateEntity(params: {
  corporateId: string;
  targetEntityId: string;
  actor: CorporateMember;
  name?: string;
  baseCurrency?: string;
  correlationId: string;
}): Corporate {
  requireAdminOrTreasurer(params.actor);

  const entity = corporates.find(
    (c) =>
      c.id === params.targetEntityId &&
      (c.id === params.corporateId || c.parentCorporateId === params.corporateId),
  );
  if (!entity) {
    throw new DomainHttpError(404, 'Corporate entity not found within authorized group');
  }

  if (typeof params.name === 'string' && params.name.trim()) {
    entity.name = params.name.trim();
  }
  if (typeof params.baseCurrency === 'string' && params.baseCurrency.trim().length === 3) {
    entity.baseCurrency = params.baseCurrency.trim().toUpperCase();
  }
  entity.version += 1;

  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'CORPORATE_ENTITY_UPDATED',
    resourceType: 'CORPORATE',
    resourceId: entity.id,
    correlationId: params.correlationId,
    summary: `Updated corporate master "${entity.name}" (v${entity.version})`,
  });

  appendOutbox({
    corporateId: params.corporateId,
    aggregateType: 'CORPORATE',
    aggregateId: entity.id,
    eventType: 'CorporateUpdated',
    payload: { action: 'ENTITY_UPDATED', entityId: entity.id, version: entity.version },
    correlationId: params.correlationId,
  });

  return entity;
}

/**
 * REQ-P3-002: Department & Cost-Center Tree with cycle detection & cascading deactivation guard.
 */
export function createDepartment(params: {
  corporateId: string;
  actor: CorporateMember;
  parentDepartmentId: string | null;
  code: string;
  name: string;
  costCenter: string;
  correlationId: string;
}): Department {
  requireAdminOrTreasurer(params.actor);
  const code = params.code.trim().toUpperCase();
  const name = params.name.trim();
  const costCenter = params.costCenter.trim().toUpperCase();

  if (!code || !name || !costCenter) {
    throw new DomainHttpError(400, 'Department code, name, and cost center are required');
  }
  if (departments.some((d) => d.corporateId === params.corporateId && d.code === code)) {
    throw new DomainHttpError(409, `Department code ${code} already exists in this corporate`);
  }

  let parentDepartmentId: string | null = null;
  if (params.parentDepartmentId) {
    const parent = departments.find(
      (d) => d.id === params.parentDepartmentId && d.corporateId === params.corporateId,
    );
    if (!parent) {
      throw new DomainHttpError(404, 'Parent department not found in this corporate');
    }
    if (parent.status !== 'ACTIVE') {
      throw new DomainHttpError(409, 'Cannot attach a department under an inactive parent');
    }
    parentDepartmentId = parent.id;
  }

  const dept: Department = {
    id: `dept-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    parentDepartmentId,
    code,
    name,
    costCenter,
    status: 'ACTIVE',
    version: 1,
    createdAt: new Date().toISOString(),
  };
  departments.push(dept);

  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'DEPARTMENT_CREATED',
    resourceType: 'DEPARTMENT',
    resourceId: dept.id,
    correlationId: params.correlationId,
    summary: `Created department ${dept.name} (${dept.code} / ${dept.costCenter})`,
  });

  appendOutbox({
    corporateId: params.corporateId,
    aggregateType: 'DEPARTMENT',
    aggregateId: dept.id,
    eventType: 'CorporateUpdated',
    payload: { action: 'DEPARTMENT_CREATED', departmentId: dept.id, code: dept.code },
    correlationId: params.correlationId,
  });

  return dept;
}

export function updateDepartment(params: {
  corporateId: string;
  departmentId: string;
  actor: CorporateMember;
  parentDepartmentId?: string | null;
  status?: 'ACTIVE' | 'INACTIVE';
  correlationId: string;
}): Department {
  requireAdminOrTreasurer(params.actor);

  const dept = departments.find(
    (d) => d.id === params.departmentId && d.corporateId === params.corporateId,
  );
  if (!dept) {
    throw new DomainHttpError(404, 'Department not found for this corporate');
  }

  if (params.parentDepartmentId !== undefined) {
    const nextParentId = params.parentDepartmentId || null;
    if (nextParentId === dept.id) {
      throw new DomainHttpError(409, 'Circular department parent assignment is prohibited');
    }
    if (nextParentId !== null) {
      const targetParent = departments.find(
        (d) => d.id === nextParentId && d.corporateId === params.corporateId,
      );
      if (!targetParent) {
        throw new DomainHttpError(404, 'Target parent department not found for this corporate');
      }
      // Walk up ancestors from targetParent to detect cycles
      let cursor: string | null = targetParent.id;
      let steps = 0;
      while (cursor && steps++ < 64) {
        if (cursor === dept.id) {
          throw new DomainHttpError(
            409,
            'Circular department parent assignment detected: target parent descends from this department',
          );
        }
        const ancestor = departments.find(
          (d) => d.id === cursor && d.corporateId === params.corporateId,
        );
        cursor = ancestor?.parentDepartmentId ?? null;
      }
    }
    dept.parentDepartmentId = nextParentId;
  }

  if (params.status === 'INACTIVE') {
    const hasActiveChildren = departments.some(
      (d) =>
        d.corporateId === params.corporateId &&
        d.parentDepartmentId === dept.id &&
        d.status === 'ACTIVE',
    );
    if (hasActiveChildren) {
      throw new DomainHttpError(
        409,
        'Cascading deactivation protection: deactivate or reparent child departments first',
      );
    }
    const hasActiveMembers = members.some(
      (m) =>
        m.corporateId === params.corporateId &&
        m.departmentId === dept.id &&
        m.status === 'ACTIVE',
    );
    if (hasActiveMembers) {
      throw new DomainHttpError(
        409,
        'Cascading deactivation protection: reassign active department members before deactivating',
      );
    }
    dept.status = 'INACTIVE';
  } else if (params.status === 'ACTIVE') {
    dept.status = 'ACTIVE';
  }

  dept.version += 1;

  recordAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'DEPARTMENT_UPDATED',
    resourceType: 'DEPARTMENT',
    resourceId: dept.id,
    correlationId: params.correlationId,
    summary: `Updated department ${dept.name} (status=${dept.status}, parent=${dept.parentDepartmentId ?? 'ROOT'})`,
  });

  appendOutbox({
    corporateId: params.corporateId,
    aggregateType: 'DEPARTMENT',
    aggregateId: dept.id,
    eventType: 'CorporateUpdated',
    payload: {
      action: 'DEPARTMENT_UPDATED',
      departmentId: dept.id,
      parentDepartmentId: dept.parentDepartmentId,
      status: dept.status,
      version: dept.version,
    },
    correlationId: params.correlationId,
  });

  return dept;
}

/**
 * REQ-P3-003 & REQ-P3-005: Dual-control member onboarding (staged as PENDING_APPROVAL).
 */
export function stageMemberOnboarding(params: {
  corporateId: string;
  actor: CorporateMember;
  name: string;
  email: string;
  title: string;
  role: Role;
  departmentId: string | null;
  approvalLimitUsd: number;
  correlationId: string;
}): { member: CorporateMember; proposal: AdminChangeProposal; approval: ApprovalRequest } {
  requireAdminOrTreasurer(params.actor);

  const name = params.name.trim();
  const email = params.email.trim().toLowerCase();
  const title = params.title.trim() || 'Corporate Treasury Member';
  const approvalLimitUsd = Math.round((Number(params.approvalLimitUsd) || 0) * 100) / 100;

  if (!name || !email.includes('@') || !VALID_ROLES.has(params.role) || approvalLimitUsd < 0) {
    throw new DomainHttpError(400, 'Provide valid member name, corporate email, role, and non-negative limit');
  }
  if (members.some((m) => m.email.toLowerCase() === email)) {
    throw new DomainHttpError(409, 'A corporate member with this email already exists');
  }
  if (params.departmentId) {
    const dept = departments.find(
      (d) => d.id === params.departmentId && d.corporateId === params.corporateId && d.status === 'ACTIVE',
    );
    if (!dept) {
      throw new DomainHttpError(400, 'Selected department does not exist or is inactive');
    }
  }

  const member: CorporateMember = {
    id: `usr-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    subjectId: crypto.randomUUID(),
    departmentId: params.departmentId || null,
    name,
    email,
    title,
    role: params.role,
    approvalLimitUsd,
    status: 'PENDING_APPROVAL',
    version: 1,
  };
  members.push(member);

  const proposal: AdminChangeProposal = {
    id: `adm-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    changeType: 'ONBOARD_MEMBER',
    targetId: member.id,
    summary: `Onboard ${member.name} as ${member.role} (Limit $${approvalLimitUsd.toLocaleString()} USD)`,
    payload: {
      memberId: member.id,
      role: member.role,
      approvalLimitUsd,
      departmentId: member.departmentId,
    },
    status: 'PENDING_APPROVAL',
    approvalRequestId: null,
    makerId: params.actor.id,
    makerName: params.actor.name,
    createdAt: new Date().toISOString(),
  };

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'ADMIN_GOVERNANCE',
    action: 'ONBOARD_MEMBER',
    entityId: proposal.id,
    summary: proposal.summary,
    amount: approvalLimitUsd,
    currency: 'USD',
    amountUsdEq: approvalLimitUsd,
    payloadHash: computePayloadHash(proposal.payload),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  proposal.approvalRequestId = approval.id;
  pendingAdminChanges.unshift(proposal);

  return { member, proposal, approval };
}

/**
 * REQ-P3-005: Dual-control member role / limit / status / department mutation (no immediate escalation).
 */
export function stageMemberMutation(params: {
  corporateId: string;
  actor: CorporateMember;
  targetMemberId: string;
  role?: Role;
  approvalLimitUsd?: number;
  departmentId?: string | null;
  status?: 'ACTIVE' | 'SUSPENDED';
  correlationId: string;
}): { proposal: AdminChangeProposal; approval: ApprovalRequest } {
  requireAdminOrTreasurer(params.actor);

  const target = members.find(
    (m) => m.id === params.targetMemberId && m.corporateId === params.corporateId,
  );
  if (!target) {
    throw new DomainHttpError(404, 'Corporate member not found in this corporate');
  }

  if (params.role && !VALID_ROLES.has(params.role)) {
    throw new DomainHttpError(400, 'Invalid functional role');
  }
  const nextLimit =
    params.approvalLimitUsd !== undefined
      ? Math.round(Number(params.approvalLimitUsd) * 100) / 100
      : undefined;
  if (nextLimit !== undefined && (!Number.isFinite(nextLimit) || nextLimit < 0)) {
    throw new DomainHttpError(400, 'Approval limit must be zero or positive');
  }
  if (params.departmentId) {
    const dept = departments.find(
      (d) => d.id === params.departmentId && d.corporateId === params.corporateId && d.status === 'ACTIVE',
    );
    if (!dept) {
      throw new DomainHttpError(400, 'Selected department does not exist or is inactive');
    }
  }

  const nextRole = params.role ?? target.role;
  const effectiveLimit = nextLimit ?? target.approvalLimitUsd;
  const nextStatus = params.status ?? (target.status === 'PENDING_APPROVAL' ? 'ACTIVE' : target.status);

  const proposal: AdminChangeProposal = {
    id: `adm-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    changeType: 'UPDATE_MEMBER',
    targetId: target.id,
    summary: `Update ${target.name}: role=${nextRole}, limit=$${effectiveLimit.toLocaleString()} USD, status=${nextStatus}`,
    payload: {
      memberId: target.id,
      role: nextRole,
      approvalLimitUsd: effectiveLimit,
      departmentId: params.departmentId !== undefined ? params.departmentId : target.departmentId,
      status: nextStatus,
    },
    status: 'PENDING_APPROVAL',
    approvalRequestId: null,
    makerId: params.actor.id,
    makerName: params.actor.name,
    createdAt: new Date().toISOString(),
  };

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'ADMIN_GOVERNANCE',
    action: 'UPDATE_MEMBER',
    entityId: proposal.id,
    summary: proposal.summary,
    amount: effectiveLimit,
    currency: 'USD',
    amountUsdEq: effectiveLimit,
    payloadHash: computePayloadHash(proposal.payload),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  proposal.approvalRequestId = approval.id;
  pendingAdminChanges.unshift(proposal);

  return { proposal, approval };
}

/**
 * REQ-P3-004 & REQ-P3-005: Dual-control granular account_links entitlement update.
 */
export function stageAccountLinkMutation(params: {
  corporateId: string;
  actor: CorporateMember;
  memberId: string;
  accountId: string;
  permissions: AccountPermission[];
  status: 'ACTIVE' | 'REVOKED';
  correlationId: string;
}): { proposal: AdminChangeProposal; approval: ApprovalRequest } {
  requireAdminOrTreasurer(params.actor);

  const targetMember = members.find(
    (m) => m.id === params.memberId && m.corporateId === params.corporateId,
  );
  if (!targetMember) {
    throw new DomainHttpError(404, 'Member not found in this corporate');
  }

  const physical = accounts.find(
    (a) => a.id === params.accountId && a.corporateId === params.corporateId,
  );
  const virtual = virtualAccounts.find(
    (v) => v.id === params.accountId && v.corporateId === params.corporateId,
  );
  if (!physical && !virtual) {
    throw new DomainHttpError(404, 'Account not found in this corporate');
  }
  const accountKind: 'PHYSICAL' | 'VIRTUAL' = physical ? 'PHYSICAL' : 'VIRTUAL';
  const accountLabel = physical?.name ?? virtual?.name ?? params.accountId;

  const uniquePerms = Array.from(new Set(params.permissions)).filter((p) =>
    VALID_PERMISSIONS.has(p),
  );
  if (params.status === 'ACTIVE' && uniquePerms.length === 0) {
    throw new DomainHttpError(400, 'Select at least one granular permission or set status to REVOKED');
  }

  const proposal: AdminChangeProposal = {
    id: `adm-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    changeType: 'UPDATE_ACCOUNT_LINK',
    targetId: `${targetMember.id}:${params.accountId}`,
    summary: `${params.status === 'REVOKED' ? 'Revoke' : 'Grant'} [${uniquePerms.join(', ') || 'NONE'}] on ${accountLabel} for ${targetMember.name}`,
    payload: {
      memberId: targetMember.id,
      accountId: params.accountId,
      accountKind,
      permissions: uniquePerms,
      status: params.status,
    },
    status: 'PENDING_APPROVAL',
    approvalRequestId: null,
    makerId: params.actor.id,
    makerName: params.actor.name,
    createdAt: new Date().toISOString(),
  };

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'ADMIN_GOVERNANCE',
    action: 'UPDATE_ACCOUNT_LINK',
    entityId: proposal.id,
    summary: proposal.summary,
    amount: 0,
    currency: 'USD',
    amountUsdEq: 0,
    payloadHash: computePayloadHash(proposal.payload),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  proposal.approvalRequestId = approval.id;
  pendingAdminChanges.unshift(proposal);

  return { proposal, approval };
}

/**
 * REQ-P3-005 & REQ-P3-007: Dual-control corporate suspension mutation with instant propagation.
 */
export function stageCorporateSuspension(params: {
  corporateId: string;
  targetEntityId: string;
  actor: CorporateMember;
  correlationId: string;
}): { proposal: AdminChangeProposal; approval: ApprovalRequest } {
  requireAdminOrTreasurer(params.actor);

  const entity = corporates.find(
    (c) =>
      c.id === params.targetEntityId &&
      (c.id === params.corporateId || c.parentCorporateId === params.corporateId),
  );
  if (!entity) {
    throw new DomainHttpError(404, 'Corporate entity not found within authorized group');
  }

  const proposal: AdminChangeProposal = {
    id: `adm-${crypto.randomUUID().slice(0, 8)}`,
    corporateId: params.corporateId,
    changeType: 'SUSPEND_CORPORATE',
    targetId: entity.id,
    summary: `Suspend corporate entity ${entity.name} (${entity.code})`,
    payload: { entityId: entity.id },
    status: 'PENDING_APPROVAL',
    approvalRequestId: null,
    makerId: params.actor.id,
    makerName: params.actor.name,
    createdAt: new Date().toISOString(),
  };

  const approval = submitToApprovalEngine({
    corporateId: params.corporateId,
    domain: 'ADMIN_GOVERNANCE',
    action: 'SUSPEND_CORPORATE',
    entityId: proposal.id,
    summary: proposal.summary,
    amount: 0,
    currency: 'USD',
    amountUsdEq: 0,
    payloadHash: computePayloadHash(proposal.payload),
    maker: params.actor,
    correlationId: params.correlationId,
  });

  proposal.approvalRequestId = approval.id;
  pendingAdminChanges.unshift(proposal);

  return { proposal, approval };
}

/**
 * Callback executed by Central Approval Engine once dual-control approval completes.
 */
export function applyAdminGovernanceDecision(
  request: ApprovalRequest,
  outcome: 'APPROVED' | 'REJECTED',
  correlationId: string,
): void {
  const proposal = pendingAdminChanges.find(
    (p) => p.id === request.entityId && p.corporateId === request.corporateId,
  );
  if (!proposal) return;

  if (outcome === 'REJECTED') {
    proposal.status = 'REJECTED';
    if (proposal.changeType === 'ONBOARD_MEMBER') {
      const m = members.find((x) => x.id === proposal.targetId);
      if (m && m.status === 'PENDING_APPROVAL') {
        m.status = 'SUSPENDED';
      }
    }
    return;
  }

  proposal.status = 'APPLIED';
  const now = new Date().toISOString();

  if (proposal.changeType === 'ONBOARD_MEMBER') {
    const m = members.find((x) => x.id === proposal.targetId && x.corporateId === request.corporateId);
    if (m) {
      m.status = 'ACTIVE';
      m.version += 1;
      ensureCredentialForMember(m);
      clearMemberRevocationSnapshot(request.corporateId, m.id);
      // Seed baseline VIEW_BALANCE links across corporate accounts
      for (const acc of accounts.filter((a) => a.corporateId === request.corporateId)) {
        if (!accountLinks.some((l) => l.memberId === m.id && l.accountId === acc.id)) {
          const perms: AccountPermission[] =
            m.role === 'MAKER'
              ? ['VIEW_BALANCE', 'INITIATE_PAYMENT', 'MANAGE_VAM', 'INITIATE_SWEEP']
              : m.role === 'CHECKER'
                ? ['VIEW_BALANCE', 'APPROVE_PAYMENT']
                : m.role === 'TREASURER' || m.role === 'CORP_ADMIN'
                  ? ['VIEW_BALANCE', 'INITIATE_PAYMENT', 'APPROVE_PAYMENT', 'MANAGE_VAM', 'INITIATE_SWEEP']
                  : ['VIEW_BALANCE'];
          accountLinks.push({
            id: `lnk-${m.id}-${acc.id}`,
            corporateId: request.corporateId,
            memberId: m.id,
            accountId: acc.id,
            accountKind: 'PHYSICAL',
            permissions: perms,
            status: 'ACTIVE',
            version: 1,
            updatedAt: now,
          });
        }
      }
      appendOutbox({
        corporateId: request.corporateId,
        aggregateType: 'MEMBER_ENTITLEMENT',
        aggregateId: m.id,
        eventType: 'EntitlementChanged',
        payload: {
          action: 'MEMBER_ONBOARDED',
          memberId: m.id,
          role: m.role,
          approvalLimitUsd: m.approvalLimitUsd,
        },
        correlationId,
      });
    }
  } else if (proposal.changeType === 'UPDATE_MEMBER') {
    const memberId = String(proposal.payload.memberId ?? '');
    const m = members.find((x) => x.id === memberId && x.corporateId === request.corporateId);
    if (m) {
      if (typeof proposal.payload.role === 'string' && VALID_ROLES.has(proposal.payload.role as Role)) {
        m.role = proposal.payload.role as Role;
      }
      if (typeof proposal.payload.approvalLimitUsd === 'number') {
        m.approvalLimitUsd = proposal.payload.approvalLimitUsd;
      }
      if (proposal.payload.departmentId !== undefined) {
        m.departmentId = (proposal.payload.departmentId as string | null) ?? null;
      }
      if (proposal.payload.status === 'ACTIVE' || proposal.payload.status === 'SUSPENDED') {
        m.status = proposal.payload.status;
      }
      m.version += 1;

      if (m.status === 'SUSPENDED') {
        propagateMemberSuspension(request.corporateId, m, correlationId);
      } else {
        clearMemberRevocationSnapshot(request.corporateId, m.id);
      }

      appendOutbox({
        corporateId: request.corporateId,
        aggregateType: 'MEMBER_ENTITLEMENT',
        aggregateId: m.id,
        eventType: 'EntitlementChanged',
        payload: {
          action: m.status === 'SUSPENDED' ? 'MEMBER_SUSPENDED' : 'MEMBER_UPDATED',
          memberId: m.id,
          role: m.role,
          approvalLimitUsd: m.approvalLimitUsd,
          status: m.status,
          version: m.version,
        },
        correlationId,
      });
    }
  } else if (proposal.changeType === 'UPDATE_ACCOUNT_LINK') {
    const memberId = String(proposal.payload.memberId ?? '');
    const accountId = String(proposal.payload.accountId ?? '');
    const accountKind = proposal.payload.accountKind === 'VIRTUAL' ? 'VIRTUAL' : 'PHYSICAL';
    const perms = Array.isArray(proposal.payload.permissions)
      ? (proposal.payload.permissions as AccountPermission[])
      : [];
    const status = proposal.payload.status === 'REVOKED' ? 'REVOKED' : 'ACTIVE';

    const existing = accountLinks.find(
      (l) => l.corporateId === request.corporateId && l.memberId === memberId && l.accountId === accountId,
    );
    if (existing) {
      existing.permissions = perms;
      existing.status = status;
      existing.version += 1;
      existing.updatedAt = now;
    } else {
      const created: AccountLink = {
        id: `lnk-${crypto.randomUUID().slice(0, 8)}`,
        corporateId: request.corporateId,
        memberId,
        accountId,
        accountKind,
        permissions: perms,
        status,
        version: 1,
        updatedAt: now,
      };
      accountLinks.unshift(created);
    }

    appendOutbox({
      corporateId: request.corporateId,
      aggregateType: 'ACCOUNT_LINK',
      aggregateId: `${memberId}:${accountId}`,
      eventType: 'EntitlementChanged',
      payload: {
        action: 'ACCOUNT_LINK_UPDATED',
        memberId,
        accountId,
        permissions: perms,
        status,
      },
      correlationId,
    });
  } else if (proposal.changeType === 'SUSPEND_CORPORATE') {
    const entityId = String(proposal.payload.entityId ?? '');
    const entity = corporates.find((c) => c.id === entityId);
    if (entity) {
      entity.status = 'SUSPENDED';
      entity.version += 1;
      propagateCorporateSuspension(entity.id, correlationId);
      appendOutbox({
        corporateId: request.corporateId,
        aggregateType: 'CORPORATE',
        aggregateId: entity.id,
        eventType: 'CorporateUpdated',
        payload: { action: 'CORPORATE_SUSPENDED', entityId: entity.id, version: entity.version },
        correlationId,
      });
    }
  }
}

export function getCorporateAdminOverview(corporateId: string) {
  const entities = corporates.filter(
    (c) => c.id === corporateId || c.parentCorporateId === corporateId,
  );
  const corpDepartments = departments.filter((d) => d.corporateId === corporateId);
  const corpMembers = members.filter((m) => m.corporateId === corporateId);
  const corpLinks = accountLinks.filter((l) => l.corporateId === corporateId);
  const corpProposals = pendingAdminChanges.filter((p) => p.corporateId === corporateId);
  const corpOutbox = outboxEvents.filter((e) => e.corporateId === corporateId).slice(0, 30);

  return {
    entities,
    departments: corpDepartments,
    members: corpMembers,
    accountLinks: corpLinks,
    pendingAdminChanges: corpProposals,
    outboxEvents: corpOutbox,
    entitlementSnapshotVersion: getCorporateSnapshotVersion(corporateId),
  };
}
