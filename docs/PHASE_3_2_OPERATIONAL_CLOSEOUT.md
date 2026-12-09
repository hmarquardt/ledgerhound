# Phase 3.2 — operational closeout

Written 2026-12-09. Feature freeze observed: no product functionality was added. Everything below is
either a command that ran or a row that was read, and the four items that could not be executed say
so with the exact boundary.

---

## 1. Repository and commit

| | |
|---|---|
| Repository | <https://github.com/hmarquardt/ledgerhound> |
| Branch | `main` |
| Phase 3.1 baseline | `08a8b31` |
| This phase | the commit carrying this file (`git log -- docs/PHASE_3_2_OPERATIONAL_CLOSEOUT.md`) |
| Live preview | <https://ledgerhound.hmarquardt.workers.dev> — `/version.json` reports the deployed SHA |
| Production origin | `https://ledgerhound.elasticbanana.com` — **prepared, not enabled** |
| Standard | `hmarquardt/elasticbanana@670bc28` (WPS-01…WPS-28) |
| Tests | **136 passing** (135 + the preview-host test added this phase) |

## 2. RPC endpoint and network identity

**No usable credential is accessible, so no endpoint was configured.** Stated plainly rather than
worked around:

- Dead Reckoning consumes a `SOLANA_RPC_URL` secret, but Dead Reckoning settles on **Mainnet** —
  copying that URL into a Devnet application is exactly the mistake to avoid, and the brief says so.
- No Helius/QuickNode/Ankr key exists in `~/.config`, `~/.config/secrets`, `~/cloudflare_fruitingforecast_token`,
  or any project `.env` on this machine (checked once, not re-searched).
- Deployed Worker secrets cannot be read, and were not attempted.

**Network identity is now measured, not assumed.** The diagnostic calls `getGenesisHash` and names the
cluster, using hashes measured today from the public endpoints themselves:

| Cluster | Genesis hash (measured 2026-12-09) |
|---|---|
| Devnet | `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` |
| Mainnet | `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` |
| Testnet | `4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY` |

Live probe of the current deployment:

```json
{ "genesisHash": null, "network": "unknown", "expected": "devnet",
  "matchesDeployment": false,
  "detail": "HTTP 403: Your IP or provider is blocked from this endpoint" }
```

That is the honest answer: the deployment cannot identify its endpoint because it cannot reach it.
The check does its job — a reachable but wrong cluster would return `matchesDeployment: false` with a
named network, which is the failure mode this exists to catch.

**Shortest owner procedure** (one command, reuses nothing, costs nothing):

1. Sign in at <https://dashboard.helius.dev> (free tier) → *New Project* → **Devnet** → copy the
   Devnet RPC URL.
2. `printf '%s' "<devnet-url>" | npx wrangler secret put SOLANA_RPC_URL --name ledgerhound`
3. `node tools/phase3/verify-rpc-discovery.ts --base https://ledgerhound.hmarquardt.workers.dev`

The tool verifies, in order: Worker-egress success, network identity, baseline ledger, discovery of
signatures, cursor advancement, verification persisting the payment, and a second ingestion that
records no duplicate. It currently stops at step one and prints step 2's command.

## 3. Fresh hosted discovery evidence

**Not produced — blocked on §2.** No new payment was discovered on the hosted deployment this phase,
so nothing is claimed. What exists is unchanged and genuine:

| Evidence | File |
|---|---|
| Hosted model-led investigation, 6 turns / 5 tool calls / $0.119246 | `evidence/phase3/hosted-investigation-trace.json` |
| Hosted CoinGecko valuation (1 credit, 6 samples, `2026-12-09T00:30:48.846Z`) | `api_usage`, screenshot `evidence/phase3/screenshots/10-*` |
| Hosted ledger: 5 payments, `conservationOk: true` | `evidence/phase3/hosted-verification.json` |

## 4. Actual model-led investigation evidence

The most recent genuine run on the deployed Worker remains the Phase 3 one: `anthropic/claude-sonnet-5.5`
via OpenRouter, 6 turns, 5 tool calls, 28.19 s, `$0.119246`, ending `escalated` with
`no ledger effect, auto-concluded`. It is not relabelled, and this phase did not run an additional
paid investigation because the scenario it belongs to (§3) could not start.

## 5. CoinGecko contribution

