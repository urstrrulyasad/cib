# Phase 4 — Reusable Corporate Approval Engine & Starter Dependency

**Service**: `cib-approval-service` (`cib_authorization` schema)  
**Reusable Library**: `cib-approval-spring-boot-starter` (Maven dependency imported by all domain microservices)  
**Concurrency**: Java 25 Virtual Threads + Spring MVC + JDBC/Flyway + Transactional Outbox

---

## 1. Strategic Objective

Every corporate banking domain—Payments, Liquidity Sweeps, Virtual Account Transfers, Trade Finance (LC/BG), Payroll Batches, Beneficiary Onboarding, and Corporate Admin—requires strict **Maker-Checker** and **Multi-Level Authorization Matrices**. Instead of duplicating approval tables and state machines inside 10 microservices, CIB Nexus implements a single **Central Approval Engine (`cib-approval-service`)** and a drop-in **Spring Boot Starter (`cib-approval-spring-boot-starter`)** reused across every microservice.

---

## 2. Reusable Starter Dependency Design (`cib-approval-spring-boot-starter`)

Any microservice declares `com.cib:cib-approval-spring-boot-starter` in its `pom.xml` and receives:

1. **`@RequiresApproval` Annotation & Spring AOP Aspect**:
   - Placed on service/controller mutation methods (e.g., `@RequiresApproval(domain = "PAYMENT", action = "EXECUTE", amountField = "amount", currencyField = "currency")`).
   - Automatically intercepts the command, computes a canonical **SHA-256 payload digest**, verifies the caller has `MAKER` entitlement, saves the local entity in `PENDING_APPROVAL` status, and dispatches an idempotent `ApprovalSubmissionRequest` to `cib-approval-service`.
2. **`ApprovalClient` (Declarative HTTP / gRPC Client)**:
   - Handles mTLS/service-token auth, `X-Correlation-ID` propagation, `Idempotency-Key` forwarding, and circuit-broken retries to `cib-approval-service`.
3. **`ApprovalCallbackController` / Outbox Listener SPI (`ApprovalDecisionHandler`)**:
   - Domain services implement a single interface: `onApproved(ApprovalDecisionEvent)` and `onRejected(ApprovalDecisionEvent)`.
   - Starter verifies the **HMAC/Ed25519 decision signature**, checks the **payload SHA-256 digest** against the locally stored entity (preventing tampering between submission and approval!), enforces idempotency, and triggers execution.
4. **Auto-Configuration (`ApprovalAutoConfiguration`)**:
   - Configurable via `cib.approval.*` YAML properties (fail-closed mode, callback path, timeout, local policy cache TTL).

---

## 3. Central Approval Service Requirements (`cib-approval-service`)

- **REQ-P4-001 (Configurable Authorization Matrix)**: Corporate Admins define rules keyed by `(corporateId, domain, actionType, currency, minAmount, maxAmount, sourceAccountId)`.
- **REQ-P4-002 (Multi-Level Sequential & Parallel Quorum)**: Each rule specifies ordered stages (`Stage 1`, `Stage 2`, ...) and required quorum per stage (e.g., `1 of CHECKER` up to 50k; `2 of SENIOR_CHECKER + 1 TREASURER` above 50k).
- **REQ-P4-003 (Strict Separation of Duties)**: Hard database and service invariant ensuring `makerSubjectId != checkerSubjectId` and preventing any checker from approving two stages of the same request.
- **REQ-P4-004 (Immutable Policy Snapshot)**: At submission time, the matched rule matrix is frozen into the `approval_requests` record so mid-flight policy edits never silently alter an in-flight payment's approval requirements.
- **REQ-P4-005 (AI Risk Context Attachment)**: Displays embedded **AI Fraud, Anomaly & Sanctions Screening** scores and flags alongside the payload summary in the unified approval inbox.
- **REQ-P4-006 (SLA, Expiry & Escalation)**: Configurable TTL per stage with automated reminder events (`notification-service`) and auto-expiry (`EXPIRED`) if unapproved before cut-off.
- **REQ-P4-007 (Idempotent Decision Replay)**: Retrying an identical `APPROVE`/`REJECT` command returns the existing decision safely; conflicting decisions return `409 Conflict`.

---

## 4. Integration Sequence

```text
[Domain Service + cib-approval-spring-boot-starter]         [cib-approval-service]
  │                                                            │
  │ 1. Persist local record (PENDING_APPROVAL) + payloadHash   │
  │ 2. POST /internal/v1/approvals (Idempotency-Key + Hash) ──►│
  │                                                            │ 3. Match Policy Matrix
  │                                                            │ 4. Create Stage 1..N Tasks
  │◄── 201 Created (approvalId, status=IN_REVIEW) ─────────────┤
  │                                                            │
  │    ... Checker reviews AI Risk Dossier & Approves ...      │ 5. Verify checker != maker
  │                                                            │ 6. Check quorum & sign decision
  │◄── Signed Outbox / Callback (APPROVED + payloadHash) ──────┤
  │ 7. Starter verifies signature & hash                       │
  │ 8. Domain executes payment/sweep/LC -> EXECUTED            │
```

---

## 5. Acceptance Criteria

1. Embedding `cib-approval-spring-boot-starter` in a new domain service requires zero duplicate approval tables—only `@RequiresApproval` and an `ApprovalDecisionHandler` bean.
2. Self-approval (`maker == checker`) is rejected with `409 Conflict` across all domains.
3. Payload hash mismatch between submission and approval callback fails closed and emits a high-severity security audit event.
