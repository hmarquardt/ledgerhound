# Phase 1 report — accounts-receivable engine

**Date:** 2026-12-09 (UTC) · **Network:** Solana Devnet only · **Scope:** Phase 1

> Devnet assets have no monetary value. Market prices applied to them are simulated
> reference valuations. No mainnet transaction was created, signed or sent.

---

## 1. Repository

| Item | Value |
|---|---|
| Repository | `https://github.com/hmarquardt/ledgerhound` |
| Branch | `main` |
| Local root | `/Users/hmarquardt/ledgerhound` |
| Commit | see `git log -1` on `main`; this report ships with the work it describes |
| License | MIT |

## 2. Implemented functionality

| Area | What exists now |
|---|---|
| Worker | `src/index.ts` — HTTP surface + scheduled ingestion; bundles to **228.7 KiB (52.9 KiB gzip)** |
| Database | D1, 17 tables, one migration (`migrations/0001_init.sql`), storage-level uniqueness on `payments.ingest_key` and `allocations.payment_id` |
| Merchant config | Receiving wallet, network, policy (accepted mints, price freshness, tolerance) from env/secrets; seeded idempotently |
| Customers | Table, wallet associations, `POST /api/customers`, readable via API and the `get_customer` tool |
| Invoices | USD amounts, deterministic Solana Pay reference per invoice, per-invoice settlement tolerance, status lifecycle |
| Payment requests | `/pay/:reference` public page + `/pay/:reference/qr.svg` (server-rendered QR, no client library) |
| Discovery | Wallet sweep + per-invoice reference lookups, durable cursors, budgeted RPC with retry |
| Verification | `getSignatureStatuses` + `getTransaction(jsonParsed)`, immutable evidence row with SHA-256, conservative extraction |
| Valuation | CoinGecko historical samples at block time; peg for dollar tokens; blocked when evidence is missing/stale |
| Reconciliation | The Phase 0 engine, unchanged, writing atomic batches |
| Exceptions | Durable queue: unidentified, unsupported mint, blocked unpriced, overpayment, pending confirmation |
| Evidence | Append-only `payment_evidence` and `valuations`; immutable `journal` |
| Exports | `invoices.csv`, `payments.csv`, `journal.csv`, `exceptions.csv` |
| Agent boundary | 11 read-only tools, schema-validated, budgeted, audited (`agent_tool_calls`) |
| Interface | Server-rendered pages: overview, invoices, new invoice, invoice detail, payments, payment evidence, exceptions, journal, agent |

Deliberately **not** built: the autonomous agent loop (Phase 2), the polished design
system (Phase 3), mainnet anything.

## 3. D1 schema and migration summary

One migration, applied locally with `wrangler d1 migrations apply DB --local`
(28 statements). Grouped by purpose:

| Group | Tables | Key constraint |
|---|---|---|
| Parties | `merchants`, `customers`, `customer_wallets` | one merchant row; wallet address unique |
| Receivables | `invoices` | `reference` UNIQUE; per-invoice `settlement_tolerance_cents` |
| Chain work | `chain_transactions` | UNIQUE(network, signature, address); `state` drives retries |
| Payments | `payments` | `ingest_key` UNIQUE; UNIQUE(network, signature, transfer_index) |
| Evidence | `payment_evidence`, `valuations` | append-only; `valuations` UNIQUE(payment_id, attempt) |
| Accounting | `allocations`, `exceptions`, `journal` | `allocations.payment_id` UNIQUE; journal `id` UNIQUE |
| Operations | `cursors`, `ingest_runs`, `ingest_lock`, `rpc_usage`, `api_usage` | cursor UNIQUE(network, address, type) |
| Agent | `agent_tool_calls` | append-only audit |

The two constraints that matter most are in the first list at the top of the file:
`payments.ingest_key` makes double ingestion impossible, and `allocations.payment_id`
makes double application impossible — both enforced by the database, not by hope.

## 4. Live Devnet transactions

All are genuine, signed, `finalized` Devnet transactions, re-read from chain by the
Worker itself (not by the sender). Explorer: `https://explorer.solana.com/tx/<sig>?cluster=devnet`.

**Phase 1 (fresh, created against invoices made in the application)**

