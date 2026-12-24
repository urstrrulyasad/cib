# Verification and scope

The runnable root application was inspected and exercised in an isolated Linux workspace with Node 24.24.0, using synthetic seeded company/persona data. No real bank, customer data, external credentials, or financial transaction was involved.

The integration suite sends HTTP requests to Express on an ephemeral loopback port. Its fake Ollama server validates the request/response contract and injects malformed, adversarial and oversized responses. It does not measure model quality or test actual model weights.

## Observed results

- TypeScript compile check: passed.
- Backend integration and unit tests: **41/41 passed**.
- Production Vite build: passed.
- Browser smoke tests (desktop/mobile, navigation, assistant and treasury workbench): **6/6 passed**.
- npm audit: zero known vulnerabilities reported at scan time.

## Reproduce

```bash
npm ci
npm run lint
npm test
npm run build
npm audit --audit-level=high
npx playwright install chromium
npm run test:e2e
```

Coverage: company switching and scope; explicit account permissions; assistant auth and cross-tenant/actor rejection; rules-mode honesty; LLM payload privacy and safe failure; prompt injection and tool-call rejection; manually reviewable text extraction and evidence validation; document upload rejection; risk review not sanctions clearance; amount and beneficiary validation; server-owned risk review; duplicate payment replay and conflicting idempotency; maker separation; checker rejection/hold release; current cash and regional module reads; browser navigation, persona switch, assistant conversation reset, and mobile viewport.

The stock Chromium download was blocked in the execution environment; the browser smoke tests were executed with a temporary compatible headless Chromium from an npm package outside the repository. CI downloads normal Playwright Chromium.

## Authenticated pilot expansion

The new HTTP tests use a locally hosted synthetic OIDC provider with real RS256 signatures, JWKS, authorization code + PKCE exchange, nonce and state. They verify unknown/expired/forged tokens and lower ACR are rejected, session logout, scope and CSRF, storage rollback and reopening a persisted database, quote ownership, reconciliation, integer minor units, recent MFA and exact SHA payment settlement. The pilot browser UI test intercepts API requests to validate navigation, no persona picker, mobile Arabic RTL and explicit review-before-submit. The existing three demo browser tests still use the real local server. Actual third-party IdP interoperability and operational deployment are not tested.

## Treasury journal and workbench expansion

The added tests exercise checkpoint baseline migration, immutable journal triggers, startup tamper detection, atomic rollback on unexplained balances and an injected checkpoint write failure, exact minor-unit postings and successful/failed restart-safe sandbox clearing (including duplicate worker callbacks). Authenticated HTTP tests cover cross-tenant statement/journal access, scenario dates and precision, duplicate ERP references, maker role requirements and read-only fund invariance. CSV tests cover quoting, row limits and spreadsheet formula escaping. The new browser fixture covers cash planner, ERP preview-to-payment review, statement download, mobile overflow and no automatic payment submission. A separate default-demo browser test uses the real server for cash planning, ERP CSV file preview, exact source/beneficiary draft prefill and statement export. As before, pilot UI tests stub API responses; backend integration tests separately use real Express routes, SQLite and synthetic OIDC.

The optional `npm run test:llm` evaluates an actually installed local model with synthetic English and Arabic prompts; not run in this workspace because no Ollama runtime/model weights were available. It is not a quality benchmark.

## Limits and release gates

These are targeted regression, integration and smoke tests, not exhaustive coverage of every route, approval policy, jurisdiction, integration, browser or device. The Java 25 / Spring Boot services and historical frontend were not built or tested (no Maven/JDK 25 available). The actual Ollama runtime/model inference was not executed; no model-quality, language accuracy, latency, GPU, or load claims. No real bank rails, external identity provider tenants, performance, concurrency, failover, accessibility certification, regulatory assessment, or independent penetration test was performed. Dependency scanning checks published npm advisories at scan time, not application exploitability.

Do not deploy as an actual bank. See the architecture guide for security and production gates.
