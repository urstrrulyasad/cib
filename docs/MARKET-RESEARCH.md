# Gulf and Asian corporate banking product direction

Research date: 24 December 2026 (IST). This is a qualitative desk study, not TAM, pricing, RFP compliance, or customer validation. The goal is a configurable, bank-agnostic corporate channel for regional corporate treasurers and SME finance teams.

## Public benchmarks

| Public product | Observed capability emphasis | CIB Nexus response |
|---|---|---|
| [Aurionpro iCashpro transaction banking](https://www.aurionpro.com/transaction-banking/) and [corporate internet banking](https://www.aurionpro.com/transaction-banking/corporate-internet-banking/) | Broad cash management, payments, collections, liquidity, FX, trade, servicing/workflows | Independent task-based workspace; preserve domain modules, establish real adapters and policy engine later |
| [Standard Chartered Straight2Bank](https://www.sc.com/en/corporate-investment-banking/transaction-banking/straight2bank/) | Regional cash, trade, FX, transaction and corporate integration | Prioritize cross-border workflow and ERP/API/H2H standards, clear charges and status |
| [DBS IDEAL comprehensive services](https://www.dbs.bank.in/in/corporate/solutions/digital/ideal/comprehensive-services) | Multi-location and multi-currency banking, cash, trade, FX and reports | Entity-aware balances, role-based workflow, reporting in local language and currency |

These platforms illustrate the breadth of customer expectations; public material does not establish market share or proprietary workflows. Differentiation hypothesis: simpler day-to-day treasury tasks, auditable AI assistance with no autonomous money movement, a country-pack architecture, and local deployment options. Validate the hypothesis through bank RFPs and interviews with treasury users, security, compliance and operations teams.

## Regional country packs — proposed, not connected

| Priority | Country / market | Target capabilities |
|---|---|---|
| P0 | Saudi Arabia | SAR, SARIE instant payments, local bulk payroll and bill workflows, Arabic/English, maker/checker and country-specific approvals. [SAMA SARIE](https://www.sama.gov.sa/en-us/payment/pages/Sarie.aspx) |
| P0 | UAE | AED, Aani instant payments, domestic/cross-border, payroll file formats, Arabic/English. [Al Etihad Payments](https://aep.ae/) |
| P0 | India | INR, NEFT, RTGS, IMPS, UPI where supported for corporate use, NACH as applicable, tax/vendor and reconciliation workflows. [RBI payment systems](https://www.rbi.org.in/ScriptS/PublicationsView.aspx?id=24127) |
| P1 | Singapore | SGD, local and cross-border corporate transfers, FX, liquidity, ERP connectors |
| P1 | Bahrain, Kuwait, Oman, Qatar | Currency-specific precision, domestic clearing/instant schemes, localized identity/approval rules and payroll files; validate each scheme with local banks |
| P2 | Remaining South/Southeast Asia | Country-by-country payment formats, language, tax, settlement calendars and regulatory assessments |

Do not equate a demo rail label with access to a scheme. Bank contracts, membership/clearing sponsors, certification, message schemas, limits, cutoffs, holidays, error codes, reconciliation, and data residency differ by market. Existing money arithmetic is demo-only with two decimals and JS number; replace with fixed-point per-currency decimals before production.

## Product roadmap

| Capability | Current demo | Next acceptance criteria |
|---|---|---|
| Corporate channel | Task-first home, accounts, payments, approvals, role/entity selector | Real identity, Arabic RTL, English, WCAG/accessibility, corporate hierarchies and account-by-account permissions across all endpoints |
| Payments & collections | Synthetic wires, beneficiary workflow, payroll/bills, receivables and virtual accounts | Beneficiary validation, country rails, payment tracker, bulk validation/reconciliation, ISO 20022 interface, charge/FX correctness, durable idempotency |
| Liquidity & FX | Mock positions, rules, notional pools, deals, separate cash snapshot | Live authoritative balances, quote lifecycle, deterministic decimal accounting, explicit forecast backtesting before deployment |
| Trade | LC/BG and document workflow scaffold | Bank-reviewed business rules, document provenance, sanctions and trade workflows, UCP validation by experts |
| AI | Local model intent classification and extraction; read-only deterministic facts, no model tools | Real model evaluations by language/country, calibrated abstention, policy and secure document retrieval, model/version approval and observability |
| Platform / operations | Single-process domain demo, Java service skeletons | Auth/authorization, durable immutable accounting, outbox, event replay, HA, disaster recovery, integration certification, independent security testing |

## Governance sources

- [MAS information paper on AI model risk management](https://www.mas.gov.sg/publications/monographs-or-information-paper/2024/artificial-intelligence-model-risk-management): model inventory, governance, validation and monitoring are important design inputs.
- [SAMA Cyber Security Framework](https://www.rulebook.sama.gov.sa/en/cyber-security-framework-2): use bank-approved cyber controls, risk management and third-party assessment.
- [CBUAE Open Finance Regulation](https://rulebook.centralbank.ae/en/rulebook/open-finance-regulation): understand consent, privacy and applicable data-sharing obligations where relevant.

Applicability depends on licensed entity, service, country and final topology; engage each bank's legal/compliance teams and regulators. The demo is not certified compliant with any of these frameworks.
