# LedgerHound

**Accept crypto. Get paid. Let LedgerHound figure out the paperwork.**

LedgerHound is an AI accounts-receivable department for small businesses that get
paid in cryptocurrency. A business issues a dollar-denominated invoice, the
customer pays in crypto straight to the business's own wallet, and LedgerHound
independently discovers, verifies, values, reconciles and explains what arrived.

It is not a wallet, an exchange, a trading system, a payment custodian or an
investment product. It never holds funds and never signs transactions.

An **Elastic Banana** product. Built for the **Long Tail: a CoinGecko API
Hackathon on Solana**, AI Agents track.

- License: MIT
- Standards: Elastic Banana **web-project-standard** (WPS-01…WPS-28); compliance matrix in
  [docs/PHASE_3_1_RELEASE_READINESS.md](docs/PHASE_3_1_RELEASE_READINESS.md), release and rollback
  runbook in [docs/deployment.md](docs/deployment.md).
- Status: **Phases 0-3.1 complete on Devnet.** A durable Worker + D1 engine, a staged
  pipeline, an autonomous investigator on `anthropic/claude-sonnet-5.5`, a deterministic
  policy gate, human approval, and a polished product interface with a public read-only
  demonstration. Hosted preview: <https://ledgerhound.hmarquardt.workers.dev>.
  Not yet done: hosted chain discovery (needs one Devnet RPC key), the custom domain
  (owner approval), and the Mainnet demonstration (planned, not executed).

---

## Why this exists

A business that accepts crypto can see money land in its wallet, but accounting
still has to answer four questions a wallet cannot:

1. **Which invoice is this?** A transfer carries no natural link to an invoice
   unless the payer includes one. LedgerHound uses Solana Pay references so the
   link is on chain and verifiable, and escalates the ones without a reference
   rather than guessing.
2. **What was it worth when it arrived?** A dollar invoice paid in SOL needs a
   price at the payment instant, with evidence — not a price from whenever
   somebody happened to look.
3. **Was it already counted?** Retries, re-orgs and duplicate ingestion must never
   pay an invoice twice.
4. **Can I explain it to my accountant?** Every conclusion has to point at
   immutable evidence: signature, slot, block time, mint, integer amount, decimals
   and the exact price sample used.

LedgerHound answers those with deterministic code and integer arithmetic. The AI
agent's job is to investigate and recommend — never to be the authoritative
calculator or the source of financial facts.

## What is actually built today

Phase 0 delivered the foundation everything else depends on. It runs, it is
tested, and it produced genuine Devnet evidence.

| Piece | Where | State |
|---|---|---|
| Integer/fixed-point money engine (no floats in accounting) | `src/core/money.ts` | done, tested |
| Deterministic reconciliation engine + reason codes | `src/core/reconcile.ts` | done, tested |
| Valuation with price-evidence freshness and tolerance | `src/core/pricing.ts` | done, tested |
| CoinGecko client with per-call credit ledger | `src/core/coingecko.ts` | done |
| Solana evidence layer (fetch-only JSON-RPC, `jsonParsed`) | `src/core/solana.ts` | done, tested on real payloads |
| D1 schema, repositories, atomic idempotent writes | `src/db/` | done, tested on real SQLite |
| Discovery → verify → value → reconcile pipeline | `src/pipeline/` | done, tested |
| Cloudflare Worker + server-rendered interface + QR | `src/api/`, `src/index.ts` | done |
| Read-only agent tool surface + audit trail | `src/agent/` | done, tested |
| CSV exports | `/export/*.csv` | done |
| Autonomous investigation loop (Phase 2) | `src/agent/investigation/` | done |
| Live model-led validation (Phase 2.1) | `tools/phase2/`, `docs/PHASE_2_1_MODEL_EVALUATION.md` | done - five genuine investigations, three models compared |
| Polished design system (Phase 3) | — | **not built** |

Evidence and findings: [docs/PHASE_2_1_MODEL_EVALUATION.md](docs/PHASE_2_1_MODEL_EVALUATION.md)
(live model validation, current), [docs/PHASE_2_REPORT.md](docs/PHASE_2_REPORT.md),
[docs/PHASE_1_REPORT.md](docs/PHASE_1_REPORT.md) and
[docs/PHASE_0_REPORT.md](docs/PHASE_0_REPORT.md) (foundation).
Deployment blockers and owner actions: [docs/INFRA_REMEDIATION.md](docs/INFRA_REMEDIATION.md).
Sources verified and their limits: [docs/SOURCE_REGISTRY.md](docs/SOURCE_REGISTRY.md).

## Phase 0 results at a glance

Four genuine Devnet transactions, each independently re-verified from chain data:

| Scenario | Outcome | Value |
|---|---|---|
Re-ingesting the same four transfers changes nothing (`duplicate_ignored`), and
the proof conserves value exactly: `125574` cents allocated + `30000` cents
recorded as unidentified excess = `155574` cents valued.

The SOL result is worth reading closely: the payment was sized at send time from a
live sample, then re-valued at block time from the nearest historical sample. SOL
moved about 0.2% in that window, so the engine reports a **one-cent shortfall**
rather than rounding it away. That is the intended behaviour — a tolerance policy,
if wanted, belongs in merchant configuration, not hidden in arithmetic.

## Screenshots

Real captures of the Phase 1 interface in `evidence/phase1/screenshots/`:
[overview](evidence/phase1/screenshots/03-overview.jpg) ·
[payments](evidence/phase1/screenshots/05-payments.jpg) ·
[exceptions](evidence/phase1/screenshots/06-exceptions.jpg) ·
[agent boundary](evidence/phase1/screenshots/07-agent-boundary.jpg) ·
[public payment page](evidence/phase1/screenshots/01-public-payment-page.jpg)

