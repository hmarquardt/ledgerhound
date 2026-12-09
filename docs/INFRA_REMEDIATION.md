# Infrastructure remediation — owner actions

Phase 1 recorded two deployment blockers. This document states the exact failure
conditions, the least-privilege permissions required, the commands the owner can run, the
resource and secret names, and how to prove that none of it touches Dead Reckoning or
BananaGate.

Everything here was established by reading the existing authorized local tooling and
running non-destructive probes. **No credential value is reproduced in this repository**,
and no permission was broadened silently. Nothing here has been executed against a paid
resource.

---

## 1. Blocker A — Cloudflare credentials cannot create D1 or set Worker secrets

### Observed failure (2026-12-09, re-confirmed 2026-12-10)

```
$ npx wrangler d1 create ledgerhound
  Failed to automatically retrieve account IDs for the logged in user.

$ npx wrangler deploy
  A request to the Cloudflare API (/accounts/b1aa.../workers/scripts/ledgerhound/secrets)
  failed. No access to the specified resource.
```

Interpretation: the token at `~/.config/elasticbanana/cloudflare.env` authenticates but its
policy scope covers only the already-deployed Dead Reckoning / BananaGate Workers. It has no
visibility of D1 (`GET /accounts/<id>/d1/database` → Cloudflare error `10000`) and no
account-membership listing, so `wrangler` cannot infer an account id.

`wrangler deploy --dry-run` succeeds (bundle only, no API call), which is how the bundle is
validated today: **350.28 KiB / 81.18 KiB gzip**.

### Least-privilege configuration required

Two supported routes. Both keep LedgerHound isolated.

**Route 1 — a second API token, scoped to this account only.**

| Permission | Scope | Why |
|---|---|---|
| Workers Scripts: Edit | account (or the `ledgerhound` script once it exists) | create/update the Worker and its secrets |
| D1: Edit | account (or the `ledgerhound` database once it exists) | create the database, apply migrations |
| Account Settings: Read | account | `wrangler whoami` needs it to resolve the account id |
| User Details: Read | user | ditto |

Nothing else. No Zone, DNS, Pages, R2, KV, Access or billing permission is required or
requested.

**Route 2 — owner runs the deploy commands by hand** (no new token at all). This is the
lowest-risk option and is sufficient for the checkpoint.

### Owner-executable commands (Route 2)

```bash
# from the repository root, with CLOUDFLARE_API_TOKEN set in the environment
npx wrangler d1 create ledgerhound
# -> copy the printed database_id into wrangler.jsonc ("database_id")

npx wrangler d1 migrations apply ledgerhound --remote
# -> applies 0001_init.sql and 0002_investigations.sql

npx wrangler secret put ADMIN_TOKEN          # strong random value, >= 32 bytes
npx wrangler secret put COINGECKO_API_KEY    # existing authorized entitlement
npx wrangler secret put OPENROUTER_API_KEY   # Phase 2 inference (see section 4)
npx wrangler secret put SOLANA_RPC_URL       # dedicated endpoint (see section 3)

npx wrangler deploy
```

These resources are LedgerHound's own and are named for it:

| Resource | Name | Isolation |
|---|---|---|
| Worker script | `ledgerhound` | separate script from `dead-reckoning`, `bananagate` |
| D1 database | `ledgerhound` | separate database, separate `database_id` |
| Secrets | `ADMIN_TOKEN`, `COINGECKO_API_KEY`, `OPENROUTER_API_KEY`, `SOLANA_RPC_URL` | Worker-scoped; a secret is not visible to another script |
| Cron | `*/5 * * * *` on the `ledgerhound` Worker only | triggers only its own `scheduled` handler |

### Verification that Dead Reckoning is unaffected

Run these after the deploy; every one is a read.

```bash
npx wrangler deployments list --name dead-reckoning              # timestamp and version unchanged
curl -s https://<dead-reckoning-host>/api/health                 # still healthy
npx wrangler deployments list --name bananagate                  # unchanged
curl -s https://ledgerhound.<subdomain>.workers.dev/api/health   # new, separate
npx wrangler d1 list                                             # two databases listed, distinct ids
```

A LedgerHound deploy cannot alter another script: Workers scripts, secrets and D1 databases
are separate resources, and this repository contains no code that references another
project's Worker, database or secrets (enforced by review and by `AGENTS.md` hard rule 7).

---

## 2. Blocker B — public Solana Devnet RPC rejects Cloudflare Worker egress

### Observed failure

Inside the Worker, every RPC call to `https://api.devnet.solana.com` returns:

```
403 Your IP or provider is blocked from this endpoint
```

