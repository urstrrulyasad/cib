# Phase 3 - Identity persistence design and handover

Updated November 29, 2026. Product: `D:\Projects\CIB\latest product`.

## 1. Status and scope

**Design plus inert Java contracts only.** No database connection, provisioning, migration,
repository execution, credential hashing or authentication operation is authorized in this pass.
The original design at `D:\Projects\CIB\latest product\docs\PHASE-3-IDENTITY-DESIGN.md`
remains the target: service-owned JDBC persistence, UUID subjects, versioned PBKDF2 verifiers,
encrypted MFA seed envelopes, opaque-token digests and atomic refresh-family rotation.

The final scaffold has no JPA mappings, persistence starter, JDBC driver, SQL or repository
implementation. Its immutable Java snapshots and read interfaces describe only a small part of
the target model. This document is not executable DDL or permission to activate those contracts.

The earlier JPA/Long/BCrypt draft is superseded. Its claims that V001 was absent, JPA repositories
were generated at compile time and BCrypt used 600,000 iterations were incorrect. The proposed
600,000 iterations belong to PBKDF2-HMAC-SHA256, not BCrypt. No real credentials were created.

## 2. Verified schema ownership

The catalog at
`D:\Projects\CIB\latest product\backend\database-foundation\src\main\resources\schema-catalog.csv`
already maps `identity-service` to `cib_identity`. Do not add a second mapping. The existing file
`D:\Projects\CIB\latest product\backend\database-foundation\src\main\resources\db\foundation\postgresql\cib_identity\V001__schema_foundation.sql`
revokes PUBLIC schema privileges and sets a shell-only comment. It creates no business tables.

The separately reviewed bootstrap source is
`D:\Projects\CIB\latest product\backend\database-foundation\bootstrap\local-new-database.sql`.
It specifies `cib_identity_migrator` as the schema owner, initially NOLOGIN with no password.
The database grant is CONNECT, not CREATE/TEMPORARY. Ownership gives control over its own schema;
it is not database-wide authority or an application runtime grant. No bootstrap was run here.

The guard rejects database ownership, database CREATE/TEMPORARY, unsafe role attributes,
memberships, wrong ownership, cross-schema privileges and non-foundation objects. Future runtime
credentials must be distinct from the migrator and receive only reviewed identity DML privileges.
The BFF, corporate-admin and authorization-service do not read or modify identity tables directly.
Corporate membership, transaction approval and the BFF's own session store have separate owners.

## 3. Current Java contracts, not installed tables

Sources are under `D:\Projects\CIB\latest product\backend\identity-service\src\main\java\com\cib\identity`.

| Snapshot | Represented metadata | Explicit limitation |
| --- | --- | --- |
| User | UUID subject, realm, canonical login identifier, versioned password verifier, lifecycle status, credential version, authentication epoch, row version | No provisioning, hash validation, account mutation or realm policy implemented |
| MfaCredential | UUID factor and subject, PENDING/ACTIVE/REVOKED state, ciphertext, wrapped data key, nonce, wrapping-key reference, algorithm/envelope version, accepted time step, row version | No crypto provider, authenticated-data encoding, enrollment, decryption or replay-protected transition |
| Session | UUID session/subject/device reference, keyed handle digest and key reference, authentication epoch, status, creation/idle/absolute expiry, row version | No session creation, clock check, activity extension, revocation or grant storage |

Records perform limited null/version/expiry-order checks; constructing one does not validate
cryptographic material or authorize a state transition. Encoded envelope values are not plaintext
seed fields. Encoding alone is not encryption. Digest inputs must not be replaced by raw tokens.
Sensitive components carry JsonIgnore and all three toString methods redact their contents.
These are internal snapshots, never controller responses or a credential-serialization contract.

UserRepository exposes Optional lookups by UUID and canonical realm/login pair. MfaCredentialRepository
exposes Optional factor lookup and subject-factor inventory. Neither extends Spring Data nor has a
bean, generated proxy, mutation method or JDBC implementation. Atomic writes must be designed as
explicit service-owned transactions, not assembled from independent generic save calls.

## 4. Proposed persistence families

Logical names below are a review inventory, not final physical DDL. All identity references are
UUIDs; version/epoch/counter fields are nonnegative integers and instants use UTC semantics.

