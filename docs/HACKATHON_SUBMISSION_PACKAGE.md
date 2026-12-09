# LedgerHound — Hackathon Submission Package (Draft for Owner Review)

> **Status:** Prepared for owner review only. **Not submitted.** Repository visibility changes, video upload, hackathon form submission, and any social posts require explicit owner action/authorization.

- **Hackathon:** CoinGecko × Superteam Solana "Long Tail" Hackathon
- **Track:** Long Tail: AI Agents with CoinGecko Data
- **Submission deadline:** 2026-12-15, 23:59:59 UTC (verified in `docs/HACKATHON_REQUIREMENTS.md`)
- **Team / Studio:** Elastic Banana (`[OWNER TO FILL: X handle(s)]`)

---

## 1. Ready-to-Paste Form Fields

### Project Name
`LedgerHound`

### One-Line Pitch
`You run your business. We'll follow the money — autonomous crypto accounts receivable that verifies Solana payments, values them with historical CoinGecko data, investigates exceptions, and keeps a human in charge of every ledger decision.`

### Live Public URLs (No Sign-In Required)
- **Product Homepage & Devnet Demonstration:** <https://ledgerhound.elasticbanana.com> (demo: <https://ledgerhound.elasticbanana.com/demo>)
- **Completed Solana Mainnet Historical Demonstration (Circle USDC + native SOL):** <https://ledgerhound-mainnet.hmarquardt.workers.dev/demo>

### Public GitHub Repository URL
`https://github.com/hmarquardt/ledgerhound`
*(Pre-submission gate: confirm repository visibility is set to Public before submitting.)*

### Demo Video (≤ 3 minutes; viewable by anyone with the link)
- **Approved local master:** `video/out/ledgerhound-demo-final.mp4` (`2m 53.5s` / `173.503 s`, `1920×1080`, `30 fps`, H.264/AAC, `-14.00 LUFS`, cinematic soundtrack mix, synchronized captions in `video/captions.srt`, thumbnail in `video/out/thumbnail.png`, SHA-256 `b93fedcaff154032891b0b6e8b1b6bb8da091e055194fd4b3e64773b6927ff7b`)
- **Pre-submission gate:** Upload `video/out/ledgerhound-demo-final.mp4` (+ `video/captions.srt` and `video/out/thumbnail.png`) to YouTube (unlisted or public), Loom, or X, and paste the link into the submission form.

---

### How the CoinGecko API Is Used (Form Field Copy)

CoinGecko market data is a load-bearing requirement of LedgerHound, not a decorative price widget. Small businesses issue invoices denominated in US dollars, while customers can pay in volatile Solana assets such as native SOL. Without a verified historical price at the payment's finalized block timestamp, the accounting engine cannot know how many dollars arrived — and LedgerHound refuses to guess.

LedgerHound uses the CoinGecko Pro API (`pro-api.coingecko.com`) in two distinct, persisted ways:

1. **Deterministic historical valuation pipeline (`src/pipeline/value.ts`, `src/core/valuation.ts`):** When a finalized SOL transfer arrives, the pipeline queries CoinGecko `/coins/{id}/market_chart/range` around the transaction's on-chain `block_time`, selects the nearest sample within the merchant's configured skew and staleness bounds (`PRICE_MAX_SKEW_SECONDS=600`, `PRICE_MAX_AGE_SECONDS=3600`), crosses the float boundary exactly once (`usdMicrosFromJsonNumber`), computes the USD valuation in integer cents (`BigInt` `mulDiv` arithmetic), and persists the source, price, sample timestamp, skew, and payload SHA-256 digest into D1. If market evidence is stale or unavailable, valuation blocks and escalates instead of guessing.
2. **Model-selected autonomous investigation tools (`src/agent/tools.ts`, `src/agent/investigation/`):** When an unreferenced, ambiguous, or unvalued payment triggers an autonomous investigation, the investigator (`anthropic/claude-sonnet-5.5` via OpenRouter, chosen by measured evaluation) decides on its own whether to call bounded read-only CoinGecko tools (`get_historical_price` and `get_market_quality` via `/coins/{id}/market_chart/range` and `/coins/{id}`). On our live Solana Mainnet demonstration, the model autonomously invoked `get_historical_price` at Turn 4 to independently verify the historical SOL price for an unreferenced `0.03 SOL` receipt (`$1.84` vs open invoice `INV-M-1004` for `$1.83`), persisted the CoinGecko samples and payload digest into `investigation_evidence`, and grounded its reconciliation recommendation in those exact references. Every CoinGecko request is metered in `api_usage` and bounded by strict per-run and per-case call caps.

