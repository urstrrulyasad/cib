# Phase 4 - Corporate administration implementation plan

Prepared November 29, 2026. Product root: `D:\Projects\CIB\latest product`.

**Status: planning only; Phase 4 implementation and runtime activation have not started.**
This document does not authorize database access, migration execution, service launches,
tests, dependency downloads, BFF integration or deployment. Publishing source is not a release.

## 1. Objective and authoritative scope

Deliver the corporate-administration bounded context, `corporate-admin-service`, owning
corporate master data, departments and the business relationship between a corporate and an
identity subject. Keep credentials and sessions in identity; keep roles and entitlements for
Phase 5; keep authorization matrices and limits in Phase 6.

Planning references reviewed for this document:

- `D:\Projects\CIB\modernization-plan\26-phase-wise-implementation-plan.md`, Phase 4:
  corporate-admin-service; Phase 5: RBAC; Phase 6: authorization matrix and limits.
- `D:\Projects\CIB\modernization-plan\14A-service-boundary-validation.md`, corporate boundary:
  corporate master, departments, identity subject references and schema `cib_corporate`.
- `D:\Projects\CIB\modernization-plan\02-functional-feature-inventory.md`, F-ADM-001 through
  F-ADM-007; the catalog describes eventual capabilities, not automatic Phase 4 scope.
- `D:\Projects\CIB\modernization-plan\15-domain-model.md`: Corporate, CorporateUser, Role and
  AccountLink are conceptual/inferred aggregates requiring workshops, not approved table designs.
- `D:\Projects\CIB\modernization-plan\27-dependency-graph.md`: Phase 2 -> 3 -> 4 -> 5 -> 6.
- `D:\Projects\CIB\modernization-plan\19-audit-architecture.md` and
  `D:\Projects\CIB\modernization-plan\29-open-questions.md`: audit and policy decisions.

Those discovery documents are outside this product repository. Their phase ordering and
boundaries are summarized here so repository readers do not need an unavailable local file
to understand this plan. Their historical implementation-status rows are not current build evidence.

Current product constraints take precedence over old implementation assumptions:

- `D:\Projects\CIB\latest product\docs\PHASE-2-DATABASE-FOUNDATION.md`.
- `D:\Projects\CIB\latest product\docs\PHASE-3-IDENTITY-DESIGN.md`.
- `D:\Projects\CIB\latest product\docs\PHASE-3-IDENTITY-PERSISTENCE.md`.
- `D:\Projects\CIB\latest product\docs\PHASE-3-IMPLEMENTATION-PLAN.md`.

## 2. Starting point and prerequisites

| Area | Observed starting point | Required consequence |
| --- | --- | --- |
| Existing application | Mock-only BFF, payment simulator and frontend; capability flags do not advertise real authentication or approvals | Preserve these sources, routing, dependencies and defaults |
| Platform | Java 25, Boot 4.1.3 and BOM-managed dependencies in the backend parent | No framework downgrade, upgrade or unreviewed dependency substitution |
| Database foundation | Catalog already maps corporate-admin-service to cib_corporate; corporate V001 is a schema shell only | Do not add duplicate ownership entries or claim that tables exist |
| Identity | Eleven-source inert library; operations reject, no persistence implementation or issuer | A UUID contract is not evidence of authenticated users or active membership |
| Identity build | Saved November 29, 2026 Maven log records six project successes and identity failure before compilation, missing security-crypto 7.1.3 | Full identity compilation/packaging remains an open prerequisite; partial javac is not full validation |
| Runtime | No authenticated tenant boundary, approved corporate runtime or business migration path established | No endpoint, tenant-data exposure or live write can be enabled by this plan |

The existing local evidence directory is
`D:\Projects\CIB\latest product\.runtime\phase3-identity-20261129-resume`.
Its final Backend log/exit code, source hashes and inspection results are the relevant records;
the superseded-jpa logs are historical. Evidence and generated artifacts stay out of source control.
The identity JAR is absent at planning time. Exact Security 7.1.3 compatibility is still unproven.

### Approval gates

1. **G0 - Planning:** this document only. Resolve ownership and policy questions without runtime work.
2. **G1 - Compile-only slice:** explicit approval for an inert corporate scaffold, and approved exact
   dependencies enabling the existing reactor to build offline. If work must precede Phase 3 closure,
   record a limited parallel-work exception; do not relabel Phase 3 as complete.
