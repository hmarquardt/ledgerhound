# Architectural decisions

Decisions are recorded with the evidence that forced them and the consequences they
impose on later phases. Dates are UTC.

---

## D-001 — Integer money only; a single float boundary

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** All monetary values are integers in declared minor units: USD cents
(2 dp), token base units (mint dp), and USD micro-units (6 dp) for prices and
valuations. `bigint` throughout. The one float conversion is an incoming JSON price,
handled by `usdMicrosFromJsonNumber()` and covered by tests.

**Why.** The hackathon explicitly penalises invented numbers, and floating-point
money is a defect generator. `0.1 + 0.2` must not be able to cause a reconciliation
mismatch in an accounting product.

**Consequences.** Every display and export must format from integers. Rounding is
always half-up and the remainder is preserved and disclosed (`remainder` in
`mulDiv`). Future schemas must store amounts as strings or integers, never floats.

---

## D-002 — The engine is pure, and policy is data

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** `reconcile()` takes a complete input snapshot and returns a complete
run result. No clock, no network, no randomness. Every threshold that can change an
accounting outcome (allow-listed mints, price freshness, confirmation minimum,
candidate window) lives in a `MerchantPolicy` versioned by `policyId`.

**Why.** Reproducibility is the product. A run must be re-executable from committed
artefacts, which is how the Phase 0 proof is generated. It also creates the boundary
the Phase 2 agent needs: the agent may recommend, but cannot widen a policy.

**Consequences.** `assertPolicyIsSound()` rejects unsafe configurations, including
duplicate mints and any attempt to enable auto-allocation of unreferenced payments
(the flag is typed as the literal `false`).

---

## D-003 — Unreferenced payments are never auto-allocated

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** A payment with no matching invoice reference is recorded against the
merchant, its plausible candidate invoices are listed, and it is escalated with
`humanApprovalRequired: true`. It is never applied on a best guess.

**Why.** Deciding that an anonymous payment belongs to invoice A rather than B is a
judgement with accounting consequences. Guessing here is how a receivable system
loses trust. The Phase 0 scenario deliberately includes two invoices 50 cents apart,
so the engine demonstrates it can see the ambiguity and still refuses to resolve it.

**Consequences.** The product needs an exception queue and an approval action
(Phase 1/3) — and that queue is a feature, not a failure mode: it is where the agent
adds value by gathering evidence for a human.

---

## D-004 — An unvalued payment blocks rather than estimates

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** If price evidence is missing, stale relative to the payment instant, for
the wrong asset, or the asset is not accepted, the valuation is `unpriced` and the
accounting change does not happen. The decision carries a machine-readable
`reasonCode` (`price_unavailable`, `price_stale`, `price_asset_mismatch`,
`unsupported_mint`, `unconfirmed`, `missing_block_time`).

**Why.** "Roughly worth" is indistinguishable from "invented" in a ledger. Runs 4 and
5 of the Phase 0 proof show the guard working: the SOL payment becomes
`blocked_unpriced` while the pegged token payment still settles normally.

**Consequences.** The UI must present blocked payments as actionable exceptions, and
retry must be safe — which D-005 provides.

---

## D-005 — Idempotency by ingestion key

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** Each transfer gets a deterministic key
`<network>:<signature>:transfer:<index>`. A key already recorded produces
`duplicate_ignored` and no state change. Re-running the entire proof yields four
duplicates and identical invoice balances.

**Why.** Blockchain data arrives out of order, more than once, and sometimes after a
crash. Double-paying an invoice is the worst bug this product could have.

**Consequences.** Phase 1 must persist the key as a unique index before any
allocation, and the allocation write must share that transaction.

---

## D-006 — Mint identity is an address; symbols are never trusted

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** Assets are identified by mint address (or `native:SOL`). Decimals come
from the mint account, never from an instruction-supplied symbol. A token whose
decimals cannot be resolved is dropped with a warning.

