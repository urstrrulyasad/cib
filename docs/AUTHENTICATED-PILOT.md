# CIB Nexus — authenticated synthetic pilot

**Not a bank deployment.** The default mode is unchanged: a loopback-only synthetic demonstration. The optional authenticated pilot mode has an external OIDC integration, a restricted API surface, durable local checkpoint storage and an independent bilingual workspace. It deliberately does not enable unreviewed legacy endpoints. No live payment rails, regulatory screening, actual bank ledger, or commercial readiness is claimed.

## Architecture

```mermaid
flowchart TD
    Browser["Browser: English / Arabic workspace"] --> TLS["Organization HTTPS reverse proxy"]
    TLS --> API["Loopback Express API"]
    API --> OIDC["OIDC client: PKCE, state, nonce, signed ID token, MFA ACR"]
    OIDC --> IDP["Organization identity provider"]
    OIDC --> MAP["Configured subject to synthetic company/member mapping"]
    MAP --> COOKIE["Secure HttpOnly short-lived session"]
    COOKIE --> POLICY["Explicit route allowlist, tenant and account entitlements"]
    POLICY --> PAY["Payment quote, review, maker submission"]
    POLICY --> APP["Checker approval: recent MFA"]
    POLICY --> RECON["Read-only statement matching"]
    POLICY --> AI["Local model: read-only assistant and unsubmitted drafts"]
    PAY --> DB["SQLite atomic checkpoint: data, holds, approvals, idempotency"]
    APP --> DB
    DB --> SIM["Synthetic clearing and journal"]
```

## Configure an organization identity provider

Register a **confidential** OpenID Connect web client with Authorization Code flow, PKCE (S256), RS256 signed ID tokens, client secret basic authentication and the exact redirect URI:

```text
https://cib-pilot.example.invalid/api/auth/v1/callback
```

Use an actual HTTPS origin controlled by your organization instead of the placeholder. Configure the IdP to require MFA and emit its exact bank-approved authentication assurance class (ACR), nonce, auth_time, issuer, audience and expiry claims. The app rejects lower or missing assurance. The provider advertises S256, uses its published JWKS and must be reachable via HTTPS. No IdP credentials are embedded in code or the browser.

Use an operator-controlled mapping file outside the source tree, accessible only to the service account, e.g. `data/oidc-subjects.json` with chmod 600. Map actual **opaque issuer subject values** to unique seeded demo persona IDs. Do not use emails or caller-asserted claims as role identifiers.

```json
[
  {"subject":"replace-with-test-maker-sub","corporateId":"corp-gulf","actorId":"usr-maker-1"},
  {"subject":"replace-with-test-checker-sub","corporateId":"corp-gulf","actorId":"usr-checker-1"},
  {"subject":"replace-with-test-asia-sub","corporateId":"corp-asia","actorId":"usr-sg-maker"}
]
```

Configuration (inject secrets via a secret manager, never commit real credentials):

```dotenv
NODE_ENV=production
CIB_AUTH_MODE=oidc
CIB_DEMO_BIND_ALL=false
CIB_PUBLIC_ORIGIN=https://cib-pilot.example.invalid
CIB_OIDC_ISSUER=https://identity.example.invalid/realms/cib
CIB_OIDC_CLIENT_ID=cib-pilot
CIB_OIDC_CLIENT_SECRET=replace-via-secret-manager
CIB_OIDC_REQUIRED_ACR=replace-with-exact-idp-mfa-acr
CIB_OIDC_MAPPING_FILE=./data/oidc-subjects.json
CIB_STATE_DB_PATH=./data/pilot-state.db
CIB_APPROVAL_SIGNING_SECRET=replace-with-stable-strong-random-secret
CIB_AI_PROVIDER=disabled
```

Run `npm ci`, `npm run build` and `npm start`. Terminate TLS at a trusted reverse proxy serving the configured exact public origin and forward only to the single loopback process; do not expose port 3000. Add organization-approved TLS, host validation, security headers, no query logging on auth callbacks, upstream timeouts and access controls at the proxy. Authenticated pilot will not start in development mode, without a configured durable DB, a strong stable approval signing secret or valid OIDC configuration. The server requests recent authentication; submitting or deciding payments requires MFA auth_time within 5 minutes. Sessions expire at the earlier of 15 minutes or the ID token expiry and are held only on the server; logout revokes the local session, not the IdP SSO session. No persona switching is available. Real transaction-bound step-up and IdP back-channel logout are future integrations.

