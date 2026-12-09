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

---

# RELEASE COMPLETED — 2026-12-09

This section supersedes §8 of the record above. The owner provided the reusable CI deployment token,
the gate ran to completion, and production is live and verified.

## 9. The reusable CI credential convention (documented, value never seen)

| Item | Convention |
|---|---|
| Secret name | `CLOUDFLARE_API_TOKEN` — repository secret, set with `gh secret set ... --repo <owner>/<repo>` |
| Scope | account-scoped token with **Workers Scripts:Edit** and **D1:Edit** (plus `Account Settings:Read` for the probe). No zone, DNS or billing rights are needed |
| Account id | repository **variable** `CLOUDFLARE_ACCOUNT_ID` — not a secret, so it is visible in the run log |
| Admin token | repository secret `LEDGERHOUND_ADMIN_TOKEN`, used only by the smoke tests |
| Where the pattern comes from | `hmarquardt/elasticbanana/.github/workflows/site.yml` — the portfolio's canonical gated deploy, which requires the token and refuses to fall back to a local Wrangler login |
| Reuse across repositories | not possible by design: GitHub secrets are write-only and per repository, so each project carries its own copy of the same entitlement |
| Rotation | owner-side; nothing in this repository reads, prints, copies or stores the value. The gate prints only the HTTP status of `/user/tokens/verify` |

## 10. The release

