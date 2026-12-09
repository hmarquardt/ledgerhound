# Phase 4 — Mainnet demonstration plan (not executed)

**Status: planned, not authorised, not executed.** No Mainnet transaction was sent, no wallet was
funded, and no signing key exists anywhere in the deployed application. This document exists so the
work can be authorised precisely and run without improvisation.

## 1. Isolation that cannot be undone by a setting

A single `NETWORK=mainnet-beta` change must never migrate Devnet accounting into Mainnet. The
separation is structural, not a flag:

| Concern | Devnet (today) | Mainnet (Phase 4) | Enforced by |
|---|---|---|---|
| Worker | `ledgerhound` | `ledgerhound-mainnet` (separate Worker) | separate deployment |
| D1 | `ledgerhound` (`ece76d9e…`) | new `ledgerhound-mainnet` database | separate binding, no shared id |
| Merchant wallet | Devnet demo wallet | **new** Mainnet wallet | `MERCHANT_WALLET` per deployment |
| Merchant id | `merchant-elastic-banana-demo` | new id | `MERCHANT_ID`; every table is keyed by it |
| Accepted mints | self-issued test token + native SOL | Circle USDC mint + native SOL | `ACCEPTED_MINTS_JSON`; identity is the mint address |
| Policy id | `ledgerhound-devnet-v1` | `ledgerhound-mainnet-v1` | `POLICY_ID`, stamped onto every row |
| Evidence | `evidence/phase*` | `evidence/phase4-mainnet` | separate directory |
| Secrets | dev admin token | **new** admin token | separate Worker secret |
| Cron | `*/5`, investigations off | `*/15`, investigations off | separate trigger |

Because mint identity is an address and the policy is stamped per row, a Devnet row cannot become a
Mainnet row: its `network`, `mint`, `policy_id` and `merchant_id` all differ, and the engine refuses
transfers whose mint is not in the deployment's accept-list.

## 2. Wallets and funding (owner-executed)

| Purpose | Count | Notes |
|---|---|---|
| Merchant receiving wallet | 1 | fresh keypair, created **outside** this repository, hardware or offline |
| Customer simulation wallets | 2 | one paying exact/partial, one paying unreferenced and overpaying |
| Token accounts | as needed | USDC ATA creation ≈ 0.00204 SOL each |

**Funding estimate (reusable working capital, ≤ $50):**

| Item | Amount | Basis |
|---|---|---|
| USDC for customer payments | $40 | 9 scenarios, largest single invoice $10; the remainder is reused |
| SOL for fees and token accounts | 0.06 SOL (~$12) at the plan price below | 9 transfers × 2 signatures ≈ 0.00005 SOL; 2 ATA creations ≈ 0.004 SOL; generous margin for retries |
| Buffer | the rest of the $50 | nothing is spent that is not recoverable to the merchant wallet |

Working capital is **reusable**: payments land in the merchant wallet and the customer wallets are
refunded from it between scenarios. Net consumption is fees + rent only.

## 3. Scenario matrix

| # | Scenario | Expected engine outcome | What it proves |
|---|---|---|---|
| 1 | Exact invoice payment, reference attached | auto-reconciled | the happy path |
| 2 | Partial payment, then the remainder | `partially_paid` → `paid` | partial settlement and tolerance |
| 3 | SOL payment, no reference, priced historically | valued from CoinGecko, escalated for the allocation | historical valuation is load-bearing |
| 4 | Unreferenced USDC payment | escalated, no auto-allocation | deliberate refusal to guess |
| 5 | Two open invoices, amount fits both | escalated with both candidates | ambiguity is surfaced, not resolved |
| 6 | Overpayment | `paid` + recorded overpayment | surplus is separated from receipts |
| 7 | Same signature replayed | no new accounting | idempotency on `ingestKey` |
| 8 | Token outside the accept-list | `unsupported_mint`, blocked | mint identity is the address |
| 9 | Merchant approves an agent-proposed allocation | allocation + journal + approval record | human authority over money |

Scenario 3 is the centrepiece: the investigator must decide *by itself* that it needs a historical
price, call the market tool, and cite the capture — the behaviour already demonstrated on Devnet
(hosted `api_usage` row, 6 samples, digest).

## 4. Consumption estimates