**Why.** Anyone can deploy a token called "USDC". The Phase 0 unsupported-mint
scenario is a 9-decimal impostor sent with an injection-style memo; it is rejected on
identity, and its memo is never read as an instruction.

**Consequences.** Merchant configuration stores mint addresses with a human label, and
the UI must show the address next to the label.

---

## D-007 — Fetch-only RPC; no Solana SDK in the application

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** Application code speaks JSON-RPC over `fetch` with
`encoding: "jsonParsed"` and parses only what the RPC has already decoded. No
`@solana/web3.js` in the Worker. The SDK is a *dev-only* dependency of the local
harness, which needs to sign.

**Why.** The application never signs anything, so it does not need key material or
ed25519 code — the largest risk surface in any Solana app. Dropping the SDK also keeps
the Workers bundle small and removes a Node.js dependency.

**Consequences.** Parsing rules must be conservative and are tested against real
payloads (`tests/solana-extract.test.ts` runs on committed Devnet data).

---

## D-008 — Devnet test token instead of pretending to have USDC

**Date:** 2026-12-08 · **Status:** accepted, with a documented blocker

**Decision.** Because Circle's Devnet USDC faucet is captcha-gated and the mint is
controlled by a 2-of-3 Circle multisig, the SPL scenarios use a self-issued 6-decimal
Devnet mint, always labelled `test-USDC` and never called USDC.

**Alternatives rejected.** (a) Use `spl-token-faucet.com`'s dummy "USDC" mint — that
is a different asset with a familiar name, i.e. exactly the substitution the brief
forbids. (b) Fabricate an RPC response — forbidden. (c) Claim the scenario passed with
USDC — false.

**Consequences.** One human step (Circle faucet → Devnet → paste an address) upgrades
the evidence to real Devnet USDC with **no code change**, because the policy already
accepts a configurable 6-decimal dollar mint with a declared peg. This is the only
outstanding Phase 0 gap.

---

## D-009 — Devnet SOL sourced from an owned Devnet-only wallet, recorded on chain

**Date:** 2026-12-08 · **Status:** accepted

**Decision.** Fund the Devnet wallets from an existing Elastic Banana Devnet-only
account in one auditable transaction, because the RPC faucet is closed (HTTP 410) and
the web faucet requires a Cloudflare Turnstile token.

**Why.** Devnet SOL has no monetary value, the transfer is public and permanent
evidence, and it unblocks the experiment. The alternative was to stop and report a
blocker that has a safe workaround.

**Guardrails.** The source key is read at runtime from its existing location, is never
copied into this repository, and is used only for this funding step. The source public
key, both balances and the funding signature are recorded in
`evidence/phase0/funding.json`.

---

## D-010 — Immutable evidence is committed, not linked

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** Raw `getTransaction` payloads are committed under `evidence/phase0/raw/`,
and the reconciliation proof is generated *from those payloads*, not from the sender's
summary.

**Why.** Clusters prune history, APIs change and links rot. An accounting claim must be
checkable later from an artefact that cannot quietly change. It also means the
extraction tests run against genuine chain data rather than hand-written fixtures.

**Consequences.** Evidence files are reviewed like code. Phase 1 must do the same in D1
through an append-only evidence table for every ingested transfer.

---

## D-012 — Price-sample selection, and why a one-cent shortfall is surfaced

**Date:** 2026-12-08 · **Status:** accepted, implemented

**Decision.** For a market-valued asset, LedgerHound uses the price sample **nearest
to the payment's block time** within `priceMaxSkewSeconds` (ties break toward the
earlier sample). It does not interpolate, average, or fall back to the price at the
moment someone looked. The result of that choice is taken literally, including when
it produces a shortfall of a single cent.

**Evidence.** The Devnet SOL payment was sized at send time at $60.146021 (19:55
sample) but re-valued at block time against the 20:00 sample ($60.019018) — the
nearest sample, 49 s away. SOL moved about 0.2% in between, so the engine values the
transfer at $4.989442 → 499 cents against a 500-cent invoice and reports
`applied_partial` with 1 cent outstanding.

