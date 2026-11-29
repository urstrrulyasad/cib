# Phase 3 — Corporate Administration, Hierarchy & RBAC Entitlements

**Service**: `corporate-admin-service` (`cib_corporate` schema)  
**Concurrency**: Java 25 Virtual Threads + Spring MVC + JDBC/Flyway + `cib-approval-spring-boot-starter`

---

## 1. Functional Requirements

- **REQ-P3-001 (Multi-Entity Corporate Master)**: Supports holding companies and multi-country subsidiaries (`corporateId`, `corporateCode`, `legalName`, `baseCurrency`, `countryCode`, `cifReference`, `status`, optimistic `version`).
- **REQ-P3-002 (Department & Cost-Center Tree)**: Corporate Admins can manage hierarchical departments (`parentDepartmentId`) with cycle-prevention validation and cascading deactivation protection.
- **REQ-P3-003 (Corporate Membership & Subject Linkage)**: Links opaque `subjectId` UUIDs from `identity-service` to one or more corporate entities, assigning functional roles (`CORP_ADMIN`, `TREASURER`, `MAKER`, `CHECKER`, `AUDITOR`, `VIEWER`) and single-transaction limits.
- **REQ-P3-004 (Granular Account Entitlements)**: Explicit `account_links` control which users/roles can `VIEW_BALANCE`, `INITIATE_PAYMENT`, `APPROVE_PAYMENT`, `MANAGE_VAM`, or `INITIATE_SWEEP` per physical or virtual account.
- **REQ-P3-005 (Dual-Control Admin Mutations)**: Sensitive admin changes—onboarding a new checker, raising a user's approval limit, or altering account entitlements—are wrapped with `@RequiresApproval` via the Phase 4 reusable Approval Starter so no single admin can unilaterally escalate privileges.

---

## 2. Tenant Isolation & Security Requirements

- **REQ-P3-006 (Server-Resolved Tenant Context)**: A `corporateId` in a path or body is only a requested target; the backend resolves authorized memberships from the verified `subjectId` token and rejects unauthorized corporate access with `403`/`404` non-enumerating errors.
- **REQ-P3-007 (Instant Suspension Propagation)**: Suspending a corporate or member immediately invalidates cached entitlement snapshots and blocks API access across all microservices.
- **REQ-P3-008 (Outbox Events)**: Emits versioned `CorporateUpdated` and `EntitlementChanged` events via the transactional outbox to downstream caches.

---

## 3. Acceptance Criteria

1. Cross-tenant queries attempting to read another corporate's departments, members, or accounts fail closed with zero data leakage.
2. Circular department parent assignments are rejected with `409 Conflict` Problem Details.
3. Adding or modifying a corporate member's approval limit creates a `PENDING_APPROVAL` task in `cib-approval-service` rather than taking immediate effect.