| Scenario | Invoice | Signature | Amount |
|---|---|---|---|
| Partial payment | INV-2026-0001 | `3AdX9pTuKiQGWuJxG9Xnxt7YVDew2RwryL6HHy1CJ3mtb9yehLJ5bJd8z6wQHaPw6qaFuTJDusX9rvg9wKfNGXyu` | 400.000000 test-usd |
| Completion | INV-2026-0001 | `3qkiQS5kvX5QvsR23eFB6XUiRXAb7cdoJHgXg8H9gsQKChNBgVKwieNtAUGAVbL14dXy2iiUz3Fwd67hmeDPG55K` | 500.000000 test-usd |
| Exact match | INV-2026-0005 | `2JEXnVQ7ngWe8hUDXFEJ5tsXwTTBcBV7nTqtKjkjg17s3UPw8Q1NSNrpw7pftCVvoanpaprbNNphqaQuMGDtr1c4` | 250.000000 test-usd |
| Unreferenced | (none) | `2AnYVSg4EEctbEzn3wp9o64qmkBQAU9EwkCbpgYmhvHmVMauZSZbg1iZEJU6NesELDAn9bLHWEuPHaaF4bybuxzb` | 300.000000 test-usd |
| SOL, historical valuation | INV-2026-0002 | `3dkGvW3TVA2XDrQwdoNiijQrfjRk8RkhAVViFNgSird7MF8ydp7PAiYnzeqmKFeb2LmQSAVzuY4cVnHHxqJ2VkiX` | 0.083415321 SOL |
| Unsupported mint + injection memo | INV-2026-0004 | `D2ehe2peWELbeEvdCkjHhhw84tn67vBa4zos8jX9Av789X2XfgFBdhrJpux4xcX7NuodiyUbDq4GfuXnu7CSXku` | 1.000000000 impostor |

**Replayed from Phase 0** (same merchant wallet, discovered automatically alongside the
fresh payments): `3xMEaxt8…` (1250.75), `5gJmvqye…` (300.00), `5fBQ86ZK…` (0.083131019 SOL),
`2KaF7Utq…` (1.0 unsupported) — plus the Devnet funding transfer `5rRt6FHik…` (0.02 SOL).
The replayed payments carry Phase 0 references that are not invoices in this database, so
they correctly land in the exception queue rather than being attached to anything.

### Asset labelling

