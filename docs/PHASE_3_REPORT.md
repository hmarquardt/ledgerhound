# Phase 3 — product experience and hosted deployment

Written 2026-12-09, after the work described. Every number below was produced by a command or a
request recorded in this repository; where something is an estimate or a judgement it says so in
the sentence. Nothing is reported as verified that was not.

---

## 1. Repository, branch and commit

| | |
|---|---|
| Repository | <https://github.com/hmarquardt/ledgerhound> |
| Branch | `main` |
| Accepted Phase 2.1 baseline | `584c475` |
| This report | committed with the Phase 3 code in the same change set (see `git log -- docs/PHASE_3_REPORT.md`) |
| Hosted deployment | <https://ledgerhound.hmarquardt.workers.dev> (authorized preview target) |
| Intended production hostname | `ledgerhound.elasticbanana.com` (prepared, **not enabled** — owner approval) |

## 2. Implemented product experience

Five surfaces, two shells.

**Public (`public` shell, no credential):**

- `/` — landing page: headline, three invariants, the freelancer scenario, the roles of Solana /
  CoinGecko / investigator / engine, a real investigation card, and honest proof figures.
- `/demo` — the read-only demonstration: verified payments, invoices, reconciliation outcomes,
  investigation list, market-evidence provenance, and an explicit "can / cannot" pair of panels.
- `/demo/investigations/<id>` — the flagship timeline for any persisted investigation.
- `/pay/<invoice reference>` and its QR image (unchanged, still public by design).

**Workspace (`app` shell, admin token required):**

- `/app` — overview answering: how much am I owed, what has been received, what needs me, what
  did the investigator find, what do I do next. Unallocated receipts and overpayments are counted
  separately, on purpose.
- `/app/invoices`, `/app/invoices/new`, `/app/invoices/<id>` — invoices, Solana Pay link, QR,
  partial payment and outstanding balance, evidence.
- `/app/payments`, `/app/payments/<id>` — verified payments in plain English, with the chain
  details subordinate but present.
- `/app/attention` (new) — the queue of things only a person can settle: recommendations awaiting a
  decision, and open exceptions with no settled outcome.
- `/app/investigations`, `/app/investigations/<id>` — the same timeline, plus the approval form.
- `/app/journal` — the accounting journal and CSV exports.

Legacy Phase 1/2 paths (`/invoices`, `/payments`, `/exceptions`, `/investigations`, `/journal`,
`/agent`) return `308` to their `/app` equivalents, so earlier documentation and screenshots still
land somewhere true.

## 3. Design system and branding

One stylesheet (`src/api/theme.ts`), inlined into every document; no external CSS, font, script or
analytics request on any page.

Tokens: deep forest green (`--forest-900 #0F2E22` … `--forest-500 #40916C`), warm ivory surfaces
(`--ivory #FAF7F0`, `--ivory-deep #F2ECE1`), restrained amber for attention (`--amber-500 #B7791F`,
`--amber-050 #FDF6E6`), and a serif display face (`Iowan Old Style` / Palatino / Georgia) for
headlines against a system sans for UI. Radius 8/12/18, one soft shadow, no gradients, no glow, no
decorative animation, `prefers-reduced-motion` respected, print stylesheet included.

Brand: a hound's head in profile inside a rounded tile — two upright ears for alertness, a level
gaze, one amber eye (the only place the attention colour appears in the mark). Assets are inline
SVG in `src/api/brand.ts` and committed files in `public/`:

| File | Use |
|---|---|
| `public/favicon.svg` | favicon (also inlined as a data URI so it renders without assets) |
| `public/brand-mark.svg` | compact mark, 512 px |
| `public/logo.svg` | horizontal lockup with descriptor |
| `public/architecture.svg` | the four-roles diagram used on the landing page |
| `public/og.png` | 1200 × 630 social preview, rendered from the same tokens in Chrome |