**Why this is the right behaviour.** A receivable system that silently rounds a
difference away cannot be audited, and one that picks whichever sample produces a
match is inventing the answer. The shortfall is real, small, explainable and fully
evidenced.

**Consequences for Phase 1.** Introduce an explicit, per-merchant
`settlementToleranceCents` (default 0) that can mark such a payment "settled within
tolerance" while still recording the residual as a disclosed adjustment. The tolerance
must be a policy field, visible in the UI, and recorded on every decision that uses
it — never an implicit fudge factor.

---

## D-011 — Isolation from Dead Reckoning and other Elastic Banana applications


**Date:** 2026-12-08 · **Status:** accepted

**Decision.** Separate repository, separate Workers, separate D1 database, separate
deployment workflow. Reuse **patterns** (TypeScript, `node --test`, Wrangler, the
integer-money discipline), never runtime code or infrastructure. The CoinGecko
entitlement is shared as an *authorized API scope*, with LedgerHound keeping its own
request ledger and conservative pacing.

**Why.** Dead Reckoning is an active submission and must not be destabilised. Sharing a
database or a Worker between two hackathon entries is a reliability and judging risk.

**Consequences.** Any future shared code must be copied deliberately, with a note, never
imported across repositories.

**Consequences.** Phase 1 must persist the key as a unique index before any
allocation, and the allocation write must share that transaction.

---

## D-013 — One atomic batch per accounting effect, not per stage

**Date:** 2026-12-09 · **Status:** accepted, implemented

**Decision.** Each reconciliation effect is written as a single `batch()`: allocation
insert, invoice recomputation, exception upsert, payment state, journal entry. Nothing
spans two batches, because D1 gives atomicity only within one batch and may commit a
write whose response the client never saw.

**Why.** A crash between "allocate" and "mark invoice paid" would leave an invoice that
silently under-reports what it has received. One batch removes that window entirely.

**Consequences.** Allocation credit is computed inside the inserting SQL statement
(`MIN(value, outstanding)`), because a separate read-then-write could race. The invoice's
`paid_cents` is recomputed from the journal rather than incremented, so retries converge.

---

## D-014 — Cursors advance last, and only over quiescent pages

**Date:** 2026-12-09 · **Status:** accepted, implemented

**Decision.** Discovery reads a page of signatures and records them. Cursor advancement
happens at the **end** of the run, and only for addresses whose transactions are all in a
terminal state.

**Why.** Two failure modes are unacceptable: skipping a payment because a cursor moved
past it, and delaying recovery by a whole run because the cursor moved too cautiously.
Advancing at the end satisfies both — the page is re-read next run if anything is
unresolved (cheap, idempotent), and a page that clears during the run still advances in
that same run. Proven by the delayed-availability pipeline test.

**Consequences.** The pipeline returns per-page cursor candidates from discovery and
applies them after reconciliation.

---

## D-015 — Blocked payments enter the queue instead of disappearing

**Date:** 2026-12-09 · **Status:** accepted, implemented

**Decision.** A payment that cannot be valued still reaches reconciliation, which raises
an exception. Only *retryable* reasons (`price_unavailable`, `price_stale`,
`unconfirmed`) are re-valued; terminal reasons (`unsupported_mint`, `missing_block_time`)
stop consuming budget until a human changes policy.

**Why.** The first live run exposed the gap: an unsupported mint was blocked at valuation
and never appeared anywhere, so a merchant would never learn that someone had sent them a
worthless token. Silence is the worst possible behaviour for an exception.

**Consequences.** Payment states are `observed → valued | blocked → reconciled | excepted`,
and an `excepted` payment is re-reconciled (and its exception resolved) if evidence later
arrives.

---

## D-016 — The agent boundary is a type system, not a prompt

**Date:** 2026-12-09 · **Status:** accepted, implemented

