# Phase 4 — Mainnet demonstration: preparation report

Written 2026-12-09. **No funding and no Mainnet transaction has occurred.** This document records the
environment that now exists, the exact funding request, and every step that follows authorisation.

---

## 1. Environment identity and isolation

| Resource | Value | Separate from Devnet because |
|---|---|---|
| Worker | `ledgerhound-mainnet` — version `56d0833f-1411-47aa-b529-8c620060af90` | different Worker, different name, own secrets |
| Host | `https://ledgerhound-mainnet.hmarquardt.workers.dev` only — **no custom domain**, nothing promoted | production keeps `ledgerhound.elasticbanana.com` |
| D1 | `ledgerhound-mainnet` — `4e6ef46c-ff9d-47c4-a589-596ac08076ca` (ENAM), migrations 0001–0003 applied, **0 rows** in every ledger table | production D1 `ece76d9e…` untouched |
| Merchant receiving wallet | `Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC` — balance **0 lamports** | dedicated demonstration wallet, never the owner's |
| Payer wallet | `2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3` — balance **0 lamports** | same |
| Key material | `~/.config/elasticbanana/mainnet/{merchant-receiving,payer-demo}.json`, mode `0600`, **outside the repository** | cannot reach version control or the Worker |
| Admin token | new random value in `~/.config/elasticbanana/ledgerhound-mainnet.env` (0600), pushed as a Worker secret | the Devnet token is not reused |
| Policy | `ledgerhound-mainnet-v1`, `NETWORK=mainnet-beta`, Circle USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` + native SOL | no self-issued test token on Mainnet |
| Inference | `INVESTIGATIONS_ENABLED=0`, `MAX_INVESTIGATIONS_PER_RUN=1`, ceiling **$2.00**, cron `*/15` (ingestion only) | the Devnet ceiling is $5.00 |
| Exposure | `CFLAB_SITE_ID` empty (no analytics), preview semantics (`noindex`), no public link to it | nothing about it is published |

Both wallet addresses were verified **independently on Mainnet** before anything else: `getBalance`
returns `0` for each, i.e. they are valid, unused accounts.

### A safety defect fixed while preparing this

`loadSettings` defaulted the RPC endpoint to `https://api.devnet.solana.com` so a local run needs no
configuration. On a `mainnet-beta` deployment that default would quietly point a money-handling Worker
at the **wrong cluster** whenever the secret was missing. Mainnet now throws a `ConfigError` instead of
falling back (`src/worker/settings.ts`, test `a mainnet deployment refuses to start without an explicit
RPC endpoint`).

Observed in the deployed Worker right now, before the RPC secret exists:

```
GET https://ledgerhound-mainnet.hmarquardt.workers.dev/version.json  → HTTP 500
{ "error": "SOLANA_RPC_URL must be set on a mainnet-beta deployment" }
```

Every route behaves that way, which is the intended fail-closed state: the environment cannot touch
Mainnet until its endpoint is configured and verified.

## 2. RPC verification — the one step that needs the owner

The Helius key is **not** present in any local credential store (`~/.config/elasticbanana`,
`~/.config/secrets`), so it cannot be reused from here and must not be requested again. The brief's
December 8 documentation update means the existing key serves a Mainnet endpoint too.

**Owner step (interactive, value never echoed):**

```bash
cd /Users/hmarquardt/ledgerhound
npx wrangler secret put SOLANA_RPC_URL --name ledgerhound-mainnet -c wrangler.mainnet.jsonc
# paste: https://mainnet.helius-rpc.com/?api-key=<existing key>
```

This targets `ledgerhound-mainnet` only; the production Devnet `SOLANA_RPC_URL` secret is not touched.

**Verification I will run immediately after, and which must pass before any funding:**

```bash
curl -s -H "Authorization: Bearer $MAINNET_ADMIN_TOKEN" \
  https://ledgerhound-mainnet.hmarquardt.workers.dev/api/diagnostics/solana-egress \
  | jq '.networkIdentity'
# required: { "genesisHash": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
#             "network": "mainnet-beta", "expected": "mainnet-beta", "matchesDeployment": true }
```

`matchesDeployment: false` stops the phase. Genesis was measured today from
`api.mainnet-beta.solana.com`: `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`.

## 3. Funding manifest

SOL price used: **$62.164855** (CoinGecko, 2026-12-09T18:15Z). Token-account rent:
**0.001488440 SOL** per USDC associated account, read from Mainnet
(`getMinimumBalanceForRentExemption(165)`). Signature fee: 5,000 lamports. Median priority fee sampled
at 0; a **0.0005 SOL** margin is included anyway.

| Scenario | Asset | Amount |
|---|---|---|
| 1. Exact USDC payment | USDC | 10.00 |
| 2. Partial then completion | USDC | 7.50 + 5.00 |
| 3. SOL payment, historical valuation | SOL | 0.05 |
| 4. Unreferenced SOL → investigation → approval | SOL | 0.03 |
| **Total to be moved** | | **22.50 USDC + 0.08 SOL** |

