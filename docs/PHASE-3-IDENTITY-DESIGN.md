# Phase 3 - CIB-owned identity and authorization server

Design date: November 28, 2026. Product: `D:\Projects\CIB\latest product`.

## 1. Status and authority

**Design-first deliverable; authentication is not implemented or enabled.** The user selected:
"Build a CIB-owned identity/authorization server; first define its credential, MFA, signing-key
and persistence design." The November 29, 2026 continuation reconciles an inert compile-only
scaffold with this design. It does not approve runtime authentication or the policies below.
The proposed technical baseline in this document requires security review before implementation.
It is not a claim of banking compliance, NIST assurance certification, or production readiness.

The historical plan at `D:\Projects\CIB\modernization-plan\26-phase-wise-implementation-plan.md`
defines Phase 3 as login, MFA, OAuth2/OIDC, devices and session revocation. Its ADR-011 establishes
protocol direction but does not select credential policies, a cryptographic provider or physical DDL.
This design does not rewrite those historical documents or derive a legacy identity schema.

Current boundaries remain: no tests or test compilation, service launches, database connections,
provisioning, migrations, API/browser checks, deployment or pipeline work. The original November 28
design was documentation-only. The November 29 continuation adds isolated library source but does
not execute its operations. No framework upgrades, runtime keys, users, clients or business tables
are created. Phase 1's mock payment flow and Phase 2's shell migrations remain unchanged.

Companion documents:

- `D:\Projects\CIB\latest product\docs\PHASE-3-IDENTITY-PERSISTENCE.md`
- `D:\Projects\CIB\latest product\docs\PHASE-3-IMPLEMENTATION-PLAN.md`

## 2. Ownership and protocol baseline

### Proposed decisions

| Area | Proposed baseline |
| --- | --- |
| Protocol implementation | Spring Security authorization-server support, using the existing Boot BOM |
| Service | One `identity-service`, package root `com.cib.identity`; current slice is a non-executable library |
| Identity data | New-product `cib_identity`; service-owned JDBC repositories and explicit transactions; current slice has UUID snapshots and read contracts only |
| Web grant | Authorization Code with PKCE S256, state and OIDC nonce; confidential client |
| Access token | Opaque reference token, checked online by each protected resource |
| Refresh token | Opaque rotating token; persistent family/reuse records, not replacement alone |
| ID token | Signed JWT for the OIDC client, never accepted as an API access token |
| Client authentication | Registered public keys with `private_key_jwt`; no secret in a browser/mobile bundle |
| Human authentication | Password plus enrolled second factor; incomplete MFA cannot issue a code or token |
| Default posture | No anonymous business routes, public enrollment, default users or generated startup secrets |

Spring's supported components include `RegisteredClientRepository`, `OAuth2AuthorizationService`,
consent storage and token generators; the framework supports both reference and self-contained
access tokens [S1]. Its default protocol configuration does not itself implement user authentication,
and OIDC must be explicitly enabled [S2]. We will use those extension points rather than invent OAuth
messages, signature encodings or a custom password grant. Examples in framework documentation are
not a production design and their in-memory repositories or sample credentials will not be copied.

Local inspection confirms Boot 4.1.3 manages Spring Security 7.1.3 and Spring Session 4.1.2. The
7.1 documentation was consulted; exact 7.1.3 binary/API compatibility remains to be compiled later.
The security-server starters were not present in the inspected local cache at 4.1.3. The scaffold
declares security-crypto 7.1.3 through the unchanged BOM; that artifact is also absent locally.
It does not declare a web-security, JPA or authorization-server starter. Resolve approved artifacts
at BOM versions; do not fall back to cached 7.0/6.x
or upgrade Boot. Java 25, Angular 22, Ionic 9 and Capacitor 8 stay pinned. No OpenTelemetry is added.

### Responsibility boundaries

- Framework filters own protocol parsing, client authentication, OAuth/OIDC responses and CSRF
  integration. Product policy must apply to every supported grant and not only to the login screen.
- Identity application services own credential state, MFA ceremonies, session validity, device
  association, recovery and revocation. Repositories own SQL, not security policy.
- A cryptographic adapter owns access to approved signing/encryption facilities, not account policy.
- Corporate-admin will own corporate membership and administrative assignments. Identity keeps only
  trusted subject/context references needed for authentication; no cross-schema reads or writes.
