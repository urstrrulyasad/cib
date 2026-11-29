# 00 — Master Architecture & Platform Standards (CIB Nexus)

**Benchmark Target**: Surpassing **Intellect iGTB (eMACH.ai)** and **Backbase Engagement Banking** by pairing full institutional transaction banking depth with server-side **Gemini AI** intelligence.  
**Target Enterprise Stack**: Java 25 (Virtual Threads), Spring Boot 4.0.x, Spring WebFlux (edge & AI streaming), Spring MVC + JDBC + Flyway (core ACID domains), PostgreSQL (16 isolated schemas), Apache Kafka (Transactional Outbox), and a reusable **Approval Engine Starter + Central Service**.

---

## 1. Pure Microservices Topology

```text
                       ┌───────────────────────────────────────┐
                       │   Corporate Web & Mobile Channels     │
                       └──────────────────┬────────────────────┘
                                          ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ EDGE & AI STREAMING LAYER (Spring Boot 4.0.x · Spring WebFlux Reactive)      │
│  ┌─────────────────────┐  ┌─────────────────────┐  ┌──────────────────────┐  │
│  │ cib-api-gateway     │─►│ cib-channel-bff     │─►│ cib-ai-intelligence  │  │
│  │ WAF · Rate Limit    │  │ Fan-out · SSE · OIDC│  │ Gemini 4 Copilot/Risk│  │
│  └─────────────────────┘  └──────────┬──────────┘  └──────────────────────┘  │
└──────────────────────────────────────┼───────────────────────────────────────┘
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ CORE TRANSACTION BANKING SERVICES (Java 25 · Virtual Threads · JDBC)         │
│ Every mutating service embeds [cib-approval-spring-boot-starter]             │
│                                                                              │
│  ┌──────────────────┐ ┌──────────────────┐ ┌──────────────────────────────┐  │
│  │ identity-service │ │ corporate-admin  │ │ cib-approval-service         │  │
│  │ (cib_identity)   │ │ (cib_corporate)  │ │ (cib_authorization)          │  │
│  ├──────────────────┤ ├──────────────────┤ ├──────────────────────────────┤  │
│  │ account-service  │ │ beneficiary-svc  │ │ payment-orchestration-svc    │  │
│  │ (cib_accounts)   │ │ (cib_beneficiary)│ │ (cib_payments)               │  │
│  ├──────────────────┤ ├──────────────────┤ ├──────────────────────────────┤  │
│  │ payroll-service  │ │ sadad-service    │ │ liquidity-service            │  │
│  │ (cib_payroll)    │ │ (cib_sadad)      │ │ (cib_liquidity)              │  │
│  ├──────────────────┤ ├──────────────────┤ ├──────────────────────────────┤  │
│  │ trade-finance    │ │ pricing-charges  │ │ core-banking-adapter         │  │
│  │ (cib_trade)      │ │ (cib_charges)    │ │ (cib_cba)                    │  │
│  ├──────────────────┤ ├──────────────────┤ ├──────────────────────────────┤  │
│  │ reporting-svc    │ │ notification-svc │ │ audit-service & outbox       │  │
│  │ (cib_reporting)  │ │ (cib_notific.)   │ │ (cib_audit / cib_integration)│  │
│  └──────────────────┘ └──────────────────┘ └──────────────────────────────┘  │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ PERSISTENCE & EVENT BACKBONE                                                 │
│ PostgreSQL 17+ (16 Isolated Schemas · Flyway) · Transactional Outbox · Kafka │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Concurrency & Framework Strategy (Java 25 + Spring Boot 4.0.x)

| Layer | Spring Stack | Concurrency Model | Rationale |
| --- | --- | --- | --- |
| **API Gateway (`cib-api-gateway`)** | Spring Cloud Gateway + WebFlux | Netty Event Loop (Non-blocking) | High-throughput routing, token relay, IP/tenant rate limiting, header sanitization |
| **Channel BFF (`cib-channel-bff`)** | Spring WebFlux (`WebClient`) | Reactive Mono/Flux Fan-out | Parallel dashboard aggregation across Accounts, Approvals, FX, and SSE push |
| **AI Intelligence (`cib-ai-intelligence`)** | Spring WebFlux + SSE | Non-blocking Streaming | Long-lived LLM streaming for Treasury Copilot, async risk scoring, document parsing |
| **Notification Push (`notification-service`)** | Spring WebFlux + Kafka | Reactive SSE / WebSocket | Real-time approval & liquidity alerts to connected browser/mobile sessions |
| **Core Transactional Services (13 services)** | Spring MVC + Spring JDBC + Flyway | Java 25 Virtual Threads (`spring.threads.virtual.enabled=true`) | Simple, debuggable ACID PostgreSQL transactions without R2DBC impedance mismatch |

---

## 3. Shared Platform Libraries (Maven Multi-Module Reactor)

1. **`platform-web-starter`**: Request payload bounds (4 KB–64 KB per route profile), `X-Correlation-ID` UUID validation/MDC propagation, RFC 7807 `application/problem+json` exception handler, safe response headers (`nosniff`, `no-store`, `Referrer-Policy`).
2. **`platform-security-starter`**: OAuth2 Resource Server / opaque token introspection client, `AuthenticatedPrincipal` extraction (`subjectId`, `corporateId`, `roles`, `acr`), fail-closed tenant predicate guard.
3. **`cib-approval-spring-boot-starter`**: Reusable corporate maker-checker workflow client, `@RequiresApproval` AOP/interceptor, canonical payload hashing (SHA-256), policy pre-check, idempotent intent dispatch to `cib-approval-service`, and signed decision callback verifier (detailed in **Phase 4**).
4. **`platform-outbox-starter`**: Transactional outbox writer committing domain state + event row in a single PostgreSQL transaction, paired with Debezium/polling relay to Kafka.

---

## 4. Database-Per-Service Ownership Catalog (16 Schemas)

Each microservice owns a dedicated PostgreSQL schema, distinct database role (`<schema>_app`), and independent Flyway history (`flyway_schema_history`). Cross-schema SQL joins or foreign keys are strictly prohibited.

| Service | Schema | Primary Entities |
| --- | --- | --- |
| `identity-service` | `cib_identity` | `users`, `credentials`, `mfa_factors`, `oauth_clients`, `sessions`, `refresh_families`, `security_events` |
| `corporate-admin-service` | `cib_corporate` | `corporates`, `departments`, `corporate_members`, `roles`, `permissions`, `account_links` |
| `cib-approval-service` | `cib_authorization` | `approval_policies`, `approval_rules`, `approval_requests`, `approval_stages`, `approval_decisions`, `delegations` |
| `beneficiary-service` | `cib_beneficiary` | `beneficiaries`, `beneficiary_bank_accounts`, `sanctions_watchlist_cache` |
| `account-service` | `cib_accounts` | `physical_accounts`, `virtual_accounts`, `ledger_entries`, `intraday_balances`, `reconciliation_matches` |
| `payment-orchestration-service` | `cib_payments` | `payment_orders`, `payment_legs`, `idempotency_records`, `corridor_configs`, `fx_quotes` |
| `sadad-service` | `cib_sadad` | `biller_directory`, `bill_inquiries`, `bill_payments` |
| `payroll-service` | `cib_payroll` | `payroll_batches`, `payroll_items`, `wps_sif_exports` |
| `liquidity-service` | `cib_liquidity` | `sweep_structures`, `sweep_rules`, `notional_pools`, `sweep_executions`, `fx_sweep_proposals` |
| `trade-finance-service` | `cib_trade` | `letters_of_credit`, `bank_guarantees`, `trade_documents`, `discrepancy_reports` |
| `pricing-charges-service` | `cib_charges` | `fee_schedules`, `tier_discounts`, `charge_calculations` |
| `reporting-service` | `cib_reporting` | `report_jobs`, `mt940_camt053_exports`, `cashflow_snapshots` |
| `notification-service` | `cib_notification` | `notification_templates`, `delivery_records`, `user_alert_preferences` |
| `core-banking-adapter-service` | `cib_cba` | `core_posting_requests`, `iso20022_messages`, `cbs_reconciliation` |
| `audit-service` | `cib_audit` | `immutable_audit_events`, `compliance_exports`, `hash_chain_checkpoints` |
| `integration-outbox-service` | `cib_integration` | `outbox_events`, `dead_letter_events`, `consumer_offsets` |

---

## 5. Phased Plan Index

- `phase-01-edge-gateway-bff.md` — Reactive API Gateway, Channel BFF, Payload Bounds, Correlation & Problem Details
- `phase-02-identity-oidc-mfa.md` — CIB Identity Server, OIDC PKCE, Opaque Token Introspection, TOTP & WebAuthn Step-Up
- `phase-03-corporate-admin-rbac.md` — Corporate Legal Entities, Departments, Memberships, RBAC & Account Entitlements
- `phase-04-reusable-approval-engine.md` — Central Approval Service + Reusable `cib-approval-spring-boot-starter` Dependency
- `phase-05-accounts-ledger-vam.md` — Multi-Currency Accounts, Hierarchical Virtual IBANs (VAM) & Auto-Reconciliation
- `phase-06-payments-beneficiaries-rails.md` — Payments Factory, Idempotency, Beneficiaries, Payroll Batches & Bill Hub
- `phase-07-liquidity-sweeping-fx.md` — Automated ZBA/Threshold Sweeps, Notional Pooling & Treasury FX Management
- `phase-08-trade-finance-scf.md` — Digital Letters of Credit, Bank Guarantees & Documentary Discrepancy Checks
- `phase-09-ai-intelligence-platform.md` — 4 Gemini AI Engines (Copilot, NL/Invoice Parser, Fraud/Sanctions, Predictive Sweeps)
- `phase-10-audit-reporting-cba-outbox.md` — WORM Audit Trail, MT940/CAMT.053 Reporting, Reactive Alerts & Core Adapter
