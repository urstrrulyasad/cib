# Phase 9 — AI Intelligence Platform (4 Gemini AI Engines)

**Service**: `cib-ai-intelligence` (Spring WebFlux Reactive + `@google/genai` / Gemini API)  
**Concurrency**: Non-blocking WebFlux reactive streams (`Flux<ServerSentEvent>`) + bounded async orchestration  
**Key Differentiator**: Turns CIB Nexus from a passive ledger portal into an autonomous, explainable corporate treasury copilot.

---

## 1. Engine 1 — Conversational Treasury & Cashflow Copilot

- **REQ-P9-001 (Grounded Tool-Calling Chat)**: Uses Gemini `FunctionDeclaration` tools bound strictly to the authenticated user's `corporateId` and entitled accounts—querying live balances, pending maker-checker approvals, FX rates, and recent payments.
- **REQ-P9-002 (Streaming Responses)**: Streams answers via Server-Sent Events (SSE) in WebFlux for low-latency executive Q&A (*"What is our consolidated USD liquidity?"*, *"Explain why payment #402 was flagged"*, *"Summarize pending approvals over 50k"*).
- **REQ-P9-003 (Zero Hallucinated Execution)**: The Copilot can *draft* payment or sweep proposals for user review, but can never bypass Maker-Checker or execute funds movement autonomously.

---

## 2. Engine 2 — Natural-Language Payment & Invoice Parsing

- **REQ-P9-004 (Unstructured-to-Structured Extraction)**: Accepts pasted remittance emails, chat instructions, or uploaded invoice images/PDFs (`inlineData`) and uses Gemini `responseSchema` structured JSON output to populate `fromCountry`, `toCountry`, `currency`, `amount`, `beneficiaryName`, `beneficiaryIban`, `type`, `purpose`, and extraction `confidence` + `warnings`.
- **REQ-P9-005 (Human-in-the-Loop Verification)**: Extracted fields highlight low-confidence items so the Maker verifies before generating an `Idempotency-Key` and submitting.

---

## 3. Engine 3 — AI Fraud, Anomaly & Sanctions Screening

- **REQ-P9-006 (Pre-Queue Risk Dossier)**: Evaluates every payment/trade instruction against corporate historical baselines (typical corridor, amount deviation, velocity spikes, weekend/off-hours anomalies, sanctions/PEP keyword heuristics, high-risk beneficiary mismatches).
- **REQ-P9-007 (Explainable Structured Scoring)**: Outputs deterministic `responseSchema` JSON (`riskScore: 0–100`, `riskLevel: LOW | MEDIUM | HIGH | CRITICAL`, `sanctionsStatus: CLEAR | REVIEW | HIT`, `flags[]`, `summaryRationale`) persisted alongside the payment for the Checker's review.

---

## 4. Engine 4 — Predictive Liquidity & FX Sweeping

- **REQ-P9-008 (30-Day Cashflow & Idle Cash Analysis)**: Analyzes multi-currency balances, scheduled payables, and FX rates to forecast cash gaps and idle surplus across Gulf/India/Asia accounts.
- **REQ-P9-009 (Actionable Sweep & Hedging Proposals)**: Generates structured sweep recommendations (`sourceAccount`, `targetAccount`, `recommendedAmount`, `currency`, `estimatedYieldOrFxSavings`, `rationale`) that convert into `PENDING_APPROVAL` sweep instructions with one click.

---

## 5. Security & API Boundaries

- **REQ-P9-010 (Server-Side Key & Tenant Context)**: Gemini API keys exist solely in server-side secret configuration (`GEMINI_API_KEY`). Prompts only include records belonging to the authenticated caller's verified `corporateId`.
- **REQ-P9-011 (Explicit Error Transparency)**: Upstream AI quota, key, or timeout errors propagate as sanitized `application/problem+json` responses; never substitute fake hardcoded AI outputs.
