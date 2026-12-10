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
npm test               # node --test tests/*.test.ts, must be green (142 today)
```

Phase 3 tooling (the product surface and the hosted checks):

```bash
node tools/phase3/build-assets.ts        # logo/favicon/OG image into public/
node tools/phase3/screenshots.ts         # browser QA + screenshots (fails on overflow/console errors)
node tools/phase3/verify-hosted.ts       # 19 checks against the deployed Worker
node tools/phase3/export-demo-snapshot.ts --db <sqlite> --out evidence/phase3/demo-snapshot.sql
```

Deploying (the working Elastic Banana path — OAuth session, *not* the env-file token):

```bash
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler d1 migrations apply ledgerhound --remote
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler deploy
```

The investigator (Phase 2). The first two work without a model credential; the third needs
`OPENROUTER_API_KEY` and is the only way to produce a genuine model-led trace.

```bash
npm run phase2:simulate                       # labelled simulation of the whole lifecycle
npm run phase2:seed-ui                        # one labelled investigation, for the timeline UI
npm run phase2:screenshots                    # capture the interface
npm run phase2:check                          # is a provider configured?
npm run phase2:investigate -- --max 2 --record # genuine run, needs OPENROUTER_API_KEY
```

Phase 2.1 validation (real money, small): these spend inference, so they have their own
ceilings and refuse to run without a credential.

```bash
node tools/phase2/verify-provider.ts --record   # credentials, catalogue, exercised capabilities (~$0.004)
node tools/phase2/evaluate-models.ts --record   # 3 models x 5 cases, ceiling $3 (~$0.50)
node tools/phase2/evaluate-models.ts --models <id> --scenarios valuation   # one cell
node tools/phase2/seed-live-scenarios.ts --db <sqlite> --source-db <sqlite> # the five-case database
node tools/phase2/screenshots-2-1.ts            # genuine timelines, needs a running Worker
```

Running the application locally (needs `workerd`, which ships with wrangler):

```bash
npx wrangler d1 migrations apply DB --local     # apply schema to local D1
node tools/devnet-sim/rpc-proxy.ts &            # Devnet forwarding proxy (why: SECURITY/SOURCE_REGISTRY)
npx wrangler dev --local --port 8788             # the Worker + local D1
curl -X POST localhost:8788/api/ingest -H "Authorization: Bearer $ADMIN_TOKEN"
node tools/phase1/check-invariants.ts           # accounting invariants against live D1
node tools/phase1/screenshots.ts                # interface capture (Chrome)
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
| `src/db/` | schema, repositories, atomic write batches | every write idempotent |
| `src/pipeline/` | discovery → verify → value → reconcile | stages must stay separable |
| `src/agent/` | read-only tool surface + audit | no tool may write accounting state |
| `src/api/` | routes, pages, QR, CSV | nothing private on public routes |
| `evidence/phase0/`, `evidence/phase1/` | evidence + screenshots | append, never hand-edit |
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

## Release standard (mandatory)

LedgerHound is an Elastic Banana web property and follows
`hmarquardt/elasticbanana` → `skills/web-project-standard/SKILL.md` (**WPS-01…WPS-28**). The
compliance matrix, the defects found against it and the evidence for each item live in
`docs/PHASE_3_1_RELEASE_READINESS.md`.

The rules that are easiest to break by accident:

- Every HTML document needs the **percent-encoded inline SVG favicon**, including login and 404.
- Public pages are indexable with a canonical URL; the workspace, payment requests, login and 404
  are `noindex` and load **no** analytics.
- All responses carry the full security header set — add a route through `html()`/`json()`/
  `textResponse()`, never a bare `new Response()`.
- Releases go through CI (`docs/deployment.md`); `wrangler deploy` by hand is break-glass only, and a
  D1 Time Travel bookmark is recorded before any migration.

## Current state (keep this honest)

Phases 0, 1, 2, 2.1, 3, 3.1, 3.2, **Phase 4 (Mainnet demonstration, security closeout, locked cinematic video, authorized fund recovery, and final public read-only release)** are complete. **153 tests** pass (`npm test`), `npm run typecheck` is clean, and the feature freeze and deployment gates remain intact.