| Asset | Identity | Note |
|---|---|---|
| `test-usd` | `21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj` (6 dp) | **self-issued Devnet token, not USDC, no value** |
| impostor | `3v2GntHW7tFjHFhJrL2V4dExMoyyAK7wrbVpNdj3fb4B` (9 dp) | deliberately unsupported |
| SOL | `native:SOL` | Devnet SOL, no value |
| Circle USDC | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` | supported by configuration; **not funded** (owner task O-1) |

## 5. Before-and-after invoice states

| Invoice | Due | Before | After | Allocations |
|---|---|---|---|---|
| INV-2026-0001 | $900.00 | `open` | **`paid`** | 400.00 + 500.00 (partial → completion) |
| INV-2026-0002 | $5.00 | `open` | **`paid`** | 500¢ from 0.083415321 SOL at $60.019018 |
| INV-2026-0003 | $300.00 | `open` | `open` (escalated) | none — 300.00 unreferenced sits in the queue |
| INV-2026-0004 | $42.00 | `open` | `open` (rejected) | none — unsupported mint |
| INV-2026-0005 | $250.00 | `open` | **`paid`** | 250.00 exact |

`tolerance_applied_cents` is `0` on every invoice: no shortfall needed to be absorbed,
so nothing was written off. The tolerance path is exercised by tests
(`tests/tolerance.test.ts`, `tests/db.test.ts`).

## 6. Reconciliation and conservation evidence

```
valued       $3011.94    (11 payments)
allocated    $1155.00    (4 allocations across 3 invoices)
excess       $1856.94    (unallocated: 5 unidentified + 2 rejected payments)
conservation valued = allocated + excess   ✓
over-allocated invoices: 0
```

Exception queue: **5 `unidentified_payment`** and **2 `unsupported_mint`**, all open and
human-actionable. Independent invariant check (`node tools/phase1/check-invariants.ts`)
asserts: no duplicate `ingest_key`, ≤1 allocation per payment, no allocation above the
payment value, no invoice paid beyond its amount due, `invoices.paid_cents` equal to the
allocation journal, every payment balanced, no orphan exceptions. **All pass.**

## 7. Recovery and concurrency results

### 7.1 Deliberate interruption

A run was stopped mid-pipeline by capping its RPC budget
(`POST /api/ingest?maxRpcCalls=5`, an override honoured only when a deployment sets
`INGEST_DEBUG_OVERRIDES=1`, which is never set in production):

| | Interrupted run | After recovery run |
|---|---|---|
| Payments | 10 | 11 |
| Allocations | 3 | 4 |
| Unresolved chain transactions | 1 | 0 |
| Cursor | held | advanced |
| Invariants | **all pass** | **all pass** |

The interrupted run left the discovered signature recorded but unverified, held the
cursor rather than skipping it, and committed no partial allocation. The next run
finished the work and paid INV-2026-0005 exactly once.

### 7.2 Hard kill

`workerd` was killed mid-request. Nothing was committed (no half-written allocation,
no orphan exception), and the update/lease row was left behind, which blocked the next
run until its lease expired — leading to the stale-run reaper now in `startRun`
(any `running` row older than 10 minutes is marked `interrupted`).

### 7.3 Concurrency and duplicate protection

- Two overlapping runs: the second is refused by the `ingest_lock` lease (verified live:
  a run returned `state: skipped, reason: another pipeline run holds the lease`).
- Two payments racing for one invoice: the allocation is capacity-checked inside the
  same SQL statement that inserts it (`MIN(value, outstanding)`), so the sum can never
  exceed the invoice. Proven in `tests/db.test.ts` by applying two 300.00 payments to a
  500.00 invoice and asserting `paid_cents = 500` with `excess = 100` preserved.
- Re-ingesting the same chain state: `verify attempted 0`, `payments 0`, totals unchanged.

## 8. Screenshots

In `evidence/phase1/screenshots/` (JPEG, captured from the running Worker with Chrome):

| File | Page |
|---|---|
| `01-public-payment-page.jpg` | public payment request with QR (no auth) |
| `03-overview.jpg` | merchant overview, conservation check, last run |
| `04-invoices.jpg` | invoice list |
| `05-payments.jpg` | payments with asset, value, state, invoice |
| `06-exceptions.jpg` | exception queue |
| `07-agent-boundary.jpg` | tool manifest + audit trail |
| `08-journal.jpg` | reconciliation journal |
| `09-invoice-detail.jpg` | invoice with payment request + reference |
| `10-payment-evidence.jpg` | payment evidence page |

**Accessible preview URL:** none hosted — see §11.1. The same UI runs locally at
`http://127.0.0.1:8788` via `wrangler dev` with local D1.

## 9. Automated test results

```
npm run typecheck   → clean (strict, noUncheckedIndexedAccess)
npm test            → 61 tests, 61 pass, 0 fail
```

| Suite | Covers |
|---|---|
| `money` | parsing, rounding, half-up, conservation, no float drift |
| `base58` | round-trip incl. leading zeros (a bug this suite caught) |
| `reconcile` | exact/partial/over/unreferenced/unsupported/duplicate/settled, order independence |
| `tolerance` | tolerance settles but never alters the amount; ceiling enforced; multi-credit identity |
| `pricing` | sample selection, skew limits, stale/unavailable, float boundary |
| `solana-extract` | real committed Devnet payloads; failed transactions yield nothing |
| `db` | migrations, uniqueness, batch rollback, capacity clamp, SQL-vs-engine status parity, lock, cursors |
| `pipeline` | staged flow, cursor safety on delayed availability, failed tx, multi-credit tx, price outage, unsupported mint |
| `agent-tools` | schema validation, unknown tool rejection, budget, **no accounting writes**, auditable proposals |

## 10. CoinGecko and Solana RPC consumption

Measured from the Workers' own ledgers (`api_usage`, `rpc_usage`), not estimated:

