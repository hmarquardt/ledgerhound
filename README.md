# LedgerHound

**You run your business. We'll follow the money.**

LedgerHound is an autonomous crypto accounts-receivable application for small businesses that accept cryptocurrency. A business issues a dollar-denominated invoice, the customer pays straight to the business's own Solana wallet, and LedgerHound independently discovers, verifies, values with historical CoinGecko data, reconciles, and investigates exceptions — with deterministic software handling routine settlements and human approval required for AI-proposed allocations.

It is **not** a wallet, exchange, trading system, payment custodian, or investment product. It never holds funds, never moves money, and never stores signing keys in the application.

An **Elastic Banana** product. Built for the **CoinGecko × Superteam Solana "Long Tail" Hackathon** (**AI Agents track**).

- **Demo Video (2m 53s, YouTube):** <https://youtu.be/AWwdxjcfpRA>
- **Homepage & Solana Devnet Public Demo (no sign-in):** <https://ledgerhound.elasticbanana.com/> · <https://ledgerhound.elasticbanana.com/demo>
- **Completed Solana Mainnet Public Demo (Circle USDC + native SOL, no sign-in):** <https://ledgerhound-mainnet.hmarquardt.workers.dev/demo>
- **Status:** Feature-frozen complete release (`153/153` tests passing, `tsc --noEmit` clean, Elastic Banana web-project-standard WPS-01…WPS-28 compliant).
- **License:** MIT

---

## Why this exists

A business that accepts crypto can see transfers land in its wallet, but accounting still has to answer four questions a wallet cannot:

1. **Which invoice is this?** A transfer carries no natural link to an invoice unless the payer includes one. LedgerHound derives deterministic Solana Pay reference keys so routine referenced payments settle automatically via deterministic software, while unreferenced or ambiguous receipts escalate instead of guessing.
2. **What was it worth when it arrived?** A dollar invoice paid in SOL requires a verified historical price at the finalized block timestamp — backed by CoinGecko market evidence, not a spot price fetched hours later.
3. **Was it already counted?** Retries, re-orgs, and duplicate ingestion must never credit an invoice twice. Every write keys idempotently on `ingestKey`.
4. **Can I explain it to my accountant?** Every decision points to verifiable evidence: transaction signature, slot, finalized block time, mint address, integer minor-unit amount, historical CoinGecko sample and digest, and an append-only auditable accounting journal.

**Separation of responsibilities:** Deterministic integer-cent (`BigInt`) software handles routine referenced settlements and enforces accounting conservation and policy gates. The autonomous AI investigator gathers evidence, queries CoinGecko when needed, explains exceptions, and proposes resolutions — and **every AI-proposed allocation requires explicit human approval** before any ledger balance changes.

---

## Live CoinGecko & Solana Proof

### 1. Completed Solana Mainnet Demonstration (`mainnet-beta`)
Live read-only archive: <https://ledgerhound-mainnet.hmarquardt.workers.dev/demo> (genesis `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`, genuine Circle USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` + native SOL).

- **Five finalized Mainnet transactions across four USD invoices:** exact Circle USDC settlement (`$10.00`), partial USDC payment + completion (`$7.50 + $5.00 = $12.50`), referenced native SOL payment (`0.05 SOL` valued from CoinGecko historical pricing), and an unreferenced `0.03 SOL` payment (`$1.84` vs open `$1.83` invoice `INV-M-1004`).
- **Autonomous investigation & model-selected CoinGecko lookup:** The investigator (`anthropic/claude-sonnet-5.5`) autonomously called `get_historical_price` (`/coins/solana/market_chart/range`), survived an interrupted turn and resumed cleanly from durable D1 state on Attempt 2, passed the deterministic policy gate, and waited for merchant approval.
- **Actual merchant approval & exact conservation:** The merchant approved the `$1.83` allocation through the interface, leaving **`$27.40 received = $27.39 allocated + $0.01 excess + $0.00 unallocated`** (zero overpayment absorption, zero duplicates on re-ingestion). All demonstration funds (`22.50 USDC` and `0.090693965 SOL`) were subsequently recovered and confirmed Completed; payment requests are retired and the ledger is frozen read-only.

### 2. Solana Devnet Demonstration (`devnet`)
Live read-only demo: <https://ledgerhound.elasticbanana.com/demo> (7 invoices, 12 verified Devnet payments in `test-usd` + Devnet SOL with no monetary value, 6 model-led investigations covering ambiguous unreferenced receipts, unsupported mints, adversarial memos treated as inert data, settlement tolerances, and CoinGecko valuation evidence; `$3,019.42` reference valued = `$1,263.22` allocated + `$1,756.20` unallocated).

---

## What is built

