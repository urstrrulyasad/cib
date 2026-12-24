# CIB Nexus: production engineering and launch gates

Current design: white-label transaction-banking software for an authorized licensed bank, Gulf and Asia; not an independently licensed payment service. The system remains synthetic. Prioritize one bank/country, one domestic transfer flow, authoritative account/ledger integration and operational controls before expanding coverage.

## Completed foundation

- Existing React/Express synthetic portal and authenticated pilot retained. Do not point either at real accounts.
- Active `enterprise/` modular Java 21/Spring Boot 4.1.4 service: actual PostgreSQL 17 persistence, Flyway, signed bearer validation, exact issuer/subject and account entitlements, recent MFA, actor-bound one-use quotes, integer minor units, configurable one-/two-checker approval policy and limits, lock-safe concurrent reserve and settlement, immutable domain events/postings, transactional outbox, bounded same-currency synthetic clearing and statements.
- SQL-level constraints reconcile reserved funds with active payment instructions and ledger with opening balance less settled journal; reject unexplained changes at commit. Distinct role migration/runtime script and protected OpenShift staging template.
- CI builds the Java core separately, runs real PostgreSQL/HTTP tests, generates runtime SBOM, scans OSV and attempts a local-only container build. Existing Node tests remain mandatory.
- See [Java core guide](../enterprise/README.md), [API contract](../enterprise/openapi.yaml) and existing [verification report](VERIFICATION.md).

## Ordered release gates

| Gate | Deliverable | Success evidence / dependency |
|---|---|---|
| P0: platform | Migrate the existing BFF/React workflows incrementally onto Java endpoints; token exchange or bank-approved access-token forwarding, transaction-bound authorization, session lifecycle, database role isolation/RLS and independently anchored audit | Contract and browser tests against Java, no raw bank tokens in the browser, approved IdP test integration |
| P0: bank onboarding | Configurable corporate hierarchies, bank operator dual control, account enrolment, user/role/entitlement management, arbitrary authorization matrices and maintenance, pricing/charges, limits, beneficiary approval | Maker/checker/limit/entitlement matrix and revocation tests; no direct DB provisioning in production |
| P0: account authority | Core-banking balance, reservation, credit, debit and reversal adapters; external references; append-only general-ledger controls and statement gap detection | Bank sandbox reconciles every posting, no lost/duplicate movements; consistency under restart and partial remote failure |
| P0: integrations | Versioned ISO 20022/payment-scheme contracts with entitled adapters, external outbox relay, deduplication and signed callbacks; do not call external systems within the local SQL transaction | Authorized bank/network access, contract and certification tests, reconciliation, queue retry/recovery drills |
| P0: security | Threat model and OWASP ASVS 5 mapping; secure SDLC, SAST/SCA/secrets/image scans, signed SBOM/artifacts, external VAPT, SOC monitoring, key rotation, phishing-resistant/transaction-bound MFA | Bank security signoff and zero unresolved critical/high risk findings per agreed policy |
| P0: resilience | Replicated database, tested point-in-time backups/restore, disaster recovery, performance and workload sizing, replay-safe failover, access/audit retention and incident runbooks | Bank-defined SLO, RPO/RTO; observed load/failover metrics; external operations signoff |
| P1: payments and cash | Bulk, payroll/WPS, bill pay, scheduled payments, cross-border FX, liquidity sweeps, VAM, collections, trade finance and ERP connectors | Region-specific scheme access and file/payment contract tests; independent business UAT |
| P1: AI | Approved private pretrained LLM, secured RAG, explicit evidence/abstention, multilingual evaluation, red-teaming, privacy and model lifecycle, backtested forecasts | Model card, approval, reproducible evaluation, human approval; no model authority over payment or compliance |
| P0: regulatory | Country-by-country legal/licensing/data residency review with licensed bank, outsourced service and AML controls, independent security and bank acceptance | Regulatory determination and written bank approval before live usage |

## Architecture decisions and limits

- Integrate Java progressively rather than switch the existing UI into a new backend before identities and payment contracts are compatible. Legacy Java scaffolds under `services/` are not certified or validated by this build.
- PostgreSQL is the new prototype's source of truth; no SQLite/Node synthetic data migration is performed. Its debit-only control ledger is not a real GL or bank balance source. Configuration is operator-managed in this increment; no public admin or real clearing callback.
- Start with transactional SQL outbox. Kafka/ERP/ISO 20022 adapters require explicit relay/consumer semantics and bank-approved contracts; no external Kafka broker or real payment rail is implemented in the Java module.
- Use one or two independent checkers as an initial matrix; arbitrary multi-stage, delegated authorization, limits per beneficiary/day/corporate and bank-admin changes are still planned.
- The existing local AI integration is unchanged and constrained to read-only intent/extraction. Actual model inference was not evaluated in this task.
- A synthetic staging deployment is intentionally fail-closed, private and not internet-facing. Container and cluster deployment need actual environment verification; code, SQL and integration tests do not certify the infrastructure.

Governance references (applicability depends on licensed entity, jurisdiction and services):
- [SAMA Cyber Security Framework](https://www.rulebook.sama.gov.sa/en/cyber-security-framework-0)
- [CBUAE Operational Risk Standards](https://rulebook.centralbank.ae/en/rulebook/operational-risk-standards)
- [RBI IT Governance Directions](https://rbi.org.in/scripts/BS_ViewMasDirections.aspx?id=12562)
- [MAS AI Risk Management Guidelines](https://www.mas.gov.sg/regulation/guidelines/guidelines-on-artificial-intelligence-risk-management-for-financial-institutions)
- [OWASP ASVS](https://owasp.org/projects/ASVS/)
