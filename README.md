# CIB product — mock application and PostgreSQL schema foundations

Product root: `D:\Projects\CIB\latest product`.
The new product is independent of the legacy repository. All first-party Java packages and
Maven coordinates use `com.cib`; the Capacitor application ID is `com.cib.channel`.

**Local development only.** No real login, authenticated maker-checker, bank connectivity,
payment posting, durable business audit, tenant isolation or funds movement is implemented.
The sample country catalog is illustrative, not regional payment coverage.

**Phase 1 application coding is complete for the explicitly approved mock-only scope.**
Compilation and static checks passed on November 28, 2026. No services or tests were run.
OpenTelemetry is excluded; real authentication and deployment work are outside this scope.

**Phase 2 is limited to new-product PostgreSQL schema-shell code.** The standalone module at
`D:\Projects\CIB\latest product\backend\database-foundation` contains an ownership catalog,
16 shell migrations and an explicit migration CLI. It is not connected to the mock flow.
Database connections, provisioning and migrations remain prohibited in this implementation pass.
Read `D:\Projects\CIB\latest product\docs\PHASE-2-DATABASE-FOUNDATION.md` for the revised scope,
separate DBA prerequisites and verification boundary. Missing legacy DDL remains OQ-DB-001;
no legacy business tables have been reconstructed.

**Phase 3 adds isolated identity library source, not an enabled identity server.**
`D:\Projects\CIB\latest product\backend\identity-service` contains explicit opt-in beans,
DTOs, UUID snapshots and unimplemented JDBC repository contracts. There is no BFF dependency/import,
server entry point, database provisioning, MFA implementation or token issuer. The current verification status
and remaining gates are recorded in
`D:\Projects\CIB\latest product\docs\PHASE-3-IMPLEMENTATION-PLAN.md`.

**Phase 4 is planned, not implemented.** The corporate-administration scope, ordered work packages,
ownership boundaries and approval gates are documented in
`D:\Projects\CIB\latest product\docs\PHASE-4-IMPLEMENTATION-PLAN.md`.
The plan preserves the Phase 3 build blocker and disabled identity behavior, separates Phase 5 RBAC
and Phase 6 authorization, and does not authorize runtime, database or migration activity.

## Application ownership

| Absolute directory | Responsibility | Package | Default port |
| --- | --- | --- | --- |
| `D:\Projects\CIB\latest product\backend\platform-capability-service` | Public capability metadata and the existing dedicated foundation migration | `com.cib.capability` | 8080 |
| `D:\Projects\CIB\latest product\backend\channel-bff` | Stateless, fixed-origin transport for the browser | `com.cib.bff` | 8081 |
| `D:\Projects\CIB\latest product\backend\mock-banking-service` | Profile-gated in-memory payment simulation | `com.cib.mock` | 8082 |
| `D:\Projects\CIB\latest product\backend\libraries\platform-web` | Request limits, correlation, response headers and safe errors; not a service | `com.cib.platform.web` | — |
| `D:\Projects\CIB\latest product\backend\database-foundation` | Explicit local PostgreSQL shell migration CLI; not an application service | `com.cib.database` | — |
| `D:\Projects\CIB\latest product\backend\identity-service` | Inert identity scaffold; no runtime, endpoints or database adapter | `com.cib.identity` | — |
| `D:\Projects\CIB\latest product\frontend\corporate-banking-app` | Angular/Ionic web shell and local simulator UI | — | 4200 |

The backend reactor is `D:\Projects\CIB\latest product\backend\pom.xml`.
Do not create empty service projects merely to reach a planned service count.
The existing gateway/container/pipeline files are retained but deployment and pipeline work
are explicitly deferred. They are not evidence of a deployed or production-ready platform.

## Pinned baseline

- JDK 25; the optional local JDK directory is `D:\Projects\CIB\latest product\.local-tools\jdk-25.0.5.1+2`.
- Spring Boot 4.1.3 and its managed dependency versions; Maven 3.9.x.
- Angular 22, Ionic 9.0.14, Capacitor 8.6.3; exact npm resolutions remain in the lockfile.
- Node 22.22.3 or later within 22.x; npm 10.x.

