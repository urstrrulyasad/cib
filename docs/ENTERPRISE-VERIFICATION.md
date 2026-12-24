# Enterprise core verification — 24 December 2026

Observed in an isolated Linux workspace. No real customer data, bank transaction, externally authenticated bank tenant or live rail was used.

| Check | Result |
|---|---|
| Java build | PASS — Java 21.0.13.1, Spring Boot 4.1.4, Maven 3.9.11, constrained JRE with ECJ profile |
| Real PostgreSQL integration | PASS — 17/17 tests, PostgreSQL 17.12, Flyway, real HTTP server |
| Maven package | PASS — executable JAR produced; synthetic migration fixture excluded from runtime JAR |
| Runtime component inventory | PASS — CycloneDX JSON and XML, 75 Maven components |
| Runtime dependency advisory match | PASS — OSV returned zero advisories for the 75 components at scan time |
| Existing Node backend | PASS — 41/41 tests, TypeScript compile check, Vite production build |
| Existing portal browser regression | PASS — 6/6 Playwright tests, including mobile layout, Arabic RTL, and authenticated pilot |
| Existing npm dependency audit | PASS — zero known npm advisories reported |
| OpenShift, Compose, OpenAPI YAML | Parsed successfully; not deployed or independently validated on infrastructure |

The initial Spring Boot 4.1.3 dependency inventory reported [GHSA-hjgg-fgrg-v37h](https://osv.dev/vulnerability/GHSA-hjgg-fgrg-v37h) affecting Tomcat 11.0.27. Upgraded the complete Spring Boot patch line to 4.1.4 (managed Tomcat 11.0.30), rebuilt, reran all final tests and regenerated/rescanned the SBOM. No suppressions were used. Advisory matching covers known vulnerabilities surfaced by that data source at scan time, not all possible vulnerabilities.

## Evidence in tests

- Real generated RS256 signatures: authenticate known subjects, reject wrong issuer/audience, expired and forged tokens, ID-like token without explicit signed access marker. Caller-supplied tenant/actor headers do not select identity. Active membership and account entitlements checked; revocation tested.
- Quote precision (AED and BHD), unavailable beneficiary, unsupported cross-currency corridor, stale/future/low-assurance MFA, actor/tenant quote scope, strict request shape and size.
- Payment held funds, actor-scoped replay and changed-payload conflicts, single-use quote, maker separation, approver limit, exact settlement and statement debit, account-scoped journal, immutable postings.
- One-/two-checker policies, repeated checker rejection, treasurer self-approval prevention, expiry, reject and clearing failure releases; concurrent consumers settle exactly once.
- Concurrent same-key submissions create one hold; distinct submissions cannot overspend. Bounded 16-request burst preserves each individual reservation and funds release. Not a TPS/SLO benchmark.
- Injected settlement journal write failure rolls back the payment/account/outbox transaction; retry settles once. Database rejects unexplained hold and ledger changes. Real restricted PostgreSQL role can submit but cannot alter provisioning identity/role or delete journal.
- All tests use an embedded real PostgreSQL 17.12 process over loopback. No H2 substitute. The JWT decoder test uses a generated public key, not a live provider. CI uses normal JDK 21 compilation and emits the JAR/SBOM/test reports when successful.

## Remaining validation

No Docker daemon or OpenShift cluster available locally; the container/multi-replica manifest needs deployment verification. No sustained performance benchmark, failover, backup restoration, external OIDC interoperability, bank/ERP connection, independent VAPT, regulatory certification or actual pretrained LLM execution was performed. The original UI is not connected to this Java module; no production cutover has taken place. See the [release gates](ENTERPRISE-PRODUCTION-ROADMAP.md).
