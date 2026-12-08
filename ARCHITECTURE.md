# Architecture

## Shape of the system

```
                    ┌─────────────────────────────────────────────┐
  payer wallet ────►│ Solana: merchant-owned wallet               │
  (Solana Pay)      │  reference key per invoice · optional memo  │
                    └───────────────┬─────────────────────────────┘
                                    │ public chain data
                                    ▼
   ┌──────────────────────────────────────────────────────────────────┐
   │ LedgerHound Worker (Cloudflare)                      Phases 1–3  │
   │                                                                  │
   │  discovery ──► ingestion ──► valuation ──► reconciliation ──► API│
   │  (cursors)     (idempotent)  (price evid.)  (pure engine)        │
   │       │             │              │               │             │
   │       │             ▼              ▼               ▼             │
   │       │        immutable      CoinGecko        invoice +        │
   │       │        evidence       REST             payment state    │
   │       │             └──────────────┴───────────────┘            │
   │       ▼                            D1 (its own database)        │
   │  Agent loop ──► read-only tools ──► structured findings          │
   │  (bounded)     (no writes)         (policy checked outside)      │
   └──────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
                        Vanilla JS/HTML/CSS frontend
```

**Implemented now:** the Worker, the D1 schema and migrations, the staged pipeline
(discovery → verification → valuation → reconciliation), the read-only agent tool surface
with audit trail, the server-rendered interface, CSV exports, and the local Devnet harness.
**Still designed only:** the agent's autonomous loop (Phase 2) and the polished design
system (Phase 3).

## Layers, and why they are separate

| Layer | Module | Runtime | Rule |
|---|---|---|---|
| Money primitives | `src/core/money.ts` | any | integers only; one float boundary |
| Policy | `src/core/policy.ts` | any | thresholds are data; unsafe configs throw |
| Evidence extraction | `src/core/solana.ts` | any (`fetch`) | trust only `jsonParsed`; drop what cannot be verified |
| Pricing | `src/core/pricing.ts` | any | no evidence ⇒ no value |
| Reconciliation | `src/core/reconcile.ts` | any | pure function; deterministic; idempotent |
| Market data client | `src/core/coingecko.ts` | any (`fetch`) | every call metered and attributed |
| Devnet harness | `tools/devnet-sim/` | Node only | signs transactions; never imported by the app |
| Persistence | `src/db/` | D1 or SQLite | every write atomic + idempotent |
| Pipeline | `src/pipeline/` | Worker | staged; each stage commits before the next |
| Agent boundary | `src/agent/` | Worker | read-only tools, schema-validated, audited |
| HTTP surface | `src/api/` | Worker | public payment page + admin workspace |

`src/core/*` imports nothing outside itself and uses only standard JavaScript,
`fetch`, `JSON` and `BigInt`. That is what lets the same code be executed by the
tests, by the local evidence builder and (from Phase 1) by the Worker.

## Money model

Four integer scales, each with an explicit name so unit confusion is caught in review:

| Quantity | Unit | Example |
|---|---|---|
| Invoice amount | USD cents (2 dp) | `125075` = $1250.75 |
| Token amount | mint base units (mint dp) | `1250750000` at 6 dp |
| Price | USD micro-units (6 dp) | `60146021` = $60.146021 |
| Valuation | USD micro-units (6 dp) | `5000000` = $5.000000 |

Conversions use `mulDiv(value, numerator, denominator)` with half-up rounding and a
preserved remainder, so every rounding event is disclosed in evidence rather than
hidden inside a division.

## Invoice and payment state machines

Invoices (implemented in the engine, persisted from Phase 1):

```
draft ──► open ──► partially_paid ──► paid
  │         │              │
  └─────────┴──────────────┴──────► void
```

Persisted payment states (Phase 1):

```
observed ──► valued ──► reconciled     (allocation written)
   │            │
   └──► blocked ┘──► excepted           (queue entry; re-valued if retryable)
```

Payments, derived from chain facts and never edited in place:

```
observed ──► valued ─┬─► applied_paid           (invoice settled)
                     ├─► applied_partial        (invoice still open)
                     ├─► applied_overpaid       (settled + excess flagged for review)
                     └─► unidentified_payment   (recorded, escalated, not applied)
              └─► blocked / rejected
                     ├─ blocked_unpriced        (no usable price evidence)
                     ├─ pending_confirmation    (not confirmed / no block time)
                     └─ rejected_unsupported_mint
duplicate_ignored  (ingestion key already recorded)
```

Only a reconciler decision mutates an invoice, and every decision carries reason codes.

## Decision order inside the engine

1. Duplicate ingestion key? → `duplicate_ignored`, stop.
2. Valuation unpriced? → map to `rejected_unsupported_mint` / `pending_confirmation` /
   `blocked_unpriced`, stop. **No balance moves.**
3. Exactly one known invoice reference on the transfer? → allocate:
   `credit = min(value, outstanding)`, `excess = value − credit`.
4. Reference matched an already-settled invoice? → `unidentified_payment` with
   `reference_already_settled` (money recorded, never double-applied).
5. No known reference? → `unidentified_payment`, list candidate invoices inside the
   policy window, require human approval.

## Evidence model

Every transfer that reaches accounting keeps, immutably:

- network, signature, slot, block time, confirmation status, fee payer
- from/to accounts **and the resolved owner of the token account**
- mint address, decimals read from the mint account, integer amount
- references observed, memo verbatim (as data), and which reference matched
- raw `getTransaction` payload (committed in Phase 0; stored in D1 from Phase 1)
- the price sample used: source, endpoint, timestamp, value, skew, retrieval time
- the resulting decision and reason codes

## Agent boundary (Phase 2 design)

- Only read-only tools: get invoice, inspect transaction, identify mint, fetch
  historical price, inspect liquidity, find candidate invoices, evaluate policy,
  recommend, escalate, report.
- Output is validated against a JSON Schema **and** against policy by deterministic
  code before any state change is proposed.
- Bounded: max tool calls, wall time, cost per investigation, capped retries.
- No authority to sign, transfer, change wallets or read key material — the agent runs
  in a process that has none of those capabilities.
- Every step (tool, arguments, result digest, conclusion) is appended to a visible
  audit trail.

## Data model sketch (Phase 1, D1)

```
merchants(id, display_name, wallet_address, policy_id, created_at)
invoices(id, merchant_id, number, amount_due_cents, mint_allowlist, reference,
         status, issued_at, due_at)
payments(id, merchant_id, ingest_key UNIQUE, signature, slot, block_time,
         mint, decimals, amount_minor, from_owner, to_owner, confirmation_status)
valuations(id, payment_id, source, endpoint, price_usd_micros, as_of_unix,
           retrieved_at_unix, skew_seconds, value_usd_micros, reason_code)
allocations(id, payment_id, invoice_id, amount_cents, kind, created_at)
exceptions(id, payment_id, kind, reason_codes, candidates_json, status)
evidence(id, payment_id, payload_json, captured_at)      -- append-only
cursors(id, address, last_signature, last_slot, updated_at)
api_usage(id, provider, endpoint, at, credits, note)
```

`payments.ingest_key` is UNIQUE, so the database enforces idempotency even if the
application logic is wrong.

## Deliberate non-goals

- Holding, moving or custodying funds.
- Signing transactions anywhere in the deployed application.
- Trading, swapping or yield.
- Storing wallet private keys server-side (it never does).

