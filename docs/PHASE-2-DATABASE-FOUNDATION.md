# Phase 2 — new-product PostgreSQL schema foundations

Decision date: November 28, 2026. Applies only to `D:\Projects\CIB\latest product`.

## Approved scope and status

The user selected: **Use PostgreSQL for new-product-only schema foundations; do not reconstruct
legacy business tables.** This is a limited local/code decision, not a production RDBMS approval.
The original legacy-baseline prerequisite remains open as **OQ-DB-001**. Missing DDL for legacy
COMMONS/PAYPRO/TRADE/REPORTS has not been guessed, copied or converted.

Implemented source: standalone CLI, ownership catalog, sixteen shell migrations, separately
reviewable DBA bootstrap and offline resource checks. **Coding and compile/static checks are complete
for this revised scope.** This document does not assert successful database execution or completion
of the original legacy-baseline Phase 2 scope.

No tests, service launches, database connections, provisioning, migrations, API/browser checks,
deployments or pipeline changes are authorized for this pass. No new service projects, business
tables, seeds, legacy baselines, foreign keys, historical data, runtime application roles/grants,
Camunda store, outbox tables or audit implementation are included. No OpenTelemetry was added.

Planning sources remain unchanged: `D:\Projects\CIB\modernization-plan\05-target-database-architecture.md`,
`D:\Projects\CIB\modernization-plan\06-flyway-migration-strategy.md`,
`D:\Projects\CIB\modernization-plan\14A-service-boundary-validation.md`, and
`D:\Projects\CIB\modernization-plan\29-open-questions.md`.
The Phase 1 status and its evidence directory remain historical records, not rewritten Phase 2 evidence.

## Ownership catalog

Authority: `D:\Projects\CIB\latest product\backend\database-foundation\src\main\resources\schema-catalog.csv`.

| Planned service | Schema |
| --- | --- |
| identity-service | cib_identity |
| corporate-admin-service | cib_corporate |
| authorization-service (including limits) | cib_authorization |
| beneficiary-service | cib_beneficiary |
| account-service | cib_accounts |
| payment-orchestration-service | cib_payments |
| sadad-service | cib_sadad |
| payroll-service | cib_payroll |
| liquidity-service | cib_liquidity |
| trade-finance-service | cib_trade |
| pricing-charges-service | cib_charges |
| reporting-service | cib_reporting |
| notification-service | cib_notification |
| core-banking-adapter-service | cib_cba |
| audit-service | cib_audit |
| integration-outbox-service | cib_integration |

These are planned owners, not sixteen implemented/deployed services. Limits stay within authorization.
The BFF, gateway and simulator do not gain schemas. Camunda deployment remains a separate decision.

Each selected schema has its own `flyway_schema_history` and bundled `V001__schema_foundation.sql`.
Resources live below `D:\Projects\CIB\latest product\backend\database-foundation\src\main\resources\db\foundation\postgresql`.
Each SQL file only revokes PUBLIC schema privileges and sets an ownership/scope comment. The only
table that this tool is intended to create is Flyway's own metadata table; it is not business data.
The SHA-256 shown offline fingerprints the resource bytes, not Flyway's separate migration checksum.

## Architecture and execution boundary

- `DatabaseFoundation` owns command selection, fixed-code diagnostics and Flyway configuration.
- `SchemaCatalog` owns immutable service/schema/resource mappings and resource fingerprints.
- `ConnectionSettings` owns local target/credential validation; it has no credential `toString`.
- `GuardedDataSource` checks every connection before handing it to Flyway. There is no connection pool.
- Flyway owns the selected history and migration transaction; the bootstrap is a separate transaction
  under a DBA, not part of a service startup or a multi-schema Flyway transaction.
- Flow: command -> bundled catalog -> offline inventory OR explicit settings -> guarded JDBC -> Flyway.
  No HTTP API, Spring application context, scheduled job, event broker or business persistence is added.