- Authorization-service retains limits, maker/checker and transaction authorization. Identity MFA
  never substitutes for an authorization snapshot or approval.
- A future browser BFF owns browser sessions and OAuth client behavior. It must not read identity
  tables directly. Its durable session/token store needs a separate ownership decision (see gate G7).

## 3. Login and client flows

Proposed first client: the future authenticated web BFF. It redirects the browser to identity-owned
login/MFA pages; Angular must not receive user passwords, refresh tokens or client private keys.
The existing mock BFF remains untouched until an explicitly separate integration slice.

```text
browser -> web client: start login; server retains state/nonce/PKCE verifier
web client -> identity authorization endpoint: registered client, redirect URI, PKCE challenge
identity -> password verification -> restricted MFA ceremony -> completed MFA session
identity -> registered redirect: one-use authorization code
web client -> token endpoint: code + PKCE verifier + authenticated client
identity -> web client: opaque access/refresh tokens and validated-by-client signed ID token
resource server -> identity introspection: authenticated, audience-restricted active-state check
```

Proposed controls: exact registered redirect and post-logout URIs; no wildcards, fragments or open
redirects; explicit issuer independent of Host/forwarded headers; no discovery URLs supplied by users;
no implicit, password, device-code, token-exchange, dynamic-registration or public-client refresh grant
in the first slice. Mobile/native login is a later public-client/system-browser integration with its
own redirect, storage and proof-of-possession review, not a reuse of confidential-client secrets.
RFC 9700 provides the OAuth security baseline for PKCE, redirect handling and replay defenses [S3].

OIDC clients must validate issuer, audience, time, nonce and signature before establishing their own
session; `auth_time`, `acr` and `amr` must reflect actual authentication, not caller claims [S4]. Our
proposed `acr` values describe CIB methods, not certified NIST AAL levels. Unknown or unmet required
assurance requests fail rather than silently downgrade. Resource APIs never accept ID tokens.

Browser cookies must be host-only, Secure, HttpOnly and narrowly scoped. A proposed SameSite=Lax
flow uses top-level GET callbacks; another response mode requires CSRF/cookie review. Rotate session
IDs after password verification, MFA completion and privilege transitions. Bind the MFA ceremony to
the pre-authentication session and authorization request. Do not store live credentials in URLs,
localStorage, sessionStorage, service-worker caches, diagnostic logs or serialized exception text.
Keep CSRF enabled for login, factor enrollment, recovery and cookie-authenticated mutations; exempt
only protocol endpoints whose framework-defined protections replace browser CSRF handling.

Private-key client assertions require a fixed algorithm, registered key, short expiry, correct
issuer/subject/audience and a durable one-use `jti`. Client disablement blocks code issuance,
exchange, refresh and introspection. Authentication does not imply permission to inspect every
token: resource clients can introspect only their registered audiences. No arbitrary remote JWK fetch.

## 4. Credential design

**Proposed initial encoder:** Spring's versioned `PasswordEncoder` with PBKDF2-HMAC-SHA256,
600,000 iterations, a fresh 16-byte salt and a 256-bit derived key. Store encoder/version metadata
with the verifier so future changes can rehash on successful authentication without losing old
verification support. This choice avoids an additional Argon2 cryptographic provider in the first
slice; it is not a claim that PBKDF2 is universally preferable or that this runtime is FIPS validated.
OWASP prefers Argon2id generally and documents PBKDF2-HMAC-SHA256 at 600,000 iterations [S5].
Revisit the choice if the bank's provider policy requires it, before creating real credentials.

Spring supports adaptive password encoders and recommends calibration on actual hardware [S6].
No calibration or benchmark is authorized now. Do not silently reduce the proposed work factor to
meet latency. Bound concurrent hashing work and ingress before expensive verification; production
capacity and rate limits require measured approval. Never use plaintext, reversible password
encryption, unsalted general-purpose hashes or the framework's `{noop}` sample encoder.

Proposed password input policy: 15-128 Unicode code points after NFC normalization, no trimming,
no composition rules and no scheduled forced reset without a compromise/policy event. Bound raw
input before normalization/hashing; reject oversized input without truncation. Allow paste and
password managers. Check proposed passwords against a versioned local compromised/common-password
blocklist; never send passwords to an external lookup service. NIST's current guidance supports
blocklists, long passwords and avoiding arbitrary composition/periodic-change rules [S7]. These
proposals do not determine the bank's identity-proofing or regulatory requirements.