3. **G2 - Persistence implementation:** approved corporate model, security review and a separate
   business-migration handover. Approval to write adapters or migration files is not approval to run them.
4. **G3 - Authenticated business integration:** accepted Phase 3 runtime identity contract, a trusted
   corporate-context selection mechanism, enforceable Phase 5 permissions and approved admin-change
   approval policy. No temporary allow-all or client-supplied identity substitutes.
5. **G4 - Runtime verification/release:** explicit environment, test, database, migration and deployment
   authorizations plus security/business acceptance. None are granted by this planning/publication task.

Phase 4 design and a separately approved inert library can precede Phase 5. Real corporate APIs
cannot be released merely because Phase 4 code compiles; access control remains a later gate.

## 3. Scope and deferred capabilities

| Capability | Phase 4 treatment | Later dependency / exclusion |
| --- | --- | --- |
| Corporate master | Model corporate identifiers, legal/display identity, lifecycle and revision; implement only after policy approval | No legacy import, bank customer creation or external CIF lookup |
| Departments | Corporate-owned department hierarchy, lifecycle and same-corporate parent rules | No organization-driven entitlement inference |
| Corporate membership / user profile (F-ADM-001) | Model membership linking a corporate UUID and identity-subject UUID, lifecycle and minimal approved profile fields | No password, MFA, session, token, identity-user provisioning or direct identity-table access |
| Roles and entitlements (F-ADM-002) | Define ownership boundary and future integration contract only | Phase 5 implementation and permission evaluation |
| Authorization matrix (F-ADM-003) | References/hand-off requirements only | Phase 6 authorization-service, including limits and decision snapshots |
| Account visibility (F-ADM-004 / AccountLink) | Record candidate reference semantics and decision questions only | Account ownership/inquiry in Phase 8; no balances, account access or inferred entitlements |
| Consent, service requests, surveys (F-ADM-005/006/007) | Explicitly deferred backlog; no assumed acceptance or table creation | Product prioritization and independent requirements |
| Administration maker-checker | Identify required approval transitions and dependency contracts | No auto-approval; approved Phase 5/6 policy and Phase 7 orchestration where applicable |
| Corporate update events and audit | Design versioned contracts and transaction boundaries | No Kafka, audit-service, outbox dispatcher or notifications started in this slice |
| Web/mobile and bank administration | No frontend, BFF, gateway or impersonation changes | Separate channel and bank-operations approvals |

Not in scope: payments/trade, financial limits, self-authorization, Camunda workflows, identity
activation, production provisioning, live data migration, deployment pipelines or secrets generation.
Do not create empty modules to satisfy the historical planned service count.

## 4. Proposed domain and ownership rules

The following is a proposal for review, not installed DDL or committed API compatibility.

| Concept | Proposed identifier / fields | Invariants requiring approval and implementation |
| --- | --- | --- |
| Corporate | UUID id; corporate code; legal/display name; optional external reference; status; row version; UTC timestamps | External CIF is not the primary key; normalization and uniqueness scope must be decided |
| Department | UUID id; corporateId; optional parentDepartmentId; code/name; status; row version | Parent belongs to the same corporate; cycles prohibited; deletion/deactivation rules protect dependants |
| CorporateMembership | UUID id; corporateId; subjectId; optional departmentId; status; row version | Subject is an opaque identity UUID; duplicate membership policy explicit; department cannot cross corporate boundary |
| Corporate profile data | Minimal fields approved by business/privacy owners | Define field ownership versus identity and data retention; redact diagnostics and exports |
| Future Role / AccountLink references | Opaque identifiers in reviewed contracts only | No role evaluation or account ownership invented in Phase 4 |

Use immutable Java records and UUID/Instant types in the initial contracts, consistent with the
identity library. Do not retrofit identity to Long IDs or introduce JPA/Hibernate for convenience.
Choose final status names and lifecycle transitions in the domain workshop; do not accidentally
ship provisional enums as a public compatibility contract.

Security and transaction requirements for the eventual implementation:

- Resolve the actor from verified backend identity. A corporateId from a path/body/header is a
  requested target, not authority. Validate active membership and permission before data access.
