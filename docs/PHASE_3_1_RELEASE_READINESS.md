# Phase 3.1 — release readiness, independent verification and feature freeze

Written 2026-12-09 after the work described. Every claim below is either a command that was run or a
row that was read; where something could not be executed it says so and names the boundary. Nothing
is reported as verified that was not.

---

## 1. Repository, branch and commit

| | |
|---|---|
| Repository | <https://github.com/hmarquardt/ledgerhound> |
| Branch | `main` |
| Phase 3 baseline | `5290869` |
| This phase | the commit that carries this file (see `git log -- docs/PHASE_3_1_RELEASE_READINESS.md`) |
| Hosted preview | <https://ledgerhound.hmarquardt.workers.dev> — Worker version `ed1855c2` at first deploy, latest at the commit above |
| Production origin | `https://ledgerhound.elasticbanana.com` — **prepared, not enabled** |
| Standard applied | `hmarquardt/elasticbanana@670bc28`, `skills/web-project-standard/SKILL.md` (WPS-01…WPS-28) |

## 2. Independent review: what was wrong, and what was corrected

The review was run against the deployed Worker, the canonical validator and the persisted rows — not
against the Phase 3 report. Nine defects were found; all nine are fixed, and each has a test or a
validator check that would catch it again.

| # | Defect | Found by | Severity | Correction |
|---|---|---|---|---|
| 1 | Favicon data URI shipped raw `<`, `>`, `"` and spaces | canonical validator (WPS-01) | blocking | fully percent-encoded (`encodeURIComponent`), decoded SVG 516 B, asserted in `tests/release-standard.test.ts` |
| 2 | No `<link rel="canonical">`, no `og:image:alt`, no `twitter:image:alt` | validator (WPS-07/08/09) | blocking | canonical derived from the canonical origin with a query-free path; both alt tags present and descriptive |
| 3 | `/robots.txt` and `/sitemap.xml` returned **401** (they fell through the admin gate) | validator (WPS-11) | blocking | served before the gate; robots disallows `/app`, `/api/`, `/pay/`; sitemap lists only `/` and `/demo` |
| 4 | No security headers at all | validator (WPS-20) | blocking | one central header set on every response: CSP (`default-src 'none'`, `script-src 'self'`, `img-src 'self' data:`, `frame-ancestors 'none'`, `require-trusted-types-for 'script'`), `nosniff`, `DENY`, referrer, permissions, HSTS, COOP/CORP, plus `X-Robots-Tag: noindex` on private surfaces |
| 5 | An unknown public path answered **401** (the login page) instead of 404 | validator (WPS-18) | blocking | the gate now only covers `/app`; unknown paths get a branded 404 with favicon, `noindex`, no canonical and no analytics |
| 6 | `HEAD /` answered 401 while `GET /` answered 200 | review (curl -I) | high | `HEAD` is served as `GET` with the body stripped, so monitors and crawlers see the truth |
| 7 | No CSRF defence, no rate limiting, unprefixed session cookie | review vs WPS-22 | high | same-origin enforcement on authenticated mutations, D1-backed fixed-window limits (login 10/15 min, writes 60/min, expensive ops 6/5 min), `__Host-` cookie on HTTPS |
| 8 | `/api/version` reported a stale version string and no commit; two handlers existed | review + WPS-26 | medium | one `/version.json` + `/api/version` handler reporting the exact `DEPLOY_COMMIT`; duplicate removed |
| 9 | The new analytics client disabled itself when loaded without its tag (empty `dataset` won over the documented fallback) | analytics verification tool | medium (would have shipped silent) | fallback only loses when the tag actually carries a Site; asserted by a real browser beacon |

### The Phase 3 accounting discrepancy, corrected from the rows

Phase 3 said the hosted pipeline settled “$5.00 of a $4.99 invoice inside the $0.01 tolerance”. Read
from the persisted records:

| Record | Value |
|---|---|
| `invoices` INV-2026-1002 `amount_due_cents` | `500` ($5.00) |
| `invoices` `settlement_tolerance_cents` | `2` ($0.02) |
| `invoices` `paid_cents` / `tolerance_applied_cents` / `status` | `499` / `1` / `paid` |
| `payments` `5fBQ86ZK…` `value_cents` / `state` | `499` ($4.99) / `reconciled` |
| `allocations` `amount_cents` / `reason` | `499` / `reference` |
| `allocations` `tolerance_applied_cents` | `0` — **by design**: `src/db/store.ts` records the authoritative disclosure on `invoices.tolerance_applied_cents` (recomputed from the journal) so a concurrent credit cannot make the two disagree |