Phase 2 does not upgrade these frameworks; the new CLI reuses the existing BOM-managed backend libraries.
Existing test sources are retained. No new test cases are part of this pass.

## Compilation checks and later local execution

The November 28, 2026 Phase 1/2 checks compiled the then-existing backend reactor with test
compilation/execution skipped and passed frontend formatting, strict TypeScript/template compilation
and production bundling. On November 29, the existing backend modules rebuilt successfully, but
the new identity module stopped before compilation because security-crypto 7.1.3 is absent from
the offline cache. Ten identity sources compiled separately; its security configuration and full
Maven package remain unverified. These are compile/static checks, not runtime validation.
Service launches, tests and browser/API checks remain paused.

The commands below are **instructions for later use**, not services started in this pass:

```powershell
$root = 'D:\Projects\CIB\latest product'
powershell -NoProfile -NonInteractive -File "$root\scripts\Build.ps1" -InstallFrontendDependencies

# Separate terminals; foreground execution, Ctrl+C stops each service.
& "$root\scripts\Run-Service.ps1" -Service platform-capability-service -Mock
& "$root\scripts\Run-Service.ps1" -Service mock-banking-service -Mock
& "$root\scripts\Run-Service.ps1" -Service channel-bff -Mock

# Separate terminal for the web application.
Set-Location -LiteralPath "$root\frontend\corporate-banking-app"
npm start -- --host 127.0.0.1
```

The build script packages the entire reactor with test execution skipped, checks frontend
formatting, and builds the production browser output at
`D:\Projects\CIB\latest product\frontend\corporate-banking-app\dist\corporate-banking-app\browser`.
No standalone Maven install of the shared library is required when building through the reactor.

Open `http://127.0.0.1:4200/` for capability status or `http://127.0.0.1:4200/demo` for simulation.
The development proxy forwards `/api/**` to the BFF. All three backend services support the
`mock` profile without database credentials. The capability route requires its service; the
payment simulation is independent of it. No database or real bank is required for either mock flow.

All Java services bind to loopback by default. Both the BFF and simulator must have `mock` active,
and neither may have `production` active, for mock routes to exist. The local launcher refuses
to replace an environment-selected production profile with mock. Shared application configuration
also rejects combined `mock`/`production` profiles when bypassing the launcher. Never expose the mock service
publicly or configure its upstream as a real bank.

## Configuration and secrets

| Setting | Default or requirement |
| --- | --- |
| `CIB_PLATFORM_BASE_URL` | Fixed HTTP(S) origin; default `http://127.0.0.1:8080` |
| `CIB_MOCK_BASE_URL` | Fixed HTTP(S) origin; default `http://127.0.0.1:8082` |
| `CIB_BIND_ADDRESS` | Default `127.0.0.1`; local launcher also explicitly enforces loopback |
| `CIB_JDBC_URL`, `CIB_DB_USER`, `CIB_DB_PASSWORD` | Required by the capability service outside mock mode only; supplied externally |
| `CIB_SECRETS_DIRECTORY` | Optional config-tree directory, using forward slashes and a trailing `/`; default `./.secrets/` |

Supply secrets through environment variables or files named exactly `CIB_JDBC_URL`, `CIB_DB_USER`
and `CIB_DB_PASSWORD` in the config-tree directory. A filename becomes the configuration key;
its contents supply the value. No secrets are committed. The local launcher runs from the product
root so the default directory resolves to `D:\Projects\CIB\latest product\.secrets`.
That directory is ignored by Git; external directories require their own filesystem protection.
For direct `java` execution from another working directory, use an absolute secrets directory.
Environment variables take precedence over config-tree values. Mock mode excludes datasource
and Flyway auto-configuration and does not require these database values.

Outside mock mode, the capability module retains a PostgreSQL driver and one existing Flyway migration. It
must point only to a dedicated new database/schema, never legacy or a shared business schema.
This does not approve a production database engine or complete the original Phase 2 baseline scope.
The new Phase 2 CLI has separate credentials, locations and per-schema history; never point the
capability service at one of its shells. The capability migration is unchanged. Flyway clean is disabled.

