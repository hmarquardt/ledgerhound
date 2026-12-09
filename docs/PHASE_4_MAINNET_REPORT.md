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

---

## 12. Execution record (authorised 2026-12-09, five transactions)

The owner authorised the local engineering agent to execute the four scenarios with the dedicated
demonstration wallets; the authorization is appended to `docs/PHASE_4_MAINNET_PLAN.md`. Signing
happened only in `tools/mainnet-demo/pay-mainnet.ts` on this machine, never in the Worker. Every
payment's record is in `evidence/phase4-mainnet/payment-*.json`.

| # | Signature (prefix) | Asset | Value | Reference | Result |
|---|---|---|---|---|---|
| 1 | `2rUNGfbLNb…` | USDC `EPjFWdd5…` | 1 000¢ ($10.00) | present → INV-M-1001 | reconciled |
| 2a | `2B6ygmF5cL…` | USDC `EPjFWdd5…` | 750¢ ($7.50) | present → INV-M-1002 | reconciled |
| 2b | `2dvdNyB7Kb…` | USDC `EPjFWdd5…` | 500¢ ($5.00) | present → INV-M-1002 | reconciled (settles the 1 250¢ invoice in two parts) |
| 3 | `EKVFas5M6q…` | native SOL | 306¢ ($3.06) | present → INV-M-1003 | reconciled, valued from CoinGecko at block time |
| 4 | `5ocPWccxCX…` | native SOL | 184¢ ($1.84) | **absent** | excepted → investigation |

Invoices after execution: INV-M-1001 paid 1 000/1 000, INV-M-1002 paid 1 250/1 250, INV-M-1003 paid
306/306, **INV-M-1004 open at 0/183**. Nothing was credited that the engine had not proven.

## 13. The stall, and the correct diagnosis

Scenario 4's investigation stopped mid-flight on 2026-12-09 at 19:46:15Z, after turn 5 returned
`propose_reconciliation`. The row was left `investigating`, `attempts 1`, `turns_used 5`,
`tool_calls_used 5`, `price_calls_used 1`, `cost_micros 73 506`, with a lease that expired at
19:49:00Z and no terminal event of any kind.

Three findings, in order of importance:

1. **The tool's wording was wrong, and it misled the diagnosis.** `propose_reconciliation` returns a
   proposal and writes nothing; the runner persists it only after the final finding validates and the
   policy gate passes. The tool said "proposal recorded for review", and the timeline recorded that
   sentence, which made an interrupted model turn look like a failed database commit. Corrected to
   `draft proposal computed, not yet recorded: …`, and guarded by a test that asserts the tool leaves
   the `proposals` table empty.
2. **A thrown provider error left no state.** The scripted-provider path (`ok: false`) already deferred
   correctly, but an exception from `provider.complete` — a reset connection, an outage, a runtime that
   killed the wait — propagated out of `executeInvestigation` and left the row `investigating` with a
   live lease. That call is now wrapped: progress is persisted, a `model.failure` event is written, and
   the case defers with `provider_error` and the lease released, so the next attempt resumes from the
   persisted context instead of waiting out a lease.
3. **Nothing reaps a stalled investigation on this deployment.** Reaping happens inside the sweep, and
   `INVESTIGATIONS_ENABLED=0` on `ledgerhound-mainnet` disables the scheduled sweep by design. The row
   would have stayed stuck indefinitely; recovery required an operator-triggered
   `POST /api/investigations/run`. That is a deployment choice rather than a defect, and it is stated
   here so the next operator does not rediscover it.

Nothing suggests the client timeout caused the interruption, and this record does not claim it did. The
evidence — last persisted write at 19:46:15.836Z, no failure event, lease expired two minutes forty-four
seconds later — is consistent with the isolate being terminated while awaiting the next model response.

## 14. Recovery

Existing machinery only: no new rows, no reset counters, no hand-written finding.