## Supported pilot features

- Home: explicitly entitled accounts and balances, scoped payment activity.
- Payments: approved synthetic beneficiaries only, account entitlement, quote bound to its actor/account/amount/fee mode, one successful use, review screen, stable idempotency key. Maker submission does not settle a payment.
- Approvals: payment-domain only, account visibility and approval entitlement for approval **and rejection**, maker separation, current stage and limit checks. Additional controls are required before real transactions.
- Reconciliation: paste up to 200 synthetic CSV records with exact header `reference,direction,amount,currency`. Select the source account, then review MATCHED, UNMATCHED or AMBIGUOUS. Duplicate rows and duplicate candidate entries are ambiguous. No entries are posted, overwritten or marked settled.
- Treasury workbench: [cash scenarios, ERP review, statements and journal](TREASURY-WORKBENCH.md), including downloadable CSV templates.
- Assistant: read-only grounded question answers; optional local model extracts unsubmitted payment drafts. Operator selects the beneficiary and verifies all fields. The model is not authoritative.
- Market catalogue: country, currency, locale and currency minor precision. Target rail labels represent planning only; actual integrations are not enabled.
- English/Arabic UI: pilot interface including RTL switch. Server data and errors may remain English; translations are not a bank-reviewed localization.

## Durability and money controls

The pilot database is single-writer SQLite with WAL and FULL synchronous mode. The explicit domain snapshot includes payments, account holds, approval decisions, ledger records, audit events, quotes, idempotency and simulated outbox data. Synchronous JSON commands checkpoint before acknowledging success. A failed command restores the earlier in-memory snapshot; storage revision mismatch blocks further writes. The startup/periodic payment-only expiry sweep and synthetic clearing worker also checkpoint state. Each post-baseline revision includes hash-linked, balanced source-currency posting events, with account-delta validation. Historical seeds are explicitly a baseline.

Use a dedicated persistent local volume, a single instance, restricted filesystem permissions, encrypted disk, backup and tested restore. The checkpoint and control-account journal are committed atomically and verified at startup. The journal is append-only at the SQL trigger level; this is still not a production general ledger, independently anchored audit history, or protection from a privileged database administrator. It is not suitable for multi-instance workloads; no external side effects are allowed in checkpointed handlers. Session state is intentionally not persisted, and feature flags use a separate demo database. Do not combine old demo datasets with an authenticated pilot.

Payment-boundary validation converts decimal amounts to integer minor units (BHD/KWD/OMR: three; supported other currencies: two). Holds, quote fees, final payment debit and release use minor-unit arithmetic. Other legacy modules, FX spread/rate models, rounding and fees remain illustrative, not production pricing. SHA/OUR reserve the simulated source fee; BEN deducts it from beneficiary proceeds. Quotes never represent live exchange rates.

## Security and release boundaries

All legacy identity, open persona issuance, admin, trade, payroll, bill payment, direct clearing callback and operations routes are unavailable through the authenticated pilot allowlist. They remain usable only in the separate synthetic demo mode. The pilot UI exposes only supported tasks. This release does not implement external bank integration, production KYC/AML, complete ISO 20022 scheme certification, durable multi-writer ledger, real ERP connectivity, or production fraud monitoring. Reconciliation is local deterministic comparison; it is not SAP/Oracle integration. The cash planner is an explicit scenario calculator, not a predictive forecast. Document OCR is not claimed.

Before external deployment: independent security review and penetration test, IdP vendor interoperability (incl. MFA, token replay and logout), OIDC integration against the actual organization's test tenant, real bank APIs and sandbox certifications, fixed-decimal ledger, secrets lifecycle, system audit, HA/DR, performance and localized regulatory review.

References: [OpenID Connect authorization code grant library](https://github.com/panva/openid-client/blob/main/docs/functions/authorizationCodeGrant.md), [OWASP OAuth 2.0 security guidance](https://cheatsheetseries.owasp.org/cheatsheets/OAuth2_Cheat_Sheet.html), [ISO 4217 currency codes](https://www.iso.org/iso-4217-currency-codes.html).
