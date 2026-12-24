# CIB Nexus enterprise functional workspace

The original demo and legacy synthetic pilot are unchanged. The new `CIB_AUTH_MODE=enterprise` selects a separate React workspace connected only to the Java/PostgreSQL core through the BFF. There is no fall-through to demo banking endpoints. All functionality and data remain synthetic; no deployment, real customer data, live core banking, payment networks or licensing are assumed.

## Functional modules

- Account-level dashboard: available, held and ledger balances; entitlement-scoped payment activity.
- Individual payment review: actor-bound quote, explicit confirmation, idempotency, maker/checker, exact holds and ledger.
- Bulk CSV payment quoting and all-or-nothing submission for 1–30 rows from one account. Each payment then follows its own approval and clearing lifecycle. It is not WPS or a certified payroll file format.
- Synthetic FX corridors configured by operator; exact source and destination minor units, locked rate, deterministic rounding. The included AED/INR rate is illustrative, not market data; no external settlement.
- Account statement export, read-only CSV reconciliation, and deterministic cash planning (no forecast).
- Corporate administration: distinct administrator maker/checker roles, 24-hour governance requests for ordinary member onboarding/revocation/role, entitlements, beneficiaries and 1–5-checker high-value policies. Changes require independent administrator approval; administrator roles, trusted issuer and bank account setup remain operator-controlled.
- Assistant: trained local tiny banking-language model for navigation; factual summaries are fetched from the entitled Java API. Optional local pretrained model, no external inference or money authority.

## Local functional integration

Run the Java core with the database, OIDC resource audience, signed access token configuration and synthetic fixtures as described in [the Java guide](../enterprise/README.md). Provision the four admin subjects as well as ordinary members using the updated script. A trusted HTTPS OIDC provider must issue signed resource access JWTs with the same subject as the ID token, matching issuer, audience, access marker and MFA claims. Set a distinct browser OAuth client ID. The BFF uses a short-lived server-side session; the browser gets only a Secure, HttpOnly, SameSite cookie. It verifies request origin on POST and forwards only explicit allowlisted paths, a server-held access token, JSON and permitted idempotency key.

```dotenv
NODE_ENV=production
CIB_AUTH_MODE=enterprise
CIB_PUBLIC_ORIGIN=https://your-synthetic-portal.example.invalid
CIB_OIDC_ISSUER=https://your-test-identity.example.invalid/realms/cib
CIB_OIDC_CLIENT_ID=cib-portal
CIB_OIDC_CLIENT_SECRET=<inject locally>
CIB_OIDC_AUDIENCE=cib-enterprise-api
CIB_OIDC_REQUIRED_ACR=<sandbox MFA assurance>
CIB_ENTERPRISE_CORE_ORIGIN=http://127.0.0.1:8081
# Optional CIB_OIDC_RESOURCE=https://resource.example.invalid/
CIB_AI_PROVIDER=disabled
```

```bash
npm ci
npm run build
npm start
```

Use an isolated HTTPS lab origin for browser authentication. The test harness uses isolated ephemeral local HTTPS and generated test certificates/tokens only; there is no application login bypass. Functional testing is independent of deployment:

```bash
npm run lint
npm test
npm run build
npx playwright install chromium
cd enterprise
CIB_RUN_PORTAL_TEST=true mvn -B clean verify
```

The opt-in real browser harness requires Node 24, Chromium, OpenSSL, npm dependencies and compiled frontend; it starts the Java HTTP service with embedded actual PostgreSQL, inserts a test-only signed-token session into the BFF, and exercises browser → BFF → Java → database. It does not validate a live IdP or bank. The Node tests exercise a signed OIDC mock flow independently.

## Remaining functional scope

Complete authoritative account credits/reversals and bank-host reconciliation, transaction-bound authentication, bank administrator/corporate hierarchy controls and arbitrary entitlement/approval policy stages, real bank rails and ISO 20022/provider message contracts, regional payroll/WPS, direct debit/collections, virtual account credit lifecycle and trade/guarantee issuance, scheduled payments and liquidity sweeps. Existing demo implementations of those functions are not equivalent to verified enterprise workflows. The tiny model is not a general-purpose LLM; independently evaluate an approved pretrained model and security. Regional and regulatory validation is separate. No claim of completed production functionality, certification or deployment is made.
