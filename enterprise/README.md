# CIB Nexus Enterprise Banking Core

**Production-engineering reference, synthetic-only.** This independently buildable Java 21 / Spring Boot service uses PostgreSQL 17 for bank-like financial invariants. The separate Java-backed enterprise workspace is described in [the functional guide](../docs/ENTERPRISE-FUNCTIONAL.md); it preserves the original demo, and does not connect to a bank or hold real funds. The legacy `services/` reactor is an unverified scaffold, not part of this build.

## Verify from source

Requirements: Java 21 JDK, Maven 3.9+, Linux non-root account for the embedded PostgreSQL test server, internet access to the normal Maven Central registry. No external database, identity provider, bank or Docker is needed for this test suite.

```bash
cd enterprise
mvn -B clean verify
mvn -B org.cyclonedx:cyclonedx-maven-plugin:2.9.1:makeBom
python3 scripts/scan-osv.py target/bom.json
```

Integration tests create an isolated actual PostgreSQL database, apply Flyway migrations, start the actual HTTP server and send RS256-signed synthetic JWTs (a test public key is injected; there is no actual external IdP or JWKS negotiation). Tests cover concurrency, role and tenant isolation, MFA, quote use, idempotency, multi-checker approval, ledger/hold invariants and runtime permissions. An optional Maven `-Pecj` compilation profile supports constrained Java 21 JRE-only test workspaces; normal CI uses the full JDK. The test fixture is in test resources and excluded from the runtime JAR.

The SBOM scan submits only public Maven package names and versions to OSV; it fails on any returned advisory or an unavailable/invalid response. This is a runtime dependency advisory check, not an independent penetration test, OS/image scan or assurance of zero exploitable vulnerabilities.

## Domain and transaction boundaries

```mermaid
flowchart LR
  BFF[Future trusted BFF / isolated test client] --> API[Spring Security resource API]
  API --> I[Issuer + subject mapping / account entitlements]
  API --> P[Payment application service]
  P --> Q[Actor-bound quote / idempotency]
  Q --> H[Atomic hold]
  H --> A[One or two independent checker approvals]
  A --> O[Transactional database outbox]
  A -->|Reject or expire| R[Release hold]
  O --> W[Multi-worker safe synthetic clearing]
  W -->|Settle| S[Debit ledger and record clearing/fee]
  W -->|Fail| R
  H --> DB[(PostgreSQL 17)]
  A --> DB
  R --> DB
  S --> DB
  O --> DB
  DB --> J[Immutable balanced control journal and history]
```

- All amounts are integer minor units. The quote validates precision, source and beneficiary currency, a fixed illustrative one-currency-unit fee and available balance. Same-currency synthetic instructions and explicitly configured synthetic FX corridors are supported. No live FX or real beneficiary account routing.
- A quote expires after five minutes, is scoped to its creator and can be consumed once. Supplying a different idempotency key cannot reuse a quote. A repeat with the same actor/quote/purpose/key returns the existing payment and its current status; altered payload with the same key is rejected.
- Payment reservation, payment row, journal and event commit atomically. The account row lock and conditional balance update prevent concurrent overspending. Database constraints require `ledger=available+reserved`, active payment holds to equal reserved funds, ledger to equal immutable opening ledger less settled debits, and the journal to match payment status, principal, fee and currency. This is a debit-only payment-control subledger, not the authoritative core-banking/general ledger.
- Each source account has an approval policy: threshold in source minor units and SLA in minutes. Instructions at or above the threshold require a configurable one to five distinct approvers. Corporate governance uses separate admin maker/checker roles. The required count is captured at submission. Approvers need the right role, active account entitlement, an adequate per-account amount limit and recent MFA. A maker can never decide their own payment and each checker may decide the instruction once. Either checker can reject. Expiry releases the reservation.
- Final approval and pending outbox creation are one database transaction. The internal worker claims work using `FOR UPDATE SKIP LOCKED` (multiple instances may compete). Synthetic settlement, statement debit, immutable event and outbox completion commit together. Failure releases the hold. No public clearing callback exists. Real external side effects require a separate relay, provider-signed callbacks, reconciliation and a bank-approved recovery protocol; the current worker must never be modified to call a live network within a database transaction.
- History tables are append-only under triggers and the restricted runtime role. A privileged database administrator is not prevented from rewriting data; external signed audit anchoring, RLS, independent monitoring, account credits and deposit/core-ledger synchronization are outstanding.

## Run an isolated synthetic lab

### Step 1 — database and identity

Use a fresh dedicated PostgreSQL 17 database. Register a distinct **resource API audience** with a trusted isolated OIDC provider. The issuer and JWK set URI must be explicit HTTPS URLs. Configure the provider to issue RS256-signed **access JWTs** with `iss`, `sub`, `aud`, `exp` and signed `token_use=access`. Monetary submission/decision requires signed `acr` equal to the configured MFA assurance and numeric `auth_time` within five minutes. This is recent MFA, not bank transaction-signing. An ID token without the access marker is rejected.

