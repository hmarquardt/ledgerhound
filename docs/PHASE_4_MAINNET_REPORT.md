# Phase 4 — Mainnet demonstration: technical report and final acceptance

Written and updated chronologically on 2026-12-09. Sections 1–7 record environment preparation
(before funding); Sections 8–11 record the pre-signing stop and wrong-cluster guard; Sections
12–16 record authorised Mainnet execution, stall diagnosis, and recovery; **Sections 17–24 record
final acceptance after actual merchant approval, video evidence preservation, total expenditure,
the proposed (not executed) fund recovery manifest, and freeze confirmation.**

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

---

# Final acceptance, video evidence, and proposed fund recovery (2026-12-09)

The owner personally approved the Mainnet reconciliation proposal through the merchant interface at
`2026-12-09T20:21:37.588Z`. Every persisted Mainnet record, accounting invariant, idempotency check,
live on-chain balance, browser capture, and production-isolation check was verified independently.
Machine-readable proof: `evidence/phase4-mainnet/acceptance-verification.json`.

## 17. Final acceptance verification

| Acceptance criterion | Persisted Mainnet evidence | Verdict |
|---|---|---|
| Proposal approved by merchant | `proposals.state = "approved"`; `proposal_decisions.id = "pd:prop:inv:exc:pay:mainnet-beta:5ocPWccx…:approved"`, `decision = "approved"`, `decided_by = "operator:Hank"`, `at = "2026-12-09T20:21:37.588Z"` | **PASS** |
| Investigation resolved | `investigations.state = "resolved"`, `disposition = "approved_by_operator"`, `finished_at = "2026-12-09T20:21:37.588Z"`, `attempts = 2`, `turns_used = 6`, `tool_calls_used = 5`, `price_calls_used = 1`, `cost_micros = 111754`; event `seq = 21` (`Approved by operator:Hank: 183 cents credited to the invoice and journaled.`) | **PASS** |
| INV-M-1004 paid with 183¢ allocated | `invoices.status = "paid"`, `amount_due_cents = 183`, `paid_cents = 183`, `tolerance_applied_cents = 0`, `settled_at = "2026-12-09T20:21:37.588Z"`; `allocations.id = "alloc:pay:mainnet-beta:5ocPWccx…:0"`, `amount_cents = 183`, `reason = "human_approved"` | **PASS** |
| One cent of excess separately accounted | Payment `5ocPWccx…` valued at `184¢` (`0.03 SOL × $61.184389/SOL`), `183¢` allocated to INV-M-1004, `1¢` excess (`overpaymentCents = 1`, `excessCents = 1`, never absorbed into invoice paid total) | **PASS** |
| Exception resolved | `exceptions.id = "exc:pay:mainnet-beta:5ocPWccx…:0:unidentified_payment"`, `status = "resolved"`, `updated_at = "2026-12-09T20:21:37.588Z"` | **PASS** |
| Approval & journal records correctly linked | `proposal_decisions.allocation_id` → `alloc:pay:mainnet-beta:5ocPWccx…:0`; `proposal_decisions.journal_id` → `jr:pay:mainnet-beta:5ocPWccx…:0:approved` (`seq = 24`, `action = "payment.human_approved_allocation"`, linking `investigationId`, `proposalId`, `invoiceId`, `creditCents: "183"`, `decidedBy: "operator:Hank"`, `policyId: "ledgerhound-mainnet-v1"`, merchant note, and 5 `evidenceRefs`) | **PASS** |
| Accounting conservation holds | `GET /api/status` → `payments: 5`, `valuedCents: 2740`, `allocatedCents: 2739`, `excessCents: 1`, `unallocatedCents: 0`, `invoicedCents: 2739`, `paidCents: 2739`, `overAllocatedInvoices: 0`, `conservationOk: true` | **PASS** |
| Re-ingestion idempotency | `POST /api/ingest` (`run:manual:2026-12-09T20:27:41.439Z`) → `state: "completed"`, `paymentsRecorded: 0`, `valued: 0`, `applied: 0`, `exceptions: 0`, `duplicates: 0`, `errors: []`; D1 row counts and `/api/status` byte-identical before and after | **PASS** |

### Aggregate accounting conservation

```text
2,740 cents received ($27.40) = 2,739 cents allocated ($27.39) + 1 cent excess ($0.01) + 0 cents unallocated ($0.00)
```

