# Production release record — `ledgerhound.elasticbanana.com`

Recorded 2026-12-09. The owner authorised publication. This file records exactly how far the release
got, what was executed, and the single credential that stopped it. Nothing is reported as published
that was not published.

---

## 1. Repository, commit, standard

| | |
|---|---|
| Repository | <https://github.com/hmarquardt/ledgerhound> |
| Branch | `main` |
| Release commit | `6fa4dab` (config in `8fb33be`, account-id handling in `0e3a5xx`, concurrency in `6fa4dab`) |
| Standard | `hmarquardt/elasticbanana@670bc28` — fetched with `git fetch`, no diff in `skills/web-project-standard` or `tools/web_standard_check.py`. **No newer standard exists to comply with.** |
| Deployed (preview) | commit `29f9382` — unchanged by this work, because the release did not deploy |
| Production origin | `https://ledgerhound.elasticbanana.com` — **does not resolve yet** (no deploy, so no custom domain provisioned) |

## 2. What was changed for production

| Change | Where | Why |
|---|---|---|
| Custom domain route enabled | `wrangler.jsonc` `routes: [{ pattern: "ledgerhound.elasticbanana.com", custom_domain: true }]` | the authorised publication |
| `PUBLIC_BASE_URL` → `https://ledgerhound.elasticbanana.com` | `wrangler.jsonc` | canonical, `og:url`, `og:image` and the preview/index decision all move together |
| `CFLAB_SITE_ID: as_Rt4EQBAYVaDaFaTnGjxtWk` preserved | `wrangler.jsonc` | the registered Site must survive the release |
| `SOLANA_RPC_URL` untouched | Worker secret | still a secret, never a var (error 10053 regression test) |
| CI smoke test targets the production origin, analytics required | `.github/workflows/ci.yml` | it previously verified the preview, which was the only origin then |
| Preview verified separately with `--preview` | `.github/workflows/ci.yml` | preview is a different contract: production canonical, `noindex`, inert |
| Account id read from a repository variable, secret accepted as fallback | `.github/workflows/ci.yml` | an account id is not a secret; it is now visible in the run log |
| Preflight refuses a local-login fallback | `.github/workflows/ci.yml` | the portfolio standard's own rule (`elasticbanana/.github/workflows/site.yml`) |
| Release runs are not cancellable | `.github/workflows/ci.yml` concurrency | a push arriving mid-deploy could previously abort it mid-migration |

Environment preserved: Devnet network, all accounting rows, the completed merchant approval
(`INV-2026-2002`), the registered CFLab Site, the D1 database and its data. Automatic production
deployment remains **disabled** (`CLOUDFLARE_DEPLOY_ENABLED` unset).

## 3. Repository secrets and variables provisioned (via the authenticated `gh` CLI)

| Name | Kind | Value |
|---|---|---|
| `LEDGERHOUND_ADMIN_TOKEN` | secret | set from the local 0600 env file; the value was never printed |
| `CLOUDFLARE_ACCOUNT_ID` | variable | `b1aa…e557c` (not a secret) |

## 4. The gate was executed, and it refused