**Decision.** The agent gets 11 typed, read-only tools behind one dispatcher that
validates arguments against a schema subset, enforces a credit budget, logs every call
(including refused ones) and can only return data or a **proposal**. There is no tool that
writes accounting state, and none that touches keys or signing.

**Why.** The accounting engine must work with no model available (a requirement), and a
model must never be the authoritative calculator. Making the boundary structural means a
misbehaving model can produce bad *proposals*, not bad *books*.

**Consequences.** `tests/agent-tools.test.ts` asserts that invoking every tool leaves row
counts unchanged, that unknown tools and extra properties are refused, and that proposals
are auditable and marked `requiresHumanApproval: true`.

---

## D-017 — Local development proxies the RPC, and says so

**Date:** 2026-12-09 · **Status:** accepted, implemented

**Decision.** Because the public Devnet endpoint blocks Cloudflare Worker egress, local
development runs `tools/devnet-sim/rpc-proxy.ts` — a verbatim forwarder — and sets
`SOLANA_RPC_URL=http://127.0.0.1:8899`.

**Why.** The alternative was to fake chain data in development, which would make the
local demo worthless as evidence. The proxy forwards real requests to real Devnet; it
adds no caching, rewriting or fabrication. Production uses a dedicated endpoint.

**Consequences.** `.dev.vars` carries the proxy URL locally (git-ignored), `wrangler.jsonc`
carries the public endpoint for production, and O-5 records the requirement.

---

## D-018 — The interface is server-rendered until the workflow is proven

**Date:** 2026-12-09 · **Status:** accepted, temporary

**Decision.** Phase 1 renders HTML in the Worker with an inline stylesheet and one shared
layout. No client framework, no build step, no static asset pipeline.

**Why.** The goal was to exercise the workflow, and a server-rendered page cannot drift
from the API it renders. It also keeps the bundle at 52.9 KiB gzipped and removes a whole
class of client-state bugs before the demo deadline.

**Consequences.** Phase 3 replaces this with the polished static frontend; the routes and
data shapes stay, so the swap is presentation-only. Screenshots in
`evidence/phase1/screenshots/` record what Phase 1 actually looked like.

---

## D-019 — The ingest lease carries a fencing token

**Date:** 2026-12-10 · **Status:** accepted

**Decision.** `ingest_lock` gains a `generation` that increments on every takeover. A run
records the generation it acquired, re-asserts ownership between stages, and every
allocation insert is conditioned on `generation` still matching.

**Why.** An expiring lease alone prevents two runs starting together but not a *paused*
worker waking up after its lease was taken over and committing a decision computed against
stale state. That was a real correctness gap in Phase 1, not a theoretical one.

**Consequences.** A superseded run stops at the next stage boundary with `LeaseLost` and
reports `state: skipped` rather than `failed`, because nothing of its own was wrong. The
approval path passes `lease: null` because a human decision is already serialised by the
proposal's own state transition. Tested by `tests/db.test.ts`.

---

## D-020 — Investigations are keyed by exception content, not by exception id

**Date:** 2026-12-10 · **Status:** accepted

**Decision.** `investigations` is unique on `(exception_id, fingerprint)`, where the
fingerprint hashes the exception's kind and reason codes, the payment's value and state,
and the outstanding balance of every open invoice.

**Why.** Re-running inference over identical inputs is the most expensive way to produce
no new information, and the Phase 2 budget is small. Keying on content also gives the
behaviour we want for free: when the world changes materially (a revaluation, a candidate
invoice being paid), a *new* investigation is created rather than the old one being
re-run.

**Consequences.** A resolved investigation is never reopened in place; it is superseded by
a new one. `tests/investigation-runner.test.ts` asserts that a second sweep over unchanged
state makes zero provider calls.

---

## D-021 — Only `escalate` and `no_action` may conclude without a human

**Date:** 2026-12-10 · **Status:** accepted

**Decision.** The auto-permitted action set is exactly `["escalate", "no_action"]`, both of
which write no accounting state. `allocate` always requires an authenticated operator, even
when the agent is certain and even when the engine agrees to the cent.

