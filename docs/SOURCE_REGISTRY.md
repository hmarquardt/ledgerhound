# Source registry

Every external claim LedgerHound depends on, what was actually verified, when, and
what remains uncertain. Verification date for this pass: **2026-12-08 UTC**.

Method: primary documentation was fetched and read; where a documentation host
refused automated retrieval, the behaviour was established from the live system
itself and that substitution is stated explicitly rather than hidden. Where
something could not be verified, it is listed under **Not verified** instead of
being assumed.

## 1. Hackathon terms

| Source | URL | Retrieved |
|---|---|---|
| Track listing (AI Agents) | https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/ | 2026-12-08 |
| Hackathon page | https://superteam.fun/earn/hackathon/long-tail | 2026-12-08 |

Verified:

- **Event**: "Long Tail: a CoinGecko API Hackathon on Solana", by CoinGecko API and
  Superteam (hosted on Superteam Earn). **Build window 1–15 December 2026.**
  **Winners announced 22 December 2026.**
- **Track**: "Long Tail: AI Agents with Coingecko Data" — status *Open*, region
  *Global*. LedgerHound is entered here (the agent is the main artefact).
- **Prizes (AI Agents track)**: 1st $3,000 USDC + 1-year Lite plan; 2nd $2,000 USDC
  + Lite; 3rd $1,250 USDC + Lite; 4th and 5th a 1-year Analyst plan, no USDC. Plan
  prizes are subscriptions applied to the winner's own CoinGecko account, not cash.
- **Judging themes captured verbatim**: "Usefulness: a real problem for a specific
  user. Would someone use it next week?" and "Coingecko data at work: the data
  drives the product, …". The criteria list was **truncated in the retrieved
  snapshot** (the remainder sits behind an accordion); see *Not verified*.
- **Disqualifiers stated verbatim**: slides/mock-ups/concept video without a
  working build; projects that mention CoinGecko without using the API
  meaningfully; a template/starter/Builder Kit recipe with a new skin; leaked API
  keys; fabricated results; one project entered in several tracks.
- **Access terms**: complimentary Analyst key until 31 Dec 2026, for the entrant's
  own project, not to be shared, sold, published or used to resell data; no
  multiple keys or rate-limit workarounds; access can be revoked.
- **Track rules**: one project per track; a project can win once per track.
- **Not required**: the listing FAQ states research, monitoring and reporting
  agents are equally welcome; an agent *may* move funds depending on the builder's
  choice. LedgerHound deliberately does not.

Implication: the product must (a) be a working build, (b) use CoinGecko data as an
input to real decisions, and (c) not be a reskin. Those are Phase 0 design
constraints, not Phase 5 afterthoughts.

## 2. Solana Pay transfer requests

| Source | URL | Retrieved |
|---|---|---|
| Specification (authoritative, official repo) | https://raw.githubusercontent.com/solana-foundation/pay/main/typescript/packages/solana-pay/docs/src/SPEC.md | 2026-12-08 |

Verified:

- URL shape: `solana:<recipient>?amount=&spl-token=&reference=&label=&message=&memo=`.
- `recipient` must be a native SOL account — **never** an associated token account.
- `amount` is in user units; decimals beyond the mint's precision make the URL
  **malformed**; scientific notation is prohibited.
- For tokens the wallet must use the ATA convention and include
  `Transfer`/`TransferChecked` **as the last instruction**; for SOL, a
  `SystemProgram.Transfer` as the last instruction.
- `reference` values are base58 32-byte arrays, may be repeated, and are included
  by the wallet as **read-only, non-signer account keys**. Reference discovery is
  therefore an *account-key* lookup, not a memo parse.
- `memo` is an optional string the wallet includes as an SPL Memo instruction.

Decisions taken because of this:

- References are derived deterministically per invoice (`referenceForInvoice`) and
  matched against account keys, never against memo text.
- In the Devnet harness the memo instruction is added **before** the transfer so the
  transfer stays last (`tools/devnet-sim/pay.ts`).
- The reference is appended to the transfer instruction's account list as
  `isSigner: false, isWritable: false`, which is what makes it a read-only key.

## 3. Transaction retrieval and confirmation semantics

| Source | URL | Status |
|---|---|---|
| Solana RPC `getTransaction` | https://solana.com/docs/rpc/http/gettransaction | **HTTP 429 on 2026-12-08**; substitution below |

Because the documentation host rate-limited automated retrieval, semantics were
established **against the live Devnet RPC** instead, and the code was written to the
behaviour actually observed:

- `getTransaction` with `{ encoding: "jsonParsed", commitment: "confirmed",
  maxSupportedTransactionVersion: 0 }` returns `slot`, `blockTime`, `meta`
  (`err`, `fee`, `preTokenBalances`, `postTokenBalances`, `innerInstructions`) and
  `transaction.message.accountKeys[]` with `signer`/`writable` flags plus decoded
  `parsed` instructions for the System, SPL Token and Memo programs.