---

### How the Project Uses Solana (Form Field Copy)

LedgerHound is built natively for Solana accounts receivable with a strict non-custodial architecture — it never holds funds, never stores signing keys in the application, and never moves money:

1. **Direct merchant self-custody & Solana Pay references:** Invoices are issued in USD with deterministic per-invoice Base58 Solana Pay reference public keys (`src/core/refs.ts`). Customers pay directly to the business's own Solana receiving address.
2. **Finalized on-chain verification (`src/pipeline/discover.ts`, `src/pipeline/verify.ts`, `src/core/solana.ts`):** LedgerHound polls the merchant's receiving address and associated token accounts via Solana JSON-RPC, validates the cluster genesis hash (refusing cross-cluster mismatches before writing state), requires `finalized` commitment, extracts exact lamport and SPL token transfer deltas from verified transaction metadata, and identifies every token strictly by on-chain mint address (never by symbol, name, or untrusted memo text). Untrusted transaction memos are fenced strictly as data so prompt injection via on-chain memos cannot influence accounting state.
3. **Genuine Solana Mainnet & Devnet proof:**
   - **Solana Mainnet (`mainnet-beta`, genesis `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`):** Five finalized Mainnet transactions using genuine Circle USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) and native SOL across four invoices: exact USDC settlement (`$10.00`), partial USDC payment + completion (`$7.50 + $5.00 = $12.50`), referenced native SOL payment (`0.05 SOL` valued via CoinGecko historical price), and an unreferenced `0.03 SOL` receipt (`$1.84`) investigated autonomously by the agent, checked by the deterministic policy gate, and approved by the merchant (`$1.83` allocated to `INV-M-1004`, `$0.01` excess preserved separately). Final verified accounting conservation: **`$27.40 received = $27.39 allocated + $0.01 excess + $0.00 unallocated`**. Every transaction links directly to Solana Explorer.
   - **Solana Devnet (`devnet`):** Twelve verified Devnet payments across seven invoices demonstrating six additional autonomous investigation cases including ambiguous unreferenced receipts, unsupported mints, settlement tolerance, and market-data exceptions.

---

### Short Architecture & Safety Summary (Optional / README / Judge Notes)

- **Separation of responsibilities:** AI investigates and recommends; deterministic integer-cent (`BigInt`) software enforces accounting conservation and policy gates; a human approves every state-changing allocation.
- **Resilient autonomous execution:** Every investigation step, tool call, CoinGecko evidence capture, and policy-gate decision is durably persisted in Cloudflare D1. On our live Mainnet run, the investigation survived an interrupted turn and resumed cleanly from persisted state on Attempt 2 with zero duplicate actions.
- **No fabricated evidence:** Every timeline, valuation, approval, and journal entry visible in the public demonstrations is rendered directly from persisted D1 rows. Scripted test traces are explicitly labelled `scripted` and excluded from live metrics.
- **Security & test coverage:** `153/153` automated tests (`npm test`), strict `tsc --noEmit`, CI secret guards, RPC credential redaction across logs/diagnostics/D1, CSP + security headers, rate-limited authentication, and strictly read-only public `/demo/*` exploration (`0` visitor-triggered API/RPC calls).

---

### Optional Feedback Field (Draft)
`CoinGecko's historical range endpoint (/coins/{id}/market_chart/range) paired cleanly with finalized Solana block_time timestamps for reproducible accounts-receivable valuation. Having explicit timestamp granularity and sample-density guarantees documented per plan tier would make automated skew-window configuration even easier for financial agents.`

---

## 2. Owner Pre-Submission Checklist (Not Yet Executed)

- [ ] Confirm GitHub repository `hmarquardt/ledgerhound` is switched to **Public** (after final review)
- [ ] Upload `video/out/ledgerhound-demo-final.mp4` (with `video/captions.srt` and `video/out/thumbnail.png`) to YouTube / Loom / X and verify public link playback
- [ ] Fill in team member X handle(s)
- [ ] Spot-check both live public URLs in an incognito browser:
  - <https://ledgerhound.elasticbanana.com>
  - <https://ledgerhound.elasticbanana.com/demo>
  - <https://ledgerhound-mainnet.hmarquardt.workers.dev/demo>
- [ ] Submit on Superteam Earn before **2026-12-15 23:59:59 UTC**
- [ ] Separately decide on retirement/cleanup of local `~/.config/elasticbanana/mainnet/*.json` keypairs (both wallets confirmed at `0` lamports and `0` token accounts, Coinbase deposits confirmed Completed)
