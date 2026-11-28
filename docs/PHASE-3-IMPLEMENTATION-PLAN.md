# Phase 3 - Compile-only identity scaffold and remaining gates

Updated November 29, 2026. Product: `D:\Projects\CIB\latest product`.

## 1. Scope and current status

The scaffold is an inert, non-executable library, not an implemented identity/authorization server.
Registration, login, MFA verification and token issuance unconditionally throw a disabled-state
exception. There is no partially successful authentication, dummy token, no-op MFA success or
account write. No method, Spring context or service was executed as part of verification.

The governing design is `D:\Projects\CIB\latest product\docs\PHASE-3-IDENTITY-DESIGN.md`;
schema ownership and future transaction requirements are in
`D:\Projects\CIB\latest product\docs\PHASE-3-IDENTITY-PERSISTENCE.md`.

## 2. Maven and module layout

The real reactor is `D:\Projects\CIB\latest product\backend\pom.xml`. It now registers
identity-service exactly once, giving six child modules plus the parent (seven projects).
There is no `D:\Projects\CIB\latest product\backend\cib-backend-parent\pom.xml`.
The accidental zero-byte file `D:\Projects\CIB\latest product\identity-service` was moved
into the evidence directory rather than mistaken for the module or silently discarded.

The module POM is `D:\Projects\CIB\latest product\backend\identity-service\pom.xml`.
It inherits Boot 4.1.3 dependency management and Java 25. Dependencies are spring-context,
spring-security-crypto and jackson-annotations, with no explicit version overrides. The locally
inspected BOM manages Spring Framework 7.0.11 and Spring Security 7.1.3. Security-crypto 7.1.3
is not cached, so full module compilation remains blocked in offline mode.

No Boot web/security/JPA starter, JDBC driver, Flyway, Hibernate, Lombok or new cryptographic
provider is introduced. JDBC persistence remains a future adapter, not an added runtime dependency.
Boot repackaging is skipped. There is no empty application class or main method.

All Java source is below
`D:\Projects\CIB\latest product\backend\identity-service\src\main\java\com\cib\identity`:

| Package | Files and responsibility |
| --- | --- |
| config | IdentitySecurityConfig: explicit opt-in password encoder and disabled service beans |
| service | IdentityService: isEnabled=false; every provisioning/authentication operation rejects |
| dto | RegisterRequest, LoginRequest, MfaVerifyRequest, TokenResponse: future input/delivery shapes, no endpoint |
| model | User, MfaCredential, Session: immutable UUID metadata snapshots, not JPA entities |
| repository | UserRepository, MfaCredentialRepository: read-only contracts, no bean/adapter/SQL implementation |

The only classpath resource is
`D:\Projects\CIB\latest product\backend\identity-service\src\main\resources\identity-library.yml`.
It is documentation, not an auto-loaded application configuration. It disables Flyway and SQL
initialization if explicitly imported later; it is not permission or a switch to enable identity.
No datasource, credentials, server port, issuer, remote JWK URL or logback override is supplied.

## 3. Security and responsibility boundaries

IdentitySecurityConfig is gated by the explicit identity-components profile, which no existing
application enables. It does not import persistence, scan repositories or configure HTTP filters.
Even if deliberately imported with that profile, IdentityService still rejects all operations.

The encoder declaration follows the target policy: versioned PBKDF2-HMAC-SHA256, 600,000 iterations,
16-byte random salt and 256-bit derived key. No encode/matches call exists in IdentityService.
No credentials were generated, hashed or verified. Hardware calibration/provider review remain open.
The supported constructor was checked against Spring's public API documentation; exact 7.1.3
binary/API compatibility is not proven while the artifact is absent. No older cached version is used.

Credential request fields are Jackson write-only and DTO diagnostic strings are redacted. Internal
metadata uses JsonIgnore on verifiers/envelopes/digests and redacted toString methods; it is not a
controller response model. Serialization behavior has not been exercised at runtime.

The original target design's JDBC/UUID boundary is retained. The intermediate JPA/Long implementation
and partial registration/password-check behavior were rejected during final review, not adopted as
new architecture. The final service has no transaction annotations, repository calls or credentials
to validate. Future transactional policy belongs to identity application services; JDBC adapters own
SQL, cryptographic adapters own provider access, and framework components own OAuth/OIDC protocol.

No BFF dependency, import, cookie, authentication filter or route change is included.
`D:\Projects\CIB\latest product\backend\channel-bff` and
`D:\Projects\CIB\latest product\backend\libraries\platform-web` remain untouched.
The existing capability's authenticationEnabled=false remains untouched. Do not infer active
authentication from the module name, an encoder bean or Maven reactor registration.

## 4. Remaining implementation gates

1. Supply the exact approved BOM-managed dependencies through the approved artifact process;
   repeat the offline build without downgrades, stubs, hand-written cryptography or version changes.
2. Review physical schema and Phase 2 handover. Preserve V001, its history and the foundation guard;
   do not add a second V001 or reconfigure all shell locations as one Flyway migration stream.
