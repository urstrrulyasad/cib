# Phase 10 — Immutable Audit, Reporting, Reactive Notifications & Core Banking Adapter

**Services**: `audit-service` (`cib_audit`), `reporting-service` (`cib_reporting`), `notification-service` (`cib_notification`, WebFlux SSE), `core-banking-adapter-service` (`cib_cba`), `integration-outbox-service` (`cib_integration`)  
**Concurrency**: Java 25 Virtual Threads for JDBC/Outbox workers + Spring WebFlux for real-time SSE notification push

---

## 1. Functional Requirements

- **REQ-P10-001 (Immutable Business & Security Audit Trail)**: Consumes domain and approval events into `cib_audit`, recording `eventId`, `corporateId`, `actorSubjectId`, `action`, `resourceType`, `resourceId`, `correlationId`, `beforeRedacted`, `afterRedacted`, `occurredAt`, and SHA-256 tamper-evident `prevEventHash` chaining.
- **REQ-P10-002 (Regulatory & Corporate Statement Reporting)**: Generates multi-currency cash position reports, approval compliance logs, and ISO 20022 `camt.053` / SWIFT `MT940` / CSV exports scoped by corporate entitlement.
- **REQ-P10-003 (Reactive Real-Time Notifications)**: `notification-service` exposes a WebFlux SSE stream (`/api/bff/v1/notifications/stream`) delivering instant alerts to Checkers on new pending approvals, Makers on settlement/rejection, and Treasurers on high-risk AI alerts or liquidity threshold breaches.
- **REQ-P10-004 (Core Banking Adapter & ISO 20022)**: `core-banking-adapter-service` translates approved payment orders into ISO 20022 `pacs.008` / `pain.001` messages with idempotent posting tracking and automated core reconciliation.
- **REQ-P10-005 (Transactional Outbox & Dead-Letter Recovery)**: Every state-mutating service writes business changes and `outbox_events` inside one local PostgreSQL transaction. Outbox relays publish at-least-once to Kafka with idempotent consumers and DLQ replay tooling.

---

## 2. Acceptance Criteria

1. No domain mutation (payment approval, sweep execution, role change) can commit without a corresponding outbox/audit record.
2. Audit trail redacts credentials, tokens, and raw PII while preserving full maker-checker accountability.
3. Connected browser clients receive SSE approval notifications within 1 second of submission/decision.