Unchanged and load-bearing: the agent chose `get_historical_price` on turn 2 of the valuation case and
cited `price:solana:1796759951` in its finding; the hosted pipeline then valued a blocked SOL payment
at `$4.99`, which reconciled against INV-2026-1002's `$5.00` inside its `$0.02` tolerance
(`tolerance_applied_cents = 1`). One request, one credit, metered in `api_usage`.

## 6. Merchant approval status

**The mechanism was exercised this phase on a labelled harness, not on the public demonstration.**
`tools/phase3/approval-harness.ts` runs the real runner and the real approval path against a
**throwaway local database**, with a provider recorded as `scripted` and a decision signed by
`operator:local-harness`. Committed as `evidence/phase3/approval-harness.json`:

| Artifact | Value |
|---|---|
| Policy gate | `{ permitted: true, requiresHumanApproval: true, reasons: ["ok_requires_human_approval"] }` |
| Proposal | `awaiting_approval` → `approved` |
| Decision record | `approved` by `operator:local-harness`, note recorded, timestamped |
| Allocation | `30000` cents, reason `human_approved` |
| Invoice | `INV-HARNESS-0001` due 30000, paid 30000, status `paid` |
| Journal | `payment.human_approved_allocation`, `payment.valued`, `payment.observed`, `invoice.created` |
| Conservation | `allocated 30000 + unallocated 0 + overpayment 0 = valued 30000` ✔ |

**What the owner still has to do for the public demonstration** (they selected a completed
human-approved reconciliation as a required scenario; an agent must not impersonate them):

1. Open <https://ledgerhound.hmarquardt.workers.dev/app/attention> and sign in.
2. Open the investigation whose recommendation is `allocate` — the 300.00 payment `5gJmvqye…`
   against `INV-2026-1003`, which matches the outstanding balance exactly.
3. Enter your name, optionally a note, and press **Approve and credit $300.00**.

That writes the allocation, the journal entry and the decision record, and the public timeline at
`/demo/investigations/<id>` immediately shows "the merchant approved …" with the operator's name
withheld. I verified the case is defensible (exact amount match to the single open invoice with that
balance) but did not approve it.

## 7. Accounting conservation

| Scope | Result |
|---|---|
| Hosted deployment | `valued 70499 = allocated 499 + unallocated 70000 + overpayments 0`, `overAllocatedInvoices 0`, `conservationOk true` |
| Local invariants (`node tools/phase1/check-invariants.ts`) | `valued 226194 = allocated 30000 + excess 196194` — **ALL INVARIANTS HOLD** (includes the harness allocation) |
| Harness case | `30000 = 30000 + 0 + 0` after approval |

## 8. CFLab registration and reception status

**Not registered — owner boundary.** The registry was checked again this phase: `aismallbizguru-cflab`'s
`docs/ANALYTICS.md` lists every Site (Fruiting Forecast, Worth Looking Up, AI Small Business Guru,
Turkey Vulture Software, Road Naturalist, Hank Marquardt, plus legacy keys) and none is LedgerHound or
claims `ledgerhound.elasticbanana.com`. `GET /api/sites` is 401 without an admin session, which is why
the check cannot go further from here.

Registration requires a global CFLab admin session or an authorised scoped D1 write to shared
infrastructure. Prepared, not executed:

- **Dashboard:** CFLab → Sites → New site → name `LedgerHound`, slug `ledgerhound`, primary domain
  `ledgerhound.elasticbanana.com`.
- **API:** `POST /api/sites` then `POST /api/sites/<id>/domains`.
- **Then:** `npx wrangler deploy --var CFLAB_SITE_ID:as_…` (a var, not a secret).

Analytics behaviour is unchanged and verified at the client level this phase: **14/14 checks**
(`tools/phase3/verify-analytics.ts`) — tag only on indexable public pages of the canonical origin, all
five UTM parameters forwarded, query-free path, no cookies, no `localStorage`, DNT and GPC each
suppress the beacon, nothing on `/app`, `/login`, 404 or any workers.dev host. **Production reception
is not verified** and cannot be until a Site exists and the domain is live; browser interception is
not evidence of reception and is not presented as such.

## 9. Gated CI release readiness and execution

