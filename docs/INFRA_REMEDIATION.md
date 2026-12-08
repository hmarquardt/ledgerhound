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

## 4. Phase 2 credential: OpenRouter

Blocked locally: no `OPENROUTER_API_KEY` is present in the environment, so autonomous
investigation cannot run here. The runner behaves correctly without it — every case defers
with `provider_not_configured`, spends nothing and writes no accounting state — but the
acceptance criterion "a real model selects investigative tools" needs the key.

Owner action:

```bash
npx wrangler secret put OPENROUTER_API_KEY     # production
# or, for local validation only:
echo 'OPENROUTER_API_KEY=sk-or-v1-...' >> .dev.vars   # git-ignored, 0600
```

Then:

```bash
node tools/phase2/run-investigations.ts --check   # prints configured: yes
node tools/phase2/run-investigations.ts --max 2 --record
```

Model choice is a deployment decision (`OPENROUTER_MODEL`). The default is a cheap model with
tool calling; the client verifies tool-call and structured-output behaviour from the actual
response rather than trusting the capability listing.

---

## 5. What remains blocked without these actions

| Capability | Needs |
|---|---|
| Hosted preview at `ledgerhound.<subdomain>.workers.dev` | Blocker A |
| Autonomous investigation with a real model | `OPENROUTER_API_KEY` |
| Hosted ingestion (discovery from chain) | Blocker B |
| Custom domain, hackathon submission, public release | owner approval (O-3) |

Everything else — engine, schema, pipeline, investigator, policy gate, approval workflow,
timeline UI, tests — runs and is verified locally with `wrangler dev`.
