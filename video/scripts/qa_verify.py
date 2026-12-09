#!/usr/bin/env python3
"""Deterministic technical QA & cost report generator for LedgerHound video previews."""

from __future__ import annotations

import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "out"
MANIFEST_PATH = ROOT / "scene-manifest.json"
LEDGER_PATH = ROOT / "cache" / "tts" / "cost-ledger.json"
RENDER_MANIFEST_PATH = OUT_DIR / "render-manifest.json"
QA_REPORT_PATH = OUT_DIR / "qa-report.json"
COST_REPORT_PATH = OUT_DIR / "cost-report.json"


def ffprobe_json(path: Path) -> dict:
    proc = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
        check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    return json.loads(proc.stdout)


def measure_mp4_loudness(path: Path) -> dict:
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", str(path), "-af", "loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json", "-f", "null", "-"],
        check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", proc.stderr, re.DOTALL)
    if not m:
        raise RuntimeError(f"Could not measure loudness for {path}")
    raw = json.loads(m.group(0))
    return {
        "integrated_lufs": float(raw["input_i"]),
        "true_peak_dbtp": float(raw["input_tp"]),
        "lra_lu": float(raw["input_lra"]),
    }


def main() -> int:
    manifest = json.loads(MANIFEST_PATH.read_text("utf-8"))
    ledger = json.loads(LEDGER_PATH.read_text("utf-8"))
    render_manifest = json.loads(RENDER_MANIFEST_PATH.read_text("utf-8"))

    checks: list[dict] = []
    def record(name: str, ok: bool, detail: str) -> None:
        checks.append({"check": name, "ok": ok, "detail": detail})
        print(f"  {'PASS' if ok else 'FAIL'}  {name}: {detail}")

    # 1. Closed-loop narration verification across all 7 scenes
    all_verified = all(s.get("verified_passed") and s.get("similarity") == 1.0 for s in manifest["scenes"])
    record("narration-stt-verified", all_verified, f"{sum(1 for s in manifest['scenes'] if s.get('verified_passed'))}/7 scenes sim=1.0000")

    # 2. Duration window
    dur = float(manifest["total_duration_s"])
    record("runtime-target-window", 165.0 <= dur <= 175.0, f"{dur:.2f}s (target 165-175s, max 180s)")
    record("runtime-absolute-max", dur <= 180.0, f"{dur:.2f}s <= 180.0s")

    # 3. Budget cap
    total_cost = float(ledger["total_usd"])
    record("budget-cap", total_cost <= 3.0, f"${total_cost:.4f} / $3.00 ceiling")

    # 4. Subtitle file
    srt = ROOT / "captions.srt"
    srt_cues = srt.read_text("utf-8").count("-->") if srt.exists() else 0
    record("captions-srt", srt.exists() and srt_cues >= 14, f"{srt_cues} synchronized cues")

    # 5. Probe all 3 review previews
    preview_qa: list[dict] = []
    durations: list[float] = []
    for p in render_manifest["previews"]:
        mp4 = ROOT / p["file"]
        probe = ffprobe_json(mp4)
        v = next((s for s in probe["streams"] if s["codec_type"] == "video"), None)
        a = next((s for s in probe["streams"] if s["codec_type"] == "audio"), None)
        sub = next((s for s in probe["streams"] if s["codec_type"] == "subtitle"), None)
        mp4_dur = float(probe["format"]["duration"])
        durations.append(mp4_dur)
        loud = measure_mp4_loudness(mp4)

        v_ok = bool(v and v["codec_name"] == "h264" and int(v["width"]) == 1920 and int(v["height"]) == 1080 and v["pix_fmt"] == "yuv420p" and v["r_frame_rate"] == "30/1")
        a_ok = bool(a and a["codec_name"] == "aac" and int(a["sample_rate"]) == 48000 and int(a["channels"]) == 2)
        s_ok = bool(sub and sub["codec_name"] == "mov_text")
        l_ok = (-14.5 <= loud["integrated_lufs"] <= -13.5) and (loud["true_peak_dbtp"] <= -1.0)
        d_ok = 165.0 <= mp4_dur <= 175.0

        record(f"preview-{p['mix']}-video", v_ok, f"{v['codec_name']} {v['width']}x{v['height']} {v['pix_fmt']} {v['r_frame_rate']}" if v else "missing")
        record(f"preview-{p['mix']}-audio", a_ok, f"{a['codec_name']} {a['sample_rate']}Hz {a['channels']}ch" if a else "missing")
        record(f"preview-{p['mix']}-subtitles", s_ok, f"{sub['codec_name']}" if sub else "missing")
        record(f"preview-{p['mix']}-loudness", l_ok, f"{loud['integrated_lufs']:.2f} LUFS · {loud['true_peak_dbtp']:.2f} dBTP · LRA {loud['lra_lu']:.2f} LU")
        record(f"preview-{p['mix']}-duration", d_ok, f"{mp4_dur:.2f}s")

        preview_qa.append({
            "mix": p["mix"],
            "file": p["file"],
            "bytes": p["bytes"],
            "sha256": p["sha256"],
            "duration_s": round(mp4_dur, 3),
            "video": {"codec": v["codec_name"], "width": int(v["width"]), "height": int(v["height"]), "pix_fmt": v["pix_fmt"], "fps": v["r_frame_rate"]} if v else None,
            "audio": {"codec": a["codec_name"], "sample_rate": int(a["sample_rate"]), "channels": int(a["channels"])} if a else None,
            "subtitle_codec": sub["codec_name"] if sub else None,
            "loudness": loud,
        })

    parity_ok = len(durations) == 3 and (max(durations) - min(durations)) <= 0.10
    record("preview-duration-parity", parity_ok, f"spread={max(durations) - min(durations):.3f}s across 3 mixes")

    tts_spend = round(sum(e["cost_usd"] for e in ledger["entries"] if e["stage"] == "tts"), 6)
    stt_spend = round(sum(e["cost_usd"] for e in ledger["entries"] if e["stage"] == "stt_verify"), 6)
    cost_report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "budget_cap_usd": 3.0,
        "total_video_production_cost_usd": round(total_cost, 6),
        "headroom_remaining_usd": round(3.0 - total_cost, 6),
        "breakdown": {
            "openai_realtime_marin_tts_usd": tts_spend,
            "openai_whisper_stt_verification_usd": stt_spend,
            "underscore_synthesis_usd": 0.0,
            "ffmpeg_chrome_rendering_usd": 0.0,
        },
        "tts_attempts": sum(1 for e in ledger["entries"] if e["stage"] == "tts"),
        "stt_verifications": sum(1 for e in ledger["entries"] if e["stage"] == "stt_verify"),
        "entries": ledger["entries"],
    }
    COST_REPORT_PATH.write_text(json.dumps(cost_report, indent=2) + "\n", "utf-8")

    failures = [c for c in checks if not c["ok"]]
    qa_report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "passed": len(failures) == 0,
        "checks_passed": len(checks) - len(failures),
        "checks_total": len(checks),
        "total_duration_s": manifest["total_duration_s"],
        "checks": checks,
        "previews": preview_qa,
    }
    QA_REPORT_PATH.write_text(json.dumps(qa_report, indent=2) + "\n", "utf-8")

    print(f"\nQA RESULT: {qa_report['checks_passed']}/{qa_report['checks_total']} checks passed · cost=${total_cost:.4f} / $3.00")
    return 0 if len(failures) == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
