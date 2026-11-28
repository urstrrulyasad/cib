# CIB Corporate Banking application

Application root: `D:\Projects\CIB\latest product\frontend\corporate-banking-app`.
This Angular 22 / Ionic 9 web shell uses Capacitor 8 configuration with application ID
`com.cib.channel`. No native Android/iOS projects or device authentication are included.

## Routes and responsibilities

- `/`: informational foundation status through `PlatformApi`.
- `/demo`: opt-in local payment simulator through feature-scoped `DemoPaymentApi`.
- Page components own forms and view state. API services own HTTP calls and seven-second
  response timeouts. Subscriptions use component-destruction cleanup.
- The HTTP interceptor attaches a fresh diagnostic UUID only to relative `/api/` requests.
  The backend supplies the ID if the browser cannot. It never adds credentials.
- Safe error text and correlation references are formatted centrally; error bodies are not
  rendered as HTML and raw exception messages are not displayed.
- Global/bootstrap errors emit fixed browser diagnostic events, not raw Error/response objects.
- Strict TypeScript and Angular templates are enabled. Component-specific Ionic imports keep
  page components lazy while retaining the existing dependency versions and bundle budget.

The demo is unauthenticated and in-memory. Use only aliases and sample amounts. It does not
move funds, enforce real maker-checker permissions or connect to country-specific rails.

## Manual retry behavior

Unchanged submission data uses the same idempotency key. After an uncertain response, fields
remain locked and the user can retry the original submission. The service sends captured JSON
bytes rather than a mutable form object. Checker/action are also retained while a decision is
uncertain; retry the same action or refresh the recorded payment state. A pending read does
not authorize a conflicting decision. Explicit new-payment reset is available after a terminal
result. No command uses automatic retry.

Keys are cryptographic UUIDs (`randomUUID` or `getRandomValues`), never timestamps. If secure
randomness is unavailable, no submission request is sent and the UI explains the local failure.

The key and pending decision exist only in page memory. Reloading or destroying the page can
lose them. Simulator restart loses server-side state. This is not durable financial recovery.

## Developer commands for later use

Formatting and strict production compilation passed on November 28, 2026. Tests, service launches
and browser/API checks remain paused. These commands are instructions for future local use:

```powershell
Set-Location -LiteralPath 'D:\Projects\CIB\latest product\frontend\corporate-banking-app'
npm ci
npm start -- --host 127.0.0.1
npm run format:check
npm run build
```

Use Node 22.22.3+ within 22.x and npm 10.x. Preserve the committed lockfile and framework baseline.
Production browser files are written to
`D:\Projects\CIB\latest product\frontend\corporate-banking-app\dist\corporate-banking-app\browser`.
The existing 550 kB initial warning budget is retained, not increased to conceal a warning.

The dev proxy in `D:\Projects\CIB\latest product\frontend\corporate-banking-app\proxy.conf.json`
forwards `/api/**` to the BFF on port 8081. For the demo, both the BFF and simulator must use
the `mock` profile without `production`. The proxy is web-only, not native device connectivity.
The capability service also supports `mock`, without a database or JDBC credentials. Combined
mock/production profiles are rejected by shared application configuration.

API contract: `D:\Projects\CIB\latest product\docs\api\foundation.openapi.yaml`.
Local service instructions and limitations: `D:\Projects\CIB\latest product\README.md`.
There is no configured frontend unit/e2e suite in this foundation; do not use the removed
generated README's `ng test` or `ng e2e` instructions as evidence of a configured suite.