| Logical family | Minimum proposed ownership and constraints |
| --- | --- |
| Principals and login identifiers | Stable subject UUID; canonical realm/login uniqueness; lifecycle state, credential version and authentication epoch; no duplicated MFA boolean/seed |
| Credential verifiers | Versioned PBKDF2 encoding and policy metadata; compare-and-set rehash; no passwords, reversible password encryption or default accounts |
| Factors and challenges | Encrypted seed envelope bound to subject/factor/purpose/version; confirmation state; challenge purpose, expiry, budget and atomic consumption; factor-level replay/attempt state |
| Provisioning and recovery | Versioned keyed digests of single-use grants/codes; expiry/consumption and authorized proofing; no self-registration or recovery bypass |
| Devices and sessions | Unverified device tracking; trusted subject/context binding; idle/absolute expiry, principal epoch and revocation state; refresh does not update MFA time |
| Registered clients, authorizations and consents | Supported framework extension points; approved audiences/scopes/redirects/keys; opaque access-token lookup and code/PKCE state |
| Refresh families and token usage | Family locking, consumed-token digests retained for replay detection, one successor, family/session revocation on reuse |
| Key metadata and security journal | Provider references and lifecycle only, no signing private key; transactional success/failure security-event records and later controlled delivery |

Foreign keys remain within `cib_identity`; no cross-schema joins or assumptions about legacy IDs.
Indexes, nullability, uniqueness, retention, partitioning and provider representation require a
reviewed physical design. The three snapshots do not implement this full inventory. Do not copy
framework example SQL without reviewing token storage, secret disclosure and revocation semantics.

## 5. Transaction invariants for later implementation

1. Principal state, credential version and authentication epoch are rechecked at login finalization.
   Password-only verification cannot create a completed login, code or token. Rehash is compare-and-set.
2. Factor activation requires proof. OTP time-step advancement, challenge consumption, session
   completion and the security event must be atomic; parallel successful use cannot occur twice.
3. Failed-attempt counters and denial events must commit even when the request returns an error.
   A generic exception that rolls back the whole transaction must not erase a failed attempt.
4. Refresh rotation locks its family; consumed-token evidence survives replacement. Reuse revokes
   the family/session and commits the event before returning failure. No cached successful retry.
5. Single-use provisioning/recovery grants are consumed atomically. Reset/disable revokes sessions
   through the principal epoch; recovery sessions cannot issue business tokens.
6. Introspection evaluates authoritative token, client, principal, session and family state.
   Database/provider unavailability denies access; no positive cache, replica or in-memory fallback
   is authorized by this design. Revocation does not cancel a request already admitted.
7. Success-state changes and security journal entries commit together. No external messaging,
   notification or KMS/network call is assumed to participate in a database transaction.

These are required future invariants, not behavior tested or implemented by the scaffold.

## 6. Phase 2 migration handover

Source review of `D:\Projects\CIB\latest product\backend\database-foundation\src\main\java\com\cib\database\DatabaseFoundation.java`
confirms target version 1, a per-schema location and disabled clean/baseline/schema creation.
`D:\Projects\CIB\latest product\backend\database-foundation\src\main\java\com\cib\database\GuardedDataSource.java`
rejects business objects and history other than the one successful foundation V001. Therefore:

- Preserve V001's name, bytes and applied history. Do not replace it with business DDL or invent a
  second V001. Do not clean, repair, baseline, adopt foreign history or loosen the Phase 2 guard.
- A future reviewed identity migrator must explicitly take responsibility for an already-provisioned
  identity schema. Review how it resolves the unchanged V001 with its original checksum and later
  forward migrations. Adding V002 to the foundation directory alone does not authorize or enable it.
- Define the existing-shell versus fresh-install preflight, history validation, upgrade permissions,
  rollback/recovery procedure and execution authorization before supplying business SQL.
- Do not point Flyway at the common root of all sixteen V001 directories. Keep identity migrations
  and credentials separate from other services and from normal application startup.
- SchemaCatalog SHA-256 fingerprints source bytes. It is not Flyway's migration checksum or evidence
  that PostgreSQL has parsed or applied anything. Hibernate automatic schema generation is not used.

## 7. Exclusions and acceptance checklist

- [x] Existing catalog, bootstrap, shell SQL and foundation guard kept unchanged.
- [x] JDBC/UUID ownership and PBKDF2 policy restored; no JPA/Long fallback retained.
- [x] No datasource URL, key material, SQL, startup hook, persistence adapter or enabled authentication.
- [ ] Physical schema and migration handover approved, including grants, constraints and indexes.
- [ ] Crypto providers, provisioning/proofing, retention, recovery and security journal approved.
- [ ] Protocol repositories and atomic concurrent state transitions implemented and reviewed.
- [ ] Exact pinned dependency graph compiled successfully; see implementation evidence for blocker.
- [ ] Separate authorization for runtime, database, migration, concurrency and protocol verification.

No statement in this document grants that later authorization. Verification results are maintained
in `D:\Projects\CIB\latest product\docs\PHASE-3-IMPLEMENTATION-PLAN.md`.