| Item | Status |
|---|---|
| `Validate` job | **executed, green, six consecutive runs on `main`** (`gh run list`: success, 27–34 s each) |
| `Deploy` job logic | committed; requires `vars.CLOUDFLARE_DEPLOY_ENABLED == 'true'` or a manual dispatch with `deploy_production=true` |
| Repository secrets | **none set** (`gh secret list` empty); `gh variable list` empty → `Deploy` is inert, so a push cannot publish |
| Release verifier | `verify-release.ts` **82/82** against the live Worker with the expected commit |
| Bookmark discipline | recorded before the `0003` migration this phase: `0000001a-00000016-0000513c-c65c59acd7c87eca09d945f7479cc9ed` |

**Why the first production release cannot run through CI yet:** the only Cloudflare credential that
can deploy here is the owner's **OAuth session**, which is not exportable to GitHub; the env-file API
token is resource-scoped and cannot create or update scripts. So the gate needs one owner action —
an account-scoped `CLOUDFLARE_API_TOKEN` (Workers Scripts:Edit, D1:Edit, Account Settings:Read) plus
`CLOUDFLARE_ACCOUNT_ID` and `LEDGERHOUND_ADMIN_TOKEN` as repository secrets. No new infrastructure is
created by that, and `CLOUDFLARE_DEPLOY_ENABLED` stays unset so the first release is the explicit
manual gate:

```bash
gh workflow run CI --ref main -f deploy_production=true
```

## 10. Production URL and verification status

**Not deployed to `https://ledgerhound.elasticbanana.com`** — the custom-domain release is owner-gated
(O-8) and the DNS record does not exist. What is prepared and verified:

| Requirement | State |
|---|---|
| Route | written and commented in `wrangler.jsonc` (`custom_domain: true`) |
| Production canonical | set by `PUBLIC_BASE_URL`; a single value flips it together with the route |
| Preview noindex | **enforced this phase** — a workers.dev host keeps the production canonical but is `noindex` and uninstrumented; asserted in `tests/release-standard.test.ts` |
| Open Graph / X Card | complete, including `og:image:alt` and `twitter:image:alt` |
| Social image | `/og.png` 1200×630 PNG, HTTP 200 `image/png`, byte-verified by the verifier |
| Favicon | percent-encoded inline SVG on every document, including 404 and login |
| Security headers | CSP/nosniff/DENY/referrer/permissions/HSTS/COOP/CORP on every response |
| Rollback | `docs/deployment.md` §3 (`wrangler rollback` or redeploy the last good commit), D1 Time Travel bookmark policy |

### Canonical validator, stated exactly

On the **preview** host the validator now reports **2 errors, 0 warnings**, both of them
`WPS-11: Production route must not send X-Robots-Tag: noindex` on `/` and `/demo`. Those two are the
*correct* preview behaviour the brief requires (§4), and the validator is written to judge a
production origin. Evidence: `evidence/phase3/web-standard-check-preview.txt`.

The production-origin run — with no preview caveat, and with analytics required — is the acceptance
gate and **cannot be executed until the domain is live**. The indexable production behaviour is
therefore proven by test rather than by URL: `tests/release-standard.test.ts` asserts that the same
route on `https://ledgerhound.elasticbanana.com` emits `<meta name="robots" content="index…">`, the
production canonical and the collector tag, while the preview host does not.

## 11. Actual expenditure

| Resource | This phase | Cumulative on the deployment |
|---|---|---|
| Inference | **$0.000000** (no paid run) | 37 calls, `$0.694076` (17 hosted = `$0.311100`; 20 imported Phase 2.1 = `$0.382976`) |
| CoinGecko | **0 requests** | 1 hosted request, 1 credit |
| RPC | **0 calls** | 0 (blocked) |
| Cloudflare | no new resources | 1 Worker, 1 D1, 1 assets binding, 1 cron |

The Phase 2.1 account meter remains `$2.161835` of a `$5.00` allowance. No credential, subscription or
infrastructure was purchased in this phase.

## 12. Remaining owner actions