Store login identifiers separately from the immutable subject UUID. Proposed initial identifiers
are pre-provisioned ASCII names normalized consistently within a configured realm; email/phone
changes do not change a subject ID. A selected corporate context must come from a trusted mapping,
never a caller-supplied header or unchecked login field. No public self-registration or default admin.

Use uniform external failure messages for unknown, disabled and incorrect credentials. For unknown
users, perform bounded dummy verification after admission control; do not promise perfect timing
indistinguishability. Rate-limit by account, trusted network source and deployment capacity; retain
account counters across instances. Temporary backoff must not become permanent account lockout
controlled by an attacker. Do not log submitted names, passwords, token values or raw IP addresses.

Successful password verification creates only a restricted ceremony. Login finalization rechecks
principal status and credential version inside a transaction; a concurrent reset/disable invalidates
the earlier password result. Rehash uses compare-and-set so it cannot overwrite a concurrent reset.
Password change/reset increments an authentication epoch and revokes existing sessions/grants.

### Recovery and provisioning

No login-by-email-link, security questions, SMS-only reset, universal OTP or support override.
Initial enrollment requires a reviewed, out-of-band verified provisioning grant. Its high-entropy,
one-use secret is stored as a keyed digest and never printed in normal logs or seeded into SQL.
Possession alone is not a full login; password setup and factor enrollment complete before activation.

Generate recovery codes only after valid MFA enrollment and confirmation. Reveal them once; retain
keyed digests, not plaintext. Password plus an unused recovery code permits a restricted recovery
session, not a business token. Consume the code atomically; invalidate the compromised/replaced
factor and all sessions as appropriate, then require fresh enrollment and a new login. Losing both
credentials and recovery material requires the separately approved assisted proofing process.
Until a delivery/proofing implementation is approved, self-service forgot-password and assisted
recovery stay disabled; never simulate a successful recovery or reveal a reset secret in an API reply.

## 5. MFA, step-up and devices

Proposed development-first factor: password plus TOTP with a 30-second period, six digits,
SHA-1 interoperability profile and a narrowly bounded adjacent-step window. Algorithm/profile
acceptance requires security approval and an approved RFC 6238 implementation; no hand-written
TOTP algorithm. RFC 6238 covers the time-step mechanism and rejecting a second successful use
of the same OTP [S8]. Spring's one-time-token login feature is not evidence that TOTP enrollment,
seed custody or replay protection has been implemented [S9].

Store each TOTP seed using authenticated envelope encryption with a per-record data key, unique
nonce, key reference and associated data binding principal/factor/purpose/version. Keep the wrapping
key outside PostgreSQL. Enrollment creates PENDING state; disclose the provisioning material only
in the authenticated enrollment ceremony, with no caching or analytics. Activate only on successful
verification. Replacing a factor requires recent existing MFA or approved recovery, never just a
password. Expire/erase abandoned pending enrollment material.

Persist the last accepted time step and update it atomically with challenge consumption and session
completion. A time step cannot succeed twice across simultaneous requests, instances or challenges.
Track failed attempts at both challenge and principal/factor level so opening another challenge
does not reset the budget. Expiry, lockout, seed decryption failure and time uncertainty deny access.
An attempt counter must be committed even when authentication returns a failure response.

TOTP is not phishing-resistant [S7]. Proposed production privileged operations require approved
phishing-resistant WebAuthn credentials with user verification; no admin TOTP fallback. Validate
challenge, RP ID, origin and authenticator proof using supported libraries. WebAuthn credentials are
RP-scoped public-key credentials; a synced passkey must not be labeled proof of one physical device
[S10]. Hardware/attestation/sync policies and library compatibility remain explicit gates.

Do not infer device trust from IP, user agent, browser fingerprint or a caller's device ID. A device
record may track a login context, but it is not another authentication factor. Strong device binding
requires its own registered-key proof protocol and native/browser feasibility review. The initial
TOTP slice must label tracked devices as unverified, not advertise trusted-device bypass. Revoking
a tracked device invalidates all sessions explicitly associated with it; it does not identify every
physical-device session. Do not copy the legacy fingerprint model without privacy review.

Proposed sensitive-action gate: recent completed MFA for factor change, recovery-code regeneration,
client/key administration and security-state change. Step-up is scoped to a server-selected purpose,
principal, session and authorization request, expires, and is one-use where the action requires it.
Refresh does not renew MFA time. Transaction signing remains OQ-TXN-SEC-001 and is not implemented
by a generic OTP or a trusted `amr` header. Privileged administrative APIs remain disabled until
operator roles and proofing controls are separately defined; Phase 5 RBAC is not assumed available.

