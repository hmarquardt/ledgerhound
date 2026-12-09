# LedgerHound — Local Video Production Workspace (`video/`)

Isolated, deterministic video production workspace for the **LedgerHound** entry in the CoinGecko × Superteam Solana "Long Tail" Hackathon (**AI Agents track**).

- **Production status:** **Pre-production locked — awaiting owner script approval.** Zero paid narration/TTS API calls have been executed (`paid_generation_authorized: false`).
- **Methodology:** Adopts the deterministic, fail-closed production pattern developed for Dead Reckoning (cryptographic evidence-lock manifest, `scenes.json` single source of truth, closed-loop `whisper-1` STT verification gate, `-14.0 LUFS` / `-1.5 dBTP` loudness mastering, `1920×1080` `30 fps` H.264/AAC `+faststart`), while remaining **100% separate** in assets, brand identity (LedgerHound Warm Ivory `#FAF7F0` & Forest Green `#0F2E22`), narration, soundtrack direction, and configuration.
- **Target runtime:** **`170.0 s`** (`2:50.0`, within `165–175 s` target window and under the 180 s ceiling).

## Workspace Contents

| File | Purpose |
|---|---|
| `SCRIPT.md` | Proposed 7-scene narration script (396 words, ~170.0 s target) + pronunciation checklist |
| `STORYBOARD.md` | Timed shot list (`0:00.0 – 2:50.0`) mapping every scene to captured MP4 clips & Retina PNG stills |
| `EVIDENCE_TO_CLAIM_MAP.md` | Audit table proving every spoken/visual claim traces to a persisted Mainnet (or explicitly labelled Devnet) record |
| `scenes.json` | Machine-readable scene specification, timing windows, overlays, and source paths |
| `narration.config.json` | Locked narrator, closed-loop Whisper STT verification rules, and `-14.0 LUFS` mastering spec (`paid_generation_authorized: false`) |
| `evidence-lock-manifest.json` | SHA-256 lock over `evidence/phase4-mainnet/acceptance-verification.json`, all 4 MP4 recordings, and all 23 PNG screenshots |
| `scripts/evidence_check.ts` | Deterministic fail-closed validator confirming every locked Mainnet asset and accounting figure matches persisted truth |

## Verification Command (Zero Cost, Read-Only)

```bash
node video/scripts/evidence_check.ts
```

## Next Step (Owner-Gated)

1. Owner reviews and approves `video/SCRIPT.md` and `video/STORYBOARD.md` (and confirms narrator preference: OpenAI Realtime `marin`, fallback `cedar`, or human voice drop-in in `video/human-voice/`).
2. Only after explicit owner approval: run closed-loop STT-verified narration synthesis, underscore mastering (`-14.0 LUFS`), deterministic `1920×1080` assembly, caption generation (`captions.srt`), and QA verification.