| # | Action | Effect | Cost |
|---|---|---|---|
| 1 | Create a free Helius Devnet endpoint and `wrangler secret put SOLANA_RPC_URL --name ledgerhound` | unblocks hosted discovery, the fresh end-to-end scenario and `verify-rpc-discovery.ts` | free |
| 2 | Register the CFLab Site (`LedgerHound` / `ledgerhound` / `ledgerhound.elasticbanana.com`) and set `CFLAB_SITE_ID` | enables production analytics reception | free |
| 3 | Approve the pending allocation in `/app/attention` (their identity, their decision) | produces the public human-approved reconciliation scenario | none |
| 4 | Approve the custom-domain release (O-8); uncomment the route, set `PUBLIC_BASE_URL`, deploy through the gate | publishes `ledgerhound.elasticbanana.com` | free |
| 5 | Add `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `LEDGERHOUND_ADMIN_TOKEN` as repository secrets | makes the CI gate the normal release path | free |
| 6 | Approve Mainnet funding (≤ $44) after item 1 proves the endpoint | enables Phase 4 | ≤ $44, mostly recoverable |

## 13. Mainnet funding plan

Revised to four scenarios inside the original $50 ceiling (`docs/PHASE_4_MAINNET_PLAN.md` §11):

| # | Scenario | Amount |
|---|---|---|
| 1 | USDC exact payment | $10.00 |
| 2 | USDC partial, then completion | $7.50 + $5.00 |
| 3 | SOL payment valued historically | 0.05 SOL |
| 4 | Unreferenced SOL payment → investigation → owner approval | 0.03 SOL |

| Funding | Amount | Reusable |
|---|---|---|
| USDC | 25.00 | yes |
| SOL | 0.08 | yes |
| SOL for fees + 2 token accounts | 0.015 | no |
| **Total** | **~$44** | ~$41 |

Unsupported assets, injection attempts, duplicates, ambiguous matches and overpayments stay on Devnet —
already evidenced, and repeating them with real money adds cost without adding proof. **No Mainnet
token is created.** Before any funding, the Mainnet endpoint must report genesis
`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` and `matchesDeployment: true` from the Worker's own
diagnostic. No wallet was funded and no Mainnet transaction was sent in this phase.

## 14. Phase 4 go/no-go

**No-go until item 1 (one Devnet RPC secret) lands; then go, in this order.**

| Gate | Verdict |
|---|---|
| Standards, security, tests | **go** — 136/136 tests, 82/82 release checks, 19/19 hosted checks, 14/14 analytics checks |
| Preview deployment | **go** — live, noindex-correct, no credential exposure |
| Hosted chain discovery | **blocked** — one free secret |
| Human-approved public scenario | **ready, waiting on the owner's click** |
| Analytics reception | **blocked** — one Site registration |
| Production domain | **gated** — O-8 |
| Phase 4 Mainnet | **no-go until discovery works** — a Mainnet run on top of an unverified discovery path would test the wrong thing first |

The product is complete and demonstrable as an artefact. What remains is three owner actions and one
approval, none of which an agent may perform on the owner's behalf.

---

## Appendix: commands run this phase

```bash
npm run typecheck && npm test                                  # 136/136
node tools/phase3/verify-release.ts --base https://ledgerhound.hmarquardt.workers.dev \
  --expected-commit <sha> --preview                            # 82/82
node tools/phase3/verify-hosted.ts                             # 19/19
node tools/phase3/verify-analytics.ts --base http://127.0.0.1:8789 --expect-tag   # 14/14
node tools/phase3/verify-rpc-discovery.ts                      # stops: 403, prints owner step
node tools/phase3/approval-harness.ts                          # labelled local approval evidence
node tools/phase1/check-invariants.ts                          # ALL INVARIANTS HOLD
gh run list                                                    # Validate green ×6
cd ~/elasticbanana && uv run python tools/web_standard_check.py check-live \
  --url https://ledgerhound.hmarquardt.workers.dev --routes '/,/demo' \
  --expected-commit <sha> --no-require-analytics               # 2 preview-only WPS-11 findings
```

---

# Addendum — RPC unblocked, and the defect it exposed

Written 2026-12-09 after the Helius Devnet credential was provisioned. This supersedes §2–§4 and §9
above, which recorded the blocked state.

## 15. `SOLANA_RPC_URL` is a secret now, and the conflict is guarded

`wrangler secret put` failed with Cloudflare **error 10053 (binding name already in use)** because
`wrangler.jsonc` also declared `SOLANA_RPC_URL` under `vars`. A var and a secret share one namespace,
so the deploy would also have overwritten the secret with the public endpoint.

- The plaintext declaration is **removed** from `wrangler.jsonc`, replaced by a comment saying why it
  must never come back.
- `tests/release-standard.test.ts` now parses `wrangler.jsonc` and fails if `SOLANA_RPC_URL`,
  `ADMIN_TOKEN`, `COINGECKO_API_KEY` or `OPENROUTER_API_KEY` appear as vars.
- `wrangler secret list --name ledgerhound` reports `SOLANA_RPC_URL` as `secret_text` (names only — the
  value was never read, printed or logged by this session).

## 16. The endpoint is Devnet, proven by genesis hash

```json
{ "genesisHash": "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG", "network": "devnet",
  "expected": "devnet", "matchesDeployment": true, "detail": "devnet genesis EtWTRABZ…" }