Metadata: `<title>`, description, `theme-color`, Open Graph (`og:type/site_name/title/description/
url/image` + dimensions), `twitter:card=summary_large_image`, `noindex` on every workspace and
payment-request page. Accessibility: skip link, one `h1` per page, visible focus ring on every
control, 44 px minimum target height, `aria-current` on the active nav item, `aria-label` on the
mark and the primary nav.

## 4. Desktop and mobile screenshots

Committed in `evidence/phase3/screenshots/` (captured from the hosted deployment, Chrome 2×/3×
DPR, full page):

| File | View |
|---|---|
| `01-landing-{desktop,tablet,mobile}.jpg` | landing page |
| `02-demo-{desktop,mobile}.jpg` | the demonstration index |
| `03-demo-investigation-{desktop,mobile}.jpg` | a public timeline |
| `04-app-overview-{desktop,mobile}.jpg` | merchant overview |
| `05-app-attention-desktop.jpg` | attention required |
| `06-app-invoices-desktop.jpg` | invoices |
| `07-app-payments-desktop.jpg` | payments |
| `08-app-investigations-{desktop,mobile}.jpg` | investigation list |
| `09-login-desktop.jpg` | sign-in |
| `10-demo-investigation-coingecko-{desktop,mobile}.jpg` | the timeline whose market-evidence block shows the CoinGecko samples |
| `qa-findings.json` | the QA tool's verdict: `problems: []` |

Regenerate with:

```bash
set -a && . ~/.config/elasticbanana/ledgerhound.env && set +a
LEDGERHOUND_BASE_URL=https://ledgerhound.hmarquardt.workers.dev \
LEDGERHOUND_ADMIN_TOKEN=$ADMIN_TOKEN node tools/phase3/screenshots.ts \
  --out evidence/phase3/screenshots
```

## 5. Public demonstration architecture

The demonstration is not a separate fixture. It reads the same rows the workspace reads, through a
deliberately narrow mapper:

- `src/api/demo.ts` selects only the columns a visitor needs (payment value, asset, disposition,
  finding summary, model, turns, tool calls, cost, evidence kind/endpoint/as-of/digest).
- `investigationDetailPage` renders both surfaces from one `InvestigationDetailInput`. The public
  variant drops the approval form, the internal journal, the investigation/exception identifiers and
  the operator's identity, and renders a decision as "the merchant".
- There is no public write path. Every mutating route lives under `/app` or `/api` behind the admin
  token, and the demonstration pages contain no form that posts anywhere.
- No inference, no RPC and no market call happens because a public page was fetched. The hosted
  deployment has scheduled investigation **off** (`INVESTIGATIONS_ENABLED=0`), so a crawler cannot
  cause spend even indirectly.

Provenance of the demonstrated data (`evidence/phase3/demo-snapshot.sql`, 160 rows): real Devnet
transactions captured from RPC, valuated by the real pipeline, reconciled by the real engine, and
investigated by real model runs. The snapshot excludes customers, cursors, leases and usage ledgers —
deployment state, not evidence. The hosted database then went further on its own: at 00:30:45Z the
Worker's pipeline re-valued the previously blocked SOL payment from CoinGecko and matched it to
INV-2026-1002 by its on-chain reference: a **$4.99** payment settling a **$5.00** invoice, because the
$0.01 shortfall sits inside that invoice's declared `settlement_tolerance_cents = 2` (recorded as
`tolerance_applied_cents = 1`). Corrected in Phase 3.1 after reading the persisted rows — the earlier
wording had the direction of the comparison backwards.

## 6. Genuine investigation timeline evidence

**Hosted, produced by this deployment** (`evidence/phase3/hosted-investigation-trace.json`, captured
from `GET /api/investigations/<id>.json`):

- Model `anthropic/claude-sonnet-5.5` via `openrouter`, 6 turns, 5 tool calls, 28.19 s, $0.119246.
- Tool sequence chosen by the model: `inspect_exception` → `find_candidate_invoices` → `get_invoice`
  (INV-2026-1003) → `get_invoice` (INV-2026-1004) → `evaluate_settlement_policy` → finding.