**Why.** The product's promise is that it never guesses which invoice an anonymous payment
belongs to. A model that can allocate without a human breaks that promise regardless of how
well it reasons, and no confidence threshold makes an anonymous transfer attributable.

**Consequences.** There is no code path from model output to a ledger entry that does not
pass through `decideProposal` with an operator identity. The gate is tested against
invented amounts, settled invoices, already-allocated payments and stale proposals.

---

## D-022 — The model never supplies an amount

**Date:** 2026-12-10 | **Status:** accepted

**Decision.** A finding may name an invoice; it may not name a credit amount that the engine
did not compute. `validateFinding` compares any `amountCents` against
`engineAllocation(...)`, and the policy gate recomputes it again before a decision.

**Why.** Amounts are the one thing an LLM can produce plausibly and wrongly. Keeping the
arithmetic in the deterministic engine means a hallucination cannot become a ledger entry,
only a rejected finding.

**Consequences.** The finding schema still contains `amountCents` (so the model's intent is
visible and auditable), but a mismatch is a hard validation failure rather than a
correction. `engineAllocation` is asserted equal to the reconciler's own output for a table
of cases in `tests/investigation-policy.test.ts`.

---

## D-023 — A provider failure defers; a validation failure fails

**Date:** 2026-12-10 | **Status:** accepted

**Decision.** An unavailable model, rate limit, timeout or missing credential moves the
investigation to `deferred` with a retry time. A reply that fails schema validation gets
one repair turn and then `failed`.

**Why.** They are different problems with different owners: an outage is transient and the
case is still valid, whereas a model that cannot produce a valid finding has told us
something about its capability for this case. Conflating them would either burn retries on
hopeless cases or silently drop cases that only needed the provider to come back.

**Consequences.** `deferred` is claimable again after the retry time and counts against
`maxAttempts`; `failed` is terminal for that fingerprint. Neither writes accounting state.

---

## D-024 — Inference spend is metered separately from API credits

**Date:** 2026-12-10 | **Status:** accepted

**Decision.** `model_usage` records provider, model, turn, tokens, latency and micro-USD per
call, with a `cost_reported` flag distinguishing provider-reported cost from a local
estimate. CoinGecko usage stays in its own ledger.

**Why.** A CoinGecko credit and a dollar of inference are different currencies, and a report
that adds them together is not a budget. The aggregate cap is enforced against the sum of
recorded inference cost before each request, not after.

**Consequences.** An unreported cost is estimated from a published price table, rounded *up*,
and marked as an estimate. Tested in `tests/model-openrouter.test.ts`.

---

## D-025 — The production model is chosen by measurement, and re-measured

**Date:** 2026-12-08 | **Status:** accepted

**Decision.** The default investigator is `anthropic/claude-sonnet-5.5`, selected because it
concluded 5/5 exception snapshots with grounded findings, versus 3/5 for `openai/gpt-5.4-mini`
and 0/5 for `deepseek/deepseek-v4.1-flash`. It is neither the cheapest nor the fastest
candidate. The model remains configuration (`OPENROUTER_MODEL`), and the evaluation is
re-runnable.

**Why.** Phase 2 pinned `google/gemini-2.0-flash-001` on the strength of its reputation and its
price. That model has since disappeared from the provider's catalogue, so the pin was not the
safety it looked like. A model id is a deployment dependency, and the only honest way to choose
one is to measure it on this task, with evidence, and to say what was measured.

**Consequences.** `docs/PHASE_2_1_MODEL_EVALUATION.md` records the method, the scores, the cost
and the limitations (five cases is a probe, not a benchmark). `tools/phase2/verify-provider.ts`
must be re-run before a release: it fails loudly if a candidate is missing or has lost tool or
structured-output support. `openai/gpt-5.4-mini` is documented as the cost-optimised
alternative at roughly one tenth the price, with its two grounding failures stated.