The accurate sentence, now in `docs/PHASE_3_REPORT.md` §5: a **$4.99 payment settled a $5.00
invoice**, because the $0.01 shortfall is inside that invoice's declared $0.02 tolerance. The
arithmetic was always right; the prose had the comparison backwards. No accounting evidence was
reinterpreted.

### Review findings that were *not* defects

- **`allocations.tolerance_applied_cents` is always 0.** Deliberate, documented in the code, and
  consistent with the journal-derived disclosure above. Left alone.
- **The agent has no write path to the ledger.** `src/agent/tools.ts` exposes reads plus proposal
  creation only; approval writes allocations. Verified by inspection and by the existing gate tests.
- **Scripted providers cannot leak into the demonstration.** `model_usage.scripted_calls` is 0 on the
  hosted database and the demo renders only persisted investigations.

## 3. WPS-01 … WPS-28 compliance matrix

Status legend: **met** (verified this phase), **met (design)** (implemented, held inert by an owner
gate), **n/a** (with the reason).

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| WPS-01 | Inline SVG data URI favicon on every document | met | percent-encoded on `/`, `/demo`, `/app`, `/login`, 404; `tests/release-standard.test.ts` decodes and inspects every page; validator WPS-01 clean |
| WPS-02 | Application-specific branding | met | forest/ivory/amber tokens, hound mark, `theme-color`, `color-scheme`, Elastic Banana attribution, no boilerplate strings |
| WPS-03 | CFLab Analytics, cookieless, DNT/GPC, inert on previews | met (design) | first-party `/assets/analytics.js` → `POST https://analytics.aismallbizguru.com/collect`; 14/14 checks in `tools/phase3/verify-analytics.ts`; **no Site ID yet**, so the tag is never emitted (§5) |
| WPS-04 | Five UTM parameters, clean canonicals | met | beacon carries `utm.source/medium/campaign/content/term`; path is query-free; canonical strips the query; asserted in tests and by browser interception |
| WPS-05 | Real 1200×630 raster social card | met | `public/og.png` (PNG, 70 KB) generated by `tools/phase3/build-assets.ts` from the design tokens in Chrome; validator decodes it and asserts 1200×630 |
| WPS-06 | Absolute social image URL on the canonical origin | met | `https://<PUBLIC_BASE_URL>/og.png?v=2026-12-09`, live 200 `image/png` 1200×630, verified by the validator and by `verify-release.ts` (reads the PNG header) |
| WPS-07 | Complete Open Graph | met | type, site_name, title, description, url, image, image:width/height/type, image:alt |
| WPS-08 | Complete X Card | met | summary_large_image, title, description, image, image:alt |
| WPS-09 | Canonical URLs, no tracking parameters | met | absolute, query-free, `og:url` identical; 404 omits it; preview hosts keep the production canonical |
| WPS-10 | lang, charset, viewport, unique title, 40–320 char description | met | every document; descriptions 118–196 characters |
| WPS-11 | robots.txt, sitemap.xml, correct indexing policy | met | `/robots.txt` 200 with sitemap + disallows; `/sitemap.xml` 200 `<urlset>` with `/` and `/demo` only; `noindex` on `/app/*`, `/api/*`, `/login`, `/pay/*`, 404; `index` on public pages; `X-Robots-Tag` asserted per route |
| WPS-12 | 0 px overflow at 320/390/768/1024/1440 | met | canonical validator `--browser` on `/`, `/demo` and a live investigation timeline: 0 errors; `node tools/phase3/screenshots.ts` adds 834 and asserts `scrollWidth <= clientWidth` |
| WPS-13 | One `h1`, no skipped levels, clamp hierarchy | met | one `h1` per page (asserted by the screenshot tool), `clamp()` tokens in `theme.ts`, 16 px body |
| WPS-14 | WCAG AA contrast, landmarks, skip link, labels, alt text | met | validator browser run reports no contrast findings; `<header>/<nav aria-label>/<main id="main">/<footer>`, skip link, labelled inputs, `aria-label` on the mark and nav |
| WPS-15 | Visible keyboard focus ≥ 3:1 | met | `:focus-visible` 3 px ring with offset on every control, including `summary`; validator focus check clean |
| WPS-16 | 44 px primary targets (24 px secondary) | met | `min-height:44px` on buttons/inputs/nav items; validator target-size check clean |
| WPS-17 | Hover / active / disabled states | met | defined for buttons, nav, table rows, summary; disabled uses `opacity` + `cursor:not-allowed`; sticky-hover contrast checked by the validator |
| WPS-18 | Loading, empty, error, 404 states | met | empty states on every collection (explicit text, no fake rows); error states with actionable copy and no stack traces; branded 404 with favicon, `noindex`, no analytics, working links. *Loading:* the application is server-rendered with no client data fetches, so there is no blank async state to cover — navigation itself is the transition. Stated rather than papered over. |
| WPS-19 | Asset/build hygiene, cache headers | met | no build output to leak; `no-store` on private surfaces, `no-transform` + revalidate on public HTML, bounded cache on `/favicon.svg`, `/brand-mark.svg`, `/assets/analytics.js`; no framework, no client bundle |
| WPS-20 | Strict security headers on all responses | met | as defect #4; asserted for `/`, `/demo`, `/app`, `/api/health`, `/robots.txt`, `/version.json`, `/favicon.svg` and 404 |
| WPS-21 | Secret management | met | `.dev.vars`/`.env`/`.wallets/` git-ignored and `git check-ignore`-proven; CI secret scan extended (CoinGecko key, OpenRouter key, Solana SDK import in `src/`); no credential in any rendered page (asserted) |
| WPS-22 | Administrative access controls | met | constant-time Bearer/token check, `__Host-` `HttpOnly; Secure; SameSite=Strict` cookie, same-origin CSRF enforcement, D1-backed rate limits, `no-store` + `noindex` on private responses, `fails closed` when `ADMIN_TOKEN` is absent |
| WPS-23 | Shared infrastructure untouched | met | read-only inspection of `elasticbanana`, `aismallbizguru-cflab`, `dead-reckoning`; no write to any of them; CFLab registration not performed (§5) |
| WPS-24 | Independent application resources | met | own Worker, own D1 (`ece76d9e…`), own secrets, own cron, own assets binding; no cross-project binding |
| WPS-25 | Gated deployment | met | `.github/workflows/ci.yml`: `Validate` on every push/PR (typecheck, tests, secret scan, `wrangler deploy --dry-run`); `Deploy (gated)` requires `vars.CLOUDFLARE_DEPLOY_ENABLED == 'true'` or a manual dispatch with `deploy_production=true`; redacted credential preflight; bookmark; deploy with `DEPLOY_COMMIT` |
| WPS-26 | Production smoke tests | met | `tools/phase3/verify-release.ts` — **82/82 checks** against the live Worker (commit, metadata, card bytes, robots/sitemap, 404, headers, refusals); wired into CI after deploy; canonical `check-live` also passes |
| WPS-27 | Rollback procedures | met | `docs/deployment.md` §3: `wrangler rollback` (code + assets together, DNS untouched), or redeploy the last good commit; D1 Time Travel bookmark recorded before every migration (`0000001a-00000016-0000513c-c65c59acd7c87eca09d945f7479cc9ed` for this phase); additive-migration policy and export-before-destructive rule |
| WPS-28 | Operational documentation | met | `README.md`, `AGENTS.md`, `docs/deployment.md` (new), `.dev.vars.example` (extended), this report; current-state statements are honest about what is blocked |