**Production Devnet (public read-only demo):** <https://ledgerhound.elasticbanana.com> (Worker
`ledgerhound`, D1 `ledgerhound` `ece76d9e-6ab6-476f-b6cd-4fd7a61779a8`, `NETWORK=devnet`,
`POLICY_ID=ledgerhound-devnet-v1`, CFLab Analytics Site 13 `as_Rt4EQBAYVaDaFaTnGjxtWk`, 7 invoices,
12 payments, `301942` valued cents, `126322` allocated cents, `INGEST_ENABLED=0`,
`PAYMENT_REQUESTS_DISABLED=1`, homepage links prominently to both Devnet and Mainnet demos).

**Isolated Mainnet demonstration (completed historical archive, funds recovered):**
<https://ledgerhound-mainnet.hmarquardt.workers.dev/demo> (separate Worker `ledgerhound-mainnet`,
separate D1 `4e6ef46c-ff9d-47c4-a589-596ac08076ca`, `NETWORK=mainnet-beta`, genesis
`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`, `POLICY_ID=ledgerhound-mainnet-v1`, Circle USDC
`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` + native SOL, `INGEST_ENABLED=0`,
`INVESTIGATIONS_ENABLED=0`, `PAYMENT_REQUESTS_DISABLED=1`, `DEMO_STATUS=completed_funds_recovered`,
no custom domain, `noindex`, analytics disabled). Final verified accounting conservation remains
untouched: **2,740¢ received = 2,739¢ allocated + 1¢ excess + 0¢ unallocated**. All Mainnet
demonstration funds (`22.50 USDC` and `0.090693965 SOL`) were recovered across three finalized
transactions (`evidence/phase4-mainnet/recovery-execution.json`), both demonstration wallets hold
`0` lamports and `0` token accounts, and the owner confirmed Coinbase receipt (financially closed).
Final approved cinematic demo video is locked at `video/out/ledgerhound-demo-final.mp4`
(`video/final-deliverable-manifest.json`) and published publicly on YouTube at
<https://youtu.be/AWwdxjcfpRA>. Both Workers run the accepted visual-alignment release `86bb3be`
(CI run `48435887903`, `51/51` 5-viewport geometry assertions + `43/43` Devnet / `44/44` Mainnet QA),
and the GitHub repository `hmarquardt/ledgerhound` is verified public. LedgerHound is **feature-frozen**.

**Still owner-gated / not authorised:** Hackathon form submission and any social publication.
Records: `docs/FINAL_PUBLIC_RELEASE_REPORT.md`, `docs/HACKATHON_SUBMISSION_PACKAGE.md`,
`docs/PHASE_4_MAINNET_REPORT.md`.

What changed in Phase 2.1, and why it is stated rather than assumed:

- **The Phase 2 default model no longer exists** at the provider. Any deployment still pinned to
  `google/gemini-2.0-flash-001` would defer every case. The default is now measured, and
  `node tools/phase2/verify-provider.ts` is the check to run before a release.
- **Budgets were recalibrated from measurement**, not preference: 3 → 6 turns, 1200 → 3000
  output tokens, $0.05 → $0.15 per case, 45 s → 90 s. The first evaluation attempt measured the
  old limits failing, not the models; that run is kept as evidence.
- **Scripted traces are still labelled** (`provider: "scripted"`) in the database and in the
  interface, and the genuine ones record the real provider, model id, per-turn latency and
  cost. Nothing scripted is presented as model output, and vice versa.

Two assets are involved and must never be confused: a self-issued 6-decimal Devnet test
token (no value, not USDC) and, once funded, genuine Circle Devnet USDC. Labelling rules
are in `docs/PHASE_1_REPORT.md` §4.

See `docs/PHASE_2_1_MODEL_EVALUATION.md` for the live validation and
`docs/PHASE_1_REPORT.md` for the Phase 1 evidence; `ROADMAP.md` says what comes next.