| Component | Location | State |
|---|---|---|
| Integer / fixed-point money engine (zero floats in accounting) | `src/core/money.ts` | complete, tested |
| Deterministic reconciliation engine + machine-readable reason codes | `src/core/reconcile.ts` | complete, tested |
| Historical CoinGecko valuation, freshness/skew checks & credit ledger | `src/core/pricing.ts`, `src/core/coingecko.ts` | complete, tested |
| Solana fetch-only JSON-RPC evidence layer (`jsonParsed`, genesis checks) | `src/core/solana.ts` | complete, tested |
| D1 schema, atomic idempotent writes & durable leases | `src/db/`, `migrations/` | complete, tested |
| Staged ingestion pipeline (`discover → verify → value → reconcile`) | `src/pipeline/` | complete, tested |
| Autonomous investigator, bounded read-only tools & deterministic policy gate | `src/agent/` | complete, tested |
| Cloudflare Worker UI, public read-only `/demo/*` exploration & CSV exports | `src/api/`, `src/index.ts` | complete, verified across 5 viewports |
| Credential redaction across diagnostics, errors, evidence & D1 | `src/core/redact.ts`, `tests/credential-redaction.test.ts` | complete, tested |
| Release standards & gated CI deployment | `.github/workflows/ci.yml`, `docs/deployment.md` | complete, verified |

Key reports and evidence:
- [docs/FINAL_PUBLIC_RELEASE_REPORT.md](docs/FINAL_PUBLIC_RELEASE_REPORT.md) — public release verification, 5-viewport visual alignment QA, and fund recovery closeout
- [docs/PHASE_4_MAINNET_REPORT.md](docs/PHASE_4_MAINNET_REPORT.md) — Mainnet acceptance evidence, Explorer links, and accounting proofs
- [docs/PHASE_2_1_MODEL_EVALUATION.md](docs/PHASE_2_1_MODEL_EVALUATION.md) — live 3-model × 5-case measured evaluation
- [docs/HACKATHON_SUBMISSION_PACKAGE.md](docs/HACKATHON_SUBMISSION_PACKAGE.md) — verified hackathon requirements mapping and submission copy
- [docs/PHASE_3_1_RELEASE_READINESS.md](docs/PHASE_3_1_RELEASE_READINESS.md) — Elastic Banana WPS-01…WPS-28 compliance matrix
- [docs/SOURCE_REGISTRY.md](docs/SOURCE_REGISTRY.md) — verified external sources and platform constraints

---

## Quickstart

```bash
npm ci
npm run typecheck
npm test          # 153 tests, real SQLite + real Mainnet/Devnet snapshots, no network
```

Run locally against local D1:

```bash
npx wrangler d1 migrations apply DB --local
npx wrangler dev --local --port 8788
```

---

## Design rules the code enforces

- **No floating point in the accounting path.** Amounts are `bigint` in declared minor units; JSON prices cross the float boundary exactly once via `usdMicrosFromJsonNumber()`.
- **No guessing.** Unvalued assets block; unreferenced payments escalate to the investigator and require human approval for any proposed allocation.
- **Evidence over narrative.** Every decision carries reason codes and persisted references (signature, slot, block time, mint address, CoinGecko price sample, payload SHA-256).
- **Untrusted input stays data.** Memos and token metadata are fenced strictly as data and never treated as instructions; mint identity is always the on-chain address.
- **Idempotent by construction.** Ingestion keys make duplicate processing a no-op; re-ingestion produces zero duplicate accounting effects.

---

## Repository map

```text
src/core/              runtime-agnostic accounting, valuation, Solana & redaction engine
src/db/                D1 repositories, atomic idempotent batches & conservation rollups
src/pipeline/          discover → verify → value → reconcile stages
src/agent/             bounded read-only tools, autonomous investigator & policy gate
src/api/               Worker router, merchant workspace & public read-only /demo/* surface
tests/                 153 node:test suites (engine, D1, agent, WPS, redaction, public demo)
tools/                 reproducible verification, browser QA, asset & local operator scripts
evidence/              persisted Devnet & Mainnet snapshots, QA reports & screenshots
docs/                  architecture decisions, phase reports, release & submission records
video/                 deterministic narration, storyboard, captions & deliverable manifest
```

---

## Safety and independence

LedgerHound never holds funds and has zero signing code anywhere in `src/`. It reads public chain data, queries CoinGecko market data, and writes only to its own Cloudflare D1 database. Local demonstration keypairs used during Phase 4 Mainnet execution and fund recovery live strictly outside this repository (`0600`), and both demonstration wallets hold `0` lamports and `0` token accounts.

This repository is an independent Elastic Banana project with its own Workers, databases, secrets, and deployment pipeline. It shares no runtime dependency or state with Dead Reckoning, BananaGate, or any other Elastic Banana application. See [SECURITY.md](SECURITY.md) and [AGENTS.md](AGENTS.md).