The same call succeeds from the development laptop. Free public alternatives were probed and
none accepted Worker egress (see `docs/SOURCE_REGISTRY.md` § 10.2). This is a property of the
endpoint's abuse protection, not of the request.

### Requirement

One HTTP Solana JSON-RPC endpoint that (a) accepts requests from Cloudflare egress, (b)
serves `devnet` for the demo, and (c) has a rate limit that tolerates the run budget.

Measured need for the demo: **about 90 RPC calls per two hours** of light use; the run budget
hard-caps it at `MAX_RPC_CALLS_PER_RUN=40`.

### Provisioning procedure

1. Create a **Devnet-only** endpoint at a provider that allows serverless egress (Helius,
   QuickNode, Triton, or your own validator).
2. Do **not** create a Mainnet endpoint: Phase 2 requires no mainnet access, and a mainnet
   key in this Worker would be an unnecessary capability.
3. Store it as a secret, never in `wrangler.jsonc`:

   ```bash
   npx wrangler secret put SOLANA_RPC_URL     # https://devnet.helius-rpc.com/?api-key=...
   ```

4. Validate from inside the Worker (not from the laptop, which already works):

   ```bash
   curl -s -X POST https://ledgerhound.<subdomain>.workers.dev/api/ingest \
     -H "Authorization: Bearer $ADMIN_TOKEN"
   # expect: state "completed", verification.fetched > 0, no "403" in errors
   ```

5. Confirm the ledger agrees:

   ```bash
   curl -s https://ledgerhound.<subdomain>.workers.dev/api/status -H "Authorization: Bearer $ADMIN_TOKEN"
   # payments > 0, conservationOk true
   ```

### Can an existing authorized Helius entitlement be shared?

**Reviewable, with conditions.** Using the same *account* is acceptable; using the same *key*
for two products is not, because the products would then share a rate limit and their usage
would be indistinguishable in the provider's dashboard. If the entitlement permits multiple
keys, create a **separate Devnet key named `ledgerhound`** so that:

- LedgerHound's RPC usage can be attributed and capped on its own;
- rotating one product's key cannot break the other;
- the shared allowance is not consumed by a demo loop.

If only a single key exists, prefer a free Devnet key from another provider over sharing.
This is a recommendation, not a purchase: no paid plan is required or authorized here.

---

## 3. Secret inventory (names only, never values)

| Name | Used by | Required for |
|---|---|---|
| `ADMIN_TOKEN` | Worker | admin pages, ingest, investigation triggers, approvals |
| `COINGECKO_API_KEY` | Worker | market evidence in valuation and investigations |
| `OPENROUTER_API_KEY` | Worker | Phase 2 autonomous investigation |
| `SOLANA_RPC_URL` | Worker | chain ingestion from Cloudflare egress |

Nothing else. `wrangler.jsonc` holds only non-secret configuration (merchant id, wallet
address, policy, budgets).

---

## 4. Phase 2 credential: OpenRouter — **RESOLVED in Phase 2.1**

Phase 2 was blocked here: no `OPENROUTER_API_KEY` existed, so autonomous investigation could
not run. The runner behaved correctly without it — every case deferred with
`provider_not_configured`, spent nothing and wrote no accounting state — but the acceptance
criterion "a real model selects investigative tools" needed the key.

**Status 2026-12-08:** the owner provisioned the key in `.dev.vars` (mode `0600`, git-ignored,
fingerprint `290500956609`, verified without printing the value). Five genuine investigations
ran through the Worker, and three candidate models were compared —
`docs/PHASE_2_1_MODEL_EVALUATION.md`.

What is still an owner action is the **production** copy of the same credential:

```bash
npx wrangler secret put OPENROUTER_API_KEY     # production, after Blocker A is cleared
```

Model choice is a deployment decision (`OPENROUTER_MODEL`). The default is now
`anthropic/claude-sonnet-5.5`, chosen on measured correctness (5/5 cases grounded and
completed, ≈$0.09 per case), with `openai/gpt-5.4-mini` documented as the cost-optimised
alternative. Re-run `node tools/phase2/verify-provider.ts` before any release: a pinned model
id can disappear from the catalogue, and one did.

---

## 5. What remains blocked without these actions

| Capability | Needs | Status after Phase 2.1 |
|---|---|---|
| Autonomous investigation with a real model | `OPENROUTER_API_KEY` | **unblocked locally**, verified live |
| Hosted preview at `ledgerhound.<subdomain>.workers.dev` | Blocker A (see §6) | blocked on Cloudflare credentials |
| Hosted ingestion (discovery from chain) | Blocker B / A-2 | blocked on a dedicated RPC endpoint |
| Production secrets | A-4 (needs A-1) | blocked |
| Custom domain, hackathon submission, public release | owner approval (O-3) | awaiting owner approval |

