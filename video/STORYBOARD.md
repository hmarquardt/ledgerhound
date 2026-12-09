# LedgerHound — Final Synchronized Storyboard (`STORYBOARD.md`)

- **Format:** `1920×1080`, `30 fps`, H.264 High@L4.1 (`yuv420p`, `bt709`), AAC `192 kbps` (`48 kHz` stereo), soft-muxed `mov_text` + burned-in synchronized captions, `+faststart`
- **Measured Runtime:** **`173.50 s`** (`2:53.50`, squarely inside `165–175 s` target window and under `180 s` ceiling) — recalculated from closed-loop `whisper-1` verified **Marin** (`gpt-realtime-2.1`) audio (`7/7` scenes `sim=1.0000`)
- **Loudness-Matched Review Previews (identical video + Marin narration, `-14.00 LUFS` / `-1.50 dBTP`):**
  - `video/out/ledgerhound-preview-restrained.mp4`
  - `video/out/ledgerhound-preview-moderate.mp4`
  - `video/out/ledgerhound-preview-cinematic.mp4`
- **Visual Identity:** LedgerHound Warm Ivory & Forest Green (`#FAF7F0` canvas, `#FFFFFF` cards, `#0F2E22` / `#1B4D38` forest chrome, `#B7791F` accent bar, system sans + monospace accounting figures)
- **Footage Provenance:** 100% authentic post-approval Mainnet-beta captures locked in `video/evidence-lock-manifest.json` (checkpoint `2c555d4`).

| Scene | Verified Marin Timecode | Dur | Speech | Visual Assets | Overlays & Callouts |
|---|---|---:|---:|---|---|
| **1. Accepting Crypto Shouldn't Break Your Books** | `0:00.00 – 0:21.91` | `21.91 s` | `20.10 s` | `title-card.png` → `01-mainnet-dashboard-and-settlements.mp4` (`0:00–0:07.8`) → `01-mainnet-dashboard.png` (scroll) | Opening Title Card · Chapter `01 · THE PROBLEM` · Lower Third (`Crypto Bookkeeping Without Custody`) · Callout (`NONCUSTODIAL BY DESIGN`) |
| **2. Exact and Partial USDC Payments on Mainnet** | `0:21.91 – 0:48.67` | `26.76 s` | `25.82 s` | `01-mainnet-dashboard-and-settlements.mp4` (`0:08–0:16`) + `03-invoice-exact-usdc-INV-M-1001.png`, `04-payment-exact-usdc-2rUNGfbL.png`, `05-invoice-partial-complete-INV-M-1002.png` | Chapter `02 · MAINNET SETTLEMENT` · Lower Third (`Exact & Two-Part Invoice Settlement`) · Callout (`EXACT TOKEN IDENTITY`) |
| **3. Dollar Valuation for Native SOL via CoinGecko** | `0:48.67 – 1:09.87` | `21.20 s` | `20.27 s` | `01-mainnet-dashboard-and-settlements.mp4` (`0:21–0:28.2`) + `06-invoice-sol-coingecko-INV-M-1003.png`, `07-payment-sol-coingecko-EKVFas5M.png` (scroll) | Chapter `03 · COINGECKO VALUATION` · Lower Third (`Block-Time Dollar Valuation for Native SOL`) · Callout (`PRICE EVIDENCE ATTACHED`) |
| **4. Unlabeled Payments, Investigation & Durable Recovery** | `1:09.87 – 1:41.70` | `31.82 s` | `30.89 s` | `02-autonomous-investigation-recovery-approval.mp4` (`0:00–0:14`) + `12-investigation-pricing-and-recovery.png`, `14-agent-tools-audit.png` (scroll) | Chapter `04 · AUTONOMOUS INVESTIGATION` · Lower Third (`Refusal to Guess, Market Check & Durable Recovery`) · Callout (`DURABLE RECOVERY · $0.1118 AI INFERENCE`) |
| **5. Policy Check and Merchant Sign-Off** | `1:41.70 – 2:05.94` | `24.24 s` | `23.31 s` | `13b-investigation-recovery-and-policy-gate.png`, `13-investigation-gate-and-approval.png`, `08-invoice-approved-INV-M-1004.png`, `09-payment-unreferenced-sol-5ocPWccx.png` (scroll) | Chapter `05 · OWNER AUTHORITY` · Lower Third (`Agent Proposes · Rules Verify · Business Owner Decides`) · Callout (`EXPLICIT OVERPAYMENT TRACKING`) |
| **6. Auditable Journal, Conservation & On-Chain Proof** | `2:05.94 – 2:39.29` | `33.35 s` | `32.42 s` | `03-final-ledger-and-journal.mp4` (`0:17–0:26`) + all five live Solana Explorer finalized Mainnet stills `18-explorer-tx1…png` – `22-explorer-tx4…png` | Chapter `06 · AUDITABLE BOOKS` · Lower Third (`$27.40 Received = $27.39 Allocated + $0.01 Overpayment`) · Callout (`COST BREAKDOWN · ZERO DUPLICATES`) |
| **7. Closing — LedgerHound** | `2:39.29 – 2:53.50` | `14.21 s` | `12.13 s` | `15-attention-queue-clear.png` (`4.0 s`) → Architectural `closing-card.png` (`10.2 s`) | Deep forest + warm ivory closing card · Exact tagline `"You run your business. We'll follow the money."` |