- Conclusion: two plausible invoices, nothing on chain to choose between them → `escalated`,
  `approval required: yes`, `auto_concluded` with no ledger effect.
- 17 persisted events, in order, including the policy gate result.

**CoinGecko at work, hosted** (`api_usage`, written by the tool, not by a page):

| Field | Value |
|---|---|
| endpoint | `/coins/solana/market_chart/range?vs_currency=usd&from=1796759051&to=1796760851` |
| http_status | `200` |
| credits | `1` |
| at | `2026-12-09T00:30:48.846Z` |
| note | `6 samples at 300s` |

The model-led valuation investigation (screenshot `10-demo-investigation-coingecko-*`) is the case a
reader should open first: it is the one where the investigator decided it needed a price, fetched six
samples, and cited `price:solana:1796759951` in its finding. On the timeline page the same capture appears as "Market evidence the investigator fetched", with
`/coins/solana/market_chart/range` as the endpoint, six timestamped USD samples, the retrieval time,
the as-of time and a payload digest. The Phase 2.1 traces in the demonstration carry their own
captures (`price:solana:1796759951`, 6 samples at 300 s).

## 7. Authentication and access-control verification

`tools/phase3/verify-hosted.ts` runs 19 checks against the deployment; **19/19 pass**
(`evidence/phase3/hosted-verification.json`). The access-control subset, each an actual request:

| Request | Expected | Observed |
|---|---|---|
| `GET /app` | 401 | 401 |
| `GET /app/attention` | 401 | 401 |
| `GET /app/investigations` | 401 | 401 |
| `GET /api/status` | 401 | 401 |
| `GET /api/investigations-json` | 401 | 401 |
| `POST /api/ingest` | 401 | 401 |
| `POST /api/investigations/run` | 401 | 401 |
| `POST /app/invoices` | 401 | 401 |
| `GET /demo`, `GET /` | 200 | 200 |

The admin token is compared in constant time, arrives by `Authorization: Bearer` or an `HttpOnly;
Secure; SameSite=Strict` cookie, is never placed in a URL, never written to a log and never rendered.
The demonstration page is asserted, in `tests/phase3-ui.test.ts`, not to contain the token, the
operator's name, the internal identifiers or the journal.

## 8. Existing Elastic Banana deployment methodology identified

The Phase 1 note that deployment was blocked by a "permission boundary" was **wrong about the cause**.
Measured on 2026-12-09:

| Credential source | Result |
|---|---|
| `~/.config/elasticbanana/cloudflare.env` (`CLOUDFLARE_API_TOKEN`, 53 chars) | token valid (`/user/tokens/verify` → active), but `GET /accounts/<id>/d1/database` → `Authentication error`, `GET …/workers/scripts/known-script` → `403`. It is a **resource-scoped** token, not an account-scoped one. |
| Wrangler's OAuth session (`~/Library/Preferences/.wrangler/config/default.toml`) | `whoami` lists the Elastic Banana account `b1aa…e557c` with `workers (write)`, `workers_scripts (write)`, `workers_routes (write)`, `d1 (write)`, `zone (read)`, `ssl_certs (write)`. `wrangler d1 list` returns the account's databases. |

So the established, working methodology — the one Dead Reckoning used, whose `.wrangler/cache/
wrangler-account.json` names the same account — is the **OAuth session**, not the API token in the
env file. The Phase 1 failure was *wrong credential source*, compounded by an `ADMIN_TOKEN` in
`cloudflare.env` that belongs to a different project.

Applied methodology, identical to Dead Reckoning's:

1. One directory, one `wrangler.jsonc`, one Worker (`npx wrangler deploy`).
2. `d1_databases[].migrations_dir` + `wrangler d1 migrations apply <db> --remote`.
3. `wrangler secret put <NAME> --name <worker>` for Worker-scoped secrets.
4. Custom domain expressed as `routes: [{ pattern, custom_domain: true }]` (prepared, commented),
   with `workers_dev: true` for the authorised preview.
5. `assets: { directory: "./public" }` for static brand files.