| Provider | Calls | Notes |
|---|---|---|
| CoinGecko `market_chart/range` | 2 (2 credits) | one per SOL payment window; SOL payments were valued at 47–143s skew |
| `getSignaturesForAddress` | 28 | 5 addresses per run (wallet + open invoice references) |
| `getSignatureStatuses` | 46 | 18 succeeded; 28 were `HTTP 429` before retry/backoff was added |
| `getTransaction` | 17 | one per verified signature |
| **RPC total** | **91** | all against Devnet |

Budgets are enforced per run: `MAX_RPC_CALLS_PER_RUN=40`, `MAX_PRICE_CALLS_PER_RUN=6`.
A run that exhausts them stops cleanly and resumes next run.

## 11. Outstanding owner-assisted tasks

Tracked in [OWNER_TASKS.md](OWNER_TASKS.md):

1. **O-1 Circle Devnet USDC** — one captcha solve; upgrades the demo to real USDC with no
   code change.
2. **O-2 Cloudflare deployment** — blocked. `wrangler d1 create` and `wrangler deploy`
   both fail with the current token (`No access to the specified resource` on
   `/accounts/b1aa.../workers/scripts/ledgerhound/secrets`; `GET /accounts` returns an
   empty list). Needs Workers Scripts:Edit + D1:Edit on the account.
3. **O-3 Production release / submission** — owner approval, unchanged.
4. **O-4 Judging rubric and submission fields** — still unverified.
5. **O-5 Dedicated Solana RPC endpoint** — **new**: `api.devnet.solana.com` returns
   `403 Your IP or provider is blocked from this endpoint` to Cloudflare Worker egress,
   so a production deployment needs a dedicated endpoint (Helius/QuickNode/own validator).

## 12. Recommended Phase 2 agent implementation

The boundary is ready; Phase 2 builds the loop on top of it.

1. **Exception-triggered loop.** Start from `exceptions` (status `open`), one
   investigation per exception, bounded to N investigations per run.
2. **Tool selection.** Let the model choose among the 11 tools; do not hard-code the
   sequence. `find_candidate_invoices` + `evaluate_settlement_policy` are the core pair
   for the unidentified case; `get_historical_price` + `get_market_quality` for the
   unpriced case; `get_token_identity` for the unsupported case.
3. **Structured output.** Require a JSON Schema response: finding, evidence refs,
   confidence, recommended action, policy id, approval required. Validate with the
   existing validator and reject anything that does not parse.
4. **Deterministic gate.** Before acting, re-evaluate the recommendation through
   `reconcile()`/policy. If the model's proposal disagrees with the engine, record the
   disagreement and escalate — never override.
5. **Bounded execution.** Max tool calls (≈8), wall clock (≈45s), CoinGecko credits (≈3)
   and one retry per investigation; a global kill switch; per-day cost cap.
6. **Prompt-injection defence.** Wrap all chain-derived strings (memo, token name,
   labels) in an explicit untrusted-data envelope, and include the Phase 0 injection memo
   as a regression case.
7. **Visible audit.** The `agent_tool_calls` table already records tool, args digest,
   result digest, evidence refs and proposals — surface it in the UI as the agent's
   reasoning trail, and add the model's final report as one more row.
8. **No new authority.** The agent keeps zero write paths: approval remains a human
   action on an exception, executed by the deterministic engine.

## 13. Schedule and go/no-go

Internal target 14 Dec; hard checkpoint 10 Dec.

| Date | Plan | Status |
|---|---|---|
| 8 Dec | Phase 0 foundation | done |
| 9 Dec | Phase 1 engine + agent boundary | **done (this report)** |
| 10 Dec | Phase 2 agent loop | next — go/no-go checkpoint |
| 11 Dec | Phase 3 interface polish | planned |
| 12 Dec | Security, accessibility, edge cases | planned |
| 13 Dec | Feature freeze, video | planned |
| 14 Dec | Verification, submission | planned |

**Assessment: GO for Phase 2.** The durable engine, the agent boundary and the live
Devnet workflow all exist and are tested, which is the bulk of the technical risk. The
one schedule risk is that the agent loop is the track's non-negotiable requirement, so
if anything slips, Phase 3 polish and the exports go first — not the agent.