- Scope every query, mutation, pagination cursor, cache entry and idempotency key to the authorized
  corporate. Prevent cross-corporate reads as well as writes; define non-enumerating error semantics.
- Corporate, department or membership suspension must deny affected access without depending on a
  previously issued token becoming invalid. Define authoritative checks, cache freshness and outage
  behavior with Phase 3/5; identity revocation is a separate responsibility.
- Use parameterized service-owned JDBC persistence only after G2. Apply optimistic row-version
  checks and database constraints for uniqueness, same-corporate references and state transitions.
- Bind mutation idempotency to corporate, actor, operation and canonical request digest. Persist the
  outcome atomically with business change and required audit/outbox record; reject payload mismatch.
- Keep all local business changes and their durable audit intent in one corporate transaction.
  An external identity, KMS, audit or broker call is not part of that transaction.
- No cross-schema joins, foreign keys, shared credentials or grants to identity/authorization tables.
  Plan versioned contracts for subject status and membership lifecycle without synchronous call cycles.
- Do not copy the simulator's in-memory idempotency or display-alias logic into business security.
- Sensitive administration changes remain unavailable until approved maker-checker policy can be
  enforced. A proposed change is not an effective change; maker/checker separation cannot be bypassed.

## 5. Module and persistence approach

### First implementation slice: inert corporate library (after G1)

Proposed module: `D:\Projects\CIB\latest product\backend\corporate-admin-service`.
Proposed Maven coordinates: `com.cib:cib-corporate-admin-service`, inheriting the existing parent.
Proposed Java base package: `com.cib.corporate`.

- Start with reviewed metadata records, explicit corporate-scoped read contracts, redacted DTOs,
  a disabled service boundary and module documentation. Do not add behavior merely to fill packages.
- Register the module once in `D:\Projects\CIB\latest product\backend\pom.xml` only when approved
  source exists. Skip Boot repackaging for this library slice.
- No main method, application class, controllers, startup hooks, scheduled jobs, datasource, SQL,
  persistence adapter, credentials, enabled feature switch or default-loaded application.yml.
- If Spring beans are needed, require explicit opt-in configuration; opting in must still not enable
  business operations. `isEnabled()` remains false and operations fail closed, without dummy success.
- No BFF/platform-web/identity module dependency on the corporate library. Shared integration is via
  reviewed contracts later, not cross-service entity imports or broad component scans.
- Use only necessary dependencies already approved in the parent baseline. No new starter, driver,
  crypto provider, mapper or code generator without a reviewed requirement and artifact approval.

### Business persistence (design first; implementation after G2)

Existing ownership catalog:
`D:\Projects\CIB\latest product\backend\database-foundation\src\main\resources\schema-catalog.csv`.

Existing corporate shell:
`D:\Projects\CIB\latest product\backend\database-foundation\src\main\resources\db\foundation\postgresql\cib_corporate\V001__schema_foundation.sql`.

Preserve both, all sixteen V001 resources, bootstrap and Phase 2 guard byte-for-byte. The current
foundation command targets version 1 and rejects business objects; adding V002 alone neither
establishes an authorized migration path nor makes that command suitable for corporate tables.

Before business SQL is supplied, review a separately owned corporate migration mechanism covering:

1. Fresh-shell versus existing-install preflight, original V001 resolution/checksum and per-schema
   history ownership. No common-root Flyway scan, duplicate V001, clean, repair or baseline bypass.
2. Forward migrations, constraints/indexes and least-privilege grants for cib_corporate only;
   runtime DML identity distinct from migrator and DBA. No automatic migration on application start.
3. Version compatibility, backup/recovery rehearsal and rollback/forward-fix decisions; disabling
   a route is not a database rollback. Never imply that destructive rollback is automatically safe.
4. Dedicated approved PostgreSQL environment/version and explicit execution authorization.
   New-product PostgreSQL shell selection is not production database qualification.

Legacy DDL question OQ-DB-001 remains open. Do not reverse-engineer tables from names, read live
legacy data, import corporate records or treat this plan as a legacy migration authorization.

## 6. API, event and audit contracts (future; no routes enabled)

Proposed API design deliverable:
`D:\Projects\CIB\latest product\docs\PHASE-4-CORPORATE-API.md` (not created by this planning task).