| Cost item | Amount | Value | Recoverable |
|---|---|---|---|
| USDC for scenarios 1–2 | 22.50 USDC | $22.50 | yes — lands in the merchant wallet |
| SOL for scenarios 3–4 | 0.080000000 SOL | $4.97 | yes — lands in the merchant wallet |
| 2 × USDC token-account rent | 0.002976880 SOL | $0.19 | only by closing the accounts |
| 5 × signature fees | 0.000025000 SOL | $0.002 | spent |
| Priority-fee margin | 0.000500000 SOL | $0.03 | partly spent |
| **Total committed** | **0.083501880 SOL + 22.50 USDC** | **$27.69** | **≈ $27.47** |

That is **$22.31 under the $50 ceiling** and below the earlier ~$44 plan, because USDC is the asset for
the two USDC scenarios (no SOL volatility buffer is needed) and the SOL leg is small.

### Exact funding instruction

| | |
|---|---|
| **Fund this address** | `2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3` (payer) |
| With | **0.09 SOL** (≈ $5.59) **and 22.50 USDC** |
| Network | **Solana Mainnet-beta** — verify the receiving wallet shows this address before sending |
| Merchant wallet | `Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC` — receives everything; no funding needed |
| Total | **≈ $28.09** committed, ≈ $27.47 of it recoverable |

The 0.09 SOL covers 0.08 of payments, 0.00298 of token-account rent, 0.000025 of signature fees and a
0.0005 priority-fee margin, with ~0.0065 SOL spare for retries.

**Recovery plan (not executed):** after the demonstration, return the USDC and SOL balances of both
wallets to an owner-nominated address, then close the two USDC token accounts to reclaim their rent.
Recovery transfers need separate authorisation, exactly like the funding.

## 4. Execution plan (after authorisation)

| # | Step | Command |
|---|---|---|
| 1 | Verify RPC identity | §2 above; must show `matchesDeployment: true` |
| 2 | Create invoices | `POST /app/invoices` as the Mainnet admin — `INV-M-1001` $10.00 (USDC), `INV-M-1002` $12.50 (USDC), `INV-M-1003` = 0.05 SOL worth of USD (SOL), `INV-M-1004` for scenario 4 sized after the SOL price at that moment |
| 3 | Scenario 1 | `MAINNET_RPC_URL=… node tools/mainnet-demo/pay-mainnet.ts --usdc 10.00 --reference <INV-M-1001 ref> --memo INV-M-1001 --tag s1` |
| 4 | Scenario 2 | `--usdc 7.50` then `--usdc 5.00`, same reference, `--tag s2a` / `--tag s2b` |
| 5 | Scenario 3 | `--sol 0.05 --reference <INV-M-1003 ref> --tag s3` (native SOL, so the engine must value it through CoinGecko) |
| 6 | Scenario 4 | `--sol 0.03 --no-reference --tag s4` (no reference, no memo → an honest unreferenced payment) |
| 7 | Discover and verify | `POST /api/ingest` after each payment; confirm `signaturesSeen`, `paymentsRecorded`, `cursorsAdvanced` |
| 8 | Investigate | `POST /api/investigations/run` with the $2.00 ceiling; the model chooses its tools |
| 9 | Approve | **owner**, in `/app/attention`, on the Mainnet host — the agent never approves |
| 10 | Verify | invoice balances, journal, `conservationOk`, duplicate re-ingest recording zero |

`tools/mainnet-demo/pay-mainnet.ts` is committed and already refuses to run without a Mainnet URL,
without a Mainnet-looking URL, and without the Mainnet genesis hash. It writes one evidence file per
payment into `evidence/phase4-mainnet/`.

## 5. Risks and limitations

| Risk | Mitigation |
|---|---|
| A wrong-cluster endpoint | genesis-hash check in the diagnostic **and** in the payment tool; the Worker refuses to start without an explicit endpoint |
| Real money lost to a bug | only $27.69 is committed, $27.47 of it recoverable; every payment is a plain transfer to a wallet we hold |
| Priority-fee spikes | 0.0065 SOL spare; the tool can be re-run |
| Unreferenced case not matching an invoice | scenario 4's invoice is sized from the live SOL price just before payment, so the match is exact to the cent, and the recommendation still requires the owner's approval |
| Model spend | $2.00 ceiling, investigations disabled by default, one case per operator-triggered run |
| Public exposure | no custom domain, `noindex`, no analytics Site, no link from the production site |

## 6. Video-ready evidence inventory (to be filled by execution)

| Item | Status |
|---|---|
| Four transaction signatures + explorer URLs | pending authorisation |
| Finalization evidence (`finalized` commitment) | pending |
| Hosted discovery/verification stats per payment | pending |
| CoinGecko valuation row for scenario 3 | pending |
| Investigation timeline (model, tools, turns, cost) | pending |
| Owner approval record + journal entry | pending |
| Conservation arithmetic before/after | pending |
| Mainnet vs Devnet distinction | **ready**: this environment's host, policy id and mint list are all Mainnet-specific; the Devnet demonstration stays at `ledgerhound.elasticbanana.com` and is never relabelled |

## 7. Status