## 6. Token, session and revocation design

Reference access tokens allow resources to ask for current token state using RFC 7662 introspection
[S11]. Proposed initial policy: no positive active-result cache and no read replicas for these checks.
Evaluate token expiry, audience/scope, client status, principal epoch, session status/expiry, device
status and grant/family status on the primary store. Inactive returns only the protocol's inactive
response; unavailable infrastructure fails closed and never becomes anonymous authorization.

This provides revocation at a subsequent authoritative check after commit, not cancellation of an
already admitted request. Every protected service must enforce the check, not just the gateway.
Long-running/queued actions need their own authorization recheck; payments are outside this slice.
Availability and latency depend on identity; approve capacity before adopting online checks in live
traffic. Switching to offline JWT access validation would require a new revocation design, not
just changing the token-format setting.

Refresh tokens are bound to client, subject, corporate context, session, scopes and resource audience.
Rotation retains a family link and digests of consumed tokens to detect reuse; RFC 9700 describes this
relationship and family invalidation [S3]. Lock the family before transition; one token can create
only one successor. Reuse revokes the family and associated session, commits the security event,
and then returns `invalid_grant`. No automatic retry, benign-race exception or plaintext replay cache.
A response lost after commit requires reauthentication; the client must serialize refreshes across
its own concurrent requests. Database outage never falls back to in-memory grants.

RFC 7009 defines client token revocation separately from browser logout [S12]. Proposed CIB rules:
user logout revokes the selected identity session and its grants before reporting success; device
revocation affects associated sessions; account disable/password recovery invalidates all sessions
using the principal epoch. Clearing a browser cookie alone is not durable revocation. Authenticate
and authorize self-service ownership checks, conceal other users' identifiers, and make repeated
revocation safe. An identity outage can clear a local browser cookie but must report server-side
revocation as unconfirmed; the authoritative check remains fail-closed.

The future BFF's own durable session/token custody is not the identity session. Do not silently put
BFF tables in `cib_identity`, introduce Redis, or use a static in-memory token map for real operation.
Decide that store before web integration. The initial identity-server implementation can proceed
independently without changing any current mock routes or enabling a production client.

### Proposed development policy values, not production acceptance criteria

| Setting | Proposed value / constraint |
| --- | --- |
| Authorization code | 60 seconds; one redemption |
| Access token | 5 minutes; introspection still required |
| ID token | 5 minutes; client login assertion only |
| Identity session | 15-minute inactivity and 8-hour absolute lifetime; both enforced |
| Refresh family | Never beyond parent session absolute expiry; every refresh rotates |
| MFA/enrollment challenge | At most 5 minutes; five failed submissions maximum per challenge |
| Recent-MFA window | 5 minutes for listed sensitive actions; purpose-specific policy applies |
| Token/assertion clock tolerance | At most 30 seconds; does not extend database challenge deadlines |
| Rate budgets, retention, client count and capacity | Must be configured and reviewed; no fabricated throughput/retention promise |

Polling, introspection and scheduled refresh must not extend the identity inactivity deadline. A
successfully exchanged fresh authorization code based on interactive MFA sets the session activity
time for the first slice; no trust in arbitrary browser "activity" reports. These conservative rules
can require interactive reauthentication even in an active UI. Usability changes require a reviewed
server-validated activity mechanism, not silently unbounded sliding sessions.

## 7. Signing-key and encryption-key custody

Proposed signing profile: RS256 with a 3072-bit RSA key, explicit algorithm allowlist and random
unique `kid`. Use a supported encoder/signer adapter; no custom JWT construction. Sign ID tokens
and any enabled signed protocol artifacts; opaque access/refresh tokens are not JWTs. Separate
keys for identity signing, client assertions, data encryption and keyed token lookup/recovery digests.

Production signing keys must be non-exportable in the bank-approved KMS/HSM (OQ-KMS-001). A JCA/
PKCS#11 integration or remote signing adapter must be validated against the chosen provider; do
not assume framework `JWKSource` examples can directly use a remote private key. Public JWKS must
contain public verification parameters only, with no private fields or wrapping secrets.