The CLI configures one schema and one classpath location, target version 1, UTF-8 and transactional
migrations. Schema creation, clean, automatic baseline, out-of-order migrations, placeholder replacement
and default callbacks are disabled. Missing locations, unexpected history and validation failures fail
closed. No default configuration files, `FLYWAY_*` settings or caller-selected locations are imported.
No `clean`, `repair`, `baseline`, arbitrary SQL or all-schema command is exposed.

Before Flyway receives a connection, the code requires the expected database, current/session role,
PostgreSQL product and numeric loopback server address. The role must own the selected schema and be
LOGIN/NOINHERIT, non-superuser, non-database-owner, without CREATEDB/CREATEROLE/REPLICATION/BYPASSRLS,
role memberships or database CREATE/TEMPORARY. Selected-schema ACLs/default grants must not share
privileges; other non-system schemas must not be accessible. Existing relations are limited to the
owned, unshared history table and its indexes. Routine/type/extension/trigger/rule checks reject common
non-foundation objects. History must be empty or contain just the successful version 001 SQL migration;
baseline/schema markers and foreign history are rejected. Flyway separately checks its checksum.

These are conservative operator-error safeguards, **not** proof of provenance or a sandbox against a
malicious DBA/schema owner. They do not exhaust every PostgreSQL object class, freeze concurrent ACL
changes, prevent a local TCP tunnel, or prove that a database is genuinely new. Use a trusted dedicated
local cluster, verify its identity independently, and avoid concurrent administrative changes. Do not
relax checks merely to make an existing database pass. No PostgreSQL server version has been selected
or runtime-qualified by this pass; select a Flyway-compatible version during later DBA approval.

The existing capability migration at
`D:\Projects\CIB\latest product\backend\platform-capability-service\src\main\resources\db\migration\V1__platform_foundation.sql`
and all mock payment/BFF/frontend sources are unchanged. Do not copy that migration into these shells
or configure the capability service to use these schemas. The simulator remains memory-only.

## Separate DBA prerequisites — instructions for later, not execution approval

Bootstrap source: `D:\Projects\CIB\latest product\backend\database-foundation\bootstrap\local-new-database.sql`.
It is outside the runtime classpath/Flyway locations and is never executed by packaging or the CLI.

1. Obtain separate authorization before any database connection or SQL execution.
2. A DBA selects a trusted dedicated local PostgreSQL cluster and creates an empty database with a
   name matching `cib_[a-z0-9_]{1,48}`. Keep the DBA/database-owner identity separate from all migrators.
   Do not use a shared or legacy database, a tunnel, or a database containing the capability schema.
3. Review the entire bootstrap. Use a client with stop-on-error enabled (for psql, `ON_ERROR_STOP=on`).
   In that same DBA session explicitly set `cib.foundation_new_database` to `confirmed` before invoking
   the reviewed file. The script additionally checks loopback, superuser status, new-database naming,
   common existing objects and cluster-wide role collisions. It is deliberately not rerunnable/idempotent.
4. The bootstrap revokes PUBLIC database privileges and PUBLIC schema access, creates sixteen empty
   schemas and their distinct `<schema>_migrator` owners, grants only database CONNECT to those roles,
   and removes PUBLIC function/type default privileges for those owners. It grants no database
   CREATE/TEMPORARY, cross-schema or runtime privileges. Database-wide revocations are why the target
   must be new and dedicated. The complete bootstrap runs within its own transaction.
5. Roles initially have **NOLOGIN and no password**. After review, the DBA enables LOGIN for the
   selected role and sets its password through an approved secret-handling mechanism. Do not put a
   password in committed SQL, shell history, process arguments or logs. Configure password-based local
   authentication (not `trust`). Other schemas' roles need not be activated. Role names are cluster-wide;
   existing name collisions require a separate cluster/review, never automatic adoption.
6. Independently inspect effective ACLs and ownership before approving the first migration. Future
   runtime users, business DDL and cross-service data movement require a separate design and approval.

Schema creation cannot be deferred to V001: Flyway needs the schema before creating its history table.
This separation avoids giving each migration role database-wide CREATE privileges.

