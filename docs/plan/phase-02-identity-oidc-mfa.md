# Phase 2 — CIB Identity Service, OIDC, MFA & Session Governance

**Service**: `identity-service` (`cib_identity` schema)  
**Concurrency**: Java 25 Virtual Threads + Spring MVC + Spring Security 7 / Authorization Server + JDBC/Flyway

---

## 1. Functional Requirements

- **REQ-P2-001 (OIDC Authorization Server)**: Implements Authorization Code Flow with **PKCE S256**, `state`, and OIDC `nonce`. Implicit, Resource Owner Password, and public-client refresh grants are disabled.
- **REQ-P2-002 (Opaque Reference Access Tokens & Rotating Refresh)**: Access tokens are short-lived (5 min) opaque reference tokens validated via RFC 7662 introspection; refresh tokens rotate on every use with persistent token-family reuse detection (reuse immediately revokes the entire session family).
- **REQ-P2-003 (Multi-Factor Authentication)**: Supports TOTP (RFC 6238, 6-digit, 30s step, atomic replay-step lock) and phishing-resistant **WebAuthn / FIDO2 Passkeys** for corporate sign-in and privileged admin step-up.
- **REQ-P2-004 (Step-Up Transaction Authentication)**: High-value payments, approval matrix edits, and beneficiary activations require a purpose-bound, short-lived (5 min) step-up challenge (`acr`/`amr` verified on server; never trusted from client headers).
- **REQ-P2-005 (Device & Session Revocation)**: Users and Corporate Admins can inspect active login sessions/devices and trigger immediate server-side revocation (RFC 7009 + principal `auth_epoch` increment).

---

## 2. Persistence & Security Requirements (`cib_identity`)

- **REQ-P2-006 (Credential Custody)**: Passwords are encoded using Argon2id or PBKDF2-HMAC-SHA256 (600,000+ iterations, 16-byte random salt), 15–128 Unicode code points, checked against a local compromised-password blocklist.
- **REQ-P2-007 (Envelope Encryption for MFA Seeds)**: TOTP shared secrets are encrypted per-record using AES-256-GCM envelope encryption with KMS-backed wrapping keys outside PostgreSQL.
- **REQ-P2-008 (Signing Key Lifecycle)**: RSA-3072 / ECDSA signing keys follow `STAGED -> ACTIVE_SIGNING -> VERIFY_ONLY -> RETIRED` (or `COMPROMISED`) with explicit `kid` rotation via JWKS.
- **REQ-P2-009 (Uniform Auth Failure & Rate Limiting)**: Unknown user, bad password, and locked account return identical uniform error responses with bounded dummy hashing and distributed rate limiting.

---

## 3. Acceptance Criteria

1. Reusing any already-redeemed refresh token immediately invalidates the entire token family and active session.
2. Incomplete MFA sessions cannot exchange authorization codes or call any business API.
3. All authentication transitions (login, MFA enrollment, step-up, logout, lockout) commit atomically alongside a `security_events` journal row.