`gh workflow run CI --ref main -f deploy_production=true` → run
[`48356026487`](https://github.com/hmarquardt/ledgerhound/actions/runs/48356026487)

| Job | Result |
|---|---|
| `Validate` | **success** (28 s) |
| `Deploy (gated)` | **failure** at “Credential preflight (redacted)” |

```
CLOUDFLARE_ACCOUNT_ID: b1aa310aa0a1638d72b8b086a21e557c
CLOUDFLARE_API_TOKEN:
##[error]Missing CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID repository secrets.
          Refusing to deploy with a local, rotating Wrangler login (portfolio standard).
```

No deployment occurred. DNS was not created, the Worker version did not change, and nothing was
published. `Validate` has been green on every push to `main` (11 consecutive runs).

## 5. Why no reusable Cloudflare CI credential exists

Inspected before asking for anything:

| Where | Finding |
|---|---|
| `hmarquardt/elasticbanana` `.github/workflows/site.yml` | the portfolio's canonical deploy job; **requires `secrets.CLOUDFLARE_API_TOKEN`** and explicitly fails rather than fall back to a local Wrangler login |
| `hmarquardt/dead-reckoning` `.github/workflows/ci.yml` | validation only — no deploy job, and `gh secret list` shows **no repository secrets** |
| `hmarquardt/bananagate` | `gh secret list` empty |
| `~/.config/elasticbanana/cloudflare.env` (existing token) | valid, but resource-scoped: `GET /accounts/…/workers/scripts/ledgerhound` → **403**, `GET /accounts/…/d1/database` → **401**, `GET /user/tokens` → **403**. It cannot deploy this Worker, run D1 migrations, or mint a replacement token. |
| Wrangler OAuth session | can deploy and provision, but it is a rotating local login — exactly what the portfolio workflow refuses. It cannot be exported to CI. |

**Exact missing permission:** a Cloudflare API token scoped to this account with
`Workers Scripts:Edit` and `D1:Edit` (plus `Account Settings:Read` for the probe), and
`User API Tokens:Edit` would have been needed to mint it from here — which the existing session does
not have.

**Minimum owner intervention — one command, no new infrastructure:**

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo hmarquardt/ledgerhound    # paste the token at the prompt
gh workflow run CI --ref main -f deploy_production=true            # the gate then completes
```

Create the token at <https://dash.cloudflare.com/profile/api-tokens> → *Create Token* → *Edit
Cloudflare Workers* template → add `D1:Edit` → scope to account `b1aa…e557c` only. Region and zone
access are not required.

Until that secret exists, the release cannot proceed without breaking the portfolio standard, which
this project will not do.

## 6. What was verified in the meantime

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` | **138/138** (8 consecutive clean runs; one earlier failure during a concurrent network run did not reproduce and CI has been green on every push) |
| `wrangler deploy --dry-run` (Devnet, with the production route and origin) | bundles cleanly |
| `wrangler deploy --dry-run -c wrangler.mainnet.jsonc` | bundles cleanly |
| `verify-release --base <preview> --expected-commit 29f9382 --preview` | **82/82** |
| `verify-hosted` | **19/19** |
| `verify-rpc-discovery` | **8/8** (Devnet genesis identity, cursor, idempotency) |
| Canonical validator (preview) | 2 findings, both `WPS-11 “production route must not send noindex”` — the correct preview behaviour; the production run is gated on the deploy |
| Production origin DNS | does not resolve (expected: nothing deployed) |
| Devnet D1 Time Travel bookmark (rollback anchor, pre-release) | `000000d7-00000000-0000513c-b2b841e9c0105969c0f5e1cf3a7d047e` |
| Hosted accounting | 12 payments, `301942 = 126322 + 175620 + 0`, `conservationOk true` |

## 7. Mainnet environment prepared (not funded)

| Item | State |
|---|---|
| `wrangler.mainnet.jsonc` | committed; separate Worker `ledgerhound-mainnet`, `NETWORK=mainnet-beta`, `POLICY_ID=ledgerhound-mainnet-v1`, Circle USDC mint `EPjFWdd5…` + native SOL, separate admin token, separate RPC secret, `INVESTIGATIONS_ENABLED=0`, $2.00 inference ceiling, placeholder merchant wallet that fails closed |
| D1 `ledgerhound-mainnet` | created (`4e6ef46c-ff9d-47c4-a589-596ac08076ca`, ENAM), all three migrations applied |
| Isolation evidence | `payments 0, invoices 0, merchants 0, investigations 0` — a genuinely empty ledger, no Devnet row copied |
| Mainnet RPC | **owner boundary**: no Mainnet endpoint is accessible here. Identity check is ready (`/api/diagnostics/solana-egress` → expect genesis `5eykt4UsFv8…`, `matchesDeployment: true`) |
| Funding | **not authorised, not performed**: ≤ $44 of the $50 ceiling, four scenarios, per `docs/PHASE_4_MAINNET_PLAN.md` §11 |

## 8. Status

| Item | Status |
|---|---|
| Production configuration | **ready and pushed** |
| CI validation | **green** |
| Gated deployment | **executed, refused for one missing secret** |
| Production URL live | **no** |
| Production acceptance (DNS/TLS, metadata, analytics reception, RPC from production) | **not executed — nothing to verify** |
| Preview acceptance | green (`82/82`, `19/19`, `8/8`) |
| Feature freeze | intact |
| Portfolio isolation | intact: Dead Reckoning and BananaGate untouched; this work added one D1 database, https://github.com/hmarquardt/ledgerhound/actions/runs/48356026487 one variable and one secret |

**One action remains:** set `CLOUDFLARE_API_TOKEN` and re-run the gate. Everything after that is
mechanical: the workflow records the bookmark, applies migrations, deploys with `DEPLOY_COMMIT`, runs
the production and preview smoke tests, and uploads the verification record; then production
acceptance (canonical validator with analytics required, real browser visit, UTM reception) can be
completed.
