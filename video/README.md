# LedgerHound — Local Video Production Workspace (`video/`)

Isolated, deterministic video production workspace for the **LedgerHound** entry in the CoinGecko × Superteam Solana "Long Tail" Hackathon (**AI Agents track**).

- **Production status:** **Three loudness-matched 1080p review previews rendered — awaiting owner soundtrack selection and final video approval.**
- **Methodology:** Reuses Dead Reckoning's deterministic, fail-closed pipeline (cryptographic evidence-lock manifest, `scenes.json` single source of truth, OpenAI Realtime `gpt-realtime-2.1` / `marin` paired with independent `whisper-1` closed-loop STT verification, two-pass `-14.0 LUFS` / `-1.5 dBTP` mastering, deterministic `1920×1080` `30 fps` H.264/AAC rendering) with **100% separate** LedgerHound assets, warm-ivory/forest-green identity (`#FAF7F0` / `#0F2E22`), business-owner narrative, and original F-major9 acoustic-ledger underscores.

## Pipeline Commands

```bash
node video/scripts/evidence_check.ts          # Fail-closed SHA-256 lock check over Mainnet assets
python3 video/scripts/tts_engine.py           # Marin Realtime synthesis + closed-loop Whisper verification (cached)
python3 video/scripts/generate_underscore.py  # Synthesize restrained, moderate & cinematic original underscores
python3 video/scripts/master_audio.py         # -14.0 LUFS / -1.5 dBTP mastering + synchronized captions.srt
node video/scripts/render_previews.ts         # Deterministic 1920x1080 30fps H.264/AAC assembly (3 mixes)
python3 video/scripts/qa_verify.py            # Technical QA + cost report
```

## Review Previews (`video/out/`, git-ignored binaries)

All three previews share the **exact same verified Marin narration** and **frame-for-frame identical `1920×1080` `30 fps` video**, loudness-matched to `-14.0 LUFS` / `-1.5 dBTP`:

1. `video/out/ledgerhound-preview-restrained.mp4` — subtle warm studio cushion
2. `video/out/ledgerhound-preview-moderate.mp4` — balanced acoustic-ledger pulse
3. `video/out/ledgerhound-preview-cinematic.mp4` — richer harmonic arc & warm closing swell