| | |
|---|---|
| Workflow | `.github/workflows/ci.yml` → `Deploy (gated)`, dispatched with `deploy_production=true` |
| Final run | [`48367615636`](https://github.com/hmarquardt/ledgerhound/actions/runs/48367615636) — **Validate success, Deploy success** |
| Released commit | `4b66b7f813c4a95a9db1b9f3443fa7a9371395dd` |
| Worker version | recorded in the run log (`wrangler deploy` → *Current Version ID*) |
| Pre-migration D1 bookmark | recorded in the run log (*pre-migration D1 bookmark: 000000e0-…*) |
| Production smoke test | **82/82** on `https://ledgerhound.elasticbanana.com`, analytics required |
| Preview smoke test | **82/82** on `https://ledgerhound.hmarquardt.workers.dev`, preview semantics |
| Artifacts | `release-verification` — both records, after the path fix below |
| Automatic deploys | **still disabled** (`CLOUDFLARE_DEPLOY_ENABLED` unset) |

### Four gate defects the first three attempts exposed (all fixed and re-released)

| # | Defect | Fix |
|---|---|---|
| 1 | `upload-artifact` pointed at `release-verification.json`, which no step had written since the smoke test was split — a green release would have attached nothing | uploads both records |
| 2 | The production smoke test ran the instant the deploy finished and failed with `ENOTFOUND`: a Workers custom domain receives DNS and a certificate as part of the deploy | waits for the origin to answer, up to 180 s |
| 3 | The commit assertion read the *previous* version from a different edge while the new one propagated | waits until `/version.json` reports `GITHUB_SHA`, and retries the commit check for 90 s |
| 4 | `cancel-in-progress` on one per-ref group could abort a release mid-migration if a push arrived | release runs have their own group and are not cancellable |

Two further production defects were found by acceptance itself, and fixed:

- **CSP blocked the Cloudflare edge-injected RUM beacon**, producing a console error on every page. The zone setting is shared infrastructure and not even readable with this session (HTTP 9109), so it cannot be turned off per Worker. LedgerHound now allows exactly the two Cloudflare origins — the same origins the portfolio's own production app allows — plus its first-party collector, and a test fails if any other third-party origin is added (`src/api/site.ts`, `tests/release-standard.test.ts`).
- **The analytics acceptance tool declared itself a bot.** It visited with a `HeadlessChrome` user agent, which the collector's bot filter drops, so a perfectly good beacon looked like a reception failure. The tool now sends a realistic UA and polls for the row.

## 11. Production acceptance

| Requirement | Result |
|---|---|
| DNS | `ledgerhound.elasticbanana.com` → Cloudflare (`104.21.37.196`, `172.67.212.175`) |
| TLS | `CN = elasticbanana.com`, issuer Google Trust Services `WE1`, valid 2026-12-09 → 2027-03-09 |
| Exact commit | `/version.json` → `4b66b7f813c4a95a9db1b9f3443fa7a9371395dd` |
| Canonical WPS validator (production, analytics **required**, `--browser`) | **passed: 0 errors, 0 warnings** |
| `verify-release` (production, analytics required) | **82/82** |
| `verify-hosted` (production) | **19/19** |
| `verify-rpc-discovery` (production) | **8/8** — Devnet genesis, cursor, idempotency |
| Open Graph / X Card | complete, incl. `og:image:alt`, `twitter:image:alt`, absolute `og:url` = canonical |
| Social card | `/og.png` HTTP 200 `image/png`, **1200×630** (PNG header read) |
| Favicon | percent-encoded inline SVG data URI on every document |
| Canonical + indexing | `<meta name="robots" content="index,follow…">`, canonical `https://ledgerhound.elasticbanana.com/` |
| robots.txt / sitemap.xml | served; sitemap lists `/` and `/demo` only |
| Security headers | CSP (`script-src 'self'` + the Cloudflare RUM origin only), nosniff, DENY, referrer, permissions, HSTS, COOP/CORP |
| Auth | `/app` 401 unauthenticated; unknown path 404 |
| Genuine investigation + approval | the `2wVBGzFs…` case shows **approved by operator**, attributed on the public page to “the merchant”, with the allocation recorded |
| Accounting conservation | `301942 = 126322 + 175620 + 0`, `conservationOk true`, `overAllocatedInvoices 0` |
| **CFLab analytics, real production browser visit** | **10/10** (`tools/phase3/verify-analytics-production.ts`): tag present, beacon sent, pathname clean, **row persisted**, Origin resolved to domain 24, **all five UTM parameters stored** |
| DNT / GPC | both suppress the beacon entirely (real browser, production origin) |
| Preview host | `x-robots-tag: noindex, nofollow`, **0** collector tags, sandboxed as a preview |

Evidence: `evidence/phase3/release-verification-production.json`, `evidence/phase3/hosted-verification.json`,
screenshots `12-production-landing-desktop.jpg`, `13-production-demo-desktop.jpg`,
`14-production-approved-timeline.jpg`.

## 12. Remaining

Only Mainnet remains, and it is fully owner-gated: a Mainnet RPC endpoint and funding authorisation.
The environment is prepared (`wrangler.mainnet.jsonc`, empty D1 `4e6ef46c-…`), nothing is funded and no
Mainnet transaction has been sent.

### Follow-up release — production brought to parity with `main`

`src/worker/settings.ts` changed after the initial release (the Mainnet fail-closed guard, a no-op for
Devnet). Leaving production one commit behind `main` would make every later smoke test fail its commit
assertion, so the same gate was dispatched once more:

| | |
|---|---|
| Run | [`48377138531`](https://github.com/hmarquardt/ledgerhound/actions/runs/48377138531) — **Validate ✓, Deploy ✓** |
| Commit | `5e4119d` (Worker version `a422db1e-c8d8-41f2-85c1-b51b1531d6d8`) |
| Bookmark | `000000ed-00000002-0000513c-7d2aa4c0b473811a56089da7adc204e7` |
| Smoke tests | production **82/82**, preview **82/82** |
| Independent re-check | `verify-release --expect-analytics` → **82/82**; `/version.json` reports `5e4119d`, analytics configured, network devnet |

The Devnet ledger was untouched by the redeploy: 12 payments, `301942 = 126322 + 175620 + 0`,
`conservationOk true`, and the owner-approved `INV-2026-2002` reconciliation is still on the timeline.