```

Configured host: `devnet.helius-rpc.com`. `api.devnet.solana.com` still returns 403 from Worker egress,
so the credential is doing the work — not a lucky endpoint. Mainnet's hash (`5eykt4UsFv8…`) is in the
diagnostic's table, so a Mainnet endpoint pointed at this Devnet Worker would report
`matchesDeployment: false` instead of being used by accident.

## 17. A real defect, found and fixed: discovery walked backwards

With the credential in place, a genuine Devnet transfer was invisible to ingestion. The cause was in
`src/pipeline/discovery.ts`: `readPage` passed the cursor as `getSignaturesForAddress`'s **`before`**
parameter, and `before` means *older than*. Once a cursor existed, every run read further into history
and could never see a newer payment. The first run on a fresh database looked healthy (no cursor → the
newest page), which is why Phase 1 and Phase 2 never caught it.

The fix reads the newest page first, pages backwards only until the cursor signature is met, and keeps
the part that is newer than it. If the cursor is not reached within the page cap (`8 × 25`), the run
reports a gap and **holds** the cursor rather than skipping the signatures in between.

Regression test: `tests/pipeline.test.ts` → "a payment that arrives after the cursor is discovered
without re-reading history". It was verified to **fail against the previous implementation** and pass
against the fix (stash → test → restore).

## 18. Fresh hosted end-to-end scenario, executed

| Step | Evidence |
|---|---|
| Invoice created through the admin API | `INV-2026-2002`, $7.50, accepts `native:SOL`, tolerance 2¢ (plus `INV-2026-2001`, $25.00, deliberately left as a second open candidate) |
| Genuine finalized Devnet transfer | `2wVBGzFsfsERK49oojk9C3qcNUsZWzVVicTpiW2QWGkfjrb14u6ExAAaCQwPiMcjFmRF395epBGJcpJaMrMmEZuv`, 119,412,375 lamports (0.119412375 SOL), **no reference, no memo** — sent by `tools/devnet-sim/pay-invoice.ts`, wallet signing outside the application |
| Automatic hosted discovery | next `/api/ingest`: `signaturesSeen 13`, `cursorsAdvanced 1`, `verification.attempted 2 → paymentsRecorded 1, ignored 1` (the ignored one is an outbound top-up, correctly not a payment) |
| Finalized verification + durable persistence | payment `2wVBGzFs…`, state `excepted`, `reference_matched null`, persisted in D1 |
| CoinGecko valuation | `valuation.attempted 1 → valued 1`, `priceCalls 1`; value **748¢** at the payment instant, `valuation_reason price_ok`, metered in `api_usage` |
| Deterministic policy | `reconciliation.exceptions 1` — `unidentified_payment`, `reference_missing`; the engine refused to auto-allocate |
| Autonomous investigation | `anthropic/claude-sonnet-5.5` via OpenRouter, **6 turns, 5 tool calls, 29.9 s, $0.113866** |
| Model-selected tools | `inspect_exception` → `find_candidate_invoices` (1 candidate within 100¢) → `get_invoice` (INV-2026-2002, 750¢ outstanding) → `evaluate_settlement_policy` (would credit 748¢, settles within tolerance) → `propose_reconciliation` |
| Evidence-grounded finding | facts cite `payment:…2wVBGzFs…`, `invoice:…INV-2026-2002`, `tx:…`, `evidence:ev:devnet:…2wVBGzFs…`; uncertainty states the payer is unidentified and that the figure is a simulated Devnet valuation |
| Recommendation | `allocate` **748¢** to `INV-2026-2002`, `approvalRequired: true` — "Policy ledgerhound-devnet-v1 sets autoApplyUnreferenced=false … Only a human can approve the allocation." |
| Proposal | `awaiting_approval`, kind `allocate`, amount 748 |
| Public timeline | `/demo/investigations/inv%3Aexc%3Apay%3Adevnet%3A2wVBGzFs…` |
| Idempotency | a second ingestion recorded **0** duplicates (`verify-rpc-discovery.ts`: 8/8 checks) |

**About CoinGecko in this case, stated precisely:** the market evidence was fetched by the pipeline's
valuation stage (1 hosted call, 1 credit) because the payment is native SOL; the investigator then used
that recorded valuation and said so — its own uncertainty section notes "I did not fetch independent
price evidence". Claiming the model fetched prices here would be false. Where the model *did* choose the
price tool itself is the Phase 3 case (`price:solana:1796759951`, six samples, still on the demo).

## 19. Merchant approval — prepared, not performed

The recommendation is defensible: a single candidate invoice, a 2-cent delta inside the invoice's own
2-cent tolerance, and an explicit policy reason for human sign-off. It remains **unapproved**, because
approval requires the owner's identity.

To complete the public scenario (three steps, in the merchant interface):

1. <https://ledgerhound.hmarquardt.workers.dev/app/attention> → sign in.
2. Open "Approve $7.48 for INV-2026-2002?".
3. Enter your name, optionally a note, press **Approve and credit $7.48**.

That writes the allocation, the journal entry and the decision record, and the public timeline then
shows a completed human-approved reconciliation. The mechanism, and exactly what it writes, is already
demonstrated in `evidence/phase3/approval-harness.json` (§6 above).

## 20. State after this addendum

| Item | Value |
|---|---|
| Tests | **138 passing** |
| Hosted ledger | 12 payments, `valued 301942 = allocated 125574 + unallocated 176368 + overpayments 0`, `conservationOk true` |
| Derivation of `allocated 125574` | the newly discovered historical payments carried Solana Pay references, so the engine reconciled them automatically — no human approval was bypassed, and the unreferenced case correctly waited |
| Inference on the deployment | 39 calls, `$0.807942` (this scenario added `$0.113866`) |
| Scheduled investigation | **still off**; the sweep above was operator-triggered, and no cron run can spend |
| CoinGecko | 2 hosted requests total (1 valuation in Phase 3, 1 valuation here), 2 credits |
| Discovery verifier | 8/8, including genesis-hash identity and idempotency |

Remaining owner actions are now: approve the allocation (optional, for the public scenario), register
the CFLab Site, approve the custom domain, and add the CI secrets. RPC is resolved.

---

# Addendum 2 — CFLab registration, collector reception, and the owner's approval

Executed 2026-12-09 with the existing Wrangler OAuth session and its Cloudflare administrative
permissions, as authorised. No new API token, no dashboard login, no schema change.

## 21. CFLab Analytics Site: registered and verified

**Schema inspected first** (`aismallbizguru-cflab` → `migrations-analytics/0002_sites.sql` and
`src/analytics/{api,sanitize}.ts`), so the rows match what `POST /api/sites` writes:

| Column | Value |
|---|---|
| `analytics_sites.id` | `13` |
| `public_id` | `as_Rt4EQBAYVaDaFaTnGjxtWk` — generated with the project's own algorithm (22 random bytes, each `% 62` into `A-Za-z0-9`, prefixed `as_`), not invented |
| `slug` / `name` | `ledgerhound` / `LedgerHound` |
| `timezone` / `raw_retention_days` | `UTC` / `90` (the portfolio default) |
| `active` / `respect_dnt` / `respect_gpc` | `1` / `1` / `1` |
| `created_by_user_id` | `b8298e8d-9798-4622-ae4c-2f68d05e7fc7` — the same **active global admin** that owns sites 9–12 (`cflab.users`: `is_admin 1`, `active 1`) |
| `analytics_domains` | id `24`, `ledgerhound.elasticbanana.com`, kind `primary`, `active 1`, `verified_at_ms` NULL |

**Existing registration check, before writing:** `analytics_sites` held 12 rows and none was
LedgerHound or used the slug; `analytics_domains` held no `ledgerhound` host and no other claim on it
(`deadreckoning.elasticbanana.com` is a *primary* domain of Dead Reckoning, which is the convention
this follows).

**Write discipline:** one `INSERT` into each of two tables, explicit column lists, no `UPDATE`, no
`DELETE`, no migration. Other rows are untouched — `analytics_sites` is now 13 and
`analytics_domains` 24, i.e. exactly the two rows added.

**Time Travel bookmarks (cflab-analytics):**

| When | Bookmark |
|---|---|
| before the write | `00000ea3-00000000-0000513c-6771313c5a9e46dd88e3feae581f0ea6` |
| after the write | `00000ea3-00000006-0000513c-7dcde41adecc39adf901a0d62991b77d` |

**Configured and deployed:** `CFLAB_SITE_ID: as_Rt4EQBAYVaDaFaTnGjxtWk` in `wrangler.jsonc`;
`/version.json` now reports `analytics: configured`.

### Collector reception — verified, not inferred

A labelled integration beacon was posted to the canonical endpoint with the production origin:

```
POST https://analytics.aismallbizguru.com/collect   → HTTP 204
Origin: https://ledgerhound.elasticbanana.com
{ site: as_Rt4EQBAY…, kind: pageview, path: /__analytics-integration-check,
  session: s_integrationcheck01, event_uid: e_integrationcheck01,
  utm: { source: integration, medium: test, campaign: phase3.2, content: registration, term: ledgerhound } }