| Candidate operation family | Contract decisions before implementation |
| --- | --- |
| Corporate-scoped detail and list | Authenticated tenant selection; administrative visibility; bounded pagination, stable sorting and field minimization |
| Department detail/list and approved changes | Parent/cycle validation; corporate scope; version conflicts; deactivation semantics |
| Membership detail/list and approved changes | Subject existence/status contract; duplicate policy; least-privilege visibility; suspension behavior |
| Corporate lifecycle changes | Bank versus corporate authority; approval policy; effect on access and downstream consumers |

Finalize versioned paths, request/response schemas, limits, validation and compatibility in OpenAPI
design before adding controllers. Reuse the platform ProblemDetail/correlation conventions after
review; correlation IDs are diagnostic, not identity. Define 401/403/404 disclosure policy, 409/412
conflict handling, unavailable-dependency behavior and idempotent replay semantics explicitly.

Plan a CorporateUpdated event with event UUID, corporate UUID, aggregate revision, schema version,
UTC occurrence time and correlation metadata; minimize PII. Additional department/membership
events require consumer and ownership review. RoleChanged belongs to Phase 5, not this slice.
Plan duplicate delivery handling, ordering by aggregate revision, recovery and retention before any
outbox/publisher implementation. Publication failure cannot create an unaudited successful mutation.

Audit requirements: actor, corporate, action, resource, outcome, timestamp, revision and correlation;
approved-change workflows additionally identify maker/checker and the policy/decision reference.
Mask before/after data; never include passwords, tokens or full request bodies. Retention,
immutability, access control and durable denied-attempt logging need compliance approval.
The existing diagnostic logger is not a durable business-audit implementation.

## 7. Ordered work packages and deliverables

Owners below are proposed roles, not assigned people. Dependencies are finish-to-start unless
explicitly marked design work that may proceed in parallel. No calendar deadline is implied.

| ID | Work package / owner | Dependencies | Deliverable and acceptance |
| --- | --- | --- | --- |
| P4-00 | Baseline and readiness / tech lead | G0 | Record actual Phase 3 evidence, protected source hashes and dependency blocker; distinguish scaffold from runtime completion |
| P4-01 | Domain/policy workshop / business + architecture + security | P4-00 | Approve aggregate boundaries, lifecycle, membership cardinality, bank/corporate authority and deferred feature list |
| P4-02 | API and security contracts / backend + security | P4-01 | Review tenant/actor trust, subject linkage, permission handoff, error and idempotency semantics; no live endpoints |
| P4-03 | Inert library / backend | G1, P4-01, P4-02 | Minimal module, UUID records, read contracts and disabled operations; offline compilation and static/package inspection only |
| P4-04 | Persistence and migration design / DBA + backend | P4-01; parallel with P4-02 design | Approved cib_corporate model, constraints, transaction rules, grants and migration handover; no SQL execution |
| P4-05 | JDBC and domain behavior / backend | G2, P4-03, P4-04 | Reviewed adapters, tenant predicates, optimistic concurrency, idempotency and durable audit intent; disabled integration until G3/G4 |
| P4-06 | Authenticated integration / identity + corporate + RBAC owners | G3, P4-02, P4-05 | Reviewed subject/membership lifecycle and permission enforcement; no cyclic sync call chain or shared tables |
| P4-07 | Verification and handover / QA + security + DBA + operations | G4 and applicable prior packages | Approved functional/security/concurrency evidence, migration recovery evidence and release decision |

Suggested reviewable change sets: contracts/design, inert library, persistence design, reviewed
business migrations/adapters, domain behavior/audit, authenticated integration, then authorized
verification. Do not combine source publication with runtime enablement or dependency upgrades.

## 8. Open decisions and phase boundaries

