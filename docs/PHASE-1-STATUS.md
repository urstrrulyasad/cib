# Phase 1 — completed mock-only application foundation

Applies to `D:\Projects\CIB\latest product` only. The planning baseline at
`D:\Projects\CIB\modernization-plan\26-phase-wise-implementation-plan.md` defines the full
phase; this record explicitly records the user's revised scope, not satisfaction of the original
deployment exit criterion. Updated November 28, 2026.

**Status: all application coding is complete for the approved mock-only Phase 1 scope.**
Compilation and static checks are the authorized verification gate, not live acceptance tests.

## Current direction

- Product naming is CIB; first-party Java packages and Maven group IDs are `com.cib`.
- No edits to the legacy repository.
- No new test cases. Compilation/build checks are authorized; tests, service launches and
  browser/API checks remain prohibited.
- User subsequently deferred deployment and pipeline work. Existing operational assets are
  retained without advancing them in this application-code pass.
- OpenTelemetry intentionally excluded per user direction; structured slf4j logging used instead.
- No new dependencies or framework upgrades in the current application hardening changes.

## Original Phase 1 requirement reconciliation

| Requirement | Disposition in the approved scope |
| --- | --- |
| Java 25 / pinned Spring Boot / BOM / Maven standards | Complete: JDK 25, Spring Boot 4.1.3, reactor and toolchain enforcer retained |
| Repository structure | Complete: independent product tree, `com.cib` packages, bounded service/library responsibilities |
| Configuration / secrets interface | Complete: environment/config-tree support; no committed secrets; database-free mock capability mode |
| Environment configuration | Complete for local mock: explicit profile, loopback defaults, conflicting production profile rejected; SIT provisioning deferred |
| Gateway routing / health / TLS hooks | Existing gateway route/health assets retained; BFF routes complete; TLS/deployment work excluded |
| OpenAPI / errors / correlation | Complete: contract, safe Problem Details, UUID propagation, MDC cleanup |
| Structured logging | Complete: SLF4J events and safe browser diagnostic events; no payment data/keys/aliases logged |
| OpenTelemetry | Excluded explicitly by user; no fake tracing or exporter placeholders |
| Health/readiness template | Complete in source: health-only exposure, probes, suppressed details, graceful shutdown |
| Security libraries / JWKS token plumbing | Outside approved unauthenticated mock scope; no real or fake token validation claim |
| Docker / CI/CD / registry / security scanning | Deferred operational work; existing assets untouched, no operational execution |
| Local developer documentation | Complete: database-free three-service mock instructions, ownership, contracts and compilation evidence |
| Dev Kubernetes deployment exit criterion | Outside authorized scope; not executed or claimed |

Excluded/deferred items are not unfinished mock application coding. Real login, permissions,
workflow, financial posting, tenant isolation and durable audit remain outside this scope.

## Implemented in source

| Area | Source implementation |
| --- | --- |
| Structure | Maven reactor; separate capability, BFF, simulator and frontend; web infrastructure library |
| Namespace | `com.cib.capability`, `com.cib.bff`, `com.cib.mock`, `com.cib.platform.web`; existing test package migrated |
| HTTP input | 4096-byte limit before conversion, bounded header/connector settings |
| Errors | Explicit Problem Details content type, safe generic server errors, diagnostic UUID |
| Correlation | Single UUID validation, propagation, structured route/status/duration logs, MDC cleanup |
| Upstream transport | Fixed origins, bounded concurrent calls, connection/total timeout, streamed body cap, no redirects/application command retries |
| Configuration | External environment/config-tree interface; capability mock mode excludes datasource/Flyway initialization |
| Health | Restricted actuator health and liveness/readiness configuration; graceful shutdown |
| Logging | Structured SLF4J event/reason codes and request summaries; no bodies, aliases, amounts, payment IDs or idempotency keys; safe browser ErrorHandler |
| Mock boundary | `mock & !production`, shared conflicting-profile rejection, in-memory bounded state, same-instruction and same-decision replay |
| Frontend | Strict TypeScript/templates, lazy component-specific imports, bounded HTTP waits, cleanup, safe errors, retry/recovery, cryptographic submission identity |
| API documentation | Checked-in OpenAPI contract for actual platform/mock endpoints, not future business endpoints |

