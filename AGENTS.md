# AGENTS.md — operating instructions

Instructions for any AI agent or engineer working in this repository. Read this
before changing code. It encodes constraints that are easy to violate by accident
and expensive to discover late.

## What this project is

An autonomous crypto accounts-receivable product for small businesses. It observes
payments into a merchant's own wallet, values them, reconciles them against
dollar-denominated invoices, and explains each decision with evidence. It is an
Elastic Banana entry in the CoinGecko × Superteam Solana "Long Tail" hackathon,
**AI Agents track**.

It is **not** a wallet, exchange, trading system, custodian or investment product.

## Hard rules

1. **Never hold or move funds.** No signing code in the application. Keys exist only
   in `tools/devnet-sim/` behind `.wallets/` (git-ignored, 0600).
2. **Never fabricate evidence.** No invented signatures, responses, screenshots or
   test results. If a probe fails, write down the failure.
3. **No floating point in the accounting path.** Amounts are `bigint` in declared
   minor units. Prices cross the float boundary exactly once, via
   `usdMicrosFromJsonNumber()`.
4. **No guessing in reconciliation.** An unvalued asset blocks; an unreferenced
   payment escalates. If you find yourself adding a heuristic that decides which
   invoice an anonymous payment belongs to, stop — that is the product's
   deliberate refusal.
5. **Mint identity is an address.** Never trust a symbol, name or memo.
6. **Idempotency is mandatory.** Anything that writes accounting state must key on
   `ingestKey` and must be safe to run twice.
7. **Do not touch other Elastic Banana projects.** Separate repository, Worker,
   database and secrets. No shared databases or runtime imports. The shared CoinGecko
   entitlement may be used only within its scope, with pacing and its own usage ledger.
8. **Nothing gets published or submitted** (repo visibility, social posts, hackathon
   form, mainnet transactions, wallet funding, domain purchases) without explicit
   owner approval.

## How to run everything

```bash
npm ci                 # install
npm run typecheck      # tsc --noEmit, must be clean
npm test               # node --test tests/*.test.ts, must be green
```

Devnet experiment (all Devnet, no monetary value):

```bash
npm run wallets:init
npm run devnet:fund -- --from-pem <signer> --expect <pubkey>
npm run devnet:assets
COINGECKO_API_KEY=... npm run devnet:pay
npm run devnet:verify
COINGECKO_API_KEY=... npm run phase0:pricing
npm run phase0:evidence
```

Secrets come from the environment. Never write a key into a file in this repository.

## Where things live

| Path | Purpose | Rules |
|---|---|---|
| `src/core/` | engine shared by tooling and (later) the Worker | no Node APIs, no Cloudflare APIs, no dependencies |
| `tools/devnet-sim/` | Devnet harness | Node + Solana SDK allowed; never imported by `src/` |
| `tools/phase0/` | scenario definition + evidence builders | must reproduce evidence deterministically |
| `tests/` | `node:test` suites | may read committed evidence as fixtures |
| `evidence/phase0/` | committed machine-readable evidence + raw RPC payloads | append, never hand-edit |
| `docs/` | research, decisions, requirements, reports | every claim must be reproducible |

## Style and conventions

- TypeScript, ES modules, explicit `.ts` import specifiers (Node type stripping, no build step).
- Comments explain **why** and the consequence of a rule; not what the line does.
- Errors are typed and machine-readable (`reasonCode`, `MoneyError.code`, `RpcError.details`).
- Public functions are pure where practical; input/output contracts live in `src/core/types.ts`.
- New domain behaviour needs: a type, a pure function, a unit test, and a line in
  `docs/DECISIONS.md` if it changes what the product promises.
- Commit messages: imperative, scoped (`core: reject transfers without a resolved mint owner`).

## Review checklist before committing

- [ ] `npm run typecheck` clean
- [ ] `npm test` green
- [ ] No secrets, keys or `.wallets/` content staged
- [ ] New monetary logic uses `mulDiv`/`parseDecimal`, never `Number` arithmetic
- [ ] New decision paths have explicit reason codes
- [ ] Anything claimed in docs was actually executed
- [ ] Evidence files regenerated with their command, not hand-edited

## Current state (keep this honest)

Phase 0 is complete on Devnet. The Worker, D1, agent and UI do not exist yet. The
only outstanding Phase 0 gap is genuine Circle Devnet USDC, which needs one human
faucet interaction — everything else is proven with a self-issued 6-decimal Devnet
test token that is never described as USDC.

See `ROADMAP.md` for what comes next and `docs/PHASE_0_REPORT.md` for the evidence.