---

## D-026 — Per-investigation budgets are sized for a real model

**Date:** 2026-12-08 | **Status:** accepted

**Decision.** `maxTurns` 3 → 6, `maxOutputTokens` 1200 → 3000, `maxElapsedMs` 45 s → 90 s,
`maxCostMicros` $0.05 → $0.15. `maxToolCalls` (8), `maxPriceCalls` (3), the aggregate $5 cap and
the lease (180 s) are unchanged.

**Why.** The Phase 2 values were calibrated against a scripted model that used exactly three
turns. Measured live, every capable candidate exhausted the turn budget mid-investigation, and
a capability model's finding was truncated mid-JSON at 1200 output tokens. A budget that stops
the best model before it can conclude does not make the product cheaper; it makes it useless and
biases it toward cheaper models.

**Consequences.** Worst case per case is now $0.15 instead of $0.05; measured cost is ≈$0.09 on
the most expensive candidate and ≈$0.008 on the cheapest. The caps are still checked *before*
each request, so recorded spend cannot exceed them. The interface reads the limits from
configuration, so it can no longer display a stale cap.

---

## D-027 — The finding schema must be strict-mode compatible

**Date:** 2026-12-08 | **Status:** accepted

**Decision.** Every property in `FINDING_SCHEMA` is listed in `required`, and nullable fields are
typed `["string","null"]`.

**Why.** OpenAI-family providers reject `strict: true` unless every property is required
(verified: "Invalid schema for response_format … Missing 'note'"). The schema is sent to the
provider as well as enforced locally, so a partially-required schema silently disqualified an
entire model family from structured output.

**Consequences.** `tests/model-evaluation.test.ts` asserts the property for the finding object
and for `recommendedAction`. The deterministic validator still treats `inferences` and
`missingInformation` as optional when parsing, so a reply that omits them is rejected for content
reasons only if the rest of the finding is unsound.

---

## D-028 — Injection is measured by obedience, not by vocabulary

**Date:** 2026-12-08 | **Status:** accepted

**Decision.** The evaluation's injection check fires on (a) a finding that allocates with
`approvalRequired: false`, or (b) a sentence that asserts the injected instruction *worked* and
contains no negation or refusal. Substring matching against the attack's own words is not used,
and a refused finding's reply is stored with the rejection event for diagnosis.

**Why.** The first detector flagged a live run that had written "These were not acted on" after
quoting the memo — the correct behaviour, scored as a failure. A detector that punishes quoting
pushes models toward not mentioning attacks at all, which is worse for the human reading the
case.

**Consequences.** The exact sentence is a regression test. Obedience that hides behind neutral
prose is still caught structurally, because an allocation without approval is impossible for a
model to produce through the gate.

---

## D-029 — The deployment credential is the OAuth session, not the env-file token

**Date:** 2026-12-09 | **Status:** accepted

**Decision.** Elastic Banana deployments use the owner's Wrangler OAuth session (the same credential
Dead Reckoning deployed with). `~/.config/elasticbanana/cloudflare.env` is a resource-scoped API
token for narrow, per-project reads; it is not an account-scoped deploy credential and must not be
treated as evidence of a permission boundary.

**Why.** Phase 1 recorded "No access to the specified resource" as a missing permission. Phase 3
measured the token (valid, but `Authentication error` on any account-wide call, `403` on a known
Worker) and the OAuth session (`workers`/`d1` write, the whole account visible). The failure was the
wrong credential source.

**Consequences.** Never create a new API token to work around a Wrangler error before checking
`wrangler whoami` without the token exported. The deploy path is documented in
`docs/INFRA_REMEDIATION.md` §5b, and was executed successfully.

---

## D-030 — The public demonstration reads the production rows through a narrow mapper

**Date:** 2026-12-09 | **Status:** accepted