```

…and the row was read back from the live database:

| Field | Recorded value |
|---|---|
| `site_id` / `domain_id` | `13` / `24` (the Origin resolved to the registered primary domain) |
| `pathname` | `/__analytics-integration-check` |
| `utm_source` / `utm_medium` / `utm_campaign` / `utm_content` / `utm_term` | `integration` / `test` / `phase3.2` / `registration` / `ledgerhound` |
| `browser` / `device` | `Chrome` / `desktop` |

That proves the Site, the domain, the origin allow-list, the payload contract and all five UTM fields
work end to end. The test row is left in place deliberately — deleting it would be tidying away the
evidence — and is identifiable by its `/__analytics-integration-check` path and `e_integrationcheck01`
id.

**What is still not verified, and why:** a *real* page-view from the production domain. Until
`ledgerhound.elasticbanana.com` is released (O-8) the only live host is the workers.dev preview, and
the preview must stay inert (WPS-03) — confirmed: the tag appears **0 times** on
`https://ledgerhound.hmarquardt.workers.dev/`. Production-origin emission is asserted by
`tests/release-standard.test.ts` and will be confirmed by the first real visit after release.

## 22. The owner's approval: INV-2026-2002, completed

Captured from the deployment as `evidence/phase3/hosted-approval-3-2.json`, with the public timeline
screenshot `evidence/phase3/screenshots/11-demo-approved-reconciliation-desktop.jpg`.

