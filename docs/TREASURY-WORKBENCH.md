# Treasury workbench and synthetic payment control journal

This guide covers synthetic-data banking. The cash planner, ERP import preview and statement export also work in the default loopback demo with a synthetic persona session. The durable journal and restart-safe asynchronous clearing require the **authenticated pilot**. See [setup](AUTHENTICATED-PILOT.md). Do not use live payment instructions, customer data or connect production banking infrastructure.

## Workflow and architecture

```mermaid
flowchart LR
  U[Corporate maker] --> W[English / Arabic workbench]
  W --> ERP[ERP CSV validation]
  ERP --> Q[Explicit quote and review]
  W --> Q
  Q --> MFA[Recent OIDC MFA + entitlement]
  MFA --> R[Reserve source funds]
  C[Independent checker] --> A[Approval engine]
  R --> A
  A -->|Reject or expire| REL[Release reservation]
  A -->|Final signed decision| O[Pending synthetic clearing]
  O --> S[Internal clearing worker]
  S -->|Success| L[Settle and write statement]
  S -->|Failure| REL
  R --> J[Atomic checkpoint and balanced journal]
  REL --> J
  L --> J
  O --> J
  W --> T[Read-only 30-day cash scenario]
  J --> ST[Entitled statement and journal views]
  W --> AI[Local model: classification / draft only]
  AI --> Q
```

### Cash planner

Select an entitled debit/balance account. Click **Use sample**, choose a local CSV, or paste a CSV with the header:

```csv
date,direction,amount
2026-12-24,IN,150000.00
2026-12-25,OUT,75000.00
```

Replace dates with dates in the current 30 UTC calendar-day window. Each row uses the selected account's currency; the opening balance is its current **available** balance, so existing holds are not deducted again. Do not enter the same existing reserved obligation again. The engine sums user-provided receipts and outflows by day in integer minor units, then computes daily closing balances, the minimum and first negative day. It assumes no other movements, interest, new fees or FX. There is no seasonal forecast or model prediction; it is a deterministic what-if tool.

### ERP payment review

Select **ERP import**, expand the reference list for entitled source accounts and approved synthetic beneficiaries, and use the downloadable CSV template:

```csv
reference,accountId,beneficiaryId,amount,purpose
INV-001,acc-ae-ops,ben-gulf-1,100.00,Synthetic invoice
```

Choose a CSV file up to 25 KB (parsed locally in the browser), or paste up to 100 rows, including quoted CSV cells if needed. Only makers with debit and view rights can prepare rows. Invalid amounts, duplicates (case-insensitive within the current file), unknown/foreign accounts and beneficiaries, missing purpose and insufficient principal are rejected per row. No new payment, quote or funds reservation is created. **READY is not approval** and does not reserve funds; fees, current balances and quote eligibility are checked on subsequent review. Choose **Review payment** for a valid row; the payment form is populated but a separate quote and explicit confirmation are required, followed by independent maker-checker approval. The ERP reference is a preview identifier, not persistent global deduplication. This is not unattended bulk submission, a SAP/Oracle connector or a live payment-file integration.

### Review, clear, reconcile

1. Submit a quoted payment using an existing approved synthetic beneficiary and recent MFA. Funds move from available to reserved.
2. An entitled independent checker completes the applicable approval stages. Final approval creates an illustrative CBA posting and changes the payment to `SENT_TO_CBA`. No ledger debit yet.
3. The in-process synthetic clearing worker runs every two seconds, selects up to ten pending instructions older than 1.5 seconds, verifies final approval and pending posting, and applies a deterministic `SIM-LOCAL-...` or `SIM-CROSS-...` reference. It has no network connectivity and does not represent any scheme's acknowledgement. The UI Refresh button reloads the status.
4. Settlement reduces reserved and ledger balances once, creates the debit statement entry, and moves the posting to MATCHED. Failure releases the reservation without a debit. Failure injection is a test-only function argument, never a web API. A verification error pauses the worker until operator review and restart.
5. **Statements** loads latest 500 entries plus up to 200 new scoped journal events. Export CSV in the reconciliation header format; paste at most 200 rows into Reconciliation per check. The export quotes cells and prefixes formula-like values to prevent spreadsheet formula interpretation. Such specially escaped references may require manual review instead of exact match.

### Journal accounting

`banking_checkpoint` and `banking_revisions` commit in one SQLite transaction, with optimistic revision checks. Each event balances in its source currency using control-account debit/credit legs in integer minor units. This is a reservation/settlement control journal, not a bank's statutory general ledger.

| Transition | Debit | Credit | Available | Hold | Ledger |
|---|---|---|---|---|---|
| RESERVE | Available | Reserved | −total | +total | unchanged |
| RELEASE | Reserved | Available | +total | −total | unchanged |
| SETTLE | Reserved | Synthetic clearing and fee | unchanged | −total | −total |

OUR/SHA debit principal plus applicable fee; BEN debits principal and credits net principal to clearing plus fee. All changes to source balances must equal journal-derived deltas; inconsistent amounts/holds or unexplained movements roll back the complete transaction and make storage fail closed. Quote-only and approval-stage changes may have empty posting lists but still receive a revision. Each revision stores the previous hash, current checkpoint hash, timestamp, posting JSON and its SHA-256 hash. On restart the complete chain and checkpoint digest are verified. Existing v1 storage receives a chain baseline at the previous revision, without synthesizing old journal entries. SQL triggers prohibit UPDATE and DELETE on the journal table. These checks detect ordinary corruption and inconsistent mutations; they are not a cryptographic signature against an administrator who can rewrite the entire database. External signed audit anchoring, encryption, retention, forensic monitoring and a production-grade ledger are outstanding.

## API surface

All endpoints use current actor/tenant and account entitlements, the restricted pilot allowlist, bounded request bodies and same-origin enforcement on POST.

| Method | Route | Request/result |
|---|---|---|
| POST | `/api/pilot/v1/cash-plan` | `{accountId, rows:[{date,direction,amount}]}` -> 30-day scenario |
| POST | `/api/pilot/v1/erp-preview` | `{rows:[{reference,accountId,beneficiaryId,amount,purpose}]}` -> READY/INVALID per row |
| GET | `/api/pilot/v1/statement?accountId=...` | scoped statement rows |
| GET | `/api/pilot/v1/journal?accountId=...` | scoped balanced posting events, authenticated pilot |
| POST | `/api/pilot/v1/reconcile` | existing read-only exact matching |

## Model evaluation

After configuring a trusted local pretrained Ollama model (see README), run:

```bash
CIB_FEATURE_DB_PATH=:memory: npm run test:llm
```

The optional synthetic model suite checks English/Arabic intent and payment extraction, abstention, cross-tenant injection and absence of banking mutations. It fails if the local provider is unavailable; it never downloads a model or contacts a cloud endpoint. It is a smoke evaluation, not language, accuracy, adversarial robustness, or production model certification. The ordinary CI suite uses a mock inference endpoint.

## Operational constraints

Use a single process with a dedicated persistent local SQLite volume, strong stable approval signing secret, HTTPS proxy and test IdP. Back up SQLite consistently with its WAL (SQLite-aware backup or offline copy after stopping the service); verify a restore in isolation. Do not copy a changing database file alone. Snapshot growth, synchronous writes and full chain scans are intentionally pilot-only. No distributed worker, bank connector, true FX settlement, external journal, real AML/sanctions, production ledger, ERP automation or regulatory approval is provided. Historic pre-pilot seed data is illustrative.