For a later explicitly authorized local development run, a separately provisioned PKCS#12 file
outside source control may hold a stable development key. Restrict OS permissions and supply its
password through approved secret injection. No key generation on application startup, committed
keystore, shared test key or fallback from unavailable HSM to a local key. No files/keys generated now.

Proposed lifecycle: STAGED -> ACTIVE_SIGNING -> VERIFY_ONLY -> RETIRED, with COMPROMISED available
from any live state. Only one active signer per issuer/algorithm; activation is transactional metadata,
not an implicit newest-file rule. Publish staged public keys before signing; preserve previous public
keys for the maximum signed-artifact validation lifetime, clock tolerance and approved JWKS cache
window. Unknown `kid` triggers bounded refresh and then rejection, never arbitrary key retrieval.

A compromise requires more than JWKS removal: stop the signer, activate an independently approved
key, revoke affected sessions/grants, purge verifier caches and require reauthentication as needed.
Already-established relying-party sessions are not undone by deleting a public key. Record and
reconcile the incident; do not claim instantaneous fleet-wide revocation of signed artifacts.

Use authenticated envelope encryption for seeds and any recoverable server-side token material.
Metadata stores key IDs/versions and wrapped data keys, not clear master keys. Rotate wrapping keys
by rewrapping where the provider supports it; keep required decrypt-only versions until migration
and backup/retention policy allows removal. Digest-key rotation retains versioned lookup capability
for active/replay-retained handles; losing those keys must not bypass reuse detection. Key provider
failure denies issuance/decryption operations. Never log raw provider exceptions with sensitive data.

## 8. Failure, audit and security review boundary

Operational SLF4J logs retain fixed event codes, routes and correlation IDs, not tokens/PII. A separate
transactional security-event journal records minimal actor, target, action, UTC time, outcome and
correlation needed for investigation. Principal/session IDs are protected audit data, not public log
fields. IP/device metadata is minimized and access controlled under a pending retention/privacy policy.
The journal is not yet the later audit-service or an immutable WORM archive.

Success transitions and their security events commit together. A journal write failure prevents a
credential/factor/token state change from being reported successful. Denial counters and security
events commit independently of exception rendering. No Kafka/notification call occurs inside a
database transaction. A later delivery worker must reconcile events; no false notification receipt.

Before any real login: resolve cryptographic providers, complete the dependency/persistence gates,
review recovery and enrollment proofing, approve issuer/client registrations, and later obtain
permission for concurrency, protocol-conformance, penetration and runtime verification. Compilation
alone cannot establish security. Preserve the current disabled capability flags until the integration
and acceptance gates have actually been met.

## 9. Primary references

Consulted November 28, 2026. Product choices above are proposals; these references do not approve
the bank's policy. Links are recorded as reference text, not commands to execute.

- [S1] Spring Security 7.1, Core Model / Components:
  `https://docs.spring.io/spring-security/reference/7.1/servlet/oauth2/authorization-server/core-model-components.html`
- [S2] Spring Security 7.1, Configuration Model:
  `https://docs.spring.io/spring-security/reference/7.1/servlet/oauth2/authorization-server/configuration-model.html`
- [S3] IETF RFC 9700, OAuth 2.0 Security Best Current Practice:
  `https://www.rfc-editor.org/rfc/rfc9700.html`
- [S4] OpenID Connect Core 1.0, errata set 2:
  `https://openid.net/specs/openid-connect-core-1_0.html`
- [S5] OWASP Password Storage Cheat Sheet:
  `https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html`
- [S6] Spring Security 7.1, Password Storage:
  `https://docs.spring.io/spring-security/reference/7.1/features/authentication/password-storage.html`
- [S7] NIST SP 800-63B-4, Authentication and Authenticator Management:
  `https://pages.nist.gov/800-63-4/sp800-63b/authenticators/`
- [S8] IETF RFC 6238, TOTP:
  `https://www.rfc-editor.org/rfc/rfc6238`
- [S9] Spring Security 7.1, Multi-Factor Authentication:
  `https://docs.spring.io/spring-security/reference/7.1/servlet/authentication/mfa.html`
- [S10] W3C Web Authentication Level 3:
  `https://www.w3.org/TR/webauthn-3/`
- [S11] IETF RFC 7662, Token Introspection:
  `https://www.rfc-editor.org/rfc/rfc7662`
- [S12] IETF RFC 7009, Token Revocation:
  `https://www.rfc-editor.org/rfc/rfc7009.html`