## Command and configuration contract

JAR: `D:\Projects\CIB\latest product\backend\database-foundation\target\cib-database-foundation-0.1.0-SNAPSHOT.jar`.

| Command | Connection / mutation |
| --- | --- |
| no arguments or `catalog` | Offline: validates catalog/resources and prints all SHA-256 fingerprints |
| `help` | Offline usage |
| `plan SERVICE` | Offline: validates catalog/resources and prints the selected entry; not a SQL dry run |
| `validate SERVICE --confirm-local-database` | Connects with JDBC read-only mode and checks applied history; does not invoke migrate |
| `migrate SERVICE --confirm-local-database` | Connects and explicitly runs only the selected shell migration/history operation |

Unknown commands, extra arguments, missing confirmation and unknown services fail. No credentials or
URLs are accepted on the command line. All commands load the catalog/resources except `help`.
Validation sets JDBC read-only with the driver's `readOnlyMode=always` setting.
`validate` is a post-migration history check, not a successful-readiness claim for an unmigrated shell;
pending/missing/checksum-invalid migrations fail validation.

For connected commands only:

| Environment variable | Required value |
| --- | --- |
| CIB_MIGRATION_ENVIRONMENT | exactly `local` |
| CIB_MIGRATION_NEW_DATABASE | exactly `true`; operator attestation, not provenance proof |
| REDGATE_DISABLE_TELEMETRY | exactly `true` |
| CIB_MIGRATION_JDBC_URL | e.g. `jdbc:postgresql://127.0.0.1:5432/cib_foundation_local`; explicit port, numeric loopback only |
| CIB_MIGRATION_USER | exactly `<selected_schema>_migrator` |
| CIB_MIGRATION_PASSWORD | secret value; mutually exclusive with password file |
| CIB_MIGRATION_PASSWORD_FILE | absolute path to a protected UTF-8 file; mutually exclusive with password value |

IPv6 loopback uses `[::1]`. Hostnames, multi-host URLs, remote hosts, URL parameters and implicit ports
are rejected. Exactly one nonblank password source is required. File input is bounded to 8192 bytes;
one trailing LF/CRLF is removed. Restrict the file's OS ACL to the executing user and keep it outside
source control, for example under `D:\Projects\CIB\latest product\.secrets`. File ACLs are an operator
responsibility, not checked by Java. Environment passwords are bounded to 8192 characters. JVM strings
cannot be reliably erased; terminate the short-lived process and protect its host/dumps.

Connection/login timeouts are five seconds, socket timeout forty seconds, server statement timeout
thirty seconds and lock timeout five seconds; guard queries also set a five-second JDBC query timeout.
Connection retries are disabled and Flyway lock retries are bounded. These are operation-level bounds,
not a guaranteed whole-process deadline. SSL is disabled only for this strictly local mode; this is not
a remote/production TLS configuration. Start with a trusted JVM/classpath and logging configuration.

The bundled logger prints fixed events/reason codes, approved catalog metadata and a random operation
ID. It does not print SQL, connection URLs, passwords, raw exception messages or stack traces. Flyway
logging is suppressed and PostgreSQL JUL logging is disabled before connecting. Exit 0 means that
command completed; exit 2 is an input/resource/policy/validation rejection; exit 1 is another operation
failure (including a guard failure wrapped by Flyway). Fatal JVM/launcher errors may exit differently.
Do not retry a failed/uncertain migration blindly or edit history; ask the DBA to inspect it and follow
a reviewed roll-forward process. No destructive reset/recovery command is provided.

### Safe offline inventory

```powershell
$root = 'D:\Projects\CIB\latest product'
$java = "$root\.local-tools\jdk-25.0.5.1+2\bin\java.exe"
$jar = "$root\backend\database-foundation\target\cib-database-foundation-0.1.0-SNAPSHOT.jar"
& $java -jar $jar catalog
if ($LASTEXITCODE -ne 0) { throw 'Catalog inventory failed.' }
& $java -jar $jar plan identity-service
if ($LASTEXITCODE -ne 0) { throw 'Offline plan failed.' }
```

