# Phase 8 — Trade Finance & Supply Chain Instruments

**Service**: `trade-finance-service` (`cib_trade` schema)  
**Benchmark Parity**: Intellect iGTB Trade Finance (`iColumbus.ai` workflow) & Backbase Trade Journeys  
**Concurrency**: Java 25 Virtual Threads + Spring MVC + JDBC/Flyway + `cib-approval-spring-boot-starter`

---

## 1. Functional Requirements

- **REQ-P8-001 (Letters of Credit - LC)**: End-to-end digital issuance, amendment, and settlement tracking for Import/Export LCs (`lcNumber`, `applicantCorporateId`, `beneficiaryName`, `advisingBank`, `amount`, `currency`, `expiryDate`, `incoterms`, `goodsDescription`, `status`).
- **REQ-P8-002 (Bank Guarantees - BG)**: Bid Bonds, Performance Guarantees, and Advance Payment Guarantees with expiry monitoring and claim lifecycle tracking.
- **REQ-P8-003 (Trade Document Vault & AI Discrepancy Screening)**: Links trade metadata (commercial invoice, bill of lading, packing list) and sends document text/summaries to `cib-ai-intelligence` to detect **UCP 600 / Incoterms discrepancies** (e.g., late shipment date, mismatched invoice amount, port mismatch) before bank submission.
- **REQ-P8-004 (Margin & Credit Limit Integration)**: Checks corporate trade facility limits and places cash margin holds via `account-service` on issuance.

---

## 2. Governance & Security Requirements

- **REQ-P8-005 (Multi-Stage Trade Approvals)**: LC/BG issuance and amendments use `cib-approval-spring-boot-starter` with specialized trade-authority checker rules.

---

## 3. Acceptance Criteria

1. Issuing an LC or BG transitions `DRAFT -> PENDING_APPROVAL -> ISSUED` only after dual-control sign-off.
2. AI discrepancy screening highlights concrete clause mismatches with severity (`CRITICAL`, `WARNING`, `CLEAR`) prior to checker review.
3. Expired or settled instruments update available trade facility utilization accurately.
