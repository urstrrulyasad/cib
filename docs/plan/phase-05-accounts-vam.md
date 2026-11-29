# Phase 5 — Accounts, Real-Time Ledger & Virtual Account Management (VAM)

**Service**: `account-service` (`cib_accounts` schema)  
**Benchmark Parity**: Intellect iGTB VAM & Backbase Account Consolidation  
**Concurrency**: Java 25 Virtual Threads + Spring MVC + JDBC/Flyway + `cib-approval-spring-boot-starter`

---

## 1. Functional Requirements

- **REQ-P5-001 (Multi-Bank, Multi-Currency Master Accounts)**: Stores physical corporate accounts across Gulf, India, Asia, and global corridors (`AED`, `SAR`, `BHD`, `KWD`, `OMR`, `QAR`, `INR`, `SGD`, `MYR`, `HKD`, `USD`, `EUR`) tracking `ledgerBalance`, `availableBalance`, `holdAmount`, and `iban`/`bic`.
- **REQ-P5-002 (Hierarchical Virtual Account Management - VAM)**: Enables corporates to self-create multi-level virtual IBAN trees (`Master Account -> Region Node -> Business Unit / Customer Virtual IBAN`) without opening new physical bank accounts.
- **REQ-P5-003 (Automated Receivables Reconciliation)**: Incoming credit entries carrying a Virtual IBAN automatically attribute cash to the matching sub-ledger node and mark matching open invoice references as `RECONCILED`.
- **REQ-P5-004 (Double-Entry Ledger & Atomic Holds)**: Every approved payment or sweep places an atomic balance reservation (`holdAmount`) on initiation and commits balanced debit/credit `ledger_entries` upon execution—preventing overdrafts or race conditions via `SELECT ... FOR UPDATE` / optimistic version checks.
- **REQ-P5-005 (Intraday & Historical Statements)**: Supports date-range filtering, transaction search, virtual account roll-ups, and ISO 20022 `camt.053` / SWIFT `MT940` structured exports (`reporting-service`).

---

## 2. Governance & Security Requirements

- **REQ-P5-006 (Approval-Gated VAM Structure Changes)**: Creating top-tier VAM structures or closing funded virtual accounts flows through `cib-approval-spring-boot-starter`.
- **REQ-P5-007 (Corporate Scope & Account Entitlement Check)**: Account queries verify both `corporateId` ownership and user-level `account_links` from `corporate-admin-service`.

---

## 3. Acceptance Criteria

1. Sum of allocated virtual account balances never exceeds the parent physical account's available liquidity invariant.
2. Concurrent debit requests against the same account serialize cleanly without negative balance drift.
3. Virtual IBAN creation immediately reflects in the tree hierarchy and is selectable as a payment/collection source.