| Resource | Estimate | Basis |
|---|---|---|
| RPC | ~120 calls | 9 scenarios × (signatures + transactions + balance checks) |
| CoinGecko | 4–8 requests, 1–2 credits each | one historical range per SOL payment; one market-quality check |
| Inference | 6 investigations × ≤ $0.15 = **≤ $0.90**; expected ≈ $0.60 | measured $0.11–0.12 per case at 6 turns |
| Fees | ≈ 0.02 SOL | signatures + 2 ATAs |

## 5. Exact execution commands (owner-run, in order)

Wallets are generated **outside** this repo; nothing below signs a transaction.

```bash
# 1. separate deployment
npx wrangler d1 create ledgerhound-mainnet
# paste the printed id into wrangler.mainnet.jsonc (database_id), then:
npx wrangler d1 migrations apply ledgerhound-mainnet --remote --config wrangler.mainnet.jsonc

# 2. separate secrets (new admin token; never reuse the Devnet one)
printf '%s' "$MAINNET_ADMIN_TOKEN" | npx wrangler secret put ADMIN_TOKEN --name ledgerhound-mainnet
printf '%s' "$HELIUS_MAINNET_RPC_URL" | npx wrangler secret put SOLANA_RPC_URL --name ledgerhound-mainnet

# 3. deploy with NETWORK=mainnet-beta, the Mainnet merchant wallet and the Mainnet accept-list
npx wrangler deploy --config wrangler.mainnet.jsonc

# 4. verify BEFORE any money moves
curl -s https://ledgerhound-mainnet.<sub>.workers.dev/api/version   # network must read mainnet-beta
node tools/phase3/verify-hosted.ts --base https://ledgerhound-mainnet.<sub>.workers.dev

# 5. create the invoices (admin token), then pay them from the customer wallets
#    with `solana transfer` / a wallet UI — never from this repository

# 6. after each scenario
curl -X POST https://ledgerhound-mainnet.<sub>.workers.dev/api/ingest -H "Authorization: Bearer $TOKEN"
node tools/phase1/check-invariants.ts --remote --config wrangler.mainnet.jsonc
```

## 6. Owner approval points

1. Authorise funding of the customer wallets (§2) — this is the only irreversible spend.
2. Authorise the six investigations that will run (≤ $0.90).
3. Authorise publication of Mainnet evidence in the demo and the video.

## 7. What Phase 4 must not do

- No signing capability inside the Worker, ever.
- No reuse of the Devnet merchant wallet or admin token.
- No Devnet rows copied into the Mainnet database.
- No claim of Mainnet results before the transactions confirm and the invariants pass.

## 8. Phase 3.1 refinement: what Mainnet must prove, and what Devnet already has

The Mainnet run exists to answer one question a judge cannot answer from Devnet evidence: *does the
same code behave correctly against money?* Everything that can be shown without moving real value
should stay on Devnet, because it is already evidenced and repetition adds cost without adding
proof.

| Scenario | Where it belongs | Why |
|---|---|---|
| Exact USDC payment, reference attached | **Mainnet** | proves real settlement end to end |
| Partial payment then completion | **Mainnet** | proves the invoice state machine against real value |
| SOL payment valued historically | **Mainnet** | the CoinGecko dependency is the product's spine |
| Unreferenced payment → autonomous investigation → merchant approval | **Mainnet** | the centrepiece; nothing else demonstrates it |
| Independent blockchain verification (explorer) | **Mainnet** | identical on both, but only meaningful on money |
| Ambiguous invoices (two candidates) | Devnet evidence + one Mainnet case if cheap | already demonstrated (`evidence/phase2_1`, `evidence/phase3`) |
| Overpayment and unallocated receipts | Devnet evidence | the arithmetic is network-independent and already proven |
| Duplicate ingestion / idempotency | Devnet evidence | `tests/db.test.ts` plus the re-ingest check |
| Unsupported mint | **Devnet only** | a Mainnet test requires creating a valueless token: cost, confusion and no extra proof |

**Do not create any Mainnet token.** The unsupported-asset path is demonstrated on Devnet with a
self-issued mint, and the policy refuses by mint address regardless of network.

## 9. Owner funding and execution, step by step

Everything in this section is executed by the owner, in this order. Nothing here is done by an
agent, and the application never receives a key.

1. **Create the wallets** (outside this repository, e.g. `solana-keygen new` on an offline machine):
   one merchant receiving wallet, two customer wallets. Record only the **public** addresses.