Deployment commands actually executed (all successful):

```bash
npx wrangler d1 create ledgerhound                      # id ece76d9e-6ab6-476f-b6cd-4fd7a61779a8, region ENAM
npx wrangler d1 migrations apply ledgerhound --remote   # 0001_init.sql, 0002_investigations.sql
npx wrangler secret put ADMIN_TOKEN --name ledgerhound  # + COINGECKO_API_KEY, OPENROUTER_API_KEY
npx wrangler d1 execute ledgerhound --remote --file evidence/phase3/demo-snapshot.sql
npx wrangler deploy                                     # https://ledgerhound.hmarquardt.workers.dev
```

## 9. Credentials and entitlements reused (by name only)

| Credential | Reused how | New credential created |
|---|---|---|
| Elastic Banana Cloudflare account / OAuth session | Worker, D1, migrations, secrets, deploy | no |
| CoinGecko Analyst API key | historical price + market quality tools | no |
| OpenRouter API key | investigator inference | no |
| GitHub authentication | commits and push | no |
| Elastic Banana domain/DNS authorization | custom domain prepared, not published | no |
| Helius entitlement | **not found on this machine** — no key in `~/.config`, `~/.config/secrets`, the dead-reckoning or bananagate env files | n/a |

Application-level accounting is separate from the shared entitlements: `model_usage` meters every
model call (cost, tokens, latency), `api_usage` meters every market call (endpoint, status, credits),
`rpc_usage` meters RPC (currently zero hosted calls). Budgets are per investigation and aggregate
(§16).

## 10. Hosted preview URL

<https://ledgerhound.hmarquardt.workers.dev> — Worker `ledgerhound`, version `84b5bf13-50f4-4157-928e-a3a1605dff48`, cron `*/5 * * * *`, D1 `ledgerhound` (`ece76d9e-6ab6-476f-b6cd-4fd7a61779a8`, ENAM).

`ledgerhound.elasticbanana.com` is **not** live. The route is written and commented in
`wrangler.jsonc`; enabling it is a one-line change plus `wrangler deploy`, and remains an owner
decision (A-6).

## 11. Deployment verification and resource isolation

**Verified from inside the deployment** (`tools/phase3/verify-hosted.ts`, 19/19):

- The Worker answers `/api/version` with `model: anthropic/claude-sonnet-5.5`, `network: devnet`,
  `modelProviderConfigured: true`, `coingeckoConfigured: true`.
- `/api/health` 200; `/api/status` (authenticated) reports the ledger roll-up.
- Remote migrations applied; `merchant` bootstrapped on first request; durable state survives
  redeploys (four separate deploys today, one database).
- Hosted inference executed (§6) and is metered.
- Hosted CoinGecko retrieval executed (§6) and is metered.
- **Hosted RPC egress does not work** — see §16.

**Isolation.** Independent Worker, independent D1 (`ledgerhound`, no binding to
`dead-reckoning-ingest`, `dead-reckoning-forecast`, `bananagate-*`), independent secrets, independent
cron, independent merchant token, independent evidence directory, independent usage ledgers.
`wrangler.jsonc` binds exactly one database and one static-assets directory.

**Other Elastic Banana projects, unchanged:**

| Project | Active version | Created (UTC) | Reachability check |
|---|---|---|---|
| `dead-reckoning-web` | `f3adc896-c5e1-4ff3-b41c-ca264f47ee18` | 2026-12-08T20:59:55.802Z (same before and after this session) | `/` 200 |
| `bananagate-gateway` | `6c5804e0-9e1b-4eb6-bde0-820bfbb79a1d` | 2026-12-05T22:20:39.239Z | `/api/health` 200 |
| `elasticbanana.com` | (parent site) | not touched | 200 |

Neither project was restarted, redeployed or reconfigured, and no file in either repository was
modified.

## 12. Automated tests

```
npm run typecheck   clean
npm test            126 tests, 126 pass, 0 fail   # Phase 3.1 raised this to 135
```

