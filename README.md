# CIB Nexus — corporate banking workspace

An independent corporate internet banking **simulation** for Gulf and Asian treasury teams. Designed around everyday work: see cash, make payments, review approvals, manage liquidity and FX, track trade, reconcile activity, and ask a banking assistant.

**Do not use real customer information or credentials, connect this demo to a bank, or expose it publicly.** The selectable demo personas are not authenticated identities; the optional OIDC mode uses externally authenticated synthetic personas. Funds, rates, sanctions indicators, clearing and ledger records are synthetic. Most domain state resets on restart in the default demo; optional pilot mode has synthetic checkpoint storage. This is not a certified banking product.

## Enterprise Java banking core

A separately runnable **Java 21 / Spring Boot 4.1.4 + PostgreSQL 17** synthetic banking core is now available under [enterprise/](enterprise/README.md). It provides a relational payment lifecycle, signed-token identity, account-scoped entitlements, configured one-/two-checker authorization, immutable balanced control postings and a lock-safe synthetic outbox worker. The existing React/Express demo is still the executable portal; it has not been cut over to Java. See [enterprise production roadmap and release gates](docs/ENTERPRISE-PRODUCTION-ROADMAP.md) and [enterprise verification report](docs/ENTERPRISE-VERIFICATION.md).

## Quick start

Requires Node.js 24 LTS and npm. The root application is the executable demo (React/TypeScript + Express). The Java/Spring service scaffolds under `services/` are independent, not the runtime of this demo.

```bash
npm ci
cp .env.example .env
npm run dev
```

Open <http://127.0.0.1:3000>. Choose a demo company and persona; select Maker to initiate a simulated payment and Checker to review it. The dashboard separates cash, approvals and accounts; draft and review flows are distinct. Cash planner, ERP import and statement export are also accessible in the default demo without an IdP. The durable journal and asynchronous clearing worker are authenticated-pilot-only. The app binds loopback by default. Do not set `CIB_DEMO_BIND_ALL=true` on a shared or public network.

## Authenticated synthetic pilot (optional)

The restricted pilot provides external organization OIDC/MFA sign-in, a secure cookie session, account-scoped payments/approvals, atomic SQLite checkpoint and balanced payment journal, Gulf/Asia currency precision, asynchronous synthetic clearing, statements and reconciliation, a 30-day cash scenario planner and ERP CSV payment review, and a simpler English/Arabic workspace. It requires an authorized test IdP and HTTPS reverse proxy. See the [authenticated pilot setup and security boundaries](docs/AUTHENTICATED-PILOT.md) and [treasury workbench user guide](docs/TREASURY-WORKBENCH.md). The demo above is still the default; neither mode moves real money.

## Optional private pretrained language model

The assistant defaults to explicitly labeled rules-based summaries. Install [Ollama](https://ollama.com/download) on the **same trusted machine** and obtain a local model (default [Qwen3 8B](https://ollama.com/library/qwen3:8b), approximately 5.2 GB quantized download; hardware and model policy vary).

```bash
ollama pull qwen3:8b
ollama serve
```

If Ollama is already running, do not start another instance. Set in `.env`, then restart CIB:

```dotenv
CIB_AI_PROVIDER=ollama
CIB_OLLAMA_URL=http://127.0.0.1:11434
CIB_OLLAMA_MODEL=qwen3:8b
```

Run the optional **real local-model smoke evaluation** with `CIB_FEATURE_DB_PATH=:memory: npm run test:llm` after installing and configuring the model. It checks English and Arabic extraction, intent and safe failure; it is not part of normal CI.

Try “Show balances” or “What payments are waiting for approval?” in the assistant. On the Banking assistant page or Payments, paste a **synthetic** remittance instruction, for example:

> Pay AED 100 from AE to IN beneficiary Infosys Cloud Consulting Pvt account IN91ICIC0000192837 for Supplier invoice.

Review the extracted fields and select the debit account and beneficiary; submit separately if desired. No AI tool can move funds or approve a transaction. Models can be wrong. File ingestion, automatic sanctions clearance and AI cash forecasting are deliberately disabled. The endpoint must be loopback; configuring a local model is not proof of model availability or privacy. Use a locally installed model with egress blocked, verify model provenance/licensing and test it first.

## Verification

```bash
npm run lint
npm test
npm run build
npm audit --audit-level=high
npx playwright install chromium
npm run test:e2e
```

`npm start` serves the production bundle locally. `npm test` uses a mock local model endpoint, never a real bank or LLM. Browser tests start an independent process with an in-memory feature-flag database. GitHub Actions runs the same checks on changes. The legacy Java and Angular folders and compose files are retained as historical scaffolds, not a validated deployment.

## Documentation

- [Regional market research and roadmap](docs/MARKET-RESEARCH.md)
- [AI architecture, threat model and integration guide](docs/AI-NATIVE-ARCHITECTURE.md)
- [Treasury workbench, journal and synthetic clearing](docs/TREASURY-WORKBENCH.md)
- [Verification and limitations](docs/VERIFICATION.md)
- [Existing API designs and implementation plans](docs/)

The iCashpro, Straight2Bank and DBS IDEAL product capabilities are public market benchmarks, not copied proprietary implementations or designs. No affiliation or endorsement is claimed.

### Enterprise functional workspace and trained model

- [Enterprise functional workspace, local verification and remaining scope](docs/ENTERPRISE-FUNCTIONAL.md)
- [CIB Tiny Banking model card, weights and reproducible training](models/tiny-banking/README.md)