2. **Fund the customer wallets** with a total of **$40 USDC** (Circle USDC mint
   `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) and **0.06 SOL** for fees and token accounts
   (≈ $12 at the plan price; two ATA creations ≈ 0.004 SOL, nine transfers ≈ 0.0005 SOL).
   Total committed working capital: **≤ $52**, of which the USDC is reusable.
3. **Provision the deployment** (`wrangler.mainnet.jsonc`): new D1 (`ledgerhound-mainnet`), new admin
   token, `NETWORK=mainnet-beta`, `POLICY_ID=ledgerhound-mainnet-v1`, the merchant wallet, the USDC
   mint in `ACCEPTED_MINTS_JSON`, `PUBLIC_BASE_URL` per the chosen host, `INVESTIGATIONS_ENABLED=0`.
4. **Verify before any money moves:** `/version.json` must read `network: mainnet-beta`, the policy id
   must be the Mainnet one, and `node tools/phase3/verify-rpc-discovery.ts --base <mainnet origin>`
   must pass its egress check (a Mainnet-capable endpoint is required: the Devnet one will not do).
5. **Create the invoices** through the workspace UI (or `POST /app/invoices` with the admin token).
6. **Pay them** from the customer wallets, using Solana Pay links where the scenario calls for a
   reference.
7. **Run ingestion** (`POST /api/ingest`) and the investigation sweep (`POST /api/investigations/run`,
   bounded to one case), then review and decide as the merchant.
8. **Record** signatures, the `api_usage`/`model_usage` rows, the journal and the invariant output in
   `evidence/phase4-mainnet/`.
9. **Refund the customer wallets** from the merchant wallet if the USDC is to be reused, and keep the
   SOL balance as the fee float.

Expected consumption for the whole run: ~120 RPC calls, 4–8 CoinGecko requests (1–2 credits each),
≤ 6 investigations at ≤ $0.15 = **≤ $0.90 inference**, ≈ 0.02 SOL in fees.

## 10. Explicit non-goals

No signing capability in the Worker. No reuse of the Devnet admin token or merchant wallet. No
copying Devnet rows into the Mainnet database. No Mainnet claim before the transactions confirm and
the invariants pass. No token creation.

## 11. Phase 3.2: the reduced four-scenario release plan

Four scenarios carry the whole Mainnet case. Everything else stays on Devnet, where it is already
evidenced and costs nothing to show again.

| # | Scenario | Amount | What it proves that Devnet cannot |
|---|---|---|---|
| 1 | Genuine USDC exact payment, reference attached | $10.00 | real settlement of a dollar invoice in a regulated stablecoin |
| 2 | Partial payment, then completion | $12.50 = $7.50 + $5.00 | the invoice state machine under real value and a second transaction |
| 3 | SOL payment requiring historical USD valuation | 0.05 SOL | CoinGecko valuation is load-bearing on money |
| 4 | Unreferenced SOL payment → autonomous investigation → merchant-approved reconciliation | 0.03 SOL | the complete agent-to-human decision chain, end to end |

**Demonstrated on Devnet instead (no Mainnet repetition):** unsupported asset rejection, prompt
injection in a memo, duplicate ingestion, ambiguous invoice matching, overpayment and unallocated
receipts, and stale-approval rejection. Each is in `evidence/phase2_1`, `evidence/phase3` or the test
suite.

### Funding, inside the original $50 ceiling

| Item | Amount | Value | Reusable |
|---|---|---|---|
| USDC for scenarios 1–2 | 25.00 USDC | $25.00 | yes — returns to the merchant wallet |
| SOL for scenarios 3–4 | 0.08 SOL | ~$16 at the plan price | yes — lands in the merchant wallet |
| SOL for fees and two token accounts | 0.015 SOL | ~$3 | no (network fees + rent) |
| **Total committed** | | **~$44** | ~$41 recoverable |

The ceiling holds even if SOL is 25 % higher at execution time (~$47). No token is created: scenario 4
uses native SOL, and the unsupported-asset path is Devnet-only.

### Verify the network before funding anything

A URL that says "mainnet" proves nothing. The endpoint must report the Mainnet genesis hash:

```bash
# Expect 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d (measured 2026-12-09 from api.mainnet-beta.solana.com)
curl -s -X POST "$MAINNET_RPC_URL" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}'
```

LedgerHound's own diagnostic does this from inside the Worker and names the cluster:

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  https://ledgerhound-mainnet.<sub>.workers.dev/api/diagnostics/solana-egress \
  | jq '.networkIdentity'
# { "genesisHash": "5eykt4Us…", "network": "mainnet-beta", "expected": "mainnet-beta", "matchesDeployment": true }
```