| Invoice | Reference | Asset | Due | Paid | Excess | Status | Settled at (UTC) |
|---|---|---|---:|---:|---:|---|---|
| `INV-M-1001` | `AgTpoREk…255G` | Circle USDC | 1,000¢ | 1,000¢ | 0¢ | `paid` | `2026-12-09T19:45:30.863Z` |
| `INV-M-1002` | `FU7abh85…ugAm` | Circle USDC (2 txs: 750¢ + 500¢) | 1,250¢ | 1,250¢ | 0¢ | `paid` | `2026-12-09T19:45:31.183Z` |
| `INV-M-1003` | `38sETgRs…exeF` | Native SOL (0.05 SOL @ $61.184389) | 306¢ | 306¢ | 0¢ | `paid` | `2026-12-09T19:45:31.342Z` |
| `INV-M-1004` | `G9FsRmEH…r8As` (unreferenced payment) | Native SOL (0.03 SOL @ $61.184389) | 183¢ | 183¢ | 1¢ | `paid` | `2026-12-09T20:21:37.588Z` |
| **Total** | | **5 finalized Mainnet txs** | **2,739¢** | **2,739¢** | **1¢** | **4/4 paid** | **conservationOk: true** |

## 18. Five finalized Mainnet transactions and actual fees

Every transaction was verified from persisted `payment_evidence` (raw RPC payload SHA-256) and live
on Solana Explorer (`Mainnet CONNECTED`, `Finalized (MAX Confirmations)`, `err: null`):

