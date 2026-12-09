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
npm test               # node --test tests/*.test.ts, must be green (138 today)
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

Phases 0, 1, 2, 2.1 and 3 are complete on Devnet: durable Worker + D1 engine, staged pipeline,
autonomous investigator, deterministic action gate, approval workflow, the polished product
interface, a public read-only demonstration, **135 tests**, and **genuine model-led
investigations** with a measured choice of production model (`anthropic/claude-sonnet-5.5`,
5/5 cases grounded and concluded).

**Deployed:** <https://ledgerhound.hmarquardt.workers.dev> — Worker `ledgerhound`, D1 `ledgerhound`
(`ece76d9e-6ab6-476f-b6cd-4fd7a61779a8`), own secrets, own `*/5` cron with scheduled
investigation **off**. Provisioned with the existing Elastic Banana Wrangler **OAuth session** —
not with the resource-scoped token in `~/.config/elasticbanana/cloudflare.env`, which is what the
Phase 1 "permission failure" actually was (`docs/DECISIONS.md` D-029).

**Unblocked (Phase 3.2):** hosted chain discovery now works against an authenticated Helius Devnet
endpoint, proven by genesis hash (`EtWTRABZ…`, `matchesDeployment: true`) and by a genuine transfer
discovered, verified, valued and investigated on the deployment. `SOLANA_RPC_URL` is a Worker
**secret** and must never be declared under `vars` in `wrangler.jsonc` — that conflict (Cloudflare
error 10053) is now a regression test. That work also uncovered and fixed a real defect: discovery
used the cursor as `getSignaturesForAddress`'s `before` parameter and so walked backwards into
history, never seeing a new payment. See `docs/PHASE_3_2_OPERATIONAL_CLOSEOUT.md` §15–§20.

**Registered (Phase 3.2, addendum 2):** CFLab Analytics Site 13 `as_Rt4EQBAYVaDaFaTnGjxtWk` (slug
`ledgerhound`, primary domain `ledgerhound.elasticbanana.com`) with collector reception proven, and the
owner-approved reconciliation of INV-2026-2002 (748¢ against a 750¢ invoice, 2¢ of declared
tolerance) is on the public timeline. **Still owner-gated:** the `ledgerhound.elasticbanana.com`
release and the CI deployment secrets.

**Not authorised:** `ledgerhound.elasticbanana.com` (route written, commented), Mainnet
execution, hackathon submission, any publication or social post. Plans: `docs/PHASE_4_MAINNET_PLAN.md`,
`docs/HACKATHON_REQUIREMENTS.md`.

**Phase 3.1 (release readiness):** 136 tests, the canonical Elastic Banana validator passes with 0
errors and 0 warnings against the live Worker (`check-live --browser`), 82/82 machine release checks,
security headers, CSRF, durable rate limits, `/robots.txt`, `/sitemap.xml`, `/version.json` with the
exact commit, and a gated CI deploy path. Still blocked: hosted chain discovery (one Devnet RPC
secret), CFLab Analytics Site registration, and the custom-domain release — all owner actions, listed
in `docs/PHASE_3_1_RELEASE_READINESS.md` §15.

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
