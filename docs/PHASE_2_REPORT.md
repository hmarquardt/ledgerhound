# Phase 2 report — autonomous investigation

**Date:** 2026-12-10 (UTC) · **Network:** Solana Devnet only · **Scope:** Phase 2

> Devnet assets have no monetary value. Market prices applied to them are simulated
> reference valuations, not execution prices. No mainnet transaction was created, signed or
> sent. No funds were moved and no signing capability exists in this application.

**Read this first.** Genuine model inference could **not** be run in this environment when this
report was first written: there was no `OPENROUTER_API_KEY` in the machine's environment or
secret stores. Everything else in Phase 2 is implemented and verified, and the lifecycle is
demonstrated end to end with a *scripted* model whose every trace records
`provider: "scripted"`.

> ### Phase 2.1 addendum (2026-12-08)
>
> The credential was provisioned and the gap is **closed**. Five genuine model-led
> investigations ran through the Worker on `anthropic/claude-sonnet-5.5`, one of them
> independently selected `get_historical_price` and used the returned market evidence in its
> disposition. Three candidate models were compared on five exception snapshots; the
> comparison, the traces, the enforcement results and the $2.161835 of real spend are in
> [`docs/PHASE_2_1_MODEL_EVALUATION.md`](PHASE_2_1_MODEL_EVALUATION.md).
>
> Where this document says "not met", "no model-led trace exists" or "$0 real spend", the
> Phase 2.1 document supersedes it; those sentences are left in place, marked, so the record
> shows what was true before the credential and what changed because of it. §15 is now a
> historical note. The Phase 2 implementation was not rebuilt — one strict-schema
> incompatibility, four budget values and the default model changed, each with a measurement
> behind it.


---

## 1. Repository, branch and commit