### Connected invocation shape — future authorization required

Only after the prerequisites and external secret provisioning, the invocation is
`java -jar JAR migrate identity-service --confirm-local-database`, followed by the same invocation
with `validate` instead of `migrate`. `JAR` denotes the absolute artifact path above; use the local JDK
25 absolute executable above. Supply the table's environment variables in the process environment,
not via JVM properties or Flyway config files. No connected command was executed for this work.

## Compilation and evidence

Build with the existing local JDK 25, Maven 3.9.x and pinned Spring Boot 4.1.3 BOM. Installed dependencies
were inspected: Flyway 12.4.0, PostgreSQL JDBC 42.7.14 and Spring JDBC 7.0.11. No upgrades are introduced.
Build the reactor, not isolated shared-library dependents. Both test compilation and execution must skip:

```powershell
$root = 'D:\Projects\CIB\latest product'
$env:JAVA_HOME = "$root\.local-tools\jdk-25.0.5.1+2"
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
Set-Location -LiteralPath $root
& mvn.cmd -o -B -ntp -f "$root\backend\pom.xml" '-Dmaven.test.skip=true' '-DskipTests' clean package
if ($LASTEXITCODE -ne 0) { throw 'Compile/package failed; inspect the build log.' }
```

Offline Maven requires the existing dependency cache. Do not change dependency versions to satisfy a
missing cache entry. The protected general build script is unchanged; use the explicit command above
for this stricter no-test-compilation gate.

Evidence directory: `D:\Projects\CIB\latest product\.runtime\phase2-foundation-20261128-143934`.
The original `protected-files.json` contains 52 protected source/configuration assets. Comparison covers
the existing application sources, test source, capability SQL, frontend source/lockfile/budget and
operational/build assets; the parent reactor POM and current README are intentionally editable.

| November 28, 2026 check | Result |
| --- | --- |
| Offline full backend `clean package`, local JDK 25, both test skip flags | Native exit 0; all six reactor projects successful |
| Test compilation/execution | Five compile skips and five execution skips (one per JAR project); no test output directories |
| Source inventory, shell SQL shape, XML and bootstrap/catalog agreement | Passed for 16 service/schema entries and 16 SQL resources |
| Executable JAR inventory | Resources match source SHA-256; classes match compiler output; expected main class; no bootstrap SQL, web runtime or OpenTelemetry libraries |
| Protected-file SHA-256 comparison | All 52 protected files unchanged |
| Frontend | Unchanged; not rebuilt in Phase 2. Historical Phase 1 bundle remains 479.09 kB under the unchanged 550 kB budget |
| CLI commands (including offline Java commands) | Not executed in this compile/static-only pass |
| Database/bootstrap/connected validation/migration | Not executed; no connection attempted |

Repeat the file-only inspection without launching Java or contacting a database:

```powershell
powershell -NoProfile -NonInteractive -File 'D:\Projects\CIB\latest product\backend\database-foundation\Inspect-Foundation.ps1' -IncludePackage
if ($LASTEXITCODE -ne 0) { throw 'Foundation file inspection failed.' }
```

Native build and inspection exit codes/stdout/stderr, resource fingerprints, a protected-file comparison
and completion metadata are retained in the evidence directory. Maven's existing bundled Guice emits
a JDK 25 `sun.misc.Unsafe` deprecation warning; the build passes. Initial formatting inspection found
Windows line endings in newly written files; these were normalized to the existing UTF-8/LF policy
before the final rebuild and package inspection. No protected files were normalized or modified.

No PostgreSQL SQL parsing, role/ACL enforcement, transactional behavior, migration idempotency/recovery
or database compatibility is claimed as verified. Compilation does not certify these runtime safeguards.
Future business migrations must explicitly revise this shell-only history/object policy and preserve
applied checksums; simply dropping a V002 file into this release is not an approved handover.