| ID | Decision | Proposed owner | Blocks |
| --- | --- | --- | --- |
| P4-OQ-01 | Corporate uniqueness, CIF provenance, legal-entity hierarchy and allowed lifecycle | Business / architecture | Final model and persistence |
| P4-OQ-02 | One versus multiple corporate memberships per identity; bank-user distinction; trusted corporate selection | Identity / security / business | Membership API and all authenticated access |
| P4-OQ-03 | Department hierarchy, membership reassignment and suspension/deletion effects | Business | Domain mutations |
| P4-OQ-04 | Which administrative changes require maker-checker; phase dependency and interim availability | Business / security | Effective administrative writes; default is disabled, not auto-approved |
| P4-OQ-05 | Profile field ownership, minimization, retention and audit access/immutability | Compliance / security | Stored profile/audit data and live release |
| P4-OQ-06 | Corporate runtime/migration grants, V001 handover and qualified database version | DBA / architecture | Business migration implementation and execution |
| P4-OQ-07 | Identity status/revocation and membership freshness without cross-service call cycles | Identity / corporate / RBAC owners | Runtime integration |
| P4-OQ-08 | Event consumers, delivery/recovery contract and AccountLink deferral | Architecture / domain owners | Event publication and account-visibility integration |

Existing OQ-AUD-001 remains the retention/immutability question. OQ-AUTH-002 (parallel approvers)
and OQ-CAM-002 (Camunda deployment) are later-phase decisions, not prerequisites for drafting
corporate metadata. They do matter before dependent approval functionality can be activated.

## 9. Verification and acceptance

### This planning/publication task

- Read the product source and saved evidence; do not infer success from a previous assistant summary.
- Run only reviewed file/archive inspections and source comparisons. Inspect the existing foundation
  package as bytes, not by launching its CLI. No identity package inspection without a real JAR.
- Check this document and the root README for accurate scope, status, encoding and references.
- Publish only reviewed source/docs. Exclude .runtime, .local-tools, credentials, build outputs,
  dependency caches and downloaded artifacts. Never assert a successful build or deployment.

### G1 compile-only acceptance (future work; not completed by this document)

- [ ] Exact approved dependency graph is present; full reactor packages offline with tests and
      test compilation skipped. No dependency downloads or pinned-version changes to force success.
- [ ] Corporate library has no executable entry point, automatic configuration, SQL, endpoints,
      persistence implementation or active runtime switch; all operations fail closed.
- [ ] UUID contracts redact sensitive diagnostics and require explicit corporate scope.
- [ ] BFF, frontend, simulator, platform libraries, Phase 2 guard/catalog/bootstrap/V001 and identity
      behavior remain unchanged except separately reviewed parent module registration.
- [ ] Corporate source/archive inspection and existing identity/foundation inspection pass with
      saved exit codes, input hashes and a precise statement of what was not verified.

After exact dependencies are supplied through the approved artifact process, the existing backend
compile/package check is, for a separately authorized compile-only pass:

```powershell
$env:JAVA_HOME = 'D:\Projects\CIB\latest product\.local-tools\jdk-25.0.5.1+2'
# JAVA_HOME is the JDK root, not its bin directory. This command does not authorize downloads.
mvn.cmd -o -B -ntp -f 'D:\Projects\CIB\latest product\backend\pom.xml' '-Dmaven.test.skip=true' '-DskipTests' clean package
```

Capture and check the exit code before claiming success. Inspect identity's package only after
successful identity packaging. Source regex checks do not prove Java compatibility or security.

### G4 business acceptance (future authorized verification, not tests run here)

Required scenarios include unauthenticated access denial; tenant spoofing and cross-corporate
read/write/list rejection; suspended corporate/member access denial; stale row-version conflicts;
duplicate membership; hierarchy cycles; concurrent idempotent retries and payload conflicts;
identity/permission-provider outage; maker/checker separation; atomic business/audit intent;
redaction; event duplicate/order recovery; and migration privilege/history/recovery checks.

The test strategy and environment must be approved before implementation/execution. Deferring
tests in this restricted pass is not permission to release business functionality without them.

## 10. Definition of completion and immediate next action

**Planning completion:** this plan is written, traceable to the current architecture, reviewed for
scope/status consistency and discoverable from the root README. It does not close implementation gates.

**Scaffold completion:** G1 acceptance only; label the result inert and compile-only. Do not call
corporate administration, tenant isolation or authorization operational.

**Business completion:** approved model and contracts, implemented persistence/domain behavior,
authenticated tenant and permission enforcement, required approval/audit controls, authorized
verification evidence and a separately approved release. A Git commit is not this acceptance.

Immediate next action: resolve the exact Phase 3 offline dependency blocker via the approved
artifact process, then seek the bounded G1 decision and domain/security workshop outcomes. Leave
identity disabled and the existing mock flow untouched until their separate activation gates close.