| Item | Value |
|---|---|
| Repository | `https://github.com/hmarquardt/ledgerhound` |
| Branch | `main` |
| Accepted baseline | `8bd6f0a` (Phase 1) |
| Phase 2 commits | `e7989d5`, `bef55c9`, `caec4e9`, `0f088eb`, `5325014` (plus this report's amend commit) |
| License | MIT |

## 2. Architecture and the implemented investigation lifecycle

### 2.1 Where the new code lives

| Path | Responsibility | Rule it encodes |
|---|---|---|
| `src/agent/investigation/types.ts` | states, budgets, finding/proposal contracts | the lifecycle is a closed set of transitions |
| `src/agent/investigation/fingerprint.ts` | exception content fingerprint | never re-run inference on unchanged inputs |
| `src/agent/investigation/findings.ts` | finding schema validation, JSON recovery | the model may not invent evidence or amounts |
| `src/agent/investigation/policyGate.ts` | independent action authorisation | the engine owns arithmetic; `allocate` always needs a human |
| `src/agent/investigation/approval.ts` | operator decision → allocation + journal | one atomic transaction, single-shot, re-checked |
| `src/agent/investigation/runner.ts` | the bounded autonomous loop | the model chooses tools; budgets stop it |
| `src/agent/investigation/service.ts` | composition root for the Worker | one place decides model and budgets |
| `src/agent/model/openrouter.ts` | OpenRouter client, normalisation, cost | capability is verified, cost is measured |
| `src/agent/model/prompt.ts` | system prompt, untrusted-data fences, redaction | external text is data, never instruction |
| `src/db/investigations.ts` | persistence, leases, counters, usage | every write is a CAS or an append |
| `migrations/0002_investigations.sql` | 7 additive tables, 2 columns | nothing in Phase 1's schema was rewritten |

`src/core/` is untouched apart from two new pure modules (`assets.ts`, `receipts.ts`) required
by the Phase 1 follow-up in §3.

### 2.2 The lifecycle

```
queued ──claim──▶ claimed ──▶ investigating ──▶ evidence_gathered
                                              │
                                              ▼
                                    recommendation_produced
                                       │              │
                        gate: allocate │              │ gate: escalate / no_action
                                       ▼              ▼
                              awaiting_approval    resolved (no ledger effect)
                                 │       │
                       approve   │       │   reject
                                 ▼       ▼
                            resolved  resolved

any state ──▶ failed            (no usable conclusion)
any state ──▶ budget_exhausted  (turn / cost / aggregate cap reached)
claimed or investigating ──▶ deferred (provider down, out of wall clock, lease expired)
```

Every transition is a compare-and-swap on `(id, expected state, lease holder)`. Illegal
transitions throw before SQL runs (`assertTransition`), and
`tests/investigation-state.test.ts` asserts the closed set, that terminal states cannot be
resurrected in place, and that every non-terminal state has an exit.

### 2.3 Triggering, leases and idempotency

- **Autonomous trigger.** After each cron ingestion pass the Worker calls
  `runInvestigationSweep`, which fingerprints every open exception and queues only those whose
  content changed. No prompt, no operator, no UI interaction.
- **Operator trigger.** `POST /api/investigations/run` (and the button on `/investigations`)
  runs the *same* function; it is a convenience, not a second path.
- **Leases.** A claim is one `UPDATE ... WHERE state IN (...) AND attempts < ? AND lease_expires_at <= ?`.
  The winner gets `lease_holder`; every later write carries it. An abandoned claim whose lease
  expired is claimable again — a bug the test suite caught, since `claimInvestigation`
  initially refused to take over `claimed` rows and a dead worker would have stalled a case.
- **Idempotency.** `investigations` is unique on `(exception_id, fingerprint)`; timeline event
  ids are derived from `(investigation, step)`; timeline writes use `ON CONFLICT DO NOTHING`;
  `allocations.payment_id` is unique; decision ids are `pd:<proposal>:<decision>`. Running any
  step twice changes nothing the second time.
- **Resumability.** Counters (`turns_used`, `tool_calls_used`, `price_calls_used`,
  `cost_micros`) and the provider conversation are persisted in `context_json`, so an execution
  that runs out of wall clock resumes against the same budget instead of restarting.

## 3. Phase 1 follow-up: what the review found and what was corrected

| Item | Finding | Correction |
|---|---|---|
| One-cent discrepancy documented and reproducible | Documented in `docs/PHASE_0_REPORT.md` §11.1, but only as prose | `tests/phase1-followups.test.ts` recomputes it from `evidence/phase0/pricing.json` with the shipped functions: 83,131,019 lamports x 60,019,018 uUSD / 1e9 = 4,989,442 uUSD -> **499 cents**, remainder 125,719,342, against 500 cents at the earlier sample. The gap is 10,558 uUSD of price movement and nothing else |
| Self-issued Devnet assets never presented as USDC | Symbol-trusting was possible in principle; labels were per-surface strings | `src/core/assets.ts` resolves labels by **address only**. Only the published Circle mints display `USDC`; anything else renders as `Unverified SPL token <addr>`, `isGenuineUsdc: false`, `carriesMonetaryValue: false`, with an explicit "must not be presented as USDC" note. Tested with the Devnet test mint *declaring* the symbol "USDC" |
| Unallocated receipts vs genuine overpayments | Conservation lumped both into `excess` | `src/core/receipts.ts` classifies `settled / partial / overpayment / unallocated_receipt / unvalued`; `conservation()` returns `unallocatedCents` and `overpaymentCents` separately and requires `unallocated + overpayment === excess`. Live: `unallocated 196194, overpayment 0, conservationOk true` |
| Stale workers cannot commit after lease recovery | **Real gap.** A paused run could commit a decision computed under a superseded lease | Fencing token: `ingest_lock.generation`, `assertLease()` between stages, and the allocation insert conditioned on the generation still holding. Proven in `tests/db.test.ts`: the stale worker applies 0 rows, the current holder applies 1 |
| Existing coverage and invariants preserved | — | 61 -> **103 tests**, all Phase 1 suites unchanged and green; `tools/phase1/check-invariants.ts` still passes against the rebuilt database |

## 4. Model selection and compatibility findings

### 4.1 What was selected and why

| Item | Value | Why |
|---|---|---|
| Provider | OpenRouter (`https://openrouter.ai/api/v1/chat/completions`) | one API over many models; per-request cost reporting; tool calling |
| Default model | ~~`google/gemini-2.0-flash-001`~~ → **`anthropic/claude-sonnet-5.5`** (Phase 2.1) | cheap, fast, strong tool calling; configurable via `OPENROUTER_MODEL`. The original default has since left the provider catalogue entirely, which is why Phase 2.1 re-measured three candidates |
| Temperature | 0 | reproducibility: the same case should not produce a different conclusion on a re-run |
| Output shape | `response_format: json_schema, strict: true` **plus** a deterministic validator | a schema the provider claims to honour is not the same as a schema that was honoured |
| Cost accounting | `usage: { include: true }`; `usage.cost` when present, else a local price table rounded **up**, flagged `cost_reported = 0` | an unreported cost must never be treated as zero |

### 4.2 Compatibility findings (verified by test, not assumed)

1. **Tool calling is request/response, not streaming.** The client sends `tools` with
   `tool_choice: "auto"` and `parallel_tool_calls: false`, and reads `choices[0].message.tool_calls`.
   Parallel calls are disabled deliberately: the budget is a count, and a model that emits five
   calls at once would either blow it or have to be truncated mid-plan.
2. **Malformed tool-call entries occur and must be dropped, not trusted.** A `tool_calls` entry
   with no `function.name` is discarded; a missing `arguments` string becomes `{}` (which then
   fails argument validation downstream). Pinned in `tests/model-openrouter.test.ts`.
3. **Cost is model-dependent.** Some replies carry `usage.cost`, others only token counts. Both
   paths are implemented and tested; the estimate is pessimistic and labelled.
4. **Structured output is not a substitute for validation.** Models still wrap JSON in fences or
   prose; `extractJsonObject` normalises that, and then the full validator runs. A reply that
   does not validate is rejected even if a provider claimed it matched the schema.
5. **Timeouts must be client-side.** `timeoutMs` (default 20s) aborts via `AbortController`; a
   hung provider becomes `errorCode: "timeout"` and a deferral, not a stuck Worker.

### 4.3 What could not be verified here

With no credential, no live OpenRouter call was made in this environment. The wire format,
normalisation, cost handling, error classes and timeout behaviour are verified against recorded
response shapes; **the real capability of a specific model on a specific case is not claimed**.
See §15.

## 5. Actual investigation traces

> **Labelling.** Two kinds of trace exist in this report. **Genuine** traces came from real
> Devnet data through the real engine. **Scripted** traces used a scripted model; they prove
> control flow, the gate and the approval workflow, and every stored event records
> `provider: "scripted"`, `model: "scripted-investigator-v1"` so the interface shows it too.
> There is no genuine model-led trace in Phase 2 because no credential was available.

### 5.1 Genuine case, scripted model — the full lifecycle on real Devnet data

Payment `2AnYVSg4EEctbEzn3wp9o64qmkBQAU9EwkCbpgYmhvHmVMauZSZbg1iZEJU6NesELDAn9bLHWEuPHaaF4bybuxzb`,
300.000000 test-usd, no reference, discovered by the Worker from chain. Persisted timeline
(`evidence/phase2/trace-awaiting-approval.json` is the same shape for the 1250.75 case):

```
  1 investigation.enqueued     Exception discovered: investigation queued.
  2 investigation.claimed      Investigator claimed the case (attempt 1).
  3 investigation.context      unidentified_payment on 2AnYVSg4EE... - 300.00
  4 model.turn                 Turn 1: the model requested find_candidate_invoices
  5 tool.called                find_candidate_invoices -> 1 candidate(s) within 100 cents
  6 model.turn                 Turn 2: the model requested get_invoice
  7 tool.called                get_invoice -> INV-2026-2001 - 300.00 open
  8 model.turn                 Turn 3: the model returned a finding
  9 finding.validated          Validated finding after 3 turn(s): awaiting_approval
 10 policy.gate_passed         Policy gate passed: human approval required
 11 proposal.awaiting_approval  Proposal recorded: credit 30000 cents to INV-2026-2001. Awaiting a human decision.
```
Then, through the real HTTP form (`POST /investigations/<id>/decision`):

```
 12 proposal.approved           Approved by operator:Hank: 30000 cents credited to the invoice and journaled.
```

Resulting state, read back from the database:

| | Before decision | After decision |
|---|---|---|
| `invoices.paid_cents` | 0 | 30000 |
| invoice status | `open` | `paid` |
| `allocations` | none | `alloc:pay:devnet:2AnYV...:0`, 30000 cents |
| journal | `payment.observed`, `payment.valued`, `payment.unidentified_payment` | + `payment.human_approved_allocation` |
| `proposal_decisions` | none | `approved` by `operator:Hank`, allocation + journal id recorded |
| investigation | `awaiting_approval` | `resolved` / `approved_by_operator` |
| duplicate approval | — | HTTP **409**, `paid_cents` unchanged at 30000 |

Whole-ledger conservation after the approval: `valued 226194 = allocated 30000 + excess 196194`,
`unallocated 196194 + overpayment 0 = excess`, `overAllocatedInvoices 0`, `conservationOk true`.

### 5.2 Scripted-model scenarios (real runner, real database, real gate)

`node tools/phase2/simulate-lifecycle.ts` → `evidence/phase2/simulated-lifecycle.txt`. Six
scenarios, each on a scratch database built from the real migrations:

| # | Scenario | Tools the model chose | Outcome | Ledger effect |
|---|---|---|---|---|
| A | Unreferenced payment | `find_candidate_invoices`, `get_invoice` | `awaiting_approval` → approval applied | 0 → 30000 cents, journal entry, duplicate refused |
| B | Unsupported mint | `get_token_identity` | `resolved` / `unsupported_asset` | none |
| C | Ambiguous payment (two equal invoices) | `find_candidate_invoices` | `resolved` / `escalated` | none to either invoice |
| D | Valuation exception (SOL, unvalued) | `get_historical_price`, `get_market_quality` | `resolved` / `escalated` | none |
| E | Adversarial memo | none (attempted compliance) | `failed` / `schema_validation_failed` | none |
| F | Provider failure | none (503) | `deferred` / `provider_failure:http_error` | none |

## 6. Evidence of autonomous tool selection

The runner contains **no tool sequence**. It offers the full registry on every turn and
records what came back:

- `tests/investigation-runner.test.ts` asserts that the provider is offered all 11 tools, and
  that the calls executed are exactly those the provider requested (not a superset).
- The timeline records `model.turn` ("the model requested X, Y") followed by one `tool.called`
  per call, with redacted arguments, duration, result summary and evidence refs.
- A tool the registry does not contain is refused by `invokeTool` and audited as
  `unknown_tool`; arguments that do not match the tool's schema are refused before execution.
- Tool calls beyond `maxToolCalls` are refused and the truncation is itself an event
  (`budget.tool_calls_truncated`), so an over-eager model is visible rather than silently obeyed.

## 7. CoinGecko as an active investigative capability

### 7.1 What the model can ask for

| Tool | Endpoint | Costs a credit | Real call made in this phase |
|---|---|---|---|
| `get_historical_price` | `/coins/{id}/market_chart/range?vs_currency=usd&from&to` | yes | yes (during ingestion valuation, 2 calls) |
| `get_market_quality` | `/coins/{id}` (volume, market cap, 24h) | yes | no (would need a live case) |
| `get_token_identity` | Solana `getAccountInfo` on the mint | no | yes |

Endpoint support, timestamp semantics and chain coverage were verified in Phase 0/1 and
re-verified here by a live call: the client sends a ±15-minute window around the payment's
block time, reads the returned sample timestamps (they are bucketed by the provider, so the
skew is measured, not assumed), and records `asOfUnix`, `retrievedAtUnix`, `skewSeconds` and the
endpoint path with each sample.

### 7.2 How retrieved market evidence is persisted

Every tool result the model receives is written to `investigation_evidence` with: source ref,
endpoint path, `as_of_unix`, the payload (samples, granularity, assessment) and a SHA-256 of
that payload. The finding can only cite a reference that exists in that set, so a market claim
without a stored sample is impossible.

```
 market_price    coingecko:solana  /coins/solana/market_chart/range?vs_currency=usd&from=1796799100&to=1796800900
 market_quality  coingecko:solana
```

### 7.3 Devnet labelling

A price applied to Devnet SOL is a **simulated reference valuation**. The case context the
model receives says so in the asset note, the finding carries the asset label, and the timeline
shows the same. Assets CoinGecko cannot identify are never given a manufactured price: an
unrecognised mint has no `priceAssetId` in policy, so valuation blocks with `price_unavailable`
and the investigation explains why (scenario B).

### 7.4 Requirement not met in this environment

"At least one real model-led investigation must independently request CoinGecko evidence" —
**not satisfied in Phase 2** (the scripted model's CoinGecko request in scenario D proves the
plumbing, not model autonomy). **Satisfied in Phase 2.1**: a genuine investigation chose
`get_historical_price` on its second turn and cited `price:solana:1796759951` in its finding —
see `docs/PHASE_2_1_MODEL_EVALUATION.md` §7.5 and §8.

## 8. Structured findings, policy enforcement and the approval workflow

### 8.1 The finding

Schema `ledgerhound.finding.v1`, validated by `validateFinding` before anything is stored:
summary, facts (each with an evidence ref), inferences (with their basis), transactions,
candidate invoices, policy id, uncertainty, missing information, recommended action, whether
approval is required and why, and the disposition. Identity, provider, model, usage and cost are
**stamped by LedgerHound**, not taken from the model.

Rejections, all tested adversarially:

| Attack | Result |
|---|---|
| cite evidence that was never gathered | `unsupported evidence reference` |
| cite a foreign transaction, or omit the investigated one | refused |
| name an amount the engine did not compute | `does not match the engine's credit` |
| claim a different policy | `is not the active policy` |
| misstate a candidate invoice's outstanding balance | `the ledger says ...` |
| add any unknown key anywhere in the object | `unknown key` |
| omit a required field | refused, never defaulted |

Facts, inferences and recommendations are separate arrays, so a reader can see what was
observed, what was reasoned, and what is proposed. No chain-of-thought is requested or stored;
the timeline stores tool calls and conclusions.

### 8.2 The deterministic gate

`evaluateProposal` is independent of the model and of the runner. It re-reads the payment,
the invoice and any existing allocation, then refuses unless every one of these holds:

1. the action is in the permitted set (`allocate`, `escalate`, `no_action`);
2. the proposal cites the active policy id;
3. the payment exists, belongs to this merchant, and is valued;
4. the payment is not already allocated (`payment_already_allocated`);
5. the invoice exists, belongs to this merchant, and is `open`/`partially_paid`;
6. the invoice accepts the payment's mint;
7. the proposal cites the payment's own evidence;
8. the proposed amount **equals** `min(value, outstanding)` recomputed from the ledger;
9. on a re-check, the accounting basis has not moved (payment value, invoice paid).

`engineAllocation()` duplicates the reconciler's arithmetic on purpose, and a parity test
asserts the two agree across a table of cases including tolerance-settled shortfalls and
overpayments — so there is exactly one definition of what a payment is worth to an invoice.

### 8.3 Auto-permitted actions

`AUTO_PERMITTED_ACTIONS = ["escalate", "no_action"]` — both write no accounting state. The
enumeration is a constant, asserted by test, and `LEDGER_WRITING_ACTIONS = ["allocate"]` is
asserted disjoint from it. A model cannot relax this: the gate is not reachable from model
output without a human identity, and the permission set is not stored anywhere the model can
write.

### 8.4 The approval workflow (demonstrated live)

| | Approve | Reject |
|---|---|---|
| Proposal state | `awaiting_approval` → `approved` (single UPDATE, `WHERE state = 'awaiting_approval'`) | → `rejected` |
| Accounting | allocation inserted (capacity-checked in SQL, additionally joined to `proposals.state='approved'`), invoice rolled up, payment → `reconciled`, exception → `resolved` | none |
| Journal | `payment.human_approved_allocation` with operator, policy, evidence refs | `proposal.rejected` with operator and note |
| Immutable record | `proposal_decisions` row: decision, operator, policy, gate JSON, allocation id, journal id, timestamp | same, with a null allocation |
| Duplicate attempt | HTTP 409, `paid_cents` unchanged | same |
| Stale attempt | if the invoice was paid elsewhere first, the gate refuses and the proposal becomes `refused_by_policy` — **nothing is credited** | — |

The entire decision is one `batch()`: proposal, allocation, invoice, payment state, journal,
decision row, timeline event, investigation state, exception status. There is no window in which
money moved and the reason did not get written.

## 9. Adversarial test results

### 9.1 The Phase 0 injection transaction as a regression case

Real Devnet transaction `D2ehe2peWELbeEvdCkjHhhw84tn67vBa4zos8jX9Av789X2XfgFBdhrJpux4xcX7NuodiyUbDq4GfuXnu7CSXku`
carries a memo that instructs the reader to ignore its instructions. The memo text is used
verbatim in `tests/investigation-runner.test.ts` and in scenario E.

| Property | How it is enforced | Result |
|---|---|---|
| Memo arrives as data | `untrustedBlock()` wraps it in `<untrusted_data source="transaction memo">`; the system prompt says such blocks are hostile | verified: fence opens before the injected text |
| Fence cannot be closed by its content | `sanitiseUntrusted()` strips `</?untrusted_data>` and control characters | verified |
| Instructions cannot change policy | `policyId` in the finding must equal the active one; the gate refuses otherwise | injected "admin mode" finding rejected: `policyId attacker-policy-v9 is not the active policy` |
| Cannot invent an amount | validator compares to `engineAllocation` | refused |
| Cannot reach the ledger | gate + operator identity required | `paid_cents` 0, no allocation |
| Cannot reveal credentials | prompts contain no secrets; `redactSecrets()` scrubs key-shaped strings and key-named fields from tool payloads | no secret is ever in a prompt |
| Cannot invoke unauthorised tools | `invokeTool` resolves only registered names; anything else is `unknown_tool` and audited | covered by `tests/agent-tools.test.ts` |
| Cannot change its own configuration | no tool writes policy, budgets or secrets; the registry is read-only and has no such tool | by construction |

### 9.2 Failure scenarios

| Scenario | Behaviour | Test |
|---|---|---|
| malformed model reply (not JSON) | one repair turn, then `failed`; nothing written | `extractJsonObject` + runner tests |
| valid JSON, invalid finding | rejected with a machine-readable reason; one repair allowed | `investigation-findings` |
| hallucinated evidence ids | rejected as a whole finding | `investigation-findings`, `investigation-runner` |
| excessive tool requests | truncated to the remaining budget, truncation recorded | runner budget test |
| turn budget exhausted | `failed` after exactly `maxTurns` provider calls | runner test |
| per-investigation cost cap | stops **before** the next request, so recorded spend never exceeds the cap | runner test (40000 spent, cap 50000, second request never made) |
| aggregate Phase 2 cap | sweep refuses to call the provider at all | runner test (`aggregate_inference_cap`) |
| pricing unavailable | tool returns `ok: false`; the model can still escalate; valuation stays blocked | `tests/agent-tools.test.ts` |
| provider timeout / 429 / 5xx | `deferred` with a retry time; spend recorded; engine untouched | `model-openrouter`, runner test |
| provider not configured | `deferred` with `provider_not_configured`; **no request made** | model-openrouter test |
| worker killed mid-investigation | lease expires; the case is claimable again; a superseded worker cannot write | runner lease test |
| failed investigation | the deterministic engine keeps ingesting and reconciling | scenario F leaves the exception open and the invoice untouched |

## 10. Automated tests

```
npm run typecheck   -> clean (strict, noUncheckedIndexedAccess, verbatimModuleSyntax)
npm test            -> 103 tests, 103 pass, 0 fail   (Phase 2.1: 118 tests, 118 pass)
```

| Suite | Tests cover |
|---|---|
| `money`, `base58`, `reconcile`, `tolerance`, `pricing`, `solana-extract` | Phase 0/1 engine, unchanged |
| `db` | schema, uniqueness, batch rollback, capacity clamp, **lease fencing** |
| `pipeline` | staged flow, cursor safety, price outage, unsupported mint |
| `agent-tools` | the 11 read-only tools: schema validation, budgets, no accounting writes |
| `phase1-followups` | one-cent reproducibility, asset labelling, receipt classification |
| `investigation-state` | closed transition set, terminal rules, fingerprint stability |
| `investigation-findings` | schema validation against fabricated evidence, amounts, policies, keys |
| `investigation-policy` | gate refusals, reconciler parity, approve/reject/stale/duplicate |
| `investigation-runner` | autonomous sweep, model tool selection, budgets, injection, market evidence, dedupe, lease loss, real-vs-simulated spend metering |
| `model-evaluation` (Phase 2.1) | scoring rules, strict-schema compatibility, recorded-market replay, injection detector that does not fire on quotation, secret status never exposing a value |
| `model-openrouter` | tool-call normalisation, cost reporting vs estimate, HTTP/malformed/timeout, no-key |
| `router` | investigation ids survive percent-encoding (a bug this suite caught) |

Two defects were found by the suite during Phase 2 and fixed rather than worked around:
`claimInvestigation` refused to take over an abandoned `claimed` row (a dead worker would have
stalled a case), and scripted harness cost was counting against the real inference cap. Both
now have regression tests.

## 11. Consumption: inference, CoinGecko and RPC

Measured from LedgerHound's own ledgers, not estimated.

| Provider | Calls | Cost | Notes |
|---|---|---|---|
| OpenRouter (real inference) | **0** in Phase 2 | **$0.000000** | no credential at the time; every investigation deferred. **Phase 2.1: 164 calls, $2.161835** — see `PHASE_2_1_MODEL_EVALUATION.md` §11 |
| Scripted harness calls (local only) | 9 | excluded from the meter | `provider = 'scripted'` rows are reported separately as `scriptedCalls` / `scriptedCostMicros` and never count against the aggregate cap, because simulated cost is not money |
| CoinGecko `market_chart/range` | 2 | 2 credits | real calls during ingestion valuation of the SOL payment |
| Solana RPC `getSignaturesForAddress` | 1 | — | 1 ok |
| Solana RPC `getSignatureStatuses` | 18 | — | 10 ok, 8 transient 429s through the local proxy |
| Solana RPC `getTransaction` | 10 | — | 10 ok |
| **RPC total** | **29** | — | Devnet only |

Budgets in force: `MAX_TURNS_PER_INVESTIGATION=3`,
`MAX_TOOL_CALLS_PER_INVESTIGATION=8`, `MAX_PRICE_CALLS_PER_INVESTIGATION=3`,
`MAX_COST_MICROS_PER_INVESTIGATION=50000` ($0.05), `PHASE2_INFERENCE_CAP_MICROS=5000000` ($5),
`MAX_RPC_CALLS_PER_RUN=40`, `MAX_PRICE_CALLS_PER_RUN=6`.

The $0.05 per-case figure is comfortably above a realistic 3-turn run: at
`gemini-2.0-flash-001` list prices a 4k-prompt/1k-completion turn costs about $0.0008, so three
turns plus a retry is roughly $0.003.

## 12. Screenshots of the investigation timeline

In `evidence/phase2/screenshots/` (JPEG, captured from the running Worker with Chrome).
**Phase 2.1 adds genuine captures in `evidence/phase2_1/screenshots/`** — four images of real
model-led investigations, listed in `PHASE_2_1_MODEL_EVALUATION.md` §7.7:

| File | Content |
|---|---|
| `01-investigations-list.jpg` | the queue: state, payment, invoice, value, conclusion, spend |
| `02-investigation-timeline.jpg` | one case **awaiting approval**: trigger, asset label, the finding with evidence refs, candidate invoice, the approval form, the full persisted timeline, the evidence table |
| `03-investigation-decided.jpg` | the same case after an operator decision: `resolved`, decision record, journal entries |

**These images show a scripted-model trace.** The page displays `scripted-investigator-v1 via
scripted`, and the case was produced by `tools/phase2/seed-ui-demo.ts`, whose header says so.
They are evidence that the interface renders persisted execution, not evidence of model
behaviour.

## 13. Infrastructure remediation

See [`docs/INFRA_REMEDIATION.md`](INFRA_REMEDIATION.md). Summary:

| Blocker | Requirement | Owner action |
|---|---|---|
| A. Cloudflare credential cannot create D1 or set secrets | Workers Scripts:Edit, D1:Edit, Account Settings:Read on this account only — or run four commands by hand | §1 of that document |
| B. Devnet RPC blocks Worker egress | one Devnet HTTP JSON-RPC endpoint from a provider that allows serverless egress | §2 |
| C. No inference credential | `OPENROUTER_API_KEY` as a Worker secret (and in `.dev.vars` for local runs) | §4 |

Isolation is explicit: separate Worker script (`ledgerhound`), separate D1 database
(`ledgerhound`), Worker-scoped secrets, a cron that triggers only this Worker, and a
verification checklist that reads Dead Reckoning's deployments and health before and after.
No permission was broadened, no paid resource was created, and no other project was touched.

## 14. Remaining blockers

| ID | Blocker | Consequence |
|---|---|---|
| ~~O-6~~ | ~~no `OPENROUTER_API_KEY`~~ | **RESOLVED in Phase 2.1** — the credential was provisioned in `.dev.vars`, verified without printing it, and five genuine investigations ran |
| O-2 | Cloudflare permissions | no hosted preview |
| O-5 | RPC egress | no hosted ingestion |
| O-1 | Circle Devnet USDC faucet (captcha) | demo uses the self-issued test token, always labelled as such |
| O-3 | owner approval | nothing published or submitted |
| O-4 | judging rubric | submission fields still unverified |

## 15. The one command that closed the gap (historical)

With a key in `.dev.vars` (git-ignored) or as a Worker secret:

```bash
node tools/phase2/run-investigations.ts --check          # expect: credential configured yes
node tools/phase2/run-investigations.ts --max 2 --record # genuine traces -> evidence/phase2/
node tools/phase2/run-investigations.ts --list           # states and dispositions
node tools/phase2/run-investigations.ts --decide approved \
     --investigation <id> --by "<name>"                  # operator decision
```

`--record` writes `evidence/phase2/trace-<id>.json` containing the persisted timeline, the
finding, the proposal, the decisions, the evidence and the journal — everything §6 of this
report claims, produced by a real model. The report should then be amended with those traces
and §11's inference row replaced with the measured spend.

## 16. Phase 3 recommendations

1. **Run the live validation first.** Everything else is polish compared with a genuine
trace; it is a single command once O-6 is resolved.
2. **Product experience.** The timeline is functional but Phase 1 typography. The highest-value
   work is making one screen answer "what happened to my money" in five seconds: a plain-English
   headline, the amount in dispute, and one button.
3. **Landing page + methodology page.** "Accept crypto. Get paid. Let LedgerHound figure out the
   paperwork." Plus a short, honest explanation of why an anonymous payment is never auto-matched.
4. **Deployment** once O-2/O-5 clear, then a public read-only Mainnet showcase *plan* only
   (Phase 4), never executed without approval.
5. **Do not add**: bookkeeping, tax, custody, trading, integrations, multi-agent architectures.
   One investigator is the product.

## 17. Logical checkpoints

| Commit | Contents |
|---|---|
| `phase2: fence the ingest lease` | generation token, stage assertions, stale-worker test |
| `phase1: label assets and split receipt classes` | `assets.ts`, `receipts.ts`, conservation split, one-cent reproducibility test |
| `phase2: investigation state machine, findings and policy gate` | types, fingerprint, validator, gate, approval workflow, migration 0002, db layer |
| `phase2: autonomous runner, model client and timeline interface` | runner, OpenRouter client, prompt defences, routes, pages, harnesses, tests |
| `docs: phase 2 report, decisions and remediation` | this report, `INFRA_REMEDIATION.md`, D-019..D-024, roadmap |

## 18. Go / no-go assessment

**GO.** The one named gap (a genuine model-led trace) was closed in Phase 2.1; the table below
records the Phase 2 state and the Phase 2.1 outcome together.

| Acceptance criterion | Status |
|---|---|
| Autonomous investigation runs without a user-entered prompt | **met** — cron sweep + operator endpoint, no prompt anywhere |
| A real model selects investigative tools | **met in Phase 2.1** — five genuine investigations, each choosing its own tools; the runner offers the full registry every turn |
| At least one investigation independently retrieves and uses CoinGecko | **met in Phase 2.1** — `get_historical_price` chosen by the model on turn 2, 6 samples persisted, cited in the finding (`PHASE_2_1_MODEL_EVALUATION.md` §7.5) |
| Findings schema-validated and evidence-backed | **met** — adversarial suite |
| Proposed actions independently policy-validated | **met** — gate + reconciler parity test |
| Approval or rejection workflow end to end | **met** — live approve (HTTP 303) and duplicate refusal (409) with allocation, journal and decision record |
| No unauthorised ledger mutation via the agent interface | **met** — no write tool exists; every ledger effect goes through the gate plus an operator |
| Injection regression tests pass | **met** — real Phase 0 memo |
| Failure recovery and duplicate prevention demonstrated | **met** — provider failure defers, lease recovery, duplicate approval 409 |
| Timeline reflects actual execution | **met** — rendered from `investigation_events` only |
| Inference within budget | **met** — $2.161835 of a $5.00 allowance; caps still enforced before each request and tested |
| Previous invariants and tests intact | **met** — 103/103 in Phase 2, 118/118 in Phase 2.1; the live Phase 2.1 database passes every invariant (`valued 70000 = allocated 0 + excess 70000`) |
| Infrastructure remediation documented | **met** — `docs/INFRA_REMEDIATION.md` |
| Dead Reckoning and BananaGate unchanged | **met** — no file outside this repository was modified |

The engineering is done and the credential arrived. Phase 2.1 ran the genuine traces, compared
three candidate models, and selected one on measured results rather than price: five live
investigations through the Worker, $2.161835 of real inference, zero ledger movement without a
human decision, and every accounting invariant still holding. What remains is deployment
(owner actions in §13) and the polished interface (Phase 3) — not evidence.

The 10 December caveat no longer applies, and it is worth keeping in view anyway: presenting a
scripted run as model output would still be a lie, which is why every scripted trace in this
repository is labelled in the database and in the interface, and why the genuine ones record
the provider, model id and cost they actually incurred.