Eight of those are new in Phase 3 (`tests/phase3-ui.test.ts`): public timeline sanitisation (no
approval form, no operator name, no journal, no internal ids), workspace timeline retains all four,
unauthenticated access refused on six routes through the real router, public pages reachable without
a credential, the admin token never rendered, legacy paths `308`, brand SVGs well-formed, disposition
wording. The Phase 1/2 suites (accounting, reconciliation, policy, budgets, lease fencing,
injection handling, investigations) are unchanged and green.

## 13. Browser QA findings and corrections

Chrome, three widths (1280 / 834 / 390), nine views, 2×/3× DPR. The tool fails on a non-200, a
missing `h1`, a console error, or horizontal overflow — it does not judge aesthetics, so the visual
review was done by reading the captured images. Three real defects were found and fixed:

| # | Defect | Evidence | Fix |
|---|---|---|---|
| 1 | `/app`, `/app/investigations` and the public timeline overflowed the viewport at 390 px (`scrollWidth` 538 / 529 / 824 vs 390) | QA run 1 reported three `overflow` problems; a probe listed the offending bare `<table>` elements at 521/512/482 px | every table is wrapped in a scrolling container, and `.card` now scrolls horizontally instead of widening the page |
| 2 | "113s of investigation" on a case that took 52 s | the timeline header showed a duration derived from row timestamps | duration is now measured from the persisted events (first → last), which is the record |
| 3 | the architecture diagram had arrows crossing labels and a box over the footnote | rendered landing page | redrawn on a fixed grid, one arrow per relationship, footnote below |

Final hosted run: `No layout, status, heading or console problems detected` (0 problems).

**Not verified:** WebKit/Safari rendering. Playwright (the only practical WebKit driver here) is not a
dependency and installing it was out of scope for this phase; the CSS uses no vendor-specific
features beyond `-webkit-text-size-adjust` and `-webkit-overflow-scrolling`. This is a stated gap, not
an assumed pass.

## 14. Accounting invariant results

Hosted, from `GET /api/status` at 2026-12-09T00:52Z:

```
payments 5 · valuedCents 70499 · allocatedCents 499 · excessCents 70000
unallocatedCents 70000 · overpaymentCents 0 · invoicedCents 225525 · paidCents 499
overAllocatedInvoices 0 · conservationOk true
```

`valued (70499) = allocated (499) + unallocated (70000) + overpayments (0)`. The invariant holds on
the hosted database with hosted-written rows in it. `node tools/phase1/check-invariants.ts` is
unchanged and still passes locally; the hosted numbers above are the same arithmetic from the same
code.

## 15. Security verification results

| Property | Result |
|---|---|
| No unauthorised administrative access | 8/8 unauthenticated probes refused (§7) |
| No public financial mutations | every write route is behind the admin token; the demonstration has no forms |
| No uncontrolled public inference | scheduled investigations off; the public pages do not call the model |
| No uncontrolled public RPC consumption | public pages issue no RPC calls; ingestion is operator/cron only |
| No shared-credential exposure | the token, keys and fingerprint appear in no response, log line or page; `tests/phase3-ui.test.ts` asserts the demonstration body is clean |
| No cross-network contamination | `network` is configuration; the merchant row, policy and accepted mints are network-scoped; a single setting cannot migrate Devnet rows (see `docs/PHASE_4_MAINNET_PLAN.md` §1) |
| No cross-project state contamination | one D1 binding, one Worker, one secret set |
| No direct agent ledger mutation | the tool surface is read-only; the agent writes findings and proposals, never allocations |
| No circumvention of human approval | `allocate` proposals require a human identity; the gate refuses otherwise |
| No stale/duplicate accounting effects | idempotent on `ingestKey`; proposals re-check the invoice against the ledger at approval time |
| Prompt-injection handling | unchanged structural detector; the adversarial-memo case is in the demonstration and in the tests |
| Public demonstration serialisation | allowlisted fields only (§5); asserted in tests |

## 16. CoinGecko, RPC and inference expenditure

**Inference (metered from `model_usage`, provider-reported):**