`matchesDeployment` is false when the Worker's `NETWORK` and the endpoint's cluster disagree, which is
the exact mistake this check exists to prevent (a Devnet deployment pointed at Mainnet, or the
reverse).

### Execution order (owner, after funding approval)

1. Create the Mainnet Worker + D1 (`wrangler.mainnet.jsonc`), set `NETWORK=mainnet-beta`,
   `POLICY_ID=ledgerhound-mainnet-v1`, the new merchant wallet, the Circle USDC mint, a new
   `ADMIN_TOKEN`, `INVESTIGATIONS_ENABLED=0`.
2. Set `SOLANA_RPC_URL` to the **Mainnet** endpoint and confirm `matchesDeployment: true`.
3. Fund the customer wallets (§ funding table) and record the public addresses.
4. Create the two invoices; pay scenario 1, then scenario 2 in two transfers.
5. `POST /api/ingest` after each payment; confirm discovery, verification and reconciliation.
6. Run one bounded sweep (`POST /api/investigations/run`) for scenario 4; review the timeline;
   approve through the merchant interface as the owner.
7. Capture: signatures, `api_usage`, `model_usage`, journal entries, invariant output, screenshots.
8. Return the USDC and SOL to the merchant wallet if the float is to be reused.

Nothing in steps 1–8 is performed by an agent, and no signing capability exists in the application.

---

# AUTHORIZATION RECORD — 2026-12-09, superseding the owner-only execution restriction

The owner has authorised the **local engineering agent** to execute the four agreed Mainnet
demonstration scenarios using the dedicated demonstration wallets. This supersedes §5 ("none of
steps 1–8 is performed by an agent") and the "not authorised" status line above. The original plan
remains in Git history; I am not rewriting it, only appending what changed.

## Unchanged boundaries

- The hosted application (`ledgerhound-mainnet` Worker) remains **noncustodial and incapable of
  signing**. No key material is added to the Worker, its bindings or its bundle.
- Execution happens only through the local operator utility `tools/mainnet-demo/pay-mainnet.ts`.
- The production Devnet application, Dead Reckoning, BananaGate, the feature freeze and every
  deployment gate are untouched.

## Authorised scope (five transactions, four scenarios)

| # | Tag | Asset | Amount | Reference | Memo |
|---|---|---|---|---|---|
| 1 | `scenario1` | USDC | 10.00 | required | yes |
| 2 | `scenario2a` | USDC | 7.50 | required | yes |
| 3 | `scenario2b` | USDC | 5.00 | required | yes |
| 4 | `scenario3` | SOL | 0.05 | required | yes |
| 5 | `scenario4` | SOL | 0.03 | **none** | none |

Totals: **22.50 USDC** and **0.08 SOL**. These equal the payer's entire holdings minus nothing; the
payer retains fee SOL. Aggregate financial commitment remains ≤ **$50**. Payer
`2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3`; merchant
`Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC`. **No other destination is authorised.**

## Corrected funding assumption

The nine-scenario working-capital recycling plan in §2–§4 is void. There are no intermediate refunds.
The merchant's associated token account is created **payer-funded and idempotently** by the utility, so
an initially empty merchant wallet is not a blocker; scenarios 3 and 4 additionally leave the merchant
0.08 SOL. Rent and fees are re-verified against live Mainnet values before each send.

## Execution methodology and enforced safeguards

The utility was reviewed and hardened before use. It now enforces: pinned payer and merchant (no
`--merchant` override exists), a closed allow-list of exactly the five authorised payments, per-
transaction caps (10.00 USDC / 0.05 SOL) and cumulative caps (22.50 USDC / 0.08 SOL), reserve checks
for fees and token-account rent, **simulation before signing**, `maxRetries: 0` with explicit
ambiguity handling instead of blind retry, duplicate-send refusal by tag, and a durable evidence record
per signature. Keys stay in `~/.config/elasticbanana/mainnet/` (mode 0600, outside the repository);
they are software-held demonstration keys, not hardware-backed and not offline.

## Custody and closeout

After execution: record signatures, actual fees, rent, accounting outcome, inference spend and
remaining recoverable balances; stop for owner approval of the proposed reconciliation through the
merchant interface; then prepare (do not execute) the recovery and wallet-retirement plan. No signing
material is deleted and no recoverable funds are moved without separate owner authorisation.