| # | Scenario | Signature | Slot | Block time (UTC) | Amount | Actual fee (lamports) | CU | Explorer |
|---|---|---|---|---|---|---:|---:|---|
| 1 | Exact USDC (`INV-M-1001`) | `2rUNGfbLNbJWskGLaG9uVA2VNMdWzoP97NWjzKvWCazQoEP4NTaKn7XLjRZpjLxYaEN9ScdmKNtkuFpdNS2qtdH3` | 479,518,872 | `2026-12-09T19:44:52Z` | 10.00 USDC (+1,488,440 lamports merchant ATA rent) | 5,000 | 20,435 | [tx 1](https://explorer.solana.com/tx/2rUNGfbLNbJWskGLaG9uVA2VNMdWzoP97NWjzKvWCazQoEP4NTaKn7XLjRZpjLxYaEN9ScdmKNtkuFpdNS2qtdH3) |
| 2a | Partial USDC (`INV-M-1002`) | `2B6ygmF5cLqwrfVKEH99mdbS6etTZ26WSMyYSp4o8NMyQFNRUWmkqKjWD5QDfPaBFEfZGXPb3gJyK3YXiDziVYCb` | 479,518,882 | `2026-12-09T19:44:54Z` | 7.50 USDC | 5,000 | 11,354 | [tx 2a](https://explorer.solana.com/tx/2B6ygmF5cLqwrfVKEH99mdbS6etTZ26WSMyYSp4o8NMyQFNRUWmkqKjWD5QDfPaBFEfZGXPb3gJyK3YXiDziVYCb) |
| 2b | Completion USDC (`INV-M-1002`) | `2dvdNyB7KbFmvCG6KFU1n3AttEk165k5DHAJXr1M3JtcVNNzWRBdkzVojTM8n8oJ1BFCD4NAAZXLSU9PzPGJtShB` | 479,518,891 | `2026-12-09T19:44:55Z` | 5.00 USDC | 5,000 | 11,354 | [tx 2b](https://explorer.solana.com/tx/2dvdNyB7KbFmvCG6KFU1n3AttEk165k5DHAJXr1M3JtcVNNzWRBdkzVojTM8n8oJ1BFCD4NAAZXLSU9PzPGJtShB) |
| 3 | Referenced SOL (`INV-M-1003`) | `EKVFas5M6qPPXtSUF3rdJzTHSCf5aPFwncCKakfuShH4rKJqL1B6o5PzmQmMTMc4hkVnKfjxGfityiDiihJxAZM` | 479,518,900 | `2026-12-09T19:44:57Z` | 0.05 SOL (`50,000,000` lamports) | 5,000 | 5,387 | [tx 3](https://explorer.solana.com/tx/EKVFas5M6qPPXtSUF3rdJzTHSCf5aPFwncCKakfuShH4rKJqL1B6o5PzmQmMTMc4hkVnKfjxGfityiDiihJxAZM) |
| 4 | Unreferenced SOL (`INV-M-1004` via approval) | `5ocPWccxCX4WQ7P4fuw2kZbLjiwJiDpGYQqejULjzvXWQaXTfaxKmqpNfQFepUha1cfGu8AnBgHc4m7tF4bfiKju` | 479,518,930 | `2026-12-09T19:45:04Z` | 0.03 SOL (`30,000,000` lamports) | 5,000 | 150 | [tx 4](https://explorer.solana.com/tx/5ocPWccxCX4WQ7P4fuw2kZbLjiwJiDpGYQqejULjzvXWQaXTfaxKmqpNfQFepUha1cfGu8AnBgHc4m7tF4bfiKju) |
| **Total** | | **5 finalized transactions** | | | **22.50 USDC + 0.08 SOL** | **25,000 lamports (0.000025000 SOL)** | | |

## 19. Total actual expenditure and recoverable balances

| Resource / Cost Category | Actual Measured | Notes |
|---|---|---|
| On-chain demonstration transaction fees | **25,000 lamports (`0.000025000` SOL)** ≈ **$0.00153** | 5 × 5,000 lamports base fee (0 priority fee); non-recoverable |
| Inference expenditure (`openrouter` / `anthropic/claude-sonnet-5.5`) | **111,754 µUSD ($0.111754)** across 6 `model_usage` rows | Turn 1–5 pre-stall: `73,506 µUSD`; Turn 6 post-recovery: `38,248 µUSD`; **$1.888246 headroom** under $2.00 ceiling |
| CoinGecko API requests | **2 total requests** | 1 pipeline historical range (`api_usage`, 3 samples @ 300s) + 1 model-selected `get_historical_price` (`investigation_evidence`, 2 samples @ 300s, SHA-256 `7d45ca94…`) |
| Solana RPC calls logged (`rpc_usage`) | **43 calls** | Includes discovery, verification, and post-approval re-ingestion check |
| Recoverable USDC (merchant wallet) | **22.500000 USDC** (`22,500,000` minor units) | Held in `B7wxHwfzsNmav1RCeVZWRJZpLfYTJ8JpzDgEXbp6MUyb` |
| Recoverable liquid SOL (both wallets) | **0.088486560 SOL** (`88,486,560` lamports) | Merchant `80,000,000` + Payer `8,486,560` |
| Recoverable token-account rent (2 USDC ATAs) | **0.002976880 SOL** (`2,976,880` lamports) | `1,488,440` lamports each in `B7wxHwfz…` and `7o5NmCUb…`, both closable by owner |
| **Gross recoverable value** | **22.50 USDC + 0.091463440 SOL** (≈ **$28.10** at $61.184389/SOL) | Before 15,000–20,000 lamports recovery fees |
| **Net non-recoverable demonstration cost** | **≈ $0.1133** ($0.111754 inference + $0.00153 demo tx fees + ~$0.00092 recovery fees) | Well under the $50 commitment ceiling |

## 20. Video and screenshot evidence inventory

All captures were produced against the live Mainnet deployment (`https://ledgerhound-mainnet.hmarquardt.workers.dev`)
and live Solana Explorer (`https://explorer.solana.com`) from genuine persisted post-approval records
using `tools/mainnet-demo/capture-video-evidence.ts`. No pre-approval state was fabricated; no
credentials, bearer tokens, or API keys appear in any image, video, or JSON record. Full SHA-256
inventory: `evidence/phase4-mainnet/MANIFEST.json` and `evidence/phase4-mainnet/video-capture-report.json`.

### High-resolution screenshots (`evidence/phase4-mainnet/screenshots/`, 23 PNGs, 1440×900 @2x)

| File | Subject |
|---|---|
| `01-mainnet-dashboard.png` | Mainnet merchant dashboard (`mainnet-beta`, $27.39 reconciled of $27.40 valued, $0.01 overpayment, $0.00 unallocated, 4/4 paid) |
| `02-invoices-all.png` | All four Mainnet invoices settled |
| `03-invoice-exact-usdc-INV-M-1001.png` | Exact Circle USDC settlement (`INV-M-1001`, $10.00) |
| `04-payment-exact-usdc-2rUNGfbL.png` | Verified finalized USDC payment `2rUNGfbL…` with issuer-peg valuation and raw payload SHA-256 |
| `05-invoice-partial-complete-INV-M-1002.png` | Partial ($7.50) and completion ($5.00) USDC settlement (`INV-M-1002`, $12.50) |
| `06-invoice-sol-coingecko-INV-M-1003.png` | Referenced native SOL invoice (`INV-M-1003`, $3.06) |
| `07-payment-sol-coingecko-EKVFas5M.png` | Historical CoinGecko SOL valuation record (`EKVFas5M…`, $61.184389/SOL, 3 samples, 297s skew) |
| `08-invoice-approved-INV-M-1004.png` | `INV-M-1004` paid ($1.83 due / $1.83 paid) via merchant-approved allocation |
| `09-payment-unreferenced-sol-5ocPWccx.png` | Unreferenced SOL payment `5ocPWccx…` ($1.84 valued, $1.83 allocated, $0.01 excess never absorbed, resolved exception, approval journal) |
| `10-payments-all.png` | All five finalized Mainnet payments reconciled |
| `11-investigation-timeline-full.png` | Complete autonomous investigation timeline (`anthropic/claude-sonnet-5.5`, 21 events, finding, gate, approval) |
| `12-investigation-pricing-and-recovery.png` | Focused frame: Turn 4 model-selected `get_historical_price` (2 CoinGecko samples @ 300s) → Turn 5 stall → Event 14 requeue → Event 15 attempt 2 claim |
| `13-investigation-gate-and-approval.png` | Focused frame: Event 21 actual merchant approval (`operator:Hank`), persisted CoinGecko evidence digest, and case journal |
| `13b-investigation-recovery-and-policy-gate.png` | Focused frame: Attempt 2 resume (seq 16) → Turn 6 finding (seq 17) → Validated finding (seq 18) → Deterministic policy gate passed (seq 19) → Proposal 183¢ (seq 20) → Merchant approval (seq 21) |
| `14-agent-tools-audit.png` | Read-only agent tool surface (11 tools) and Mainnet tool call audit log |
| `15-attention-queue-clear.png` | Merchant attention queue clear after approval |
| `16-exceptions-resolved.png` | Exceptions view clear (unidentified payment exception resolved) |
| `17-accounting-journal.png` | Complete immutable accounting journal including `payment.human_approved_allocation` (`seq 24`) |
| `18-explorer-tx1-usdc-exact.png` | Solana Explorer Mainnet finalized proof — Tx 1 (`2rUNGfbL…`, slot 479,518,872) |
| `19-explorer-tx2a-usdc-partial.png` | Solana Explorer Mainnet finalized proof — Tx 2a (`2B6ygmF5…`, slot 479,518,882) |
| `20-explorer-tx2b-usdc-complete.png` | Solana Explorer Mainnet finalized proof — Tx 2b (`2dvdNyB7…`, slot 479,518,891) |
| `21-explorer-tx3-sol-historical.png` | Solana Explorer Mainnet finalized proof — Tx 3 (`EKVFas5M…`, slot 479,518,900) |
| `22-explorer-tx4-sol-unreferenced.png` | Solana Explorer Mainnet finalized proof — Tx 4 (`5ocPWccx…`, slot 479,518,930) |

### Video walkthrough recordings (`evidence/phase4-mainnet/recordings/`, 4 MP4s, 1920×1080 25fps H.264 `yuv420p` `+faststart`)

| File | Duration | Size | Coverage |
|---|---:|---:|---|
| `01-mainnet-dashboard-and-settlements.mp4` | 29.68 s | 936 KB | Mainnet dashboard → Invoices → Exact USDC (`INV-M-1001`) → Partial + Completion (`INV-M-1002`) → Historical CoinGecko SOL valuation (`INV-M-1003` & `EKVFas5M…`) |
| `02-autonomous-investigation-recovery-approval.mp4` | 34.12 s | 2.14 MB | Investigations list → Full Scenario 4 timeline (Turns 1–3, model-selected `get_historical_price`, Turn 5 stall, Attempt 2 requeue & resume, Turn 6 finding, Deterministic policy gate, `operator:Hank` approval) → Agent tool audit |
| `03-final-ledger-and-journal.mp4` | 29.08 s | 1.60 MB | Attention queue clear → Resolved exception → `INV-M-1004` paid → `5ocPWccx…` 1¢ excess → Immutable accounting journal |
| `04-solana-explorer-five-finalized-txs.mp4` | 31.24 s | 1.32 MB | Live Solana Explorer Mainnet verification across all five finalized transactions |

## 21. Mainnet vs Devnet evidence distinction

| Dimension | Mainnet demonstration (Phase 4) | Devnet / Production demo (Phases 0–3.2) |
|---|---|---|
| Network & genesis | `mainnet-beta` (`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`) | `devnet` (`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`) |
| Worker & host | `ledgerhound-mainnet` (`ledgerhound-mainnet.hmarquardt.workers.dev`, `noindex`, no custom domain) | `ledgerhound` (`ledgerhound.elasticbanana.com`, CFLab Analytics Site 13) |
| D1 database | `4e6ef46c-ff9d-47c4-a589-596ac08076ca` | `ece76d9e-6ab6-476f-b6cd-4fd7a61779a8` |
| Policy & merchant | `ledgerhound-mainnet-v1` / `merchant-elastic-banana-mainnet` | `ledgerhound-devnet-v1` / `merchant-elastic-banana-demo` |
| Assets | Genuine Circle USDC (`EPjFWdd5…`) + native SOL | Self-issued Devnet 6-decimal test token + native SOL |
| Evidence directory | `evidence/phase4-mainnet/` (40 files, SHA-256 indexed in `MANIFEST.json`) | `evidence/phase0/` through `evidence/phase3/` |
| Ledger totals | 4 invoices, 5 payments, 2,740¢ valued, 2,739¢ allocated, 1¢ excess | 7 invoices, 12 payments, 301,942¢ valued, 126,322¢ allocated (untouched) |

No Devnet row, token, wallet, or screenshot is mixed into `evidence/phase4-mainnet/`.

## 22. Proposed fund recovery manifest (NOT EXECUTED — awaiting separate owner approval)

Live on-chain balances queried on Solana Mainnet-beta (`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`)
at slots `479,531,501`–`479,531,509` (`2026-12-09T20:29:59Z`). Machine-readable manifest:
`evidence/phase4-mainnet/recovery-manifest.json`. **No recovery transaction has been signed or
broadcast.**

### Exact on-chain balances to recover

| Wallet | Address | Keypair (outside repo, 0600) | Native SOL | USDC ATA | USDC Balance | Recoverable ATA Rent |
|---|---|---|---:|---|---:|---:|
| Merchant receiving | `Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC` | `~/.config/elasticbanana/mainnet/merchant-receiving.json` | `80,000,000` lamports (`0.080000000` SOL) | `B7wxHwfzsNmav1RCeVZWRJZpLfYTJ8JpzDgEXbp6MUyb` | `22,500,000` (`22.50` USDC) | `1,488,440` lamports (`0.001488440` SOL) |
| Payer demo | `2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3` | `~/.config/elasticbanana/mainnet/payer-demo.json` | `8,486,560` lamports (`0.008486560` SOL) | `7o5NmCUbDYjEtBXCd3v3gLg3rd4HXPNqmgLqR5qMT3bS` | `0` (`0.00` USDC) | `1,488,440` lamports (`0.001488440` SOL) |
| **Gross totals** | **2 wallets** | | **`88,486,560` lamports (`0.088486560` SOL)** | **2 SPL Token ATAs** | **`22.50` USDC** | **`2,976,880` lamports (`0.002976880` SOL)** |

Combined gross SOL (liquid + recoverable ATA rent): **`91,463,440` lamports (`0.091463440` SOL)**.

### Safe recovery sequence (3 transactions, 15,000 lamports total base fees)

1. **Step 1 — Merchant USDC transfer + ATA close** (signer: `Ek5fPTgz…`, base fee `5,000` lamports):
   - Check on-chain whether the owner-approved destination `<DEST>` already has a Circle USDC ATA (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`). Only if absent, prepend `CreateAssociatedTokenAccountIdempotent` (funded by `Ek5fPTgz…`; current `getMinimumBalanceForRentExemption(165)` = `754,475` lamports at slot 479,531,501, retained by `<DEST>` as its own ATA rent).
   - `SPL Token TransferChecked`: `22,500,000` minor units (`22.50` USDC, 6 decimals) from `B7wxHwfz…` → `<DEST>` USDC ATA.
   - `SPL Token CloseAccount`: close `B7wxHwfz…` (now 0 USDC), sending `1,488,440` lamports rent directly to `<DEST>`.
   - Wait for `finalized` commitment.
2. **Step 2 — Merchant native SOL sweep** (signer: `Ek5fPTgz…`, base fee `5,000` lamports):
   - Query finalized `getBalance(Ek5fPTgz…)` (`79,995,000` lamports if `<DEST>` already had a USDC ATA) and `getFeeForMessage` (`5,000` lamports), verify 0 token accounts.
   - `SystemProgram.transfer` exact `(balance - fee)` (`79,990,000` lamports if `<DEST>` had a USDC ATA) → `<DEST>`.
   - Leaves `Ek5fPTgz…` at exact `0` lamports (no rent-exempt dust violation). Wait for `finalized`.
3. **Step 3 — Payer empty ATA close + native SOL sweep** (signer: `2SVntN2j…`, base fee `5,000` lamports):
   - Verify `7o5NmCUb…` holds `0` USDC and finalized `getBalance(2SVntN2j…)` = `8,486,560` lamports.
   - `SPL Token CloseAccount`: close `7o5NmCUb…`, sending `1,488,440` lamports rent directly to `<DEST>`.
   - `SystemProgram.transfer` exact `(8,486,560 - 5,000 = 8,481,560)` lamports → `<DEST>`.
   - Leaves `2SVntN2j…` at exact `0` lamports and `0` token accounts. Wait for `finalized`.
   *(If Step 3 is split into separate close + sweep transactions, total recovery fees are `20,000` lamports instead of `15,000` lamports.)*

### Expected net recovered at owner-nominated destination

- **If `<DEST>` already has a Circle USDC ATA (3-tx sequence):**
  - **`22.500000` USDC**
  - **`91,448,440` lamports (`0.091448440` SOL)** (`91,463,440` gross − `15,000` fees)
  - Both demonstration wallets end at **`0` lamports and `0` token accounts**.
- **If `<DEST>` does not yet have a Circle USDC ATA:**
  - **`22.500000` USDC** (in `<DEST>`'s newly created USDC ATA holding `754,475` lamports rent owned by `<DEST>`)
  - **`90,693,965` lamports (`0.090693965` SOL)** liquid SOL (total value at `<DEST>` unchanged except the `15,000` lamports network fees).

### Pre-broadcast safeguards (enforced before any recovery execution)

- Separate explicit owner authorisation specifying the exact Base58 destination address.
- Mainnet genesis check (`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`) and simulation (`simulateTransaction`) prior to signing every transaction; `maxRetries: 0`; finalized confirmation between steps.
- Signing strictly via a local operator utility using `~/.config/elasticbanana/mainnet/*.json`, never inside the Worker.
- Outgoing recovery transfers from `Ek5fPTgz…` are non-credit debits and will not create payment rows in `ledgerhound-mainnet` (`extractTransfers` records incoming credits only). Local keypairs are retained until recovery is verified finalized at `<DEST>`.

## 23. Reproducibility and verification commands

All verification checks are read-only and reproducible:

```bash
# 1. Typecheck and unit/integration test suite (142 tests)
npm run typecheck
npm test

# 2. Live Mainnet accounting conservation and idempotent re-ingestion check
set -a && source ~/.config/elasticbanana/ledgerhound-mainnet.env && set +a
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" https://ledgerhound-mainnet.hmarquardt.workers.dev/api/status | jq .
curl -s -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://ledgerhound-mainnet.hmarquardt.workers.dev/api/ingest | jq .

# 3. Direct D1 inspection of Mainnet accounting & approval tables
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler d1 execute ledgerhound-mainnet --remote -c wrangler.mainnet.jsonc \
  --command "SELECT invoice_number, amount_due_cents, paid_cents, status FROM invoices ORDER BY invoice_number;"

# 4. Re-capture high-resolution Mainnet screenshots and 1080p MP4 walkthroughs
set -a && source ~/.config/elasticbanana/ledgerhound-mainnet.env && set +a
node tools/mainnet-demo/capture-video-evidence.ts

# 5. Verify production Devnet isolation (untouched)
curl -s https://ledgerhound.elasticbanana.com/version.json | jq .
```

## 24. Test results, freeze, and isolation status

| Check | Status |
|---|---|
| `npm run typecheck` | **clean (0 errors)** |
| `npm test` | **142 / 142 passing, 0 failed** |
| Feature freeze | **intact** — zero application runtime code modified during final acceptance |
| Production Devnet (`ledgerhound.elasticbanana.com`) | **untouched** (`devnet`, `ledgerhound-devnet-v1`, 7 invoices / 12 payments / 301,942¢ valued) |
| Other Elastic Banana projects (Dead Reckoning, BananaGate) | **untouched** |
| Deployment gates | **intact** — no unapproved production or custom-domain deployment |
| Fund recovery broadcast | **not executed** — awaiting separate owner approval of manifest & destination address |
| Hackathon submission / social publication | **not authorised and not executed** |