**Special cases.** The canonical validator assumes a static `dist/`; LedgerHound renders dynamically. The
equivalent verification is `check-live` (the validator's own live mode) plus `verify-release.ts`, and
both were run against the deployed Worker — not against a build.

## 4. Automated and browser verification results

```
npm run typecheck                      clean
npm test                               135 tests, 135 pass, 0 fail
node tools/phase3/verify-release.ts    82 / 82 checks passed   (live Worker)
node tools/phase3/verify-hosted.ts     19 / 19 checks passed   (live Worker)
node tools/phase3/verify-analytics.ts  14 / 14 checks passed   (client behaviour)
canonical check-live (browser)          0 errors, 0 warnings    (live Worker)
```

The canonical run was, verbatim:

```
cd ~/elasticbanana && uv run --with playwright python tools/web_standard_check.py check-live \
  --url https://ledgerhound.hmarquardt.workers.dev \
  --routes '/,/demo,/demo/investigations/<a live investigation id>' \
  --expected-commit <sha> --no-require-analytics --browser
=> [PASS] web_standard_check (check-live): 0 error(s), 0 warning(s)
```

The browser pass covers the canonical widths (320/390/768/1024/1440), overflow, contrast, focus
rings, target sizes, console errors and the UTM load — in **Chromium**. **WebKit was not run**: the
validator drives Chromium only, and Playwright's WebKit browser is not installed here. That is a
stated gap, not an assumed pass. The CSS uses no vendor-specific feature beyond
`-webkit-text-size-adjust` and `-webkit-overflow-scrolling`.

Nine new tests were added this phase (`tests/release-standard.test.ts`): favicon encoding on all five
document types, canonical/OG/X/index directives, private+404 noindex and no analytics, robots/sitemap/
version.json, the full header set on eight routes, analytics placement policy (including the
workers.dev suppression), cross-origin mutation refusal, durable login rate limiting, and HEAD parity.

## 5. CFLab analytics: registration status and UTM verification

**Registration: not performed — owner boundary.** Checked before doing anything: there is no
LedgerHound Site in the CFLab registry. `docs/ANALYTICS.md` in `aismallbizguru-cflab` lists every
registered Site (Fruiting Forecast, Worth Looking Up, AI Small Business Guru, Turkey Vulture Software,
Road Naturalist, Hank Marquardt, plus the two legacy keys); none is LedgerHound, and none claims
`ledgerhound.elasticbanana.com` as a domain. `GET https://analytics.aismallbizguru.com/api/sites`
returns 401 without an admin session, which confirms the check cannot be completed from here.

Registration requires a global CFLab admin session, or an operator-authorised scoped D1 write to the
CFLab database with a Time Travel bookmark. Both modify shared infrastructure (WPS-23), so this is
prepared and stopped:

```bash
# Owner path A — dashboard: CFLab → Sites → New site
#   name: LedgerHound   slug: ledgerhound
#   primary domain: ledgerhound.elasticbanana.com
#
# Owner path B — API (global admin): POST /api/sites then POST /api/sites/<id>/domains
#
# Either way the Site ID (as_...) is set as a Worker var, not a secret:
#   npx wrangler deploy --var CFLAB_SITE_ID:as_xxxxxxxxxxxxxxxxxxxxxx
```

**Implemented and verified without a Site.** The client is first-party (`/assets/analytics.js`),
so the CSP stays `script-src 'self'` with no third-party origin. Verified by
`tools/phase3/verify-analytics.ts` (14/14), with the beacon intercepted so nothing was sent:

| Check | Result |
|---|---|
| Tag present on `/` and `/demo` when a Site is configured and the origin is canonical | pass |
| Tag **absent** on `/app`, `/login`, `/404` and any workers.dev host | pass |
| Beacon sent once, `site`, `kind`, `name`, query-free `path`, anonymous `s_…` session | pass |
| All five UTM parameters forwarded (`newsletter`/`email`/`fall`/`hero`/`ar`) | pass |
| No field beyond the allowlist leaves the browser | pass |
| No cookie written, no `localStorage` entry | pass |
| Do Not Track and Global Privacy Control each suppress the beacon entirely | pass |
| Canonical stays query-free on a UTM-tagged request; the query is not echoed into the HTML | pass |

**Reception is not verified**, because it needs a registered Site and a production release. That is
the honest state: implemented, instrumented, inert, and waiting on one owner action.

## 6. Hosted RPC verification (blocked, precisely)

Re-measured this phase from inside the deployed Worker (`GET /api/diagnostics/solana-egress`):

| Endpoint | HTTP | Body |
|---|---|---|
| `api.devnet.solana.com` (configured) | 403 | `Your IP or provider is blocked from this endpoint` |
| `devnet.helius-rpc.com` | 401 | `Unauthorized` (no key supplied) |
| `rpc.ankr.com/solana_devnet` | 200 | key required |
| `solana-devnet.api.onfinality.io/public` | 429 | rate limited / key required |
| `rpc.devnet.soo.network` | 530 | Cloudflare 1016 |
| `solana-devnet.nodies.app` | 530 | Cloudflare 1016 |

**Is there an existing usable Helius entitlement?** Dead Reckoning's `forecast-worker` consumes a
`SOLANA_RPC_URL` secret (its `RUNBOOK.md` sets it from the owner's `$SOLANA_RPC_URL`), so an
authenticated endpoint demonstrably exists in the owner's possession. It is **not** reachable from
here: no Helius key is present in `~/.config`, `~/.config/secrets`, or any project `.env` on this
machine, and reading a deployed Worker's secrets is forbidden. Inference that DR's endpoint would
work for LedgerHound is not proof, so it is not claimed.

**Smallest owner action** (reuses the existing entitlement, creates no credential, prints nothing):

```bash
# In a shell where $SOLANA_RPC_URL is already set (the same one used for dead-reckoning):
printf '%s' "$SOLANA_RPC_URL" | npx wrangler secret put SOLANA_RPC_URL --name ledgerhound
```

Then, immediately verifiable without another session:

```bash
ADMIN_TOKEN=… node tools/phase3/verify-rpc-discovery.ts --base https://ledgerhound.hmarquardt.workers.dev
```

That tool (written this phase) checks, in order: Worker-egress success; baseline ledger; an ingestion
run that sees signatures; cursor advancement; verification persisting the payment; a **second**
ingestion recording zero duplicates. It currently stops at the first check with the 403 above and
prints the owner command. Network identity is checked separately: `/version.json` reports
`network: devnet`, and the account's mint policy is Devnet-only.

## 7. Fresh end-to-end investigation evidence

**Not produced this phase, and not claimed.** The acceptance scenario requires *automatic hosted
discovery* of a new payment, which requires §6. What exists instead, all genuine and already
committed:

| Evidence | Where | What it proves |
|---|---|---|
| Hosted model-led investigation (6 turns, 5 tool calls, $0.119246, `escalated`) | `evidence/phase3/hosted-investigation-trace.json` | the deployed Worker ran the real model through the real runner |
| Hosted CoinGecko valuation that changed a payment's fate | `api_usage` row 2026-12-09T00:30:48.846Z; `evidence/phase3/screenshots/10-*` | the agent's own market retrieval is load-bearing |
| Five model-led investigations with per-case costs | `evidence/phase2_1/`, live demo timelines | the investigation design is measured, not asserted |
| Human approval path, stale-decision rejection | `tests/investigation-policy.test.ts` (a second decision on the same proposal is a no-op) | money moves only once, only with a human identity |

When RPC lands, the primary scenario is: an unreferenced SOL payment against two open invoices, where
the model itself decides it needs a historical price. That is the same shape already demonstrated —
the missing piece is only *discovery* of the new transaction, not the reasoning about it.

## 8. CoinGecko's demonstrated contribution

- Hosted call: `GET /coins/solana/market_chart/range`, HTTP 200, **1 credit**, 6 samples at 300 s,
  `2026-12-09T00:30:48.846Z`, written by the tool into `api_usage`.
- That valuation turned a previously blocked SOL payment into a reconcilable one: `$4.99` against a
  `$5.00` invoice, settled by reference inside the invoice's `$0.02` tolerance (§2).
- The agent **chose** the price tool: `get_historical_price` on turn 2 of the valuation case, citing
  `price:solana:1796759951` in its finding — visible on the public timeline with samples, endpoint,
  as-of time and payload digest.
- LedgerHound keeps its own credit ledger and a per-investigation market-call budget (3), so shared
  entitlement usage is metered per project.

## 9. Human approval workflow status

Mechanism: verified and unchanged. A proposal reaches `awaiting_approval`; approving writes the
allocation, the invoice state and a journal entry, and re-checks the invoice against the ledger first;
rejecting records the refusal only; a second decision on the same proposal does nothing; a stale
typed-invoice proposal is refused. A cross-origin approval attempt is refused by CSRF (§2, defect 7).

**Outstanding product decision (O-9):** no demonstrated case ends in an approved allocation, because
the demonstration is read-only and approval needs a human identity. A judge can see the refusal and
the recommendation, not a completed allocation inside the public demo. That is a truthfulness choice
for the owner, not a defect.

## 10. Accounting and security invariants

Hosted `/api/status` at the time of writing: `payments 5 · valuedCents 70499 · allocatedCents 499 ·
unallocatedCents 70000 · overpaymentCents 0 · overAllocatedInvoices 0 · conservationOk true` —
`499 + 70000 + 0 = 70499`.

| Property | Result |
|---|---|
| Integer money, no floats in the accounting path | unchanged; `usdMicrosFromJsonNumber` is the only float boundary |
| Settlement tolerance semantics | invoice-stamped, capped by policy, disclosed on the invoice; corrected in §2 |
| Conservation of payment value | holds on hosted data (above) |
| Duplicate ingestion / idempotency | `ingestKey` uniqueness; covered by tests and by the re-ingest check in `verify-rpc-discovery.ts` |
| Concurrent allocation / lease fencing | `tests/db.test.ts` (stale lease cannot commit after takeover) |
| Interrupted processing | resumable, fenced by generation; unchanged |
| Durable cursor safety | cursors only advance after persistence; unchanged |
| Approval atomicity | single write batch + ledger re-check; stale proposals refused |
| Mint identity / network isolation | mint address + network-scoped policy; Devnet-only accept-list |
| Model output validation / evidence grounding | schema + evidence-reference validation, unchanged |
| Prompt injection | structural detector; adversarial memo case in the demo and the tests |
| Public demonstration serialisation | allowlisted projection, asserted by tests |
| Authentication / CSRF / session / rate limits | strengthened this phase (§2 #7) and tested |
| Inference spend limits | durable (`model_usage` aggregate cap), scheduled investigation off |
| Secrets in source, history, assets, logs, screenshots | CI scan extended; no credential appears in any rendered page (tested) |

## 11. Actual consumption

| Resource | Amount | Source |
|---|---|---|
| Hosted inference (this deployment) | 17 calls, **$0.311100** | `model_usage` |
| Imported Phase 2.1 traces | 20 calls, $0.382976 | `model_usage` (part of the demonstrated evidence) |
| Phase 2.1 account meter, before Phase 3 | $2.161835 | Phase 2.1 report |
| CoinGecko (hosted) | 1 request, 1 credit | `api_usage` |
| RPC (hosted) | 0 calls | blocked (§6) |
| Phase 3.1 additions | **$0 inference, 0 credits, 0 RPC** | this phase added no paid calls |

## 12. Gated deployment workflow status

`.github/workflows/ci.yml` now has two jobs.

- **Validate** (every push and PR): `npm ci`, `typecheck`, `npm test` (135), the secret scan
  (`.env`/`.dev.vars`/`.wallets/`/`*.pem`, CoinGecko key shape, OpenRouter key shape, and a guard that
  `src/` never imports a Solana SDK), then `wrangler deploy --dry-run` so a bundle error fails before a
  deploy could.
- **Deploy (gated)**: runs only when `github.ref == refs/heads/main` **and** either
  `vars.CLOUDFLARE_DEPLOY_ENABLED == 'true'` **or** a manual `workflow_dispatch` with
  `deploy_production=true`. Steps: redacted credential preflight (HTTP status only — never the token
  or account id), D1 Time Travel bookmark, `migrations apply --remote`, `wrangler deploy --var
  DEPLOY_COMMIT:$GITHUB_SHA`, then `verify-release.ts --expected-commit`, with the verification record
  uploaded as an artefact.

**State:** the workflow is committed and syntactically validated; the `Validate` job has run locally
in equivalent form. The `Deploy` job is **inert** because the repository has no
`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` / `LEDGERHOUND_ADMIN_TOKEN` secrets and
`CLOUDFLARE_DEPLOY_ENABLED` is unset. That is the intended default: a push cannot publish. The
deployments made during Phase 3/3.1 used the owner's OAuth session by hand, which the standard permits
for authorised provisioning but explicitly does not accept as the production release path.

To enable continuous deploys after owner approval: add the three repository secrets, set
`CLOUDFLARE_DEPLOY_ENABLED=true`, and the next push to `main` deploys through the gate.

## 13. Custom-domain release readiness

| Requirement | Status |
|---|---|
| Route written | `wrangler.jsonc` — commented `"routes": [{ "pattern": "ledgerhound.elasticbanana.com", "custom_domain": true }]` |
| `PUBLIC_BASE_URL` | currently the workers.dev preview origin; changes to the production origin in the same commit as the route |
| DNS / TLS | Cloudflare provisions both for a Workers custom domain; the zone (`elasticbanana.com`) is on the same account and the OAuth session carries `workers_routes (write)` |
| Social image at the production origin | will resolve once the route is live; `og.png` is served from the assets binding on any hostname |
| `www` → apex and `http` → `https` | no `www` record is planned for this subdomain; the http upgrade is automatic on Cloudflare. The canonical validator's `--check-www` run is part of the release checklist |
| Release checklist | `docs/deployment.md` §4 (route → `PUBLIC_BASE_URL` → deploy through the gate → `check-live --check-www` → `verify-release.ts`) |

**Deliberately not done:** the route is not enabled, and no DNS record was created. Publication is
owner-approval-only (O-8).

## 14. Updated Mainnet execution plan

`docs/PHASE_4_MAINNET_PLAN.md` was revised this phase:

- **Scope narrowed to what only Mainnet can prove**: exact USDC settlement, partial payment then
  completion, SOL valued historically, and one unreferenced payment investigated and approved. The
  ambiguous-match, overpayment, duplicate-ingestion and unsupported-mint cases stay on Devnet, where
  they are already evidenced — repeating them with real money adds cost and no proof.
- **No Mainnet token creation.** The unsupported-asset path is demonstrated on Devnet; the policy
  refuses by mint address on any network.
- **Exact owner funding**: $40 USDC (Circle mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) plus
  0.06 SOL for fees and two token accounts; ≤ $52 committed, of which the USDC is reusable.
- **Verified-before-money step**: `/version.json` must read `network: mainnet-beta` with the Mainnet
  policy id, and `verify-rpc-discovery.ts` must pass its egress check against a Mainnet-capable
  endpoint before any invoice is created.
- **Unchanged guarantees**: separate Worker, separate D1, separate admin token, separate wallet,
  separate evidence directory, no signing capability in the application.

## 15. Outstanding owner actions

| # | Action | Why it is the owner's | Cost |
|---|---|---|---|
| A-2 / O-5 | Provide an authenticated Devnet RPC endpoint: `printf '%s' "$SOLANA_RPC_URL" \| npx wrangler secret put SOLANA_RPC_URL --name ledgerhound` | the entitlement exists in the owner's possession (Dead Reckoning uses it); reading a deployed secret is forbidden | free |
| CFLab | Register a Site for `ledgerhound.elasticbanana.com` and supply the `as_…` ID (`--var CFLAB_SITE_ID`) | requires a global CFLab admin session or an authorised D1 write to shared infrastructure (WPS-23) | free |
| O-8 | Approve the custom-domain release (uncomment the route, flip `PUBLIC_BASE_URL`, deploy through the gate) | publication is owner-approval-only | free |
| O-9 | Decide whether the public demonstration should show a completed approval | a product-truth choice, not a technical one | none |
| CI secrets | Add `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `LEDGERHOUND_ADMIN_TOKEN`; set `CLOUDFLARE_DEPLOY_ENABLED=true` when continuous deploys are wanted | the release path must be the owner's gate, not a laptop | none |

Everything independent is finished: no work is waiting on an agent.

## 16. Recommended go/no-go

**Go for the authorised preview; no-go for production publication until three items land.**

| Gate | Verdict |
|---|---|
| Standards compliance (WPS-01…WPS-28) | **go** — validator 0 errors / 0 warnings, 82/82 machine checks, 135/135 tests |
| Security posture | **go** — headers, CSRF, rate limits, `__Host-` session, no credential exposure, 8 refusal probes |
| Public demonstration | **go** — genuine hosted investigations, CoinGecko evidence, read-only and uninstrumented |
| Hosted chain discovery | **blocked** — one free secret (A-2) |
| Analytics reception | **blocked** — one Site registration (CFLab) |
| Custom domain | **gated** — owner approval (O-8) |
| Feature freeze | **in force** — no functionality was added this phase beyond the standard's requirements |

Recommended sequence: A-2 → `verify-rpc-discovery.ts` → fresh hosted end-to-end case → CFLab Site →
O-8 domain release → CI secrets so the release path is the gate. Mainnet stays a separate
authorisation.

---

## Appendix: commands added or used this phase

```bash
node tools/phase3/verify-release.ts --base https://ledgerhound.hmarquardt.workers.dev --expected-commit <sha>
node tools/phase3/verify-analytics.ts --base http://127.0.0.1:8789 --expect-tag
node tools/phase3/verify-rpc-discovery.ts --base https://ledgerhound.hmarquardt.workers.dev
cd ~/elasticbanana && uv run --with playwright python tools/web_standard_check.py check-live \
  --url https://ledgerhound.hmarquardt.workers.dev --routes '/,/demo' --no-require-analytics --browser
npx wrangler d1 time-travel info ledgerhound
```