- `getSignatureStatuses` supplies `confirmationStatus`, `confirmations`, `slot` and
  `err`. The four Phase 0 payments were observed reaching `finalized`.
- `meta.err !== null` means the transaction moved nothing, so LedgerHound emits
  **no** transfer facts for failed transactions (unit tested).

Caveat carried into the design: a historical transaction is only retrievable while
the cluster retains it, so the durable design (Phase 1) stores the raw payload as
immutable evidence at ingestion rather than re-fetching later. This Phase 0
repository already commits raw payloads under `evidence/phase0/raw/`.

## 4. SPL transfers, mint identity and token-account ownership

Verified live on Devnet on 2026-12-08:

- `getAccountInfo(mint, jsonParsed)` returns `{ program: "spl-token", parsed: {
  type: "mint", info: { decimals, supply, mintAuthority, freezeAuthority } } }`.
  Devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` returned
  `decimals: 6`, `mintAuthority: GrNg1XM2ctzeE2mXxXCfhcTUbejM8Z4z4wNVTy2FjMEz`.
- Token-account ownership is resolved from `meta.postTokenBalances[].owner` keyed by
  `accountIndex`. LedgerHound **refuses** to credit a token transfer when that owner
  is absent rather than inferring it from the ATA address; the refusal surfaces as
  an extraction warning.

Decisions: mint identity is always the mint **address**; symbols are never trusted
from chain data; a transfer whose mint or decimals cannot be resolved is dropped
with a warning rather than coerced.

## 5. Devnet funding — the two blockers, precisely

### 5.1 Devnet SOL: the RPC faucet is closed and the web faucet needs a human

| Probe | Result |
|---|---|
| `requestAirdrop` against `https://api.devnet.solana.com` | **JSON-RPC error 410** — "The RPC faucet is closed on this cluster. Request test SOL at https://faucet.solana.com" |
| `POST https://faucet.solana.com/api/request` with `{amount, walletAddress}` | **HTTP 400 "Invalid wallet address"** |
| Faucet client bundle (`/_next/static/chunks/app/page-*.js`) | The request body is `{ amount, walletAddress, cloudflareCallback, network }`; the UI refuses to submit without a solved captcha ("Please complete the captcha to confirm your airdrop request") |

Conclusion: programmatic SOL acquisition is **not possible** without either a
solved Cloudflare Turnstile challenge (a human step) or a transfer from an already
funded Devnet account. LedgerHound therefore funds its four Devnet wallets from an
existing Elastic Banana **Devnet-only** wallet, and records the funding transaction
in `evidence/phase0/funding.json` so the provenance of every lamport is auditable.
Devnet SOL has no monetary value.

### 5.2 Devnet USDC: captcha-gated faucet, Circle-controlled multisig mint

| Probe | Result |
|---|---|
| `getAccountInfo(4zMMC9...)` | Mint exists, 6 decimals, authority `GrNg1XM...` |
| `getAccountInfo(GrNg1XM...)` | `parsed.type = "multisig"`, `numRequiredSigners: 2`, `numValidSigners: 3` — an SPL Token multisig, **not** a program we can call |
| `https://faucet.circle.com` client bundle | Contains reCAPTCHA wiring (`recaptchaV2`, `reCaptchaDisclaimer`) |

Conclusion: the genuine Devnet USDC mint can only be issued by Circle's 2-of-3
multisig, i.e. via their captcha-gated faucet or a transfer from an existing
holder. **No automated path exists.** Phase 0 therefore exercises the identical
SPL code path with a **self-issued 6-decimal Devnet test token**
(`evidence/phase0/assets.json`), labelled "test-USDC" in every artefact and never
described as USDC. Switching to real Devnet USDC requires only funding an account
and pointing the policy at that mint — no code change.

Third-party faucets were considered and rejected for this purpose:
`spl-token-faucet.com` (credix-finance) is a program-based faucet, but it dispenses
its own dummy mint `Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr`, **not** Circle
USDC — using it while calling the token "USDC" would be exactly the kind of
substituted evidence this project refuses.

## 6. CoinGecko endpoints, granularity and credit consumption

| Source | URL | Retrieved |
|---|---|---|
| Historical chart in range | https://docs.coingecko.com/reference/coins-id-market-chart-range | 2026-12-08 |
| Token OHLCV by token address (onchain) | https://docs.coingecko.com/reference/token-ohlcv-token-address | 2026-12-08 |
| Errors and rate limits | https://docs.coingecko.com/docs/errors-and-rate-limits | 2026-12-08 |