## Current API behavior

Contract: `D:\Projects\CIB\latest product\docs\api\foundation.openapi.yaml`.
It documents the implemented BFF API; it does not claim runtime-generated Swagger or authentication.

- `/api/platform/capabilities`: public informational read. All business feature flags remain false.
- `/api/mock/v1/catalog`: sample markets, mock profile only.
- `/api/mock/v1/payments`: submit/replay using `Idempotency-Key`.
- `/api/mock/v1/payments/{id}`: read the current in-memory simulation.
- `/api/mock/v1/payments/{id}/decision`: approve/reject using demo aliases, not real identity.
- `/actuator/health`, `/actuator/health/liveness`, `/actuator/health/readiness`: direct-service health
  endpoints with details suppressed. No browser proxy route is added for actuator.

Foundation transport controls:

- Controller request bodies are bounded to 4096 bytes before deserialization, including chunked
  bodies; oversized requests return 413. Connector-level malformed requests may be rejected
  before application Problem Details handling.
- BFF transport uses fixed origins, no redirect following or application-level command retries,
  a one-second connection timeout, a three-second response deadline including the body, an
  8192-byte response cap, and at most 32 concurrent upstream exchanges per BFF process.
- Upstream responses must have an allowed status, JSON media type and object body. Transport
  failure, overload or invalid upstream responses become a generic 503, not leaked internals.
- A single valid UUID `X-Correlation-ID` is propagated; absent, duplicate or invalid values are
  replaced. Correlation is diagnostic metadata, not an authentication or idempotency token.
- Application errors use `application/problem+json`. Request logs contain route templates,
  status, duration and correlation, not payment bodies, aliases or query strings.
- SLF4J events record creation/replay/decision and upstream failure reason codes without amounts,
  aliases, payment IDs or idempotency keys. Browser error logging emits fixed event codes only.
- Combining `mock` with `production` fails startup; simulation controllers remain profile gated.
- Safe response headers, bounded connector resources, restricted actuator exposure and graceful
  shutdown are configured. These are foundation safeguards, not a complete security boundary.

## Retry and state ownership

The simulator owns both payment and idempotency maps under synchronized operations. There are
no cross-service database transactions, durable payment records, events or bank calls.
State is lost on restart and the demo stops accepting new payments after 1000 records.

The BFF owns transport only. Angular API services own HTTP calls; page components own UI state.
The feature-scoped demo API owns the submission's serialized payload and retry key. Unchanged
manual retries reuse that identity; no command is automatically retried. Form details stay locked
while a submission outcome is uncertain. A checker decision retains its checker/action until
resolved, and offers same-decision retry or a status refresh. Reading a still-pending status does
not unlock a potentially dispatched decision. A new payment is explicit after a terminal result.
Retry keys use cryptographic UUIDs, with `getRandomValues` fallback when `randomUUID` is unavailable.
If secure randomness is unavailable, submission fails locally before any payment is sent; no
timestamp-only or `Math.random` fallback is used.

This recovery is page-memory only: reload/navigation destruction or simulator restart loses
the recovery context. Do not reload or change instructions to resolve an uncertain command.
Durable recovery belongs to a later real-payment design, not this simulator.

## Completion scope and verification record

`D:\Projects\CIB\latest product\docs\PHASE-1-STATUS.md` records implementation scope and gaps.
The historical planning documents outside this product directory remain unchanged.

The approved mock-only Phase 1 application scope is complete. The status document maps each
original Phase 1 item to implemented source or an explicit scope exclusion; exclusions are not
unfinished mock coding tasks. The historical production/deployment exit criteria are not claimed.

OpenTelemetry is excluded by direction, not replaced by fictitious traces. OIDC/JWKS, real
authorization, native mobile projects, financial operations, deployments and pipelines are not
implemented in this local mock scope. Correlation IDs and demo aliases are never identities.

The final initial browser bundle is 479.09 kB against the unchanged 550 kB warning budget.
JDK 25, Spring Boot 4.1.3 and the npm lockfile remain unchanged. Builds do not establish runtime
or production readiness; services and tests were deliberately not run.
