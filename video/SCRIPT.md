# LedgerHound — Approved Production Narration Script (`SCRIPT.md`)

- **Status:** Owner-authorized production script (business-owner narrative, aligned with Mainnet evidence lock).
- **Primary Narrator:** OpenAI Realtime `gpt-realtime-2.1` / **`marin`** (closed-loop `whisper-1` verified).
- **Target Runtime:** `165–175 s` (absolute max `180 s`; exact scene timings recalculated from verified Marin audio).
- **Word Count:** `387` words across 7 scenes.

---

## Scene 1 — Accepting Crypto Shouldn't Break Your Books

> Getting paid in crypto is easy. Reconciling those payments against dollar invoices is where small businesses lose hours or make costly mistakes. LedgerHound watches payments land in your own Solana wallet, values them in dollars, matches invoices, and explains every decision without touching your funds.

## Scene 2 — Exact and Partial USDC Payments on Mainnet

> Everything here is live from an isolated Solana Mainnet demonstration with finalized payments. Invoice one thousand one settles automatically from an exact ten-dollar Circle USDC transfer, verified by token mint address rather than ticker symbol. Invoice one thousand two arrives in two USDC payments — seven dollars fifty, then five dollars — moving cleanly from partial to paid.

## Scene 3 — Dollar Valuation for Native SOL via CoinGecko

> When a customer pays a dollar invoice in native SOL, you need its exact dollar value when it landed. For invoice one thousand three, LedgerHound pulls historical CoinGecko pricing at block time — sixty-one dollars and eighteen cents per SOL — settling three dollars and six cents with price evidence attached.

## Scene 4 — Unlabeled Payments, Investigation & Durable Recovery

> Then comes the payment every business dreads: zero point zero three SOL arrives with no reference and no memo. LedgerHound refuses to guess and opens a read-only investigation. Claude Sonnet five point five reviews open invoices, checks settlement rules, and calls CoinGecko's historical pricing tool on its own. When attempt one was interrupted after five turns, LedgerHound resumed from saved progress on attempt two — finishing in six turns for eleven cents in AI inference.

## Scene 5 — Policy Check and Merchant Sign-Off

> The AI agent can never edit your books. Its recommendation passes through a deterministic policy check that recomputes the credit — one dollar eighty-three to invoice one thousand four — and requires human approval. The business owner reviews the evidence and approves inside the workspace, settling invoice one thousand four while tracking the extra one cent separately as overpayment.

## Scene 6 — Auditable Journal, Conservation & On-Chain Proof

> Every step lands in an auditable accounting journal linking chain records, CoinGecko prices, policy checks, and the owner's approval note. Your books balance to the cent: twenty-seven dollars forty received equals twenty-seven dollars thirty-nine allocated, one cent overpayment, and zero unallocated. Re-checking the wallet creates zero duplicates, and all five transactions are finalized on Solana Explorer for twenty-five thousand lamports — fractions of a cent — in blockchain transaction fees.

## Scene 7 — Closing

> Built on Cloudflare Workers with a public Devnet demo and verified Mainnet proof, LedgerHound turns crypto payments into clean small-business bookkeeping. You run your business. We'll follow the money.