```
POST /api/investigations/run   (client timeout 300 s, investigation budget 90 s)
  reapExpiredInvestigations  → 1 requeued        (investigation.requeued, seq 14)
  listClaimable              → claims the same id, attempt 2
  executeInvestigation       → parseContext restores 5 turns of history and 5 tool results
```

The resumed attempt spent the one remaining turn returning the final structured finding, and the normal
lifecycle completed:

| Event | seq | At |
|---|---|---|
| `investigation.requeued` | 14 | 20:13:37.743Z |
| `investigation.claimed` (attempt 2) | 15 | 20:13:39.182Z |
| `investigation.resumed` (5 turns, 5 tool calls already used) | 16 | 20:13:39.511Z |
| `model.turn` — turn 6 returned a finding | 17 | 20:13:53.764Z |
| `finding.validated` | 18 | 20:13:53.764Z |
| `policy.gate_passed` — human approval required | 19 | 20:13:53.764Z |
| `proposal.awaiting_approval` — credit 183¢ to INV-M-1004 | 20 | 20:13:53.764Z |

**The model's finding** (genuine provider response): the payment is a finalized native SOL transfer
valued at $1.84 with no invoice reference, the only open invoice is INV-M-1004 with 183¢ outstanding, it
accepts SOL and was issued about thirty seconds before the payment, the engine would credit 183¢ and
leave 1¢ of excess, so it recommends allocating 183¢ and requires a person because the payment carries no
reference. That is the expected conclusion, reached by the model rather than asserted here.

**Deterministic gate** (`gate_json`): `permitted: true`, `requiresHumanApproval: true`,
`reasons: ["ok_requires_human_approval"]`, `detail: ["engine credit 183 cents to INV-M-1004", "no
tolerance is needed"]`, `engineCreditCents: "183"`.

**Persisted proposal:** `prop:inv:exc:pay:mainnet-beta:5ocPWccx…:0:unidentified_payment:794689b902a7`,
`kind allocate`, `amount_cents 183`, `state awaiting_approval`, `decided_by null`. INV-M-1004 is still
`open` at `paid_cents 0`: nothing has been applied.

**Inference expenditure.** Before the stall, 73 506 µUSD over 5 calls; the resumed turn added 38 248
µUSD. The whole Mainnet demonstration therefore cost **111 754 µUSD ($0.111754)** across 6 `model_usage`
rows — identical to `investigations.cost_micros`, so no usage was lost or double-counted. Headroom under
the $2.00 aggregate ceiling: **$1.888246**.

Evidence: `evidence/phase4-mainnet/investigation-scenario4-stalled.json` (the row as found),
`investigation-scenario4-recovered.json` (the completed case with finding, gate and proposal),
`investigation-scenario4-resume.json` (the sweep's outcome).

## 15. Status at the approval checkpoint

| | |
|---|---|
| Mainnet transactions | 5, executed and confirmed, all recorded |
| Funds moved by the application | **none** — the product has no signing capability |
| Investigations | 1, `awaiting_approval`, 6/6 turns, attempt 2 |
| Proposal | `awaiting_approval`: 183¢ to INV-M-1004, with 1¢ of excess separately accounted |
| Inference | $0.111754 of a $2.00 ceiling |
| Recovery transfers | **not executed** (owner action, out of scope) |
| Publication, hackathon submission, custom domain | **not done** |

## 16. The decision the owner is asked to make

Sign in first, then open:

```
https://ledgerhound-mainnet.hmarquardt.workers.dev/app/investigations/inv%3Aexc%3Apay%3Amainnet-beta%3A5ocPWccxCX4WQ7P4fuw2kZbLjiwJiDpGYQqejULjzvXWQaXTfaxKmqpNfQFepUha1cfGu8AnBgHc4m7tF4bfiKju%3A0%3Aunidentified_payment%3A794689b902a7
```

Unauthenticated it answers `401`; the workspace queue at `/app/attention` lists the same case. Approving
credits 183¢ of the 184¢ payment to INV-M-1004 and leaves 1¢ of excess explicit. Nothing in this
repository performs that decision.




