# Phase 6 — Payments Factory, Beneficiaries, Payroll & Regional Rails

**Services**: `payment-orchestration-service` (`cib_payments`), `beneficiary-service` (`cib_beneficiary`), `payroll-service` (`cib_payroll`), `sadad-service` (`cib_sadad`), `pricing-charges-service` (`cib_charges`)  
**Concurrency**: Java 25 Virtual Threads + Spring MVC + JDBC/Flyway + `cib-approval-spring-boot-starter`

---

## 1. Functional Requirements

- **REQ-P6-001 (Unified Payments Factory)**: Supports Domestic RTP/ACH (`DEMO_DOMESTIC`), Cross-Border SWIFT/corridor (`DEMO_CROSS_BORDER`), Book Transfers, Payroll Batch Disbursements (WPS SIF format), and Regional Bill Payments (Sadad/utility billers).
- **REQ-P6-002 (Cryptographic Idempotency)**: All payment submissions require an `Idempotency-Key` header (`[a-zA-Z0-9_-]{1,100}`). Replaying an identical normalized payload returns the existing payment; reusing a key with mutated fields returns `409 Conflict`.
- **REQ-P6-003 (Beneficiary Directory & Allowlist Governance)**: Maintains corporate beneficiaries (`beneficiaries`, `beneficiary_bank_accounts`) with IBAN/BIC validation, corridor rules, and approval-gated activation via `cib-approval-spring-boot-starter`.
- **REQ-P6-004 (Pre-Submit Fee & FX Quote Locking)**: Queries `pricing-charges-service` and `liquidity-service` for transparent fee breakdowns (`OUR`/`SHA`/`BEN`) and locked FX quotes prior to submission.
- **REQ-P6-005 (AI Screening & Parsing Hooks)**: Calls `cib-ai-intelligence` synchronously/reactively during draft creation (Natural-Language & Invoice Parser) and prior to approval queuing (AI Fraud, Anomaly & Sanctions Screening).

---

## 2. State Machine & Governance

`DRAFT -> AI_SCREENED -> PENDING_APPROVAL (via Approval Starter) -> APPROVED -> SENT_TO_CBA -> SETTLED` (or `REJECTED` / `FAILED` / `EXPIRED`).

- **REQ-P6-006 (Reusable Approval Gate)**: Every payment and beneficiary mutation uses `@RequiresApproval` from `cib-approval-spring-boot-starter`. No payment reaches `SENT_TO_CBA` without a verified signed approval decision matching the payload SHA-256 digest.

---

## 3. Acceptance Criteria

1. Duplicate network retries with the same `Idempotency-Key` and payload never create duplicate debits.
2. Submitting a cross-border payment automatically resolves source currency, beneficiary corridor, fee tier, and AI risk dossier before entering the checker queue.
3. Payroll batch upload validates every employee row before reserving funds in `account-service`.