| | |
|---|---|
| Environment | **complete and deployed** (fail-closed) |
| RPC | **blocked** on the owner-held Helius key (§2) |
| Funding | **not requested to be executed** — manifest ready (§3), ≈ $28.09 |
| Transactions | **none** |
| Owner approvals | **none requested yet**; the allocation approval happens only after scenario 4 runs |
| Feature freeze | intact |
| Production Devnet, Dead Reckoning, BananaGate | untouched |

---

# Execution attempt — stopped at the pre-signing verification gate

Recorded 2026-12-09T19:03Z. The owner authorised execution and reported the RPC credential provisioned.
Two of the pre-signing checks failed, and **nothing was signed, funded, transferred or approved.**

## 8. What the verification found

| Check | Required | Measured | Verdict |
|---|---|---|---|
| Worker-egress reachability | an endpoint that answers | `GET /api/diagnostics/solana-egress` → configured host `devnet.helius-rpc.com`, HTTP 200 | **reachable, wrong cluster** |
| Mainnet genesis hash | `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` | `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` (**devnet**) | **fail** |
| `matchesDeployment` | `true` | `false` — `network: "devnet"`, `expected: "mainnet-beta"` | **fail** |
| Payer wallet funded | 0.09 SOL + 22.50 USDC | **0 lamports**, 0 token accounts, 0 signatures | **fail** |
| Merchant wallet | receives | 0 lamports (expected — it only receives) | ok |
| USDC mint identity | Circle USDC `EPjFWdd5…`, 6 decimals | decimals `6`, supply `8267306196322737`, mint authority `BJE5MMbqXjVwjAF7oxwPXnTXDyspzZyt4vwenNw5ruG` | **ok** |
| Token-account rent | as budgeted | `getMinimumBalanceForRentExemption(165)` = `1,488,440` lamports | ok |
| Signature fee | 5,000 lamports | unchanged | ok |
| Environment isolation | Devnet untouched | production Devnet Worker still reports `devnet`, `matchesDeployment: true`, host `devnet.helius-rpc.com`; its ledger still `301942 = 126322 + 175620 + 0` | **ok** |
| `.dev.vars`-class secret hygiene | no local RPC key | no Mainnet URL in `~/.config/elasticbanana/*`; the secret value cannot be read back | ok |

**Consequence:** the Mainnet Worker's `SOLANA_RPC_URL` secret contains the *Devnet* Helius URL
(`devnet.helius-rpc.com`). Signing a payment against it would have produced transactions on Devnet and
recorded them against a Mainnet policy — the exact failure the brief asked to verify before signing.
The payer wallet has also not been funded yet, so there was nothing to spend even if the endpoint had
been right.

## 9. A guard added because of this

The diagnostic caught it, but nothing in the money path did. Discovery now compares the endpoint's
genesis hash with the merchant's network **before reading a single signature**, and fails the run.

Deployed to `ledgerhound-mainnet` (version `1d1638e7-520c-41b4-b0fb-4ae7c4630305`) and exercised live:

```json
POST /api/ingest  →  { "state": "failed",
  "errors": ["rpc network mismatch: the endpoint reports devnet (genesis EtWTRABZ…) but this merchant is mainnet-beta"],
  "stats": { "budget": { "rpcCalls": 1 } } }
```

Test: `tests/pipeline.test.ts` → “discovery refuses a wrong-cluster endpoint before recording
anything”. The genesis-hash table moved to `src/core/solana.ts` so the API diagnostic and the pipeline
share one source of truth instead of two copies.

## 10. The two owner actions that unblock execution

**1. Point the Mainnet secret at the Mainnet endpoint** (the current value is the Devnet URL):

```bash
cd /Users/hmarquardt/ledgerhound
npx wrangler secret put SOLANA_RPC_URL --name ledgerhound-mainnet -c wrangler.mainnet.jsonc
# paste exactly:  https://mainnet.helius-rpc.com/?api-key=<existing Helius key>
```

This touches `ledgerhound-mainnet` only. The production Devnet secret is not read or modified.

**2. Fund the payer wallet** with **0.09 SOL + 22.50 USDC** on **Solana Mainnet-beta**:

| | |
|---|---|
| Address | `2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3` |
| Amount | 0.09 SOL (≈ $5.59) and 22.50 USDC |
| Pre-send check | the address currently shows **0 lamports** and no token accounts; confirm it matches before sending |
| Commitment | ≈ $28.09, of which ≈ $27.47 is recoverable |

Everything after that is already prepared: invoices to create, the four payment commands, the
ingestion and investigation steps, and the evidence capture. I will re-run the identity check first and
will not sign anything unless it reports `matchesDeployment: true`.

## 11. Status at this checkpoint

| | |
|---|---|
| Mainnet transactions | **none** |
| Funds moved | **none** |
| Owner approvals requested | **none** (the allocation approval comes only after scenario 4 runs) |
| RPC | **wrong cluster** — Devnet endpoint on a Mainnet deployment |
| Funding | **absent** — payer wallet empty and unused |
| Guard | **added, deployed, exercised** |
| Production Devnet, Dead Reckoning, BananaGate | untouched |
| Feature freeze | intact |
