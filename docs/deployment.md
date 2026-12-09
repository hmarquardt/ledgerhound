# Deployment and rollback runbook

LedgerHound runs as one Cloudflare Worker (`ledgerhound`) with one D1 database (`ledgerhound`).
Everything below is either a release gate or a recovery step; nothing here is routine local work.

## 1. Resources (independent by design)

| Resource | Value |
|---|---|
| Worker | `ledgerhound` |
| D1 database | `ledgerhound` — `ece76d9e-6ab6-476f-b6cd-4fd7a61779a8` (region ENAM) |
| Cron | `*/5 * * * *` — ingestion only; scheduled investigation **off** |
| Static assets | `./public` via the `ASSETS` binding (brand files, `og.png`) |
| Secrets | `ADMIN_TOKEN`, `COINGECKO_API_KEY`, `OPENROUTER_API_KEY`, `SOLANA_RPC_URL` |
| Vars | `PUBLIC_BASE_URL`, `CFLAB_SITE_ID`, `DEPLOY_COMMIT`, plus the investigation budgets in `wrangler.jsonc` |
| Preview origin | <https://ledgerhound.hmarquardt.workers.dev> |
| Production origin | `https://ledgerhound.elasticbanana.com` (route written and commented; **not enabled**) |

No binding to any other project's Worker, database or bucket. `dead-reckoning-*`, `bananagate-*`
and the parent site are never touched by a LedgerHound release.

### Credentials are secrets, never vars

`wrangler.jsonc` must not declare a credential under `vars`. A var and a secret share one namespace:
`wrangler secret put SOLANA_RPC_URL` then fails with **error 10053 (binding name already in use)**, and
a deploy would overwrite the secret with whatever is committed. `SOLANA_RPC_URL` used to be declared
that way and is now secret-only; `tests/release-standard.test.ts` fails if it — or any other credential
name — reappears in `vars`.

```bash
printf '%s' "<devnet-rpc-url>" | npx wrangler secret put SOLANA_RPC_URL --name ledgerhound
npx wrangler secret list --name ledgerhound     # names only; never print a value
```

## 2. The release path (gated)

Production releases come from committed `main` through CI, never from a laptop.

1. `npm run typecheck && npm test` locally (CI repeats it).
2. Push to `main` (or open a PR). The `Validate` job runs typecheck, tests, the secret scan and
   `wrangler deploy --dry-run`.
3. The `Deploy (gated)` job runs **only** when one of these is true:
   - repository variable `CLOUDFLARE_DEPLOY_ENABLED = 'true'` (continuous deploys), or
   - a manual `workflow_dispatch` with `deploy_production = true` after owner approval.

   The default for both is off, so a push cannot publish.
4. The deploy job performs, in order: redacted credential preflight (HTTP status only), a D1 Time
   Travel bookmark, `wrangler d1 migrations apply --remote`, `wrangler deploy --var
   DEPLOY_COMMIT:$GITHUB_SHA`, then the production smoke test
   (`node tools/phase3/verify-release.ts --expected-commit`). Any failure fails the job.

### Break-glass manual deploy (owner present)

```bash
cd /Users/hmarquardt/ledgerhound
npm run typecheck && npm test
npx wrangler d1 time-travel info ledgerhound          # record the bookmark
npx wrangler d1 migrations apply ledgerhound --remote
npx wrangler deploy --var DEPLOY_COMMIT:$(git rev-parse HEAD)
node tools/phase3/verify-release.ts --base https://ledgerhound.hmarquardt.workers.dev \
  --expected-commit $(git rev-parse HEAD)
```

Credentials: the owner's Wrangler OAuth session (`npx wrangler login`), used *without*
`CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` exported — see `docs/INFRA_REMEDIATION.md` §5b for
why the env-file token is the wrong credential here.

## 3. Rollback (tested procedure, non-destructive)

### 3.1 Code and assets

A Worker version contains the code, the handlers and the asset manifest, so rolling the version back
rolls both at once. DNS is untouched.

```bash
# 1. list versions, newest first
npx wrangler deployments list --name ledgerhound

# 2a. re-point production at the previous version (no rebuild)
npx wrangler rollback --name ledgerhound --message "rollback: <reason>"

# 2b. or redeploy the last known-good commit through the same gate
git checkout <good-sha>
npx wrangler deploy --var DEPLOY_COMMIT:<good-sha>
```

After either step, verify the rollback with the same verifier used for the release:

```bash
node tools/phase3/verify-release.ts --base https://ledgerhound.hmarquardt.workers.dev \
  --expected-commit <good-sha>
```

### 3.2 Database

D1 Time Travel keeps 30 days of point-in-time recovery. A bookmark is recorded **before** every
remote migration (CI does it automatically; do it by hand for a break-glass deploy).

```bash
npx wrangler d1 time-travel info ledgerhound          # prints the current bookmark
npx wrangler d1 time-travel restore ledgerhound --bookmark=<bookmark-before-migration>
```

Policy: migrations must be additive. `0001`–`0003` only create tables and indexes. A destructive
migration needs an explicit owner decision, a fresh bookmark and an export first:

```bash
npx wrangler d1 export ledgerhound --remote --output evidence/rollback-$(date -u +%Y%m%dT%H%MZ).sql
```

Accounting state is append-only by design (journal, allocations, evidence). A restore discards every
row written after the bookmark — including approvals — so it is a last resort, not a tidy-up tool.

### 3.3 Secrets

Secrets are not versioned with the Worker. If a rollback crosses a secret change, re-set the value
with `npx wrangler secret put <NAME> --name ledgerhound` and re-run the smoke test.

## 4. Custom-domain release (owner-gated)

1. Owner approves publication of `ledgerhound.elasticbanana.com`.
2. Uncomment the route in `wrangler.jsonc`:
   `"routes": [{ "pattern": "ledgerhound.elasticbanana.com", "custom_domain": true }]`.
3. Set `PUBLIC_BASE_URL` to `https://ledgerhound.elasticbanana.com` so canonical, `og:url` and
   `og:image` all move together.
4. Deploy through the gate.
5. Verify: `check-live --url https://ledgerhound.elasticbanana.com --check-www --expected-commit
   <sha>` plus `node tools/phase3/verify-release.ts`.
6. Only then remove `workers.dev` from any public reference (the Worker keeps serving it).

## 5. Verification commands

| What | Command |
|---|---|
| Machine checks (82) | `node tools/phase3/verify-release.ts --base <origin> --expected-commit <sha>` |
| Canonical WPS validator | `cd ~/elasticbanana && uv run --with playwright python tools/web_standard_check.py check-live --url <origin> --routes '/,/demo' --no-require-analytics --browser` |
| Analytics client | `node tools/phase3/verify-analytics.ts --base <origin> [--expect-tag]` |
| Browser QA + screenshots | `node tools/phase3/screenshots.ts --out evidence/phase3/screenshots` |
| Accounting invariants | `node tools/phase1/check-invariants.ts` (local D1) |
| Hosted deployment checks | `node tools/phase3/verify-hosted.ts` |

## 6. What a release record must contain

Commit SHA, Worker version id, the pre-migration bookmark, `verify-release.ts` output, the canonical
validator output, and the smoke timestamps. `evidence/phase3/release-verification.json` is written by
`verify-release.ts --out` and uploaded as a CI artefact.