| Source | Calls | Cost |
|---|---|---|
| Hosted Phase 3 (this deployment) | 17 | $0.311100 |
| Imported Phase 2.1 traces (part of the demonstrated evidence) | 20 | $0.382976 |
| **Total on the deployment** | **37** | **$0.694076** |
| Phase 2.1 account meter (before Phase 3) | — | $2.161835 |

Zero failed model calls (`failures: 0`). Budgets in force: 6 turns, 8 tool calls, 3 market calls,
90 s, $0.15 per investigation, $5.00 aggregate — unchanged from the Phase 2.1 measurement, with
hosted scheduling reduced to **one investigation per run** and then disabled altogether.

**CoinGecko:** 1 hosted request during the cron-driven valuation (200, 1 credit), plus the Phase 2.1
captures replayed in the demonstration. No Dead Reckoning workload was touched; LedgerHound keeps
its own `api_usage` credits ledger and its own per-investigation market-call budget.

**RPC — the one genuine infrastructure blocker, stated precisely.**
`GET /api/diagnostics/solana-egress` asks *from inside the Worker*: no public Devnet endpoint accepts
Cloudflare Worker egress.

| Endpoint | HTTP | Body |
|---|---|---|
| `api.devnet.solana.com` (configured) | 403 | `Your IP or provider is blocked from this endpoint` |
| `devnet.helius-rpc.com` | 401 | `Unauthorized` (no key supplied — none exists here) |
| `rpc.ankr.com/solana_devnet` | 200 | `Unauthorized: You must authenticate your request with an API key` |
| `solana-devnet.api.onfinality.io/public` | 429 | rate limited, key required |
| `rpc.devnet.soo.network/rpc` | 530 | Cloudflare 1016 |
| `solana-devnet.nodies.app` | 530 | Cloudflare 1016 |

Consequence: hosted **discovery** of new signatures cannot run (each cron run completes with
`verification.attempted: 0`), while hosted valuation, reconciliation, investigation and the whole
product work normally on the payments the deployment already holds. The smallest resolution is one
free Devnet RPC key (Helius/QuickNode/Ankr) set as the `SOLANA_RPC_URL` secret; nothing in the code
changes. Recorded in `evidence/phase3/hosted-verification.json` under `rpcEgress`.

## 17. Outstanding owner actions

| # | Action | Why it is the owner's | Cost |
|---|---|---|---|
| A-2 (revised) | Provide **any** Devnet RPC endpoint that accepts Cloudflare egress, as the `SOLANA_RPC_URL` secret | needs an account with the provider; no Helius key exists on this machine | free tier sufficient |
| A-6 | Approve publication of `ledgerhound.elasticbanana.com` (one-line route change + deploy) and approve submission/social publication | publication is explicitly owner-approval-only | none |
| — | Decide whether the hosted demonstration keeps a *completed* approval in its data (currently the demonstrated cases are escalated/unsupported, i.e. no allocation was approved in the demo) | it is a product-truth decision, not a technical one | none |

Resolved in Phase 3: A-1 (deploy authorisation — the method existed; it was a credential-source
mistake), A-3 (Devnet/Mainnet isolation — enforced and documented), A-4 (production secrets — set as
Worker secrets, never in the repo), A-5 (independent Worker/D1/secrets/cron + read-only verification
— done, §11).

## 18. Verified hackathon submission requirements

Full detail in `docs/HACKATHON_REQUIREMENTS.md`. Verified by fetching the organizer's listing and two
independent trackers on 2026-12-09; where the organizer's page truncates, that is stated rather than
guessed.

- **Deadline:** 2026-12-15, **23:59:59 UTC** (build window 2026-12-01T00:00Z → 2026-12-15T23:59:59Z;
  results 2026-12-22).
- **Form fields:** public GitHub repository URL; demo video **up to 3 minutes** (YouTube/Loom/X,
  viewable by anyone with the link); project name + one-line pitch; how CoinGecko API is used; how
  Solana is used; team X handles; optional feedback.