No role or corporate can be passed in a caller-supplied header. The API maps the exact issuer and opaque subject to database membership and checks current corporate, member and account state.

### Step 2 — configure using environment or secret manager

```dotenv
CIB_MODE=synthetic
CIB_DATABASE_URL=jdbc:postgresql://127.0.0.1:5432/cib_sandbox
CIB_DATABASE_USER=cib_lab
CIB_DATABASE_PASSWORD=<unique-sandbox-secret>
CIB_OIDC_ISSUER=https://your-isolated-idp.example.invalid/realms/cib
CIB_OIDC_JWKS_URI=https://your-isolated-idp.example.invalid/realms/cib/protocol/openid-connect/certs
CIB_OIDC_AUDIENCE=cib-enterprise-api
CIB_OIDC_REQUIRED_ACR=<approved-sandbox-mfa-acr>
CIB_SYNTHETIC_CLEARING_ENABLED=true
```

Do not add real secrets to source control. The application fails closed unless `CIB_MODE=synthetic` and required database/identity configuration are supplied. It binds to loopback by default.

```bash
mvn -B -DskipTests package
java -jar target/enterprise-banking-core-0.1.0-SNAPSHOT.jar
```

Flyway creates the schema; no customer or test user is automatically provisioned in the runtime JAR. In a separate terminal, run `deploy/sql/provision-synthetic.sql` using the migration/admin database identity and explicit synthetic issuer and all six opaque subjects. The script is for a **fresh synthetic database only**, and fails on duplicate fixtures. See its required psql variables. Provisioning is deliberately not exposed as an unprotected web endpoint.

For a segregated deployment run the migration using a short-lived migration role, create a separate runtime role as described in `deploy/sql/runtime-role.sql`, apply its restricted grants, then set `SPRING_FLYWAY_ENABLED=false` for the application. The tested runtime role cannot modify real provisioning attributes or mutate journal/history. The Docker Compose example uses one lab-only owner login for simplicity, which is not an acceptable live-bank privilege arrangement.

### Step 3 — exercise the API

Use access tokens from the isolated test IdP. Never paste real user tokens into documentation or commit them.

```bash
export CIB_API=http://127.0.0.1:8081/api/v1
# MAKER_TOKEN and CHECKER_TOKEN securely supplied by the test IdP
curl -fsS -H "Authorization: Bearer $MAKER_TOKEN" "$CIB_API/accounts"

curl -fsS -X POST "$CIB_API/quotes" \
  -H "Authorization: Bearer $MAKER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"accountId":"operating","beneficiaryId":"supplier","amount":"100.00"}'

# Substitute the returned quote UUID; generate one stable key per instruction.
curl -fsS -X POST "$CIB_API/payments" \
  -H "Authorization: Bearer $MAKER_TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: isolated-invoice-001' \
  -d '{"quoteId":"<quote UUID>","purpose":"Synthetic invoice"}'

curl -fsS -X POST "$CIB_API/payments/<payment UUID>/decision" \
  -H "Authorization: Bearer $CHECKER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"action":"APPROVE"}'

curl -fsS -H "Authorization: Bearer $MAKER_TOKEN" "$CIB_API/accounts/operating/journal"
curl -fsS -H "Authorization: Bearer $MAKER_TOKEN" "$CIB_API/accounts/operating/statement"
```

See [API contract](openapi.yaml) for request shapes and state information. All public calls require bearer authentication; only health probes are unauthenticated, with no internal details. POST JSON requires bounded Content-Length (16 KiB). Lists return at most 200 payments/beneficiaries, 500 postings/statement rows; account inventory is bounded by the configured synthetic tenant. Add gateway quotas and pagination before large-scale use.

## Deploy

`docker compose up --build` after setting the environment runs the core and a private PostgreSQL lab volume. It publishes only loopback port 8081. Seed fixture via admin provisioning after Flyway; no demo credential issuer, token minting endpoint or public route is installed.

`deploy/openshift/core.yaml` is a protected staging manifest template: two replicas, non-root/readonly filesystem, CPU/memory limits, probes, PDB, ClusterIP only, default-deny egress and BFF-labeled ingress. It requires a real reviewed image digest, namespace-specific approved egress policies, external database, prior migrations, secret manager, trusted TLS termination, bank IdP and operational review. It is not ready to apply unchanged. Do not deploy on an internet-facing endpoint. The Docker/cluster templates still need environment-specific operational verification.

See the [production roadmap](../docs/ENTERPRISE-PRODUCTION-ROADMAP.md) for implementation status, outstanding gates and migration approach.
