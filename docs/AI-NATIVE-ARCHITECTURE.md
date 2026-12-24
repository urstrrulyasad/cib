# Local-LLM treasury architecture

The model is a replaceable, untrusted interpreter—not the bank's system of record, authorization engine, sanctions service, forecasting model, or decision-maker.

```mermaid
flowchart TD
  U["Demo user: home / payments / approvals / assistant"] --> UI["React corporate workspace"]
  UI --> BFF["Express API / BFF: bounded JSON, demo session and tenant checks"]
  BFF --> AP["Read-only assistant or text draft extraction"]
  AP --> ACL["Active membership, feature flags, account entitlements"]
  ACL --> LLM["Loopback Ollama / pretrained Qwen3 8B: classify question or extract draft JSON"]
  LLM --> V["Schema, bounds and evidence checks; reject invalid output"]
  ACL --> D["Server-owned domain data and deterministic calculations"]
  V --> D
  D --> R["Grounded summary or unsubmitted draft"]
  R --> UI
  UI --> M["Explicit maker submission (separate HTTP route)"]
  M --> P["Payment validation, entitlement, risk indicators, idempotency"]
  P --> A["Simulated maker-checker approval engine"]
  A --> S["Synthetic ledger / clearing adapter"]
  D --> S0["Current balances, approvals, payments, currencies"]
```

There is **no model-to-payment, approval, user-management or clearing path**. Chat sends the user question only (not workspace records or history) to the model for intent extraction. The deterministic server chooses an allowed read operation and computes its own answer using entitled account data. Text extraction sends the supplied instruction; do not include real personal or bank information. Extraction is constrained and checks amount/account evidence in source text; it is not semantic verification of every field. Operator must inspect all fields. Rules mode works without a model; a configured unavailable/malformed model returns a safe error, not a pretend success.

## API contract

All assistant routes require a demo BFF bearer token obtained from POST `/api/bff/v1/session/issue` with synthetic corporate and actor IDs. It is not real authentication.

| Endpoint (POST at /api/cib/v1/ai/) | Behavior |
|---|---|
| copilot | message (max 2,000 chars) -> reply, reviewed read-operation labels, empty draft proposals |
| copilot/stream | Same completed safe reply using SSE events (not token-by-token generation) |
| parse-payment | text (max 4,000 chars) -> unsubmitted draft, manual-review warnings or 4xx/503 |
| screen-payment | entitled source account, amount, corridor, beneficiary -> illustrative risk indicators; no sanctions clearance |
| predict-sweeps | legacy path/response shape: as-of available cash in seeded USD equivalent; no forecast/proposals |
| screen-trade | demo document review checklist, no documentary or compliance certification |

## Threat model and controls

| Threat | Implemented defense in the demo | Remaining production action |
|---|---|---|
| Prompt injection / tool abuse | Fixed intents, output validation, no LLM tools or transaction access | Model adversarial multilingual evaluation, isolated inference network |
| Cross-company data leakage | Demo token scope, conflict rejection, explicit account links for assistant, no implicit physical account access | Real OIDC/MFA, trusted sessions, tenant/row-level checks on every module and export (legacy workspace contains corporate-wide data) |
| Hallucinated amount or beneficiary | Require numeric and account reference evidence, limits, currency and entitlement; user review | Locale-aware structured extraction, beneficiary verification, model benchmark and manual confirmation |
| Forged review decision | Ignore browser risk scores, compute demo review on server, stored hit denial and approved beneficiary consistency | Bank-authoritative sanctions/AML, fraud engine, policy and step-up |
| Remote model/egress | Only explicit loopback HTTP origin, no redirects, no cloud fallback, cap input/output and concurrency, 18-second timeout | Firewall / isolate local server, verified model digests, deny cloud egress, infrastructure security and capacity |
| Replay and duplicate approval | Existing scoped idempotency, amount/beneficiary checks, maker cannot approve/reject own request | Durable transaction/outbox, concurrent load tests, HSM keys and external controls |
| Logging and sensitive data | No automatic account records sent for intent classification, no prompts logged by adapter, generic provider errors | Data inventory, consent, retention, model process logs, DLP, encryption, security audit and data residency |

Local mode supports a pre-trained model via Ollama's [chat/structured output API](https://docs.ollama.com/capabilities/structured-outputs). Neither model training nor fine-tuning is required. The model can be replaced by another locally installed compatible model after testing with the same contracts. Pin approved version/model digest in actual deployments. Never entrust funds or regulatory obligations to generative text.

## Authenticated pilot

See [the optional authenticated pilot architecture](AUTHENTICATED-PILOT.md). It enables external OIDC integration, explicit route restrictions and synthetic checkpoint persistence; it does not upgrade the entire historical demo into a production banking system.

## Operational and production gates

The Express implementation runs with synthetic selected personas, in-memory business data and a SQLite feature flag database. Identity scaffolds do not secure the demo BFF issuance or all non-assistant routes (some legacy routes allow identity headers). Even the synthetic approval and sanctions indicators are not bank-grade. Keep the application on loopback. The Java/Spring service definitions are retained as a future migration path, not running in this process.

Before pilot: enforce real identity across all paths, least privilege, account and tenant data scopes including reports, country-specific decimal accounting, immutable journal and durable idempotency, real bank rails, KYC/sanctions, approval policies and step-up, bank-approved localization and secure risk controls. Perform regulator and bank compliance review, independent penetration testing, HA/DR, load, failover and disaster testing, and evaluate the actual pretrained model against a labeled synthetic multilingual dataset. No model should be allowed to execute a financial instruction.