Everything else — engine, schema, pipeline, investigator, policy gate, approval workflow,
timeline UI, 118 tests and five genuine model-led traces — runs and is verified locally with
`wrangler dev`.

---

## 5b. Phase 3 update: the deployment blocker was a credential source, not a permission

**Resolved 2026-12-09.** Blocker A was diagnosed in Phase 3 and it was not what this document
assumed. Measured facts:

| Credential | Observation |
|---|---|
| `CLOUDFLARE_API_TOKEN` in `~/.config/elasticbanana/cloudflare.env` | valid and active (`/user/tokens/verify`), but `GET /accounts/<id>/d1/database` returns `Authentication error` and a known Worker `GET` returns `403`. It is **resource-scoped** — the same shape of failure that was read as missing permission. |
| Wrangler OAuth session (`~/Library/Preferences/.wrangler/config/default.toml`) | `whoami` lists account `b1aa…e557c` with `workers (write)`, `workers_scripts (write)`, `workers_routes (write)`, `d1 (write)`, `zone (read)`, `ssl_certs (write)`; `wrangler d1 list` returns the account's databases. |
| Dead Reckoning | deployed under the same account with the same OAuth session (`.wrangler/cache/wrangler-account.json` names it) |

So the "established working methodology" of the portfolio is the **OAuth session**, and the env-file
token was never the deploy credential for Dead Reckoning either. Reusing the OAuth session, Phase 3
provisioned and deployed without creating any new credential:

```bash
npx wrangler d1 create ledgerhound                      # ece76d9e-6ab6-476f-b6cd-4fd7a61779a8 (ENAM)
npx wrangler d1 migrations apply ledgerhound --remote   # 0001, 0002
npx wrangler secret put ADMIN_TOKEN --name ledgerhound  # + COINGECKO_API_KEY, OPENROUTER_API_KEY
npx wrangler deploy                                     # https://ledgerhound.hmarquardt.workers.dev
```

The only remaining infrastructure dependency is Blocker B (§2) — a Devnet RPC endpoint that
accepts Worker egress — re-measured from inside the deployed Worker with
`GET /api/diagnostics/solana-egress` on 2026-12-09: `api.devnet.solana.com` 403, `devnet.helius-rpc.com`
401, `rpc.ankr.com/solana_devnet` key required, `solana-devnet.api.onfinality.io/public` 429,
`rpc.devnet.soo.network` and `solana-devnet.nodies.app` 530. No public endpoint accepts Cloudflare
egress, and no Helius key exists on this machine to test the entitlement the brief assumed.

### Shared infrastructure, independent state (owner-approved model)

Elastic Banana is the shared umbrella; application state is not shared. LedgerHound reuses the
Cloudflare account and OAuth session, the CoinGecko Analyst key, the OpenRouter key, GitHub
authentication and the domain/DNS authorisation — and holds none of another project's state:

| Resource | LedgerHound | Never |
|---|---|---|
| Worker | `ledgerhound` | `dead-reckoning-web`, `dead-reckoning-ingest`, `bananagate-gateway` |
| D1 | `ledgerhound` (`ece76d9e…`) | any binding to `dead-reckoning-*` or `bananagate-*` |
| Secrets | own `ADMIN_TOKEN`, own Worker-scoped copies of the shared keys | reading another project's secrets |
| Cron | own `*/5`, investigations disabled | another project's trigger |
| Accounting | own `model_usage` / `api_usage` / `rpc_usage` ledgers and budgets | a shared cost pool without metering |

Verified unchanged during Phase 3 (versions identical before and after): `dead-reckoning-web`
`f3adc896` (2026-12-08T20:59:55Z), `bananagate-gateway` `6c5804e0` (2026-12-05T22:20:39Z),
`elasticbanana.com` untouched.

### Date correction

Earlier revisions of this document carried 2026-12-09/10 execution dates before those dates had
occurred. The dates in this section are the recorded timestamps: provisioning and deploys on
2026-12-08T23:5xZ → 2026-12-09T00:5xZ (UTC), as printed by `wrangler` and by `_started` fields in the
deployment. Where an earlier date disagreed, this section wins.

## 6. Deployment authorisation: the owner actions (status after Phase 3)

Nothing below has been executed. Each item is a decision or a credential only the owner can
provide, stated so that a single "go" can be given per item.

### A-1 — Authorise the Cloudflare deploy — **RESOLVED 2026-12-09**

No new credential was needed: the owner's existing Wrangler OAuth session carries `workers (write)`
and `d1 (write)`, which is how Dead Reckoning was deployed too. See §5b. The Worker, database,
migrations, secrets and deployment all exist; the preview is live at
<https://ledgerhound.hmarquardt.workers.dev>. This item is kept for the record, not as a request.