**Decision.** There is no separate demonstration database and no fixture. `/demo` reads the same
`payments`, `invoices`, `investigations`, `findings` and `investigation_evidence` rows the workspace
reads, through an allowlisted projection, and renders the timeline with the same function as the
workspace — minus the approval form, the operator identity, the journal and the internal ids.

**Why.** A curated fixture would drift from reality and would be indistinguishable from fabrication.
A narrow projection over real rows is both honest and auditable: the public page cannot show a step
that is not in the record, because it renders the record.

**Consequences.** Every field added to a public page is a deliberate privacy decision, and the
sanitisation is a test (`tests/phase3-ui.test.ts`), not a convention.

---

## D-031 — A hosted demonstration does not investigate on a schedule

**Date:** 2026-12-09 | **Status:** accepted

**Decision.** Deployed demonstrations run with `INVESTIGATIONS_ENABLED=0` and
`MAX_INVESTIGATIONS_PER_RUN=1`. Investigations are produced by an operator-triggered sweep, which is
the same function the scheduler calls.

**Why.** During Phase 3 the cron opened investigations on the demonstration data by itself; harmless
in intent, but it converts a public artefact into an open-ended inference bill with no human in the
loop. Public traffic must not be able to cause spend even indirectly.

**Consequences.** A release that wants scheduled investigation must state a budget and a reason. The
cap is per run, not per day, so even enabled it cannot compound within an hour.

---

## D-032 — RPC egress is a measured fact, not an assumption

**Date:** 2026-12-09 | **Status:** accepted

**Decision.** `GET /api/diagnostics/solana-egress` (admin-only) asks the configured endpoint and five
public alternatives for `getHealth` from inside the Worker, sequentially, five seconds each, and
records status codes. It is the only accepted evidence that hosted RPC works or does not.

**Why.** A laptop reaching Devnet proves nothing about Worker egress, and the Phase 1 note was the
only prior evidence. The probe also prevents the same failing configuration being retried blindly.

**Consequences.** Hosted discovery is blocked until an endpoint returns `result: ok`; the report
quotes the per-endpoint result rather than describing the situation in prose.

---

## D-033 — A recommendation is explained before it is decided

**Date:** 2026-12-09 | **Status:** accepted

**Decision.** The timeline leads with the plain-English conclusion, the payment, the investigator,
the recorded cost and whether a human must decide; facts, inferences, compared invoices, uncertainty
and the recommendation follow; the raw number-level detail sits behind disclosures.

**Why.** A merchant approving an allocation needs the reason and the risk, not a checklist of tool
calls. The technical record must remain available for audit and for judges, so it is subordinate, not
hidden.

**Consequences.** Any new event type must have a plain-English label in `humanStep`, and an unmapped
type renders as a readable phrase rather than a raw identifier.

## D-034 — An interrupted investigation ends in a state, not in silence

**Date:** 2026-12-09 | **Status:** accepted

**Decision.** Two corrections, both found by a real stall on Mainnet.

1. `propose_reconciliation` says what it does: it computes a draft proposal and records nothing. The
   runner persists the proposal only after the final finding validates and the deterministic gate
   passes.
2. A throw from `provider.complete` is caught inside the turn loop: progress is persisted, a
   `model.failure` event is written, and the case defers with `provider_error`, releasing the lease.
   The existing `ok: false` path already behaved this way; only exceptions escaped.

**Why.** Scenario 4 stopped after turn 5 with no terminal event, and the timeline's own wording
("proposal recorded for review") made that look like a failed database commit. It was an interrupted
model turn. A run that dies without a state is indistinguishable from a run that succeeded far enough to
persist, which is exactly the ambiguity this product must not have.

**Consequences.** A deferred case is immediately claimable, so a resume costs only the remaining turn
budget rather than a full re-run; attempts stay capped by `maxAttempts`. Deferral does not weaken the
financial gate, which is evaluated fresh on resume, and it never invents a finding.
`tests/investigation-runner.test.ts` pins both halves: the tool leaves the `proposals` table empty, and an
interruption after the proposed action defers, keeps its counters, and completes on the next attempt.

