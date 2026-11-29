# Phase 7 — Liquidity Management, Sweeping, Notional Pooling & FX

**Service**: `liquidity-service` (`cib_liquidity` schema)  
**Benchmark Parity**: Intellect iGTB eMACH.ai Liquidity Management  
**Concurrency**: Java 25 Virtual Threads + Spring MVC + JDBC/Flyway + `cib-approval-spring-boot-starter`

---

## 1. Functional Requirements

- **REQ-P7-001 (Automated Sweeping Structures)**: Supports **Zero-Balance Sweeps (ZBA)**, **Target-Balance Threshold Sweeps**, and **Cross-Currency Sweeps** linking subsidiary accounts to a corporate master concentration account.
- **REQ-P7-002 (Notional Pooling Simulation & Interest Optimization)**: Models multi-currency notional cash pools offsetting debit/credit balances across corporate entities without physical commingling, calculating net interest yield.
- **REQ-P7-003 (Intra-Day & End-of-Day Sweep Execution)**: Scheduled and event-triggered sweep evaluation respects regional cut-off windows, minimum retain balances, and inter-company loan tracking.
- **REQ-P7-004 (Treasury FX Rate Desk & Conversion)**: Maintains multi-currency FX spot/forward rates (`AED`, `SAR`, `BHD`, `KWD`, `OMR`, `QA`/`QAR`, `INR`, `SGD`, `MYR`, `HKD`, `USD`, `EUR`) and executes treasury FX conversions with dual control.
- **REQ-P7-005 (AI Predictive Sweep Proposals)**: Receives forward-looking cash forecasts and FX spread opportunities from `cib-ai-intelligence`, surfacing one-click actionable sweep proposals into the Maker-Checker approval queue.

---

## 2. Governance & Security Requirements

- **REQ-P7-006 (Approval-Gated Rule & Sweep Execution)**: Creating/editing sweep rules and executing ad-hoc or AI-recommended sweeps above corporate thresholds flows through `cib-approval-spring-boot-starter`.

---

## 3. Acceptance Criteria

1. Zero-balance sweep accurately calculates `source.availableBalance - targetFloor` and transfers only positive surplus.
2. Cross-currency sweeps record locked FX rate, spread, source debit, and destination credit atomically.
3. AI-recommended sweep proposals never auto-execute without passing corporate Maker-Checker authorization.
