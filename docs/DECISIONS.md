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
