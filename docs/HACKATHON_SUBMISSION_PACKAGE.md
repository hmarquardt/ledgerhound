# LedgerHound — Hackathon Submission Package (Ready for Owner Review)

> **Status:** All public artifacts verified (public GitHub repository, public YouTube demo video, live Devnet & Mainnet demonstrations, and visual alignment release). **Not submitted.** Final hackathon form submission and any social posts remain strictly owner-gated.

- **Hackathon:** CoinGecko × Superteam Solana "Long Tail" Hackathon
- **Track:** Long Tail: AI Agents with CoinGecko Data
- **Submission deadline:** 2026-12-15, 23:59:59 UTC (verified in `docs/HACKATHON_REQUIREMENTS.md`)
- **Team / Studio:** Elastic Banana (`[OWNER TO FILL: X handle(s)]`)

---

## 1. Ready-to-Paste Form Fields

### Project Name
`LedgerHound`

### One-Line Pitch
`You run your business. We'll follow the money — autonomous crypto accounts receivable that verifies Solana payments, values them with historical CoinGecko data, settles routine invoices deterministically, investigates exceptions, and requires human approval for AI-proposed allocations.`

### Live Public URLs (No Sign-In Required)
- **Product Homepage & Solana Devnet Demonstration:** <https://ledgerhound.elasticbanana.com> (demo: <https://ledgerhound.elasticbanana.com/demo>)
- **Completed Solana Mainnet Historical Demonstration (Circle USDC + native SOL):** <https://ledgerhound-mainnet.hmarquardt.workers.dev/demo>

### Public GitHub Repository URL
`https://github.com/hmarquardt/ledgerhound`
*(Verified public unauthenticated on 2026-12-10 via `GET https://api.github.com/repos/hmarquardt/ledgerhound`: `private: false`, `visibility: "public"`.)*

### Demo Video URL (≤ 3 minutes; viewable by anyone with the link)
`https://youtu.be/AWwdxjcfpRA`
*(Verified public unauthenticated on 2026-12-10: YouTube oEmbed `HTTP 200`, title `"LedgerHound — Autonomous Crypto Accounting | CoinGecko × Solana Hackathon"`, watch URL `HTTP 200`, `2m 53.5s` / `173.503 s`, `1920×1080`, `30 fps`, `-14.00 LUFS`, cinematic mix; local master SHA-256 `b93fedcaff154032891b0b6e8b1b6bb8da091e055194fd4b3e64773b6927ff7b`.)*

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
   - **Solana Mainnet (`mainnet-beta`, genesis `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`):** Five finalized Mainnet transactions using genuine Circle USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) and native SOL across four invoices: exact USDC settlement (`$10.00`), partial USDC payment + completion (`$7.50 + $5.00 = $12.50`), referenced native SOL payment (`0.05 SOL` valued via CoinGecko historical price) — all settled automatically by deterministic software — plus an unreferenced `0.03 SOL` receipt (`$1.84`) investigated autonomously by the agent, checked by the deterministic policy gate, and approved by the merchant (`$1.83` allocated to `INV-M-1004`, `$0.01` excess preserved separately). Final verified accounting conservation: **`$27.40 received = $27.39 allocated + $0.01 excess + $0.00 unallocated`**. Every transaction links directly to Solana Explorer.
   - **Solana Devnet (`devnet`):** Twelve verified Devnet payments across seven invoices demonstrating six additional autonomous investigation cases including ambiguous unreferenced receipts, unsupported mints, settlement tolerance, and market-data exceptions.

---

### Short Architecture & Safety Summary (Optional / Judge Notes)

- **Separation of responsibilities:** Deterministic integer-cent (`BigInt`) software handles routine referenced settlements and enforces accounting conservation and policy gates; the AI investigator gathers evidence, explains exceptions, and proposes resolutions; **AI-proposed allocations require human approval** before any ledger balance changes.
- **Resilient autonomous execution:** Every investigation step, tool call, CoinGecko evidence capture, and policy-gate decision is durably persisted in Cloudflare D1. On our live Mainnet run, the investigation survived an interrupted turn and resumed cleanly from persisted state on Attempt 2 with zero duplicate actions.
- **No fabricated evidence:** Every timeline, valuation, approval, and journal entry visible in the public demonstrations is rendered directly from persisted D1 rows. Scripted test traces are explicitly labelled `scripted` and excluded from live metrics.
- **Security, quality & final release verification:** `153/153` automated tests (`npm test`), strict `tsc --noEmit`, CI secret guards, RPC credential redaction across logs/diagnostics/D1, CSP + security headers, rate-limited authentication, strictly read-only public `/demo/*` exploration (`0` visitor-triggered API/RPC calls), and verified visual alignment across 5 viewports (`390, 768, 1024, 1280, 1440px`, `51/51` browser geometry assertions + `43/43` Devnet and `44/44` Mainnet live QA checks on deployed commit `86bb3be7ce7eedbc069611092620881db961d9b2`).

---

### Optional Feedback Field (Draft)
`CoinGecko's historical range endpoint (/coins/{id}/market_chart/range) paired cleanly with finalized Solana block_time timestamps for reproducible accounts-receivable valuation. Having explicit timestamp granularity and sample-density guarantees documented per plan tier would make automated skew-window configuration even easier for financial agents.`

---

## 2. Owner Pre-Submission Checklist

- [x] **Public GitHub repository verified:** `https://github.com/hmarquardt/ledgerhound` confirmed `private: false` (`visibility: "public"`) unauthenticated on 2026-12-10
- [x] **Public demo video verified:** `https://youtu.be/AWwdxjcfpRA` confirmed `HTTP 200` playable unauthenticated on 2026-12-10 (`2m 53.5s`, under 3-minute limit)
- [x] **Live public demonstrations verified (no sign-in):** `https://ledgerhound.elasticbanana.com/demo` (`43/43` QA + `51/51` geometry) and `https://ledgerhound-mainnet.hmarquardt.workers.dev/demo` (`44/44` QA + `51/51` geometry) on frozen release `86bb3be`
- [ ] Fill in team member X handle(s) on the Superteam Earn form
- [ ] Submit on Superteam Earn before **2026-12-15 23:59:59 UTC** (owner action)
- [ ] Separately decide on retirement/cleanup of local `~/.config/elasticbanana/mainnet/*.json` keypairs (both wallets hold `0` lamports and `0` token accounts; Coinbase deposits confirmed Completed)
