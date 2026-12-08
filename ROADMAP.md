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

## Phase 2 — Autonomous agent (10 Dec, go/no-go)

- [ ] Agent loop over unresolved exceptions with bounded tool budget
- [ ] Read-only tool set with typed schemas
- [ ] JSON-Schema-validated findings: finding, evidence ids, confidence, recommended
      action, policy id, approval required
- [ ] Deterministic policy validation outside the model before any state change
- [ ] Prompt-injection defences: external content fenced and labelled as data;
      injection test cases including the Phase 0 memo payload
- [ ] Cost/time/tool-call caps; kill switch; no signing capability at all
- [ ] Visible audit trail of tool calls, evidence and conclusions

Exit criteria: the agent resolves or escalates each Phase 0 exception type on Devnet
without a human, and cannot change accounting state directly.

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
