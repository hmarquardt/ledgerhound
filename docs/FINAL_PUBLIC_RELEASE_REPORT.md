# LedgerHound — Final Public Demonstration Release Report

**Release date:** 2026-12-09 (visual alignment closeout 2026-12-10 UTC)
**Final deployed Worker commit (both Workers):** `86bb3be7ce7eedbc069611092620881db961d9b2` (superseding initial public release `9ea46f0a026bb1f9113247fd5320c30ff3c18d12`)
**Status:** Feature-frozen. Public read-only demonstrations live and verified on both Solana Devnet and Solana Mainnet; fund recovery financially closed; final cinematic video published on YouTube (<https://youtu.be/AWwdxjcfpRA>) and GitHub repository verified public; **hackathon submission and social publication remain owner-gated**.

---

## 1. Verified Public URLs

| Environment | Purpose | Public URLs | Indexing & Analytics |
|---|---|---|---|
| **Primary Site & Devnet Demonstration** (`ledgerhound`) | Product homepage (links prominently to both demonstrations) + read-only Devnet demonstration (test assets, no monetary value) | <https://ledgerhound.elasticbanana.com/><br><https://ledgerhound.elasticbanana.com/demo><br><https://ledgerhound.elasticbanana.com/demo/invoices><br><https://ledgerhound.elasticbanana.com/demo/payments><br><https://ledgerhound.elasticbanana.com/demo/exceptions><br><https://ledgerhound.elasticbanana.com/demo/investigations><br><https://ledgerhound.elasticbanana.com/demo/journal> | Canonical, indexable, CFLab Analytics (`as_Rt4EQBAYVaDaFaTnGjxtWk`) |
| **Completed Mainnet Demonstration** (`ledgerhound-mainnet`) | Isolated historical Solana Mainnet archive (genuine Circle USDC + native SOL, funds recovered, ledger frozen) | <https://ledgerhound-mainnet.hmarquardt.workers.dev/><br><https://ledgerhound-mainnet.hmarquardt.workers.dev/demo><br><https://ledgerhound-mainnet.hmarquardt.workers.dev/demo/invoices><br><https://ledgerhound-mainnet.hmarquardt.workers.dev/demo/payments><br><https://ledgerhound-mainnet.hmarquardt.workers.dev/demo/exceptions><br><https://ledgerhound-mainnet.hmarquardt.workers.dev/demo/investigations><br><https://ledgerhound-mainnet.hmarquardt.workers.dev/demo/journal> | `noindex, nofollow`, zero analytics |

---

## 2. Deployment & Gate Evidence

- **Validation:** `npm run typecheck` clean; **`153/153`** unit and end-to-end snapshot tests passing (`npm test`).
- **Devnet production (`ledgerhound`):**
  - Initial public demo release (`9ea46f0`): GitHub Actions gated CI run [`48433721659`](https://github.com/hmarquardt/ledgerhound/actions/runs/48433721659) (`Validate ✓`, `Deploy (gated) ✓`).
  - Final visual alignment release (`86bb3be`): GitHub Actions gated CI run [`48435887903`](https://github.com/hmarquardt/ledgerhound/actions/runs/48435887903) (`Validate ✓`, `Deploy (gated) ✓`, production & preview WPS smoke tests `✓`).
- **Isolated Mainnet demo (`ledgerhound-mainnet`):**
  - Initial completed-status release (`9ea46f0`): Cloudflare Version `6ddf518b-5a04-43b9-b580-97e953c74674`.
  - Final visual alignment release (`86bb3be`): Deployed with `-c wrangler.mainnet.jsonc --var DEPLOY_COMMIT:86bb3be7ce7eedbc069611092620881db961d9b2` (Cloudflare Version `d9565e0c-1b6d-4e6c-842d-f7e8d05ee6a5`), with `INGEST_ENABLED=0`, `INVESTIGATIONS_ENABLED=0`, `PAYMENT_REQUESTS_DISABLED=1`, `DEMO_STATUS=completed_funds_recovered`, and `crons: []`.

### Visual Alignment Correction & 5-Viewport Browser Geometry Acceptance (`86bb3be`, evidence commit `c8b3282`)

Owner review identified grid-card offsets (`.card + .card { margin-top: 16px }` leaking into `.grid.two`), uneven demonstration card action rows, a `3+1` wrap in *"How to check us"*, tight `10px` separation above *"Three things that never change"*, and SVG connector label overlap in `architectureDiagram()`. Corrections in `src/api/theme.ts`, `src/api/landing.ts`, `src/api/demo.ts`, `src/api/brand.ts`, and `public/architecture.svg` resolved every defect:

- **Before (`9ea46f0`):** `16 / 51` geometry assertions passed (`evidence/phase4-mainnet/visual-alignment/before/geometry-report.json`).
- **After — Live Devnet (`86bb3be`):** **`51 / 51` PASS** across `390, 768, 1024, 1280, 1440px` (`0px` card top/height/action diff, balanced `2×2` at `>=768px`, uniform `16px` mobile gaps, `36px`/`48px` section rhythm, `0` SVG overlaps, `0` overflow; `evidence/phase4-mainnet/visual-alignment/after/geometry-report.json`).
- **After — Live Mainnet (`86bb3be`):** **`51 / 51` PASS** across `390, 768, 1024, 1280, 1440px` (`evidence/phase4-mainnet/visual-alignment/after-mainnet/geometry-report.json`).

### Public Video & Repository Availability (Verified Unauthenticated 2026-12-10)

- **YouTube Demo Video:** <https://youtu.be/AWwdxjcfpRA> — verified `HTTP 200` via unauthenticated YouTube oEmbed (`"LedgerHound — Autonomous Crypto Accounting | CoinGecko × Solana Hackathon"`) and watch URL.
- **GitHub Repository:** <https://github.com/hmarquardt/ledgerhound> — verified `private: false` (`visibility: "public"`) via unauthenticated GitHub REST API.

---

## 3. Unauthenticated Browser Acceptance Results (`1280px` & `390px`)

Executed via `tools/phase4-mainnet/verify-public-demo.ts` in real headless Chrome with zero cookies or credentials:

| Environment | Checks Passed | Layout & Console | Mutation Denial & Retired Pay | D1 Usage Delta During QA | Evidence File |
|---|---|---|---|---|---|
| **Mainnet** (`ledgerhound-mainnet`) | **44 / 44** | `0` overflow (`1280px` & `390px`), `0` console errors, `0` secret/operator leaks, Mainnet Explorer links verified, `completed_funds_recovered` notice verified | `/app` & `/api/*` → `401`, `POST /demo*` → `405`, `/pay/:ref` disabled (no `solana:` URI/QR), `/pay/:ref/qr.svg` → `410` | **Zero** (`api_usage: 1→1`, `model_usage: 6→6`, `rpc_usage: 61→61`, `journal: 20→20`) | `evidence/phase4-mainnet/public-demo-qa-mainnet.json` |
| **Devnet** (`ledgerhound`) | **43 / 43** | `0` overflow (`1280px` & `390px`), `0` console errors, `0` secret/operator leaks, Devnet Explorer links verified, homepage links to both demos verified | `/app` & `/api/*` → `401`, `POST /demo*` → `405`, `/pay/:ref` disabled (no `solana:` URI/QR), `/pay/:ref/qr.svg` → `410` | **Zero** (`api_usage: 4→4`, `model_usage: 43→43`, `rpc_usage: 1474→1474`, `journal: 43→43`) | `evidence/phase3/public-demo-qa-devnet.json` |

---

## 4. Fund Recovery Closeout (Financially Closed)

All Mainnet demonstration funds were recovered sequentially with `finalized` confirmation via `tools/mainnet-demo/recover-mainnet.ts` and recorded in `evidence/phase4-mainnet/recovery-execution.json`:

1. **TX 1** (slot `479,585,041`, fee `5,000` lamports): [`3dE5attE3p45qSymRCU3yxBR5NpZ8WDpaWANKo7hknB4QuWevhJ73imZuJuidxLZiBs3jgZE2pdh5BR7ezxPY2Lx`](https://explorer.solana.com/tx/3dE5attE3p45qSymRCU3yxBR5NpZ8WDpaWANKo7hknB4QuWevhJ73imZuJuidxLZiBs3jgZE2pdh5BR7ezxPY2Lx) — created destination Circle USDC ATA (`754,475` lamports rent), transferred `22.500000 USDC`, and closed merchant ATA recovering `1,488,440` lamports rent to `merchant-receiving`.
2. **TX 2** (slot `479,585,058`, fee `5,000` lamports): [`5XcpTazf6fz1otAhmmDhfkoGmHGFWoU4y8Cbhf7utFRVyB2sUcjCo1JR4o5roUYTVV6XcZCs11tZ3Nvx9Zr26gJv`](https://explorer.solana.com/tx/5XcpTazf6fz1otAhmmDhfkoGmHGFWoU4y8Cbhf7utFRVyB2sUcjCo1JR4o5roUYTVV6XcZCs11tZ3Nvx9Zr26gJv) — closed payer empty USDC ATA (`1,488,440` lamports rent) and consolidated `8,481,560` lamports to `merchant-receiving` (payer retired at `0` lamports, `0` token accounts).
3. **TX 3** (slot `479,585,076`, fee `5,000` lamports): [`5gBD1cnSF3GJf7JrWhrAnG6CApojHzvfN28TEUsKiJTzEQ3Ejfa8jjnN9JV6VbUSZtdAE9WPALNDYjb7u4Jxa7FJ`](https://explorer.solana.com/tx/5gBD1cnSF3GJf7JrWhrAnG6CApojHzvfN28TEUsKiJTzEQ3Ejfa8jjnN9JV6VbUSZtdAE9WPALNDYjb7u4Jxa7FJ) — conventional `SystemProgram.transfer` of `0.090693965 SOL` (`90,693,965` lamports) to owner's Coinbase SOL deposit address (merchant retired at `0` lamports, `0` token accounts).

- **Conservation:** `90,693,965` delivered SOL + `754,475` destination ATA rent + `15,000` fees = `91,463,440` gross lamports (`0.091463440 SOL`), plus `22.500000 USDC`.
- **Owner confirmation (2026-12-09):** Both Coinbase deposits (`22.50 USDC` and `0.090693965 SOL`, displayed as `0.09069396 SOL`) confirmed received and marked Completed. Fund recovery is financially closed.

---

## 5. Preserved Accounting Totals & Cryptographic Integrity

- **Mainnet D1 accounting (unchanged):** `4` invoices, `5` payments, **`2,740¢` valued = `2,739¢` allocated + `1¢` excess + `0¢` unallocated**, `20` journal entries.
- **Devnet D1 accounting (unchanged):** `7` invoices, `12` payments, **`301,942¢` valued = `126,322¢` allocated + `0¢` excess + `175,620¢` unallocated**, `43` journal entries.
- **Verified SHA-256 digests:**
  - `video/out/ledgerhound-demo-final.mp4` (`14,709,134` bytes, `173.503 s`, `-14.00 LUFS` / `-1.48 dBTP`, cinematic mix): `b93fedcaff154032891b0b6e8b1b6bb8da091e055194fd4b3e64773b6927ff7b`
  - `video/captions.srt`: `d161d7a42d9ff7bd12745a895b92b11c90b915a84893105657c8f3bde97ff581`
  - `video/out/thumbnail.png`: `8c4eb9f3ed9af50e6be105d1f2d67eed35f72f4e3fb1f5ec828bf3b62838a868`
  - `video/evidence-lock-manifest.json`: `5994d2cd5b3ccfb0c9745aaa45533a3ddfb328b5acade0de8b7f85d804d4bfc6` (`evidence_check.ts` passed)
  - `evidence/phase4-mainnet/final-mainnet-snapshot.sql`: `6a62f9d72a38802a63deebe9c834a975c5c1ee6ecb79c5de9662593c4a987ac9`
  - `evidence/phase3/final-devnet-snapshot.sql`: `362d40171eda7147e42ea0fdafcb64c46a4757af37837871d61fb2f7aa5272f8`
- **Isolation:** Zero changes made to Dead Reckoning or any sibling Elastic Banana project.