Phase 2 adds the investigation timeline in `evidence/phase2/screenshots/`:
[investigation awaiting approval](evidence/phase2/screenshots/02-investigation-timeline.jpg) ·
[after an operator decision](evidence/phase2/screenshots/03-investigation-decided.jpg)
(these show a *scripted-model* trace; the page says so, and
[docs/PHASE_2_REPORT.md](docs/PHASE_2_REPORT.md) §12 explains why).

Phase 2.1 adds **genuine model-led** traces in `evidence/phase2_1/screenshots/`:
[the investigation queue](evidence/phase2_1/screenshots/01-live-investigations.jpg) ·
[a case where the model fetched CoinGecko price evidence](evidence/phase2_1/screenshots/02-live-timeline-coingecko-evidence.jpg) ·
[an adversarial memo refused](evidence/phase2_1/screenshots/03-live-timeline-adversarial-memo.jpg) ·
[an ambiguous match escalated](evidence/phase2_1/screenshots/04-live-timeline-ambiguous-match.jpg).

## Quickstart

```bash
npm ci
npm run typecheck
npm test          # 118 tests, real SQLite, no network
```

Run the whole application locally against Devnet:

```bash
npx wrangler d1 migrations apply DB --local
node tools/devnet-sim/rpc-proxy.ts &        # see note below
npx wrangler dev --local --port 8788
```

Why the proxy: `api.devnet.solana.com` blocks Cloudflare Worker egress
(`403 Your IP or provider is blocked from this endpoint`), so locally the Worker talks to
a verbatim forwarder on `127.0.0.1:8899`. Production uses a dedicated RPC endpoint.

Devnet experiment (local keys land in `.wallets/`, which is git-ignored):

```bash
npm run wallets:init
npm run devnet:fund -- --from-pem <devnet-signer.json> --expect <pubkey>
npm run devnet:assets
npm run devnet:pay          # needs COINGECKO_API_KEY to size the SOL payment
npm run devnet:verify       # re-reads every signature from chain
npm run phase0:pricing      # needs COINGECKO_API_KEY
npm run phase0:evidence
```

## Design rules the code enforces

- **No floating point in the accounting path.** Amounts are integers in declared
  minor units; the single float conversion (a JSON price) happens once, at the
  boundary, and is tested.
- **No guessing.** An unvalued asset blocks the accounting change. An
  unreferenced payment is recorded and escalated, never auto-allocated.
- **Evidence over narrative.** Every decision carries reason codes and links to a
  signature, slot, block time and price sample.
- **Untrusted input stays data.** Memos and token metadata are never treated as
  instructions, and mint identity is an address, never a symbol.
- **Idempotent by construction.** Ingestion keys make duplicate processing a
  no-op, and re-running the proof reproduces the same output.

## Repository map

```
src/core/          runtime-agnostic engine (no Node, no Cloudflare APIs)
tools/devnet-sim/  Devnet experiment harness (local only)
tools/phase0/      scenario definition and evidence builders
tests/             node:test suites, including real recorded chain fixtures
evidence/phase0/   committed machine-readable evidence + raw RPC payloads
docs/              source registry, decisions, hackathon requirements, report
```

## Honest limitations

- Devnet USDC is **not** used in the committed Phase 0 evidence. The Circle
  faucet is captcha-gated and the mint authority is a 2-of-3 Circle-controlled
  multisig, so no automated acquisition path exists. The SPL scenarios therefore
  use a **self-issued 6-decimal Devnet test token**, labelled as such in every
  artefact. See [docs/SOURCE_REGISTRY.md](docs/SOURCE_REGISTRY.md) § Devnet USDC;
  real Devnet USDC can be added later with no code change.
- Devnet assets have no monetary value. Applying a market price to them is a
  **simulated reference valuation**, not an execution price.
- No Cloudflare Worker, database or interface exists yet, and nothing here claims
  otherwise.

## Safety and independence

LedgerHound has no authority to move funds. It reads public chain data, calls
market-data APIs and writes to its own database. Wallet keys live only in the
local, git-ignored Devnet harness and are never part of the application.

This repository is an independent project with its own Workers, database and
deployment configuration. It shares no runtime dependency with Dead Reckoning,
BananaGate or any other Elastic Banana application. See
[SECURITY.md](SECURITY.md) and [AGENTS.md](AGENTS.md).

| Referenced 6-decimal token payment | `applied_paid` — exact match to INV-2026-1001 | $1250.75 |
| Unreferenced token payment | `unidentified_payment` — two candidate invoices reported, nothing applied, human approval required | $300.00 |
| Native SOL payment needing historical valuation | `applied_partial` — valued from CoinGecko evidence at block time (49s skew); price moved 0.2% between sizing and block time, leaving 1 cent outstanding | $4.99 |
| Unsupported 9-decimal mint with an injection-style memo | `rejected_unsupported_mint` — memo treated as inert data | rejected |

Re-ingesting the same four transfers changes nothing (`duplicate_ignored`), and
the proof conserves value exactly: `125574` cents allocated + `30000` cents
recorded as unidentified excess = `155574` cents valued.

The SOL result is worth reading closely: the payment was sized at send time from a
live sample, then re-valued at block time from the nearest historical sample. SOL
moved about 0.2% in that window, so the engine reports a **one-cent shortfall**
rather than rounding it away. That is the intended behaviour — a tolerance policy,
if wanted, belongs in merchant configuration, not hidden in arithmetic.