Verified by documentation **and** live calls:

- Host/key pairing: Pro keys authenticate at `pro-api.coingecko.com` with
  `x-cg-pro-api-key`; Demo keys at `api.coingecko.com` with `x-cg-demo-api-key`.
  Mismatch is error `10010`/`10011`. Live `/ping` returned HTTP 200 on both hosts.
- `GET /coins/{id}/market_chart/range` returns `{prices, market_caps,
  total_volumes}` where each price entry is `[unix_ms, price]`. A live call for
  `solana` returned **3–4 samples at 300-second granularity** for a 30-minute window,
  i.e. the documented 5-minutely behaviour near "now" (the committed evidence holds 4).
- Documented auto-granularity: 1 day from *current time* → 5-minutely; 1 day from
  any other time → hourly; 2–90 days → hourly; above 90 days → daily. `interval` can
  only be overridden to coarser settings; the 5-minute ("any 100 days") and 1-minute
  settings require higher plans.
- Data availability: 1m from 2026-06-01, 5m from 2018-02-09, hourly from 2018-01-30.
  Values may be revised for up to 2 days; the last completed UTC day is available
  after 00:35 UTC the next day.
- Onchain token OHLCV returns `ohlcv_list` rows of
  `[timestamp, open, high, low, close, volume]`, up to 6 months per call, using the
  **most liquid pool**, with `before_timestamp` for paging and
  `include_empty_intervals` to fill gaps. Historical depth "from September 2021"
  depends on pool tracking start.
- Rate limits/credits: paid plans are per-plan (this account reports
  **500 requests/minute** and **500,000 credits/month** via `GET /key`); Demo is
  100/min; keyless is IP-based and shared with other users on that IP. **All
  requests count toward the limit, including 4xx/5xx.**

Live meter before this work: `GET /key` returned `plan: "Other"`,
`monthly_call_credit: 500000`, `current_total_monthly_calls: 3324`.

Decisions and conservative accounting:

- LedgerHound budgets **1 credit per REST call** (the documented REST model) and
  records every call in its own ledger (`CoinGeckoClient.usage`), so its consumption
  is separable from other Elastic Banana workloads on the same account.
- Phase 0 made **11 CoinGecko HTTP requests in total**, enumerated: 3 successful
  `/coins/solana/market_chart/range` calls (one to size the SOL payment, two for
  evidence capture), 2 deliberate failure probes against a non-existent coin id, 5
  `/key` meter reads and 1 `/ping`.
- **Observed meter behaviour, recorded honestly**: the account meter moved
  `3324 → 3336` (+12) across the session, while a single capture run reported
  `3336 → 3336` (no change) even though it had just made four calls. Individual
  samples are therefore treated as eventually consistent, not exact. Because the
  entitlement is **shared with Dead Reckoning**, a delta cannot be attributed to
  LedgerHound alone — which is exactly why LedgerHound publishes its own per-request
  ledger (`credits.requested` in `evidence/phase0/pricing.json`) next to the vendor
  meter.
- No endpoint was assumed: the onchain OHLCV endpoint was fetched and read but is
  **not used** in Phase 0, because pricing a Devnet test token would imply market
  data that does not exist.

## 7. Cloudflare Workers compatibility

| Source | URL | Retrieved |
|---|---|---|
| Node.js compatibility in Workers | https://developers.cloudflare.com/workers/runtime-apis/nodejs/ | 2026-12-08 |

Verified:

- For `compatibility_date` **2026-08-04 or later**, Workers enables `nodejs_compat`
  and `nodejs_compat_v2` **by default**; the flags must be *omitted* from new
  configurations. For dates 2024-09-23 → 2026-08-03, `nodejs_compat` must be listed
  explicitly.
- Supported natively: `Buffer`, `crypto`, `stream`, `events`, `path`, `url`, `zlib`,
  `util`, timers. Partially supported: `dns`, `net`/`tls`, `os`, `process`, `module`
  and the Node test runner.

Decisions:

- The accounting engine (`src/core/*`) uses **no** Node or Cloudflare APIs at all —
  only `fetch`, `JSON`, `BigInt` and standard JavaScript. It therefore runs
  unchanged in Workers, in Node tooling and in tests.
- Only the local Devnet harness uses Node built-ins plus `@solana/web3.js` and
  `@solana/spl-token`, and it is never imported by application code.
- Phase 0 deploys nothing, so no compatibility date is claimed for a Worker. The
  Phase 1 Worker will use a date ≥ 2026-08-04 and omit the Node flags.

## 8. OpenRouter structured outputs and tool calling

| Source | URL | Retrieved |
|---|---|---|
| Structured outputs | https://openrouter.ai/docs/features/structured-outputs | 2026-12-08 |
| Tool calling | https://openrouter.ai/docs/features/tool-calling | 2026-12-08 |

