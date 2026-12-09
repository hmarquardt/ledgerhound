# LedgerHound — Proposed Narration Script (`SCRIPT.md`)

- **Status:** **Proposed — awaiting owner script approval.** Zero paid TTS/STT API calls have been run.
- **Target Runtime:** **`170.0 s`** (`2:50.0`, inside the **`165–175 s`** target window and under the 180 s hackathon ceiling)
- **Word Count:** `396` words across 7 scenes (~153 WPM natural documentary pacing = `~155.2 s` spoken + `14.8 s` structured scene lead-in/tail pauses = **`170.0 s`**)
- **Tone:** Grounded small-business accounting clarity — calm, precise, non-promotional, zero speculative-trading language.

---

## Scene 1 — The Paperwork Problem & Noncustodial Promise (`0:00.0 – 0:20.0`, `20.0 s`, 44 words)

> Accepting crypto is easy; doing the accounting afterward is where small businesses get burned. LedgerHound watches payments land in a merchant's own Solana wallet, values them at block time, reconciles dollar invoices, and explains every decision with proof — without ever holding keys or moving funds.

## Scene 2 — Deterministic USDC Settlement on Mainnet (`0:20.0 – 0:46.0`, `26.0 s`, 60 words)

> Everything you are seeing comes from an isolated Solana Mainnet demonstration with real finalized transfers. Invoice one thousand one settles cleanly from an exact ten-dollar Circle USDC transfer, verified by mint address rather than symbol. Invoice one thousand two arrives in two separate USDC payments — seven dollars fifty, then five dollars — automatically advancing from partial to paid using integer-only arithmetic.

## Scene 3 — Historical CoinGecko Valuation for Native SOL (`0:46.0 – 1:10.0`, `24.0 s`, 56 words)

> When a customer pays a dollar invoice in native SOL, CoinGecko data becomes the spine of the ledger. For invoice one thousand three, LedgerHound queries CoinGecko's historical range endpoint around the finalized block timestamp, captures sixty-one dollars and eighteen cents per SOL, and settles three dollars and six cents — persisting the exact price timestamp, skew, and sample evidence.

## Scene 4 — Unreferenced Payment, Autonomous Investigation & Recovery (`1:10.0 – 1:42.0`, `32.0 s`, 75 words)

> Now the hard case: zero point zero three SOL arrives with no reference and no memo. LedgerHound refuses to guess and opens an autonomous investigation. Using strictly read-only tools, Claude Sonnet five point five inspects candidate invoices, evaluates settlement policy, and chooses CoinGecko's historical price tool on its own to verify market context. When the isolate stalled after turn five, durable state resumed on attempt two, finishing in six turns for eleven cents.

## Scene 5 — Deterministic Policy Gate & Actual Merchant Approval (`1:42.0 – 2:08.0`, `26.0 s`, 60 words)

> The model can never write to the ledger. Its finding passes through a deterministic policy gate that recomputes the credit from scratch — one dollar eighty-three to invoice one thousand four — and mandates human sign-off. The merchant personally reviews the evidence and approves through the workspace interface, settling invoice one thousand four while recording the extra one cent separately as overpayment excess.

## Scene 6 — Accounting Conservation & Solana Explorer Proof (`2:08.0 – 2:34.0`, `26.0 s`, 61 words)

> Every step lands in an immutable accounting journal linking transaction digests, CoinGecko captures, policy checks, and the merchant's approval note. Conservation holds to the cent: twenty-seven dollars forty received equals twenty-seven dollars thirty-nine allocated, one cent excess, and zero unallocated. Re-ingestion produces zero duplicates, and all five transactions are independently finalized on Solana Explorer for twenty-five thousand lamports in total network fees.

## Scene 7 — Closing (`2:34.0 – 2:50.0`, `16.0 s`, 32 words)

> Built on Cloudflare Workers and D1 with a public read-only Devnet demo and verified Mainnet proof, LedgerHound brings honest bookkeeping to Solana businesses. You run your business. LedgerHound follows the money.

---

## Pronunciation & Closed-Loop Verification Checklist

When approved for synthesis, Whisper STT verification (`whisper-1`, max 3 attempts per scene, zero omissions/insertions/substitutions) will enforce exact rendering of:

- `LedgerHound`, `Solana`, `Mainnet`, `Devnet`, `Circle USDC`, `CoinGecko`, `Claude Sonnet five point five`, `Cloudflare Workers`, `D1`, `lamports`
- Exact figures: `ten-dollar`, `seven dollars fifty`, `five dollars`, `sixty-one dollars and eighteen cents`, `three dollars and six cents`, `zero point zero three SOL`, `turn five`, `attempt two`, `six turns`, `eleven cents`, `one dollar eighty-three`, `one cent`, `twenty-seven dollars forty`, `twenty-seven dollars thirty-nine`, `twenty-five thousand lamports`
- Exact closing tagline sentences: `"You run your business."` and `"LedgerHound follows the money."`
