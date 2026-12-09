#!/usr/bin/env python3
"""Closed-loop Marin Realtime narration synthesizer for LedgerHound.

Uses the proven Dead Reckoning OpenAI GA Realtime WebSocket pipeline
(`wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1`, voice `marin`,
24 kHz PCM16) paired with independent `whisper-1` STT verification, strict
hard budget enforcement ($3.00 cap), SHA-256 caching of verified scenes only,
and automatic recalculation of scene timings from actual verified audio.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import struct
import sys
import wave
from datetime import datetime, timezone
from pathlib import Path

import narration_verifier as nv

ROOT = Path(__file__).resolve().parent.parent
SCENES_PATH = ROOT / "scenes.json"
CONFIG_PATH = ROOT / "narration.config.json"
CACHE_DIR = ROOT / "cache" / "tts"
TIMINGS_PATH = CACHE_DIR / "render-timings.json"
LEDGER_PATH = CACHE_DIR / "cost-ledger.json"


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def pcm16_to_wav(pcm_bytes: bytes, sample_rate: int, out_wav: Path) -> None:
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)


def wav_duration_s(path: Path) -> float:
    with wave.open(str(path), "rb") as wf:
        return wf.getnframes() / float(wf.getframerate())


def trim_silence_wav(path: Path, threshold: int = 180, pad_ms: int = 80) -> float:
    """Trim excessive leading/trailing dead air from Realtime WAV while keeping natural breath."""
    with wave.open(str(path), "rb") as wf:
        params = wf.getparams()
        raw = wf.readframes(wf.getnframes())
    count = len(raw) // 2
    samples = struct.unpack(f"<{count}h", raw)
    start = 0
    for i, s in enumerate(samples):
        if abs(s) > threshold:
            start = i
            break
    end = count
    for i in range(count - 1, -1, -1):
        if abs(samples[i]) > threshold:
            end = i + 1
            break
    pad = int(params.framerate * (pad_ms / 1000.0))
    start = max(0, start - pad)
    end = min(count, end + pad)
    if end <= start + 1000:
        return count / float(params.framerate)
    trimmed = struct.pack(f"<{end - start}h", *samples[start:end])
    with wave.open(str(path), "wb") as wf:
        wf.setparams(params)
        wf.writeframes(trimmed)
    return (end - start) / float(params.framerate)


def build_verbatim_instructions(direction: str, attempt: int, prev_issues: list[str]) -> str:
    base = (
        "You are a professional voice-over narrator recording one scene of a product walkthrough. "
        "Read ONLY the exact text inside <SCRIPT>...</SCRIPT> aloud, word for word, with zero "
        "preamble, zero commentary, zero added words, zero skipped words, and zero substitutions. "
        "Do not say 'Here is the script' or acknowledge instructions. Start immediately with the first word.\n\n"
        f"Delivery direction: {direction}"
    )
    if attempt > 1 and prev_issues:
        fixes = "; ".join(prev_issues[:4])
        base += (
            f"\n\nCRITICAL CORRECTION FOR ATTEMPT {attempt}: "
            f"The previous take had these exact transcription mismatches that MUST be fixed: {fixes}. "
            "Articulate every single word and number crisply and verbatim."
        )
    return base


def estimate_realtime_cost(usage: dict | None, text: str, dur_s: float) -> float:
    # Published OpenAI gpt-realtime-2.1 rates: $4/1M text in, $16/1M text out, $64/1M audio out (~20 audio tok/s)
    if usage:
        in_tok = int(usage.get("input_tokens", 0) or 0)
        out_det = usage.get("output_token_details", {}) or {}
        out_audio = int(out_det.get("audio_tokens", 0) or 0)
        out_text = int(out_det.get("text_tokens", 0) or 0)
        if out_audio == 0:
            out_audio = int(usage.get("output_tokens", 0) or 0)
        cost = (in_tok * 4.0 + out_text * 16.0 + out_audio * 64.0) / 1_000_000.0
        if cost > 0:
            return round(cost, 6)
    est_audio_tok = max(1, int(dur_s * 20))
    est_text_in = max(50, len(text.split()) * 2 + 160)
    return round((est_text_in * 4.0 + est_audio_tok * 64.0) / 1_000_000.0, 6)


async def synthesize_realtime_async(
    model: str, voice: str, instructions: str, text: str, out_wav: Path
) -> dict:
    import websockets

    token = os.environ.get("OPENAI_API_KEY")
    if not token:
        raise RuntimeError("OPENAI_API_KEY is not set.")

    uri = f"wss://api.openai.com/v1/realtime?model={model}"
    headers = {"Authorization": f"Bearer {token}"}
    pcm_chunks: list[bytes] = []
    transcript_parts: list[str] = []
    usage: dict | None = None

    async with websockets.connect(
        uri,
        additional_headers=headers,
        max_size=32 * 1024 * 1024,
        open_timeout=30,
        close_timeout=10,
    ) as ws:
        init_evt = json.loads(await asyncio.wait_for(ws.recv(), timeout=20))
        if init_evt.get("type") == "error":
            raise RuntimeError(f"Realtime session error: {init_evt}")

        await ws.send(
            json.dumps(
                {
                    "type": "session.update",
                    "session": {
                        "type": "realtime",
                        "model": model,
                        "output_modalities": ["audio"],
                        "instructions": instructions,
                        "audio": {
                            "output": {
                                "format": {"type": "audio/pcm", "rate": 24000},
                                "voice": voice,
                            }
                        },
                    },
                }
            )
        )

        while True:
            evt = json.loads(await asyncio.wait_for(ws.recv(), timeout=20))
            etype = evt.get("type")
            if etype == "error":
                raise RuntimeError(f"Realtime session.update error: {evt}")
            if etype == "session.updated":
                break

        await ws.send(
            json.dumps(
                {
                    "type": "conversation.item.create",
                    "item": {
                        "type": "message",
                        "role": "user",
                        "content": [
                            {
                                "type": "input_text",
                                "text": f"Read the following script aloud verbatim:\n<SCRIPT>\n{text}\n</SCRIPT>",
                            }
                        ],
                    },
                }
            )
        )
        await ws.send(
            json.dumps(
                {
                    "type": "response.create",
                    "response": {"output_modalities": ["audio"]},
                }
            )
        )

        while True:
            evt = json.loads(await asyncio.wait_for(ws.recv(), timeout=90))
            etype = evt.get("type")
            if etype == "error":
                raise RuntimeError(f"Realtime response error: {evt}")
            if etype in ("response.output_audio.delta", "response.audio.delta"):
                b64 = evt.get("delta")
                if b64:
                    pcm_chunks.append(base64.b64decode(b64))
            elif etype in ("response.output_audio_transcript.delta", "response.audio_transcript.delta"):
                delta = evt.get("delta")
                if delta:
                    transcript_parts.append(delta)
            elif etype == "response.done":
                resp_obj = evt.get("response", {})
                status = resp_obj.get("status")
                if status and status != "completed":
                    raise RuntimeError(f"Realtime status={status}: {resp_obj.get('status_details')}")
                usage = resp_obj.get("usage")
                break

    pcm_data = b"".join(pcm_chunks)
    if len(pcm_data) < 2000:
        raise RuntimeError(f"Realtime returned unexpectedly short audio ({len(pcm_data)} bytes)")

    pcm16_to_wav(pcm_data, 24000, out_wav)
    return {"usage": usage, "model_transcript": "".join(transcript_parts).strip() or None}


def load_ledger() -> dict:
    if LEDGER_PATH.exists():
        return json.loads(LEDGER_PATH.read_text("utf-8"))
    return {"total_usd": 0.0, "entries": []}


def save_ledger(ledger: dict) -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    ledger["total_usd"] = round(sum(e["cost_usd"] for e in ledger["entries"]), 6)
    LEDGER_PATH.write_text(json.dumps(ledger, indent=2) + "\n", "utf-8")


def main() -> int:
    cfg = json.loads(CONFIG_PATH.read_text("utf-8"))
    if not cfg.get("paid_generation_authorized"):
        print("REFUSING: paid_generation_authorized is false in narration.config.json", file=sys.stderr)
        return 1

    scenes_doc = json.loads(SCENES_PATH.read_text("utf-8"))
    provider_cfg = cfg["providers"]["openai_realtime"]
    model = provider_cfg["model"]
    voice = provider_cfg["voice"]
    direction = cfg["voice_direction"]
    cap_usd = float(cfg.get("budget_cap_usd", 3.0))
    ver_cfg = cfg["verification"]
    max_attempts = int(ver_cfg.get("max_attempts", 3))
    stt_model = str(ver_cfg.get("stt_model", "whisper-1"))

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    ledger = load_ledger()
    rendered_scenes: list[dict] = []

    for sc in scenes_doc["scenes"]:
        sid = sc["id"]
        canonical = sc["narration"]
        tts_text = sc.get("tts_text", canonical)
        key_raw = json.dumps({"provider": "openai_realtime", "model": model, "voice": voice, "text": tts_text, "dir": direction}, sort_keys=True)
        h = hashlib.sha256(key_raw.encode("utf-8")).hexdigest()[:16]
        accepted_wav = CACHE_DIR / f"{sid}-{h}.wav"
        accepted_meta = CACHE_DIR / f"{sid}-{h}.json"

        if accepted_wav.exists() and accepted_meta.exists():
            meta = json.loads(accepted_meta.read_text("utf-8"))
            if meta.get("verified_passed") and meta.get("wav_sha256") == sha256_file(accepted_wav):
                print(f"  [cache] {sid}: verified Marin WAV ({meta['duration_s']:.2f}s, sha={meta['wav_sha256'][:10]})")
                rendered_scenes.append(meta)
                continue

        prev_issues: list[str] = []
        accepted = False
        last_result: dict | None = None

        for attempt in range(1, max_attempts + 1):
            if ledger["total_usd"] + 0.12 > cap_usd:
                raise RuntimeError(f"Budget ceiling ${cap_usd:.2f} reached (spent ${ledger['total_usd']:.4f})")

            tmp_wav = CACHE_DIR / f"{sid}-attempt-{attempt}.wav"
            instructions = build_verbatim_instructions(direction, attempt, prev_issues)
            print(f"  [tts]   {sid} attempt {attempt}/{max_attempts} ({model}/{voice})...")
            rt = asyncio.run(synthesize_realtime_async(model, voice, instructions, tts_text, tmp_wav))
            dur_s = trim_silence_wav(tmp_wav)
            tts_cost = estimate_realtime_cost(rt.get("usage"), tts_text, dur_s)

            ledger["entries"].append({
                "at": datetime.now(timezone.utc).isoformat(),
                "scene": sid,
                "stage": "tts",
                "provider": "openai_realtime",
                "model": model,
                "voice": voice,
                "attempt": attempt,
                "duration_s": round(dur_s, 3),
                "usage": rt.get("usage"),
                "cost_usd": tts_cost,
            })
            save_ledger(ledger)

            whisper_text, stt_cost = nv.transcribe_audio_whisper(tmp_wav, model=stt_model)
            ledger["entries"].append({
                "at": datetime.now(timezone.utc).isoformat(),
                "scene": sid,
                "stage": "stt_verify",
                "provider": "openai",
                "model": stt_model,
                "attempt": attempt,
                "duration_s": round(dur_s, 3),
                "cost_usd": stt_cost,
            })
            save_ledger(ledger)

            check = nv.verify_transcript(canonical, whisper_text, check_tagline=(sid == "scene-07"))
            print(
                f"  [stt]   {sid} attempt {attempt}: dur={dur_s:.2f}s sim={check['similarity']:.4f} "
                f"passed={check['passed']} cost=${tts_cost + stt_cost:.4f}"
            )
            if check["issues"]:
                for iss in check["issues"][:4]:
                    print(f"          issue: {iss}")
            if check["slips"]:
                for sl in check["slips"]:
                    print(f"          slip:  {sl}")

            last_result = {
                "id": sid,
                "index": sc["index"],
                "title": sc["title"],
                "wav": str(accepted_wav.relative_to(ROOT)),
                "duration_s": round(dur_s, 3),
                "attempts": attempt,
                "verified_passed": check["passed"],
                "similarity": check["similarity"],
                "whisper_transcript": whisper_text,
                "model_transcript": rt.get("model_transcript"),
                "issues": check["issues"],
                "slips": check["slips"],
                "provider": "openai_realtime",
                "model": model,
                "voice": voice,
                "stt_model": stt_model,
                "lead_in_s": float(sc.get("lead_in_s", 0.8)),
                "tail_pad_s": float(sc.get("tail_pad_s", 0.9)),
            }

            if check["passed"]:
                tmp_wav.replace(accepted_wav)
                last_result["wav_sha256"] = sha256_file(accepted_wav)
                accepted_meta.write_text(json.dumps(last_result, indent=2) + "\n", "utf-8")
                rendered_scenes.append(last_result)
                accepted = True
                break
            prev_issues = check["issues"] + check["slips"]

        if not accepted:
            print(f"\nHALT: {sid} failed closed-loop verification after {max_attempts} attempts.", file=sys.stderr)
            print(json.dumps(last_result, indent=2), file=sys.stderr)
            return 2

    # Recalculate exact timeline from verified Marin durations, keeping total inside [165, 175]s
    speech_total = sum(s["duration_s"] for s in rendered_scenes)
    pad_total = sum(s["lead_in_s"] + s["tail_pad_s"] for s in rendered_scenes)
    raw_total = speech_total + pad_total
    min_s, max_s = scenes_doc["target_window_s"]
    target_mid = 170.0

    # Gently scale inter-scene padding (never altering speech speed!) if raw_total falls outside [165, 175]
    if raw_total < min_s:
        extra = (target_mid - raw_total)
        # Distribute extra breathing room onto Scene 1 opening title veil, Scene 7 closing card, and gentle inter-scene pads
        rendered_scenes[0]["lead_in_s"] = round(rendered_scenes[0]["lead_in_s"] + extra * 0.25, 3)
        rendered_scenes[-1]["tail_pad_s"] = round(rendered_scenes[-1]["tail_pad_s"] + extra * 0.35, 3)
        per_scene = (extra * 0.40) / len(rendered_scenes)
        for s in rendered_scenes:
            s["tail_pad_s"] = round(s["tail_pad_s"] + per_scene, 3)
    elif raw_total > max_s:
        excess = raw_total - (max_s - 1.5)
        scale = max(0.35, (pad_total - excess) / max(0.1, pad_total))
        for s in rendered_scenes:
            s["lead_in_s"] = round(max(0.35, s["lead_in_s"] * scale), 3)
            s["tail_pad_s"] = round(max(0.40, s["tail_pad_s"] * scale), 3)

    cursor = 0.0
    for s in rendered_scenes:
        s["start_s"] = round(cursor, 3)
        s["speech_start_s"] = round(cursor + s["lead_in_s"], 3)
        s["speech_end_s"] = round(cursor + s["lead_in_s"] + s["duration_s"], 3)
        s["scene_duration_s"] = round(s["lead_in_s"] + s["duration_s"] + s["tail_pad_s"], 3)
        cursor += s["scene_duration_s"]
        s["end_s"] = round(cursor, 3)

    total_s = round(cursor, 3)
    timings = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "provider": "openai_realtime",
        "model": model,
        "voice": voice,
        "stt_model": stt_model,
        "speech_total_s": round(speech_total, 3),
        "total_duration_s": total_s,
        "within_target_window": min_s <= total_s <= max_s,
        "within_absolute_max": total_s <= 180.0,
        "total_cost_usd": ledger["total_usd"],
        "budget_cap_usd": cap_usd,
        "scenes": rendered_scenes,
    }
    TIMINGS_PATH.write_text(json.dumps(timings, indent=2) + "\n", "utf-8")
    print(
        f"\nALL 7 SCENES VERIFIED · speech={speech_total:.2f}s · total={total_s:.2f}s "
        f"(window {min_s}-{max_s}s) · cost=${ledger['total_usd']:.4f} / ${cap_usd:.2f}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