3. Review provider/key custody, provisioning/proofing, compromised-password checks, throttling,
   challenges, recovery, audit and retention before implementing credential operations.
4. Implement JDBC atomic transitions for credential epochs, MFA replay, session/grant state and
   refresh families. Unsupported operations must remain disabled until their full paths exist.
5. Add supported authorization-server components at unchanged BOM versions, PKCE/OIDC, opaque
   access-token introspection and approved client registration in a separate implementation slice.
6. Review BFF session/token custody and integration separately. Keep current mock routes unchanged.
7. Obtain separate permission for tests, runtime, database/migration and protocol/concurrency checks.

## 5. Verification procedure and evidence

Evidence directory:
`D:\Projects\CIB\latest product\.runtime\phase3-identity-20261129-resume`.
It contains before-copies, source hashes, actual command output and exit codes. This product folder
has no local .git directory; before-copies and hashes are used rather than claiming a verified git diff.
The initial comparison of the prior design evidence found all 146 recorded files unchanged.
The intended modifications include the parent POM and README, so subsequent protection checks
must distinguish these approved changes from the unchanged mock/foundation files.

The exact compile-only command sets JAVA_HOME to the JDK root, without a trailing bin directory:

```powershell
$root = 'D:\Projects\CIB\latest product'
$env:JAVA_HOME = "$root\.local-tools\jdk-25.0.5.1+2"
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
& mvn.cmd -o -B -ntp -f "$root\backend\pom.xml" '-Dmaven.test.skip=true' '-DskipTests' clean package
if ($LASTEXITCODE -ne 0) { throw 'Build failed; do not report successful compilation.' }
```

The static scripts are
`D:\Projects\CIB\latest product\backend\database-foundation\Inspect-Foundation.ps1` and
`D:\Projects\CIB\latest product\backend\identity-service\Inspect-Identity.ps1`.
They inspect files only. The foundation IncludePackage option inspects its rebuilt JAR, not a
running CLI. Do not request Identity IncludePackage while its build is blocked and no JAR exists.
Source regex and hash checks are not Java compilation, database validation or security testing.

Earlier JPA-attempt logs are retained with the superseded-jpa- prefix. They are historical only;
the final Backend log/exit code and final inspections apply to the reconciled JDBC/UUID scaffold.
No test sources were added, compiled or executed; no services, databases, migrations, API/browser
checks, deployments, pipeline changes or credential generation are included in this pass.

## 6. Observed final results - November 29, 2026

| Check | Observed result | Scope / evidence |
| --- | --- | --- |
| Offline Maven clean package | Exit 1; BUILD FAILURE | Backend.log / Backend.err / Backend.exitcode |
| Existing reactor projects | Six SUCCESS entries, including the parent | Existing five child modules rebuilt; tests and test compilation skipped |
| Identity Maven compilation | Not reached | Missing org.springframework.security:spring-security-crypto:7.1.3; no identity target/JAR produced |
| Limited Java compilation | Exit 0; ten source files, thirteen class files | Domain-compile inputs/log/error/exitcode; only IdentitySecurityConfig excluded |
| Identity file inspection | Exit 0; eleven Java sources, fifteen module files | Identity-inspection.json; package inspection false |
| Foundation source/package inspection | Exit 0; sixteen shell resources; bootstrap/catalog and packaged hashes match | Foundation-inspection.json; package inspection true; no database |
| Protected-file comparison | 145 files unchanged; zero unexpected changes | protected-final.json; parent POM differs only by module registration |
| Changed-file formatting | Twenty files checked for strict UTF-8, LF, final newline and applicable whitespace rules | final-source-hashes.json plus final evidence summary |

The limited javac invocation used `--release 25 -encoding UTF-8 -proc:none` with the BOM-selected,
cached jackson-annotations 2.21 JAR. It did not compile security configuration, fabricate dependency
stubs, use older security libraries, start application classes or execute tests. Its class output
is confined to the evidence directory and is not an identity Maven artifact.

The current Spring PBKDF2 constructor and DelegatingPasswordEncoder API were checked in public
Spring documentation. The unversioned API pages currently identify themselves as 7.2.0, not 7.1.3:
`https://docs.spring.io/spring-security/reference/api/java/org/springframework/security/crypto/password/Pbkdf2PasswordEncoder.html`
and
`https://docs.spring.io/spring-security/reference/api/java/org/springframework/security/crypto/password/DelegatingPasswordEncoder.html`.
They confirm the constructor shapes, not exact compatibility with the absent pinned 7.1.3 binary.
The final build blocker is security-crypto, not JPA: JPA was removed when reconciling the design.
Additional missing transitive artifacts could surface once the first dependency is supplied.

**Completion boundary:** source cleanup, reactor registration, documentation and static checks
are finished. Full identity compilation/packaging remains blocked. Real authentication, JDBC
persistence, MFA, protocol issuance and runtime security acceptance are not implemented or verified.
Next prerequisite: populate the approved local cache with exact BOM-managed artifacts through the
approved dependency process, then repeat the full offline build. No versions were changed and no
dependency downloads were attempted in this pass.
