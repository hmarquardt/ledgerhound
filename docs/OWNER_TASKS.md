# Owner-assisted tasks

Work an agent cannot complete on its own. Each item states exactly what is blocked,
the minimum action, and what it unblocks.

---

## O-1 — Genuine Devnet USDC (optional, ~2 minutes)

**Why it needs a human.** The Circle faucet is reCAPTCHA-protected, and the Devnet
USDC mint's authority is a 2-of-3 Circle-controlled SPL multisig. There is no
programmatic path, and it is deliberately not being attacked.

**Steps.**

1. Open <https://faucet.circle.com>.
2. Select **Solana** and the **Devnet** network.
3. Paste each address below, one at a time, and request USDC (20 per request):
   - Merchant: `2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t`
   - Customer A: `9AzthZNHXX6uw4EEDx7B4JCaDQUZ3FibPDjnHHm7doWZ`
4. Tell the agent it is done (or run the payment step yourself).

**What it unblocks.** The SPL scenarios can be re-run against the genuine mint
`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (6 decimals), replacing the
self-issued test token in the demo. No code change is needed — the mint is
configuration.

**Current status:** blocked; the demo uses a self-issued 6-decimal Devnet token,
labelled `test-usd` everywhere and never described as USDC.

---

## O-2 — Cloudflare deployment permissions — **RESOLVED 2026-12-09 (no action needed)**

This is no longer a request. The owner's existing Wrangler **OAuth session** carries `workers (write)`
and `d1 (write)`, which is how Dead Reckoning was deployed; the env-file API token in
`~/.config/elasticbanana/cloudflare.env` is resource-scoped and was the wrong credential to test.
Phase 3 provisioned D1 `ledgerhound`, applied migrations, set three Worker secrets and deployed
<https://ledgerhound.hmarquardt.workers.dev> with it. See `docs/INFRA_REMEDIATION.md` §5b.



**Why it needs a human.** The API token at `~/.config/elasticbanana/cloudflare.env`
is active but has no visibility of D1 and no account membership listing
(`GET /accounts` returns an empty list; `GET /accounts/<id>/d1/database` returns
Cloudflare error `10000`). Worker deployment and D1 creation therefore cannot be
performed with the current credential.

**Minimum action.** Either issue a token with these account-scoped permissions, or
run the deploy steps manually:

- Workers Scripts: Edit
- D1: Edit
- Account Settings: Read (for `wrangler whoami`)

Manual equivalent:

```bash
npx wrangler d1 create ledgerhound
# paste the returned database_id into wrangler.jsonc
npx wrangler d1 migrations apply ledgerhound --remote
npx wrangler secret put ADMIN_TOKEN          # choose a strong random value
npx wrangler secret put COINGECKO_API_KEY    # existing authorized entitlement
npx wrangler deploy
```

**What it unblocks.** A hosted preview at `ledgerhound.<subdomain>.workers.dev` and
later `ledgerhound.elasticbanana.com`. Everything else (engine, schema, pipeline,
agent boundary, UI, tests, and a full local Worker preview) is complete and verified
without it.

**Exact failures observed on 2026-12-09:**

```
$ wrangler d1 create ledgerhound
  Failed to automatically retrieve account IDs for the logged in user.

$ wrangler deploy
  A request to the Cloudflare API (/accounts/b1aa.../workers/scripts/ledgerhound/secrets)
  failed. No access to the specified resource.