## Architecture baseline

```text
Angular pages -> API services -> same-origin BFF -> fixed capability/mock origin
                                  |
                      shared web infrastructure only
```

- API/state ownership: frontend pages own forms and displayed state; the demo API owns the
  serialized submission and idempotency key; the page owns an immutable pending checker/action.
- Business/demo owner: the isolated simulator, not the BFF or shared web library.
- Mutable server state: simulator maps under its existing synchronized method boundary. No
  distributed transaction, cache, retry queue or persistence has been added.
- Persistence: none in mock mode. The capability service's pre-existing non-mock foundation
  migration and dedicated-schema interface are retained unchanged.
- Integration: BFF HTTP client owns origin restrictions and resource/time bounds. Controllers
  own route bindings; no user-controlled destination or generic forwarding endpoint.
- Shared infrastructure: request/body limits, response/error conventions and diagnostic context;
  no shared domain entities, payment rules or authentication claims.

Removed complexity: direct component HTTP for capabilities, repeated error-message handling,
and decision retries whose action/checker could change after an uncertain response. No additional
facade, global state store or empty microservice was introduced. This completion pass also removes
clock-only retry keys, sensitive log fields, raw browser exception dumps, eager Ionic imports and
the mandatory database dependency for local mock capabilities.

Preserved contracts: current route names, request/response fields, application ports, business
feature flags, profiles, normalized mock idempotency and database migration. Oversized controller
bodies now intentionally return 413 before deserialization instead of relying on the BFF's later
400 size check; the frontend handles 413 as a definitive request rejection.

## Explicit scope exclusions

1. Real OIDC/JWKS validation and gateway/resource-server enforcement. The current application
   is unauthenticated; request IDs and demo aliases do not substitute for verified identity.
2. OpenTelemetry trace propagation/export and collector integration: explicitly excluded per user
   direction; correlation logging remains as diagnostic metadata only.
3. Environment rollout, registry integration and pipeline completion: explicitly deferred.
4. Runtime service verification: paused. Backend compilation and frontend production bundle
   generation were verified, but no services were started, no API/browser checks were performed,
   and no tests were executed.
5. Deployment-based original Phase 1 exit criteria: not satisfied or claimed.

These items are recorded rather than filled with fake security, inactive placeholders or
unapproved libraries. Phase 1 mock-only application coding is complete. Real payments, identity business
flows, authorization matrices, Camunda, durable audit and financial reconciliation remain
later-phase work.

## Verification boundary

Evidence: `D:\Projects\CIB\latest product\.runtime\phase1-completion-20261128-141825`.

| Check | Result |
| --- | --- |
| Backend `clean package` with `-DskipTests -Dmaven.test.skip=true` and JDK 25 | Native exit 0; all five reactor projects successful; both test compilation and execution skipped |
| Frontend `npm run format:check` | Exit 0; source formatting passed |
| Frontend `npm run build` | Exit 0; strict TypeScript/templates compiled; production bundle generated |
| Bundle warning budget | Final initial bundle 479.09 kB, below unchanged 550 kB; no budget warning |
| Launcher | PowerShell syntax parsed only; not executed |
| Configuration/contract syntax | Three application YAML files and OpenAPI parsed without launching applications; not a runtime/schema-conformance test |
| Protected assets | SHA-256 comparison covers POMs, package/lockfile, existing test/migration, gateway/container/pipeline files and build script |

Backend JARs and browser output are rebuilt for this revision. Maven emits a deprecation warning
from its existing bundled Guice dependency under JDK 25; this is not a compilation failure.

No service launches, API/browser checks, tests, database queries, deployments, pipeline runs,
security scans or bank connections were performed. Compilation is not evidence of runtime behavior,
security certification or production readiness. No such claims are made.

## Simulation limitations

Recovery state exists only in page memory; page destruction/reload and simulator restart can lose
context. A command timeout does not prove non-execution. Retry the same submission/key or decision;
a pending status read does not unlock a conflicting decision. If browser cryptographic randomness
is absent, submission is rejected locally before sending, never replaced with a timestamp key.
The sample catalog/two-decimal amounts are illustrative, not actual rail or currency support.