Verified:

- Structured outputs are enforced with a JSON Schema supplied either as
  `response_format: { type: "json_schema", json_schema: { name, strict, schema } }`
  on `/api/v1/chat/completions`, or as `text.format` with `type: "json_schema"` on
  the Responses API. Support is **model/provider dependent** and must be filtered by
  capability (`supported_parameters=structured_outputs`) rather than assumed.
- Tool calling is standardised: the model *suggests* a call, the application executes
  it and returns the result. Capability is filterable via
  `openrouter.ai/models?supported_parameters=tools`. Streaming and some providers
  differ in how tool-call deltas arrive.

Consequence for Phase 2 (design constraint, not yet implemented): the agent will
request a fixed JSON Schema for findings, validate it with deterministic code, and
treat any schema or policy violation as a hard failure — the model never writes to
accounting state directly.

## 9. Not verified (explicitly)

- The **complete** judging-criteria list for the AI Agents track; the retrieved
  listing truncated it. Re-check before submission (Phase 5).
- Whether the hackathon requires a public repository, a deployed URL, a video and
  specific form fields beyond the listing's general terms. Determine in Phase 5 from
  the authoritative submission form.
- Solana RPC documentation pages (HTTP 429 on 2026-12-08). Behaviour was verified
  live instead; re-read the docs before citing them in submission copy.
- Any CoinGecko endpoint not exercised here (onchain OHLCV response shape and
  WebSocket streams). The onchain OHLCV schema above comes from documentation only.
- Mainnet behaviour of any kind. No mainnet transaction has been created, signed or
  sent by this repository.




## 10. Phase 1 verification (2026-12-09)

Newly verified while building the durable engine.

### 10.1 D1 transactions and idempotency

| Source | URL | Retrieved |
|---|---|---|
| D1 database binding API | https://developers.cloudflare.com/d1/worker-api/d1-database/ | 2026-12-09 |
| D1 retry guidance | https://developers.cloudflare.com/d1/best-practices/retry-queries/ | 2026-12-09 |

- `batch()` runs statements **in order in one SQLite transaction** and commits them
  together; if any statement fails, none take effect. **SQL transaction-control
  statements are rejected** — atomicity must be expressed by composing batches.
- A write **may commit even if the client times out or the connection drops**, so every
  write needs an idempotency key. The documented pattern is
  `INSERT ... ON CONFLICT(key) DO NOTHING` followed by a read, in the same batch.
- Read-only queries are retried automatically up to twice; other retries need
  exponential backoff with jitter.

Consequences implemented: `payments.ingest_key` and `allocations.payment_id` are UNIQUE;
reconciliation is one batch; allocation capacity is computed inside the inserting SQL
statement so a race cannot over-allocate.

### 10.2 The public Devnet RPC blocks Cloudflare Worker egress

| Probe (executed **inside** the Worker under workerd) | Result |
|---|---|
| `POST https://api.devnet.solana.com` `getHealth` | **HTTP 403** `{"error":{"code":403,"message":"Your IP or provider is blocked from this endpoint"}}` |
| Same request from Node on this machine | HTTP 200 |
| `https://rpc.ankr.com/solana_devnet` | HTTP 200 but `Unauthorized: … API key` |
| `https://solana-devnet.drpc.org` | `chain is not available on free plan` |
| `https://endpoints.omniatech.io/v1/sol/devnet/public` | HTTP 429 at the edge |
| `https://devnet.rpc.thirdweb.com` | internal error |

This is a property of the endpoint, not of LedgerHound. Consequences:

- Production must use a dedicated RPC endpoint (Helius, QuickNode, Triton or an owned
  validator) via `SOLANA_RPC_URL`. Recorded as owner task O-5.
- Local development uses `tools/devnet-sim/rpc-proxy.ts`, a verbatim forwarding proxy on
  `127.0.0.1:8899` so the Worker can reach Devnet from this machine. It caches, rewrites
  and fabricates nothing.
- The client retries 429/5xx with exponential backoff and jitter; each retry is charged
  to the run's RPC budget.

### 10.3 Workerd-specific `fetch` binding behaviour

Inside workerd, storing the global `fetch` on an object and calling it as a method
throws `Illegal invocation: function called with an invalid receiver`. Node tolerates it,
so the bug only appears in the Worker. Both HTTP clients now bind `fetch` to
`globalThis`. Discovered by the first live run; covered by the pipeline tests only
indirectly, so it is documented here as an environment constraint.

### 10.4 Testing approach

`node:sqlite` (SQLite 3.54.1) backs the test suite through a D1-shaped adapter, so the
real migrations and SQL run against real constraints and real transaction rollback.
Nothing in the accounting layer is mocked.