```

**Current status:** blocked on credentials; the local `wrangler dev` preview is used
instead. The bundle, D1 binding and migrations are validated
(`wrangler deploy --dry-run` → 228.68 KiB, 52.94 KiB gzip; `wrangler d1 migrations
apply --local` → 28 statements).

**Phase 2.1 restatement of the exact actions** (nothing else is needed):

```bash
npx wrangler d1 create ledgerhound                      # -> database_id into wrangler.jsonc
npx wrangler d1 migrations apply ledgerhound --remote
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put COINGECKO_API_KEY
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put SOLANA_RPC_URL                  # see O-5
npx wrangler deploy
```

Then verify isolation (all reads): `wrangler deployments list --name dead-reckoning` and
`--name bananagate` unchanged, both projects' `/api/health` still healthy,
`ledgerhound.<subdomain>.workers.dev/api/health` new, `wrangler d1 list` shows distinct ids.
Full detail: `docs/INFRA_REMEDIATION.md` §6 (A-1 … A-6).

---

## O-3 — Production release and submission

**Why it needs a human.** Explicitly reserved for owner approval: DNS/custom domain,
making the repository the canonical public link, hackathon submission, and any social
post.

**Current status:** pending; nothing has been submitted or published beyond the
repository that already existed.

---

## O-4 — Hackathon submission fields (information gathering)

**Why it needs a human.** The submission form requires entering the flow; the public
listing truncates the judging rubric and does not enumerate the fields.

**Minimum action.** Record the field list and the full judging criteria in
`docs/HACKATHON_REQUIREMENTS.md` before 14 December.

**Current status:** open; does not block engineering.

---

## O-5 — A dedicated Solana RPC endpoint (required for production)

**Why it needs a human.** `api.devnet.solana.com` returns
`403 Your IP or provider is blocked from this endpoint` to requests originating from
Cloudflare Worker egress. Verified from inside the Worker; the same call from a laptop
succeeds. Free public alternatives were probed and none work (see
`docs/SOURCE_REGISTRY.md` § 10.2).

**Minimum action.** Supply one endpoint URL with a modest rate limit, for example a
Helius/QuickNode Devnet key or your own validator, and set it as `SOLANA_RPC_URL`:

```bash
npx wrangler secret put SOLANA_RPC_URL   # or edit the var in wrangler.jsonc
```

**Cost.** A free tier of any major provider is sufficient for the demo (~90 RPC calls
per two hours of light use; the run budget caps it at 40 per run).

**What it unblocks.** A hosted deployment that can ingest by itself. Until then the
demo runs locally with `tools/devnet-sim/rpc-proxy.ts`, which forwards real requests to
real Devnet and fabricates nothing.

**Current status:** open; local development unblocked, hosted ingestion blocked.

---

## O-6 — An inference credential — **RESOLVED (Phase 2.1, 2026-12-08)**

**Was:** autonomous investigation was implemented and tested, but no `OPENROUTER_API_KEY`
existed, so no model-led investigation had been run.

**Resolution.** The owner provisioned a key in `.dev.vars` (mode `0600`, git-ignored, fingerprint
`290500956609`). It was verified without printing its value, three candidate models were
compared, and five genuine investigations ran through the Worker on
`anthropic/claude-sonnet-5.5`. See `docs/PHASE_2_1_MODEL_EVALUATION.md`.

**What remains an owner action:** the production copy of the credential, after O-2 is cleared.

```bash
npx wrangler secret put OPENROUTER_API_KEY     # production secret, own spend limit
```

**Do not** reuse the development `.dev.vars` value as a production secret, and do not raise the
production spend limit without deciding what a runaway investigation budget is worth.

**Current status:** resolved for local validation; production secret still pending O-2.

---

## O-7 — Dedicated Devnet RPC key (refinement of O-5)

**Why it needs a human.** See `docs/INFRA_REMEDIATION.md` §2. If the existing Helius
entitlement allows multiple keys, create a **separate Devnet key named `ledgerhound`** rather
than sharing the Dead Reckoning key. Sharing one key would make the two products
indistinguishable in the provider dashboard and would let one product's traffic throttle the
other.

**Do not** create a Mainnet key for this Worker: Phase 2 requires no mainnet access.

**Current status:** open; a free Devnet key is sufficient, no purchase required.

---

## O-8 — Custom domain publication (Phase 3, new)

The route is written and commented in `wrangler.jsonc`:

```jsonc
// "routes": [{ "pattern": "ledgerhound.elasticbanana.com", "custom_domain": true }],
```

**What the owner must decide:** whether `ledgerhound.elasticbanana.com` goes live. Enabling it is one
uncommented line plus `npx wrangler deploy`; Cloudflare provisions DNS and TLS for a Workers custom
domain automatically, and the account's OAuth session already carries `workers_routes (write)`.

**Why it was not done:** the brief reserves publication for explicit owner approval, and a custom
domain is publication. The preview at `ledgerhound.<subdomain>.workers.dev` is authorised and live.

**Status:** awaiting a one-word decision. No cost.

## O-9 — Decide whether the demonstration shows a completed approval

The five demonstrated cases currently end as `escalated` or `unsupported_asset`; none has an approved
allocation, because approving requires a human identity and the demonstration is read-only. The
approval *mechanism* is exercised by tests and by the Phase 1/2 evidence, but a judge looking only at
the public demo cannot see a completed allocation in the timeline.

**Options:** (a) leave it — the refusal is the product's point; (b) run one deliberate approval in the
workspace against the demonstration data and let the public timeline show it (it would then display
"the merchant approved …", with the operator's name withheld). Both are defensible; it is a
product-truth decision, not a technical one.

**Status:** awaiting owner preference. Cost: none.
