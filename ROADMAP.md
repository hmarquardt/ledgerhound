# Roadmap

Internal submission target: **14 December 2026**. Hard go/no-go checkpoint:
**10 December 2026** — the complete workflow must be demonstrable by then, or the
scope shrinks or the entry is dropped so Dead Reckoning is not put at risk.

Status legend: **done** · **next** · planned.

## Phase 0 — Feasibility and foundation (done, 2026-12-08)

- [x] Authoritative research recorded with dates, sources and limitations
- [x] Independent repository, license, documentation, CI
- [x] Integer money engine, deterministic reconciler, valuation rules, policies
- [x] Fetch-only Solana evidence layer, tested on real chain payloads
- [x] Four Devnet wallets, funded, with on-chain provenance
- [x] Four genuine Devnet transactions (referenced, unreferenced, SOL-valued,
      unsupported mint with injection memo)
- [x] Independent re-verification of every signature
- [x] Machine-readable reconciliation proof: exact match, unidentified payment,
      historical valuation, idempotency, duplicate protection, unsupported mint
      rejection, stale/unavailable price handling
- [ ] Genuine Circle Devnet USDC in the evidence — **blocked on a human captcha**
      (see SOURCE_REGISTRY § 5.2); the identical code path is proven with a
      self-issued 6-decimal test token

## Phase 1 — Accounts-receivable engine (09 Dec) — **done**

Goal achieved: the same engine, durable, behind a Worker. Report:
[docs/PHASE_1_REPORT.md](docs/PHASE_1_REPORT.md).

- [x] D1 schema and migrations (see ARCHITECTURE data model); `ingest_key` UNIQUE
- [x] Merchant configuration: wallet address, accepted mints, policy version
- [x] Customer records
- [x] USD invoices with deterministic Solana Pay references
- [x] Payment request page + QR code (client-side render, no library at runtime)
- [x] Discovery loop over merchant wallet + per-reference lookups, durable cursors
- [x] Durable ingestion: append-only evidence row + payment row in one transaction
- [x] Historical valuation persisted with its price evidence
- [x] Reconciliation against the pure engine; allocations and exceptions persisted
- [x] Partial payments, overpayments, unidentified payments, unsupported tokens
- [ ] Explicit per-merchant `settlementToleranceCents` (default 0) so a one-cent
      price-movement shortfall can be settled within a declared, auditable tolerance
      (see `docs/DECISIONS.md` D-012)
- [x] CSV export with one row per decision and its evidence identifiers
- [x] Tests: D1 integration via Miniflare plus the existing pure-engine suite

Exit criteria met: an invoice created in the Worker was settled by genuine Devnet payments
with durable, re-runnable evidence, and a forced mid-pipeline interruption recovered with
no double application (report §7).

## Phase 2 — Autonomous investigation (10 Dec) — **done**

Goal achieved: an investigator that starts, progresses and concludes without a prompt.
Report: [docs/PHASE_2_REPORT.md](docs/PHASE_2_REPORT.md).

- [x] Persistent investigation state machine (queued → … → awaiting_approval → resolved,
      plus deferred / failed / budget_exhausted) with leases, fencing and attempts
- [x] Triggered by new or materially changed exceptions (content fingerprint); unchanged
      exceptions cost nothing
- [x] Autonomous scheduled pass after each cron ingestion, and an operator-triggered pass
      through the same function
- [x] Read-only tool set with typed schemas (11 tools, unchanged from Phase 1)
- [x] OpenRouter client with configurable model, verified tool calling, cost accounting and
      response normalisation
- [x] JSON-Schema-validated findings: facts with evidence refs, inferences, candidate
      invoices, uncertainty, recommended action, approval requirement, disposition
- [x] Deterministic policy gate outside the model; amounts recomputed from the ledger;
      stale and duplicate proposals refused
- [x] Complete operator approval and rejection flow with an immutable decision record and
      resulting journal entries (demonstrated live)
- [x] Prompt-injection defences and the Phase 0 memo as a regression case
- [x] Cost / time / tool-call / turn caps enforced **before** each request, plus a $5
      aggregate Phase 2 cap; no signing capability at all
- [x] Investigation timeline interface rendered from persisted execution events
- [x] **A model-led trace with a real provider** — closed in Phase 2.1 (O-6 resolved)

Exit criteria met: each Phase 0 exception type resolves or escalates without a human, and no
code path lets the agent change accounting state.

## Phase 2.1 — Live agent validation (08 Dec) — **done**

Report: [docs/PHASE_2_1_MODEL_EVALUATION.md](docs/PHASE_2_1_MODEL_EVALUATION.md).

- [x] Credential verified without exposing it; `.dev.vars`, `.env` and `.wallets/` proven
      git-ignored by rule
- [x] Live catalogue check of three candidate models, and both capabilities *exercised*
      (tool call + strict JSON Schema) rather than assumed
- [x] Five genuine investigations through the Worker: unreferenced, ambiguous, unsupported
      mint, historical valuation, adversarial memo
- [x] One investigation independently selected `get_historical_price` and used the returned
      market evidence in its disposition
- [x] Seven financial-enforcement properties re-checked on the live database; every accounting
      invariant still holds; $2.161835 of $5.00 inference spent
- [x] Production model chosen on measured correctness, with the cheaper alternative documented
- [x] Budgets recalibrated from measurement (turns, output tokens, wall clock, per-case cost)
- [x] Deployment authorisation restated as exact owner actions (`INFRA_REMEDIATION.md` §6)

## Phase 3 — Product experience (11 Dec)

- [ ] Overview, invoice creation, public payment request, payments, exceptions,
      agent activity, evidence explorer, reports/exports, about/methodology
- [ ] Landing page: "Accept crypto. Get paid. Let LedgerHound figure out the paperwork."
- [ ] Distinct visual identity, Elastic Banana attribution, accessible contrast,
      keyboard navigation, no speculative-trading aesthetics
- [ ] Deploy to `ledgerhound.elasticbanana.com` on its own Worker and D1

## Phase 4 — Demonstration environment (12–13 Dec)

- [ ] Public read-only Mainnet showcase **plan** (funding estimate + instructions),
      not executed without explicit owner approval
- [ ] Interactive Devnet playground clearly labelled as simulated and non-monetary
- [ ] No signing keys in the application; no arbitrary transaction signing endpoint

## Phase 5 — Hackathon readiness (13–14 Dec)

- [ ] Submission fields confirmed from the authoritative form
- [ ] Architecture diagram, screenshots, social preview graphic
- [ ] Non-technical and technical submission descriptions
- [ ] ~150-second video storyboard and recording
- [ ] Evidence manifest + independent verification checklist
- [ ] Owner approval before submission or publication

## Explicitly out of scope

Trading, swaps, custody, yield, fiat off-ramping, multi-chain support, and anything
that would require the application to hold or move funds.