| Record | Value |
|---|---|
| Investigation | `resolved` / `approved_by_operator` |
| Proposal | `approved`, kind `allocate`, **748¢** to `INV-2026-2002` |
| Decision | `approved` by `operator:Hank` at `2026-12-09T16:25:01.892Z`, note: "Reviewed the transaction evidence, historical SOL valuation and invoice match. Accept the $0.02 shortfall under the configured settlement tolerance." |
| Allocation | `alloc:pay:devnet:2wVBGzFs…:0`, 748¢, reason `human_approved` |
| Invoice | `INV-2026-2002`: due 750, **paid 748**, `tolerance_applied_cents 2`, status **`paid`** |
| Journal | `payment.observed` (16:08:25) → `payment.valued` (16:08:26, `source: coingecko`, price as of 1796832300) → `payment.unidentified_payment` (16:08:27) → **`payment.human_approved_allocation`** (16:25:01) |
| Conservation | `valued 301942 = allocated 126322 + unallocated 175620 + overpayments 0`, `conservationOk true` |
| Public page | shows "approved" and attributes it to **"the merchant"** — the operator's name is withheld publicly, as designed |

That closes the acceptance scenario you selected: a genuine unreferenced Devnet SOL payment, discovered
by the hosted Worker, valued from a hosted CoinGecko call, refused for auto-allocation by the policy,
investigated by the model, and settled by a human decision — with the accounting to prove it.

## 23. State after addendum 2

| Item | Value |
|---|---|
| Tests | 138 passing |
| CFLab | Site 13 `as_Rt4EQBAYVaDaFaTnGjxtWk`, primary domain `ledgerhound.elasticbanana.com`, reception proven |
| Hosted ledger | 12 payments, `301942 = 126322 + 175620 + 0`, conservation OK |
| Feature freeze | intact — this addendum added two data rows and one configuration value |
| Production gate | unchanged: `CLOUDFLARE_DEPLOY_ENABLED` unset, no repository secrets, custom domain still commented out |
| Remaining owner actions | the `ledgerhound.elasticbanana.com` release (O-8) and the CI secrets; nothing else |
