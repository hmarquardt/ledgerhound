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