- **Rules:** CoinGecko data must be core; the project must use Solana; built during the window (an
  existing project may enter only with a clearly new, separately described feature); one project,
  one track.
- **Not considered:** slides, mock-ups or a concept video without a working build; projects that
  mention CoinGecko without meaningful API use; a template with a new skin; leaked API keys;
  fabricated results; the same project in several tracks.
- **Judging (verbatim partial):** "Usefulness: a real problem for a specific user. Would someone use
  it next week? Coingecko data at work: the data drives the product, …" — the remainder of that
  paragraph is truncated on the public listing and is marked as unverified.

LedgerHound satisfies the verified items except the video (deliberately deferred until Mainnet
evidence exists) and the public repository decision (already public under the owner's account).

## 19. Mainnet demonstration execution plan

`docs/PHASE_4_MAINNET_PLAN.md` — nine scenarios, ≤ $50 reusable working capital, exact commands,
separate wallets/database/config/evidence, and the approval points. Nothing was executed in Phase 3:
no Mainnet transaction, no wallet funding, no signing key in the application.

## 20. Recommended Phase 4 authorisation

Authorise, in this order and no further:

1. **A-2 only** — one Devnet RPC key, so hosted ingestion becomes real. This is the single remaining
technical dependency, and it is free.
2. Re-run `tools/phase3/verify-hosted.ts` and `tools/phase2/verify-provider.ts`; then the demo can
   claim *hosted discovery* as well as hosted valuation, investigation and accounting.
3. **A-6a** — enable `ledgerhound.elasticbanana.com` (a one-line route + deploy), after which the
   Phase 3 acceptance gate is fully met.
4. Then, separately, Phase 4 Mainnet: a new merchant wallet, a new D1 database, `NETWORK=mainnet-beta`,
   a Mainnet accept-list, and ≤ $50 of working capital. That is a different deployment, not a
   setting change.

## 21. Updated schedule and go/no-go

| Item | Status |
|---|---|
| Visual identity, landing page, merchant workflow, timeline | done, browser-verified |
| Public read-only demonstration with genuine evidence | done and hosted |
| CoinGecko contribution visible in an actual outcome | done (hosted call, samples, digest, and it changed a payment's fate) |
| Public visitors cannot mutate or spend | verified (8 refusal probes; scheduling off) |
| Accounting and security invariants | intact |
| Tests and typecheck | 126/126, clean |
| Browser QA | 0 problems after 3 fixes; WebKit not covered |
| Hosted deployment | **succeeded** on `workers.dev` |
| Hosted RPC + model integration | model: verified; market data: verified; RPC: **blocked**, precisely characterised |
| Mainnet plan | ready for separate authorisation |
| Hackathon requirements | documented, one paragraph truncated at source |
| Dead Reckoning / BananaGate | unchanged, healthy |

**Go/no-go:** the product is demonstrable today as an authentic, read-only, hosted artefact with
real Devnet payments, real market evidence and a real model-led investigation. It is **not** a
complete claim until hosted discovery works (A-2) and the custom domain is approved (A-6). Phase 3 is
therefore reported as **complete except the two owner-gated items**, not as fully complete.

---

## Appendix: commands used in Phase 3

```bash
# local development against the seeded demonstration database
npx wrangler d1 migrations apply DB --local --persist-to .wrangler/phase2-1
node tools/phase2/seed-live-scenarios.ts --db <fresh> --source-db <phase2-1>
npx wrangler d1 execute DB --local --persist-to .wrangler/phase2-1 --file evidence/phase3/demo-snapshot.sql
npx wrangler dev --local --port 8789 --persist-to .wrangler/phase2-1

# assets, screenshots, verification
node tools/phase3/build-assets.ts
node tools/phase3/screenshots.ts --out evidence/phase3/screenshots
node tools/phase3/verify-hosted.ts
node tools/phase3/export-demo-snapshot.ts --db <sqlite> --out evidence/phase3/demo-snapshot.sql

# quality gates
npm run typecheck && npm test
```