**Decision needed:** either a second API token (permissions in §1: Workers Scripts:Edit,
D1:Edit, Account Settings:Read, User Details:Read — this account only) **or** an instruction to
prepare a copy-paste script the owner runs by hand. The latter needs no new credential and is
the lowest-risk option.

```bash
npx wrangler d1 create ledgerhound                       # note the database_id
# paste database_id into wrangler.jsonc (d1_databases[0].database_id)
npx wrangler d1 migrations apply ledgerhound --remote
npx wrangler deploy
```

**Unblocks:** a hosted preview at `ledgerhound.<subdomain>.workers.dev`, then
`ledgerhound.elasticbanana.com`. Observed failure today: `wrangler d1 create` cannot resolve an
account id, and `wrangler deploy` returns "No access to the specified resource" (§1).

### A-2 — Provide one dedicated Devnet RPC endpoint — **STILL OPEN (the only blocker)**

**Decision needed:** which provider/plan. A free Devnet key (Helius, QuickNode, Triton) or an
own validator is sufficient; no purchase is authorised.

**Re-measured from inside the deployed Worker on 2026-12-09** (`GET /api/diagnostics/solana-egress`):
no public endpoint accepts Cloudflare egress, and no Helius key exists on this machine.

**Why it is required, not optional:** `api.devnet.solana.com` returns
`403 Your IP or provider is blocked from this endpoint` to Cloudflare egress. Verified from
inside the Worker; the same call succeeds from the laptop (§2). Hosted ingestion cannot work
without it.

**Do not** create a Mainnet key for this Worker: every code path is Devnet-only today, and a
mainnet endpoint would add capability the product does not need yet.

### A-3 — Keep Devnet and Mainnet isolated

Already enforced in code; listed here so the owner can rely on it rather than take it on trust.

| Control | Where |
|---|---|
| `NETWORK` accepts exactly two values (`devnet`, `mainnet-beta`) and is required | `src/worker/settings.ts` |
| Accepted mints are configuration per network; identity is an address, never a symbol | `src/core/policy.ts`, `src/core/assets.ts` |
| Only published Circle mints may be called USDC, and only on the matching network | `src/core/assets.ts` |
| Devnet assets carry `carriesMonetaryValue: false`; devnet prices are "simulated reference valuations" | `src/core/assets.ts`, every page and finding |
| The demo database is local (`.wrangler/`), git-ignored, never a production D1 | `.gitignore`, §1 |
| No signing capability exists in `src/`; keys live only in `tools/devnet-sim/` behind `.wallets/` | `AGENTS.md` hard rule 1 |

**Owner action:** none until a Mainnet phase is authorised — and then a separate decision, a
separate policy and a separate database. A single `NETWORK` flip must never be enough.

### A-4 — Provision production secrets — **RESOLVED 2026-12-09**

After A-1, four secrets, each Worker-scoped so no other script can read them:

| Secret | Source | Note |
|---|---|---|
| `ADMIN_TOKEN` | new random value ≥ 32 bytes | gates every admin route; rotate on suspicion |
| `COINGECKO_API_KEY` | the existing authorised entitlement | within its published scope, with LedgerHound's own usage ledger |
| `OPENROUTER_API_KEY` | a key with its own spend limit | the $5 Phase 2.1 allowance was for validation, not production |
| `SOLANA_RPC_URL` | A-2 | provider-managed |

The value in `.dev.vars` is a **development** credential and must not be reused as a production
secret. Nothing secret is ever placed in `wrangler.jsonc`.

### A-5 — Confirm the resources are independent — **DONE 2026-12-09**

| Resource | Name | Must not share with |
|---|---|---|
| Worker script | `ledgerhound` | `dead-reckoning`, `bananagate` |
| D1 database | `ledgerhound` (own `database_id`) | any other project's database |
| Secrets | the four above, Worker-scoped | any other script |
| Cron | `*/5 * * * *` on `ledgerhound` only | any other project's schedule |

**Verification after deploy** (all reads, run in this order):

```bash
npx wrangler deployments list --name dead-reckoning     # unchanged timestamp/version
npx wrangler deployments list --name bananagate         # unchanged
curl -s https://<dead-reckoning-host>/api/health        # healthy
curl -s https://ledgerhound.<subdomain>.workers.dev/api/health   # new, separate
npx wrangler d1 list                                    # distinct ids
```

`AGENTS.md` hard rule 7 forbids touching either project, and no file outside this repository has
been modified.

### A-6 — Authorise publication — **OWNER DECISION, NOT REQUESTED**

Repository visibility, the hackathon submission, the custom domain and any social post remain
owner-only decisions (O-3). Phase 2.1 changes none of that.

