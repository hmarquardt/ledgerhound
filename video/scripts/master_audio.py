#!/usr/bin/env python3
"""Master verified Marin narration + three loudness-matched soundtrack mixes,
generate synchronized captions.srt, and write scene-manifest.json.

All three mixes (restrained, moderate, cinematic) share the EXACT same verified
Marin narration track and are loudness-matched via two-pass EBU R128 loudnorm
to -14.0 LUFS / <= -1.5 dBTP.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCENES_PATH = ROOT / "scenes.json"
CONFIG_PATH = ROOT / "narration.config.json"
TIMINGS_PATH = ROOT / "cache" / "tts" / "render-timings.json"
CACHE_DIR = ROOT / "cache"
OUT_DIR = ROOT / "out"
VOICE_MASTER = OUT_DIR / "narration.wav"
METRICS_PATH = CACHE_DIR / "audio-master-metrics.json"
SCENE_MANIFEST_PATH = ROOT / "scene-manifest.json"


def run(cmd: list[str], capture_stderr: bool = False) -> str:
    proc = subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    return proc.stderr if capture_stderr else proc.stdout


def measure_loudness(wav_path: Path) -> dict:
    stderr = run(
        ["ffmpeg", "-hide_banner", "-i", str(wav_path), "-af", "loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json", "-f", "null", "-"],
        capture_stderr=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", stderr, re.DOTALL)
    if not m:
        raise RuntimeError(f"Could not parse loudnorm stats for {wav_path}")
    return json.loads(m.group(0))


def two_pass_loudnorm(src_wav: Path, dst_wav: Path, target_i: float = -14.0, target_tp: float = -1.5, target_lra: float = 7.0) -> dict:
    st = measure_loudness(src_wav)
    af = (
        f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:"
        f"measured_I={st['input_i']}:measured_TP={st['input_tp']}:"
        f"measured_LRA={st['input_lra']}:measured_thresh={st['input_thresh']}:"
        f"offset={st['target_offset']}:linear=true"
    )
    run(["ffmpeg", "-y", "-hide_banner", "-i", str(src_wav), "-af", af, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(dst_wav)])
    ver = measure_loudness(dst_wav)
    return {
        "input_lufs": float(st["input_i"]),
        "output_lufs": float(ver["input_i"]),
        "output_true_peak_dbtp": float(ver["input_tp"]),
        "output_lra_lu": float(ver["input_lra"]),
    }


def fmt_srt(sec: float) -> str:
    ms_total = max(0, int(round(sec * 1000)))
    h = ms_total // 3_600_000
    m = (ms_total % 3_600_000) // 60_000
    s = (ms_total % 60_000) // 1000
    ms = ms_total % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def split_chunks(text: str, max_chars: int = 74) -> list[str]:
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text.strip()) if s.strip()]
    out: list[str] = []
    for sent in sentences:
        if len(sent) <= max_chars:
            out.append(sent)
            continue
        words = sent.split()
        cur: list[str] = []
        for w in words:
            cand = " ".join(cur + [w])
            if len(cand) > max_chars and cur:
                out.append(" ".join(cur))
                cur = [w]
            else:
                cur.append(w)
        if cur:
            out.append(" ".join(cur))
    return out


def build_captions(scenes_doc: dict, timings: dict) -> str:
    by_id = {s["id"]: s for s in scenes_doc["scenes"]}
    cues: list[str] = []
    idx = 1
    for t in timings["scenes"]:
        nar = by_id[t["id"]]["narration"]
        chunks = split_chunks(nar)
        start = float(t["speech_start_s"])
        dur = float(t["duration_s"])
        total_chars = sum(len(c) for c in chunks) or 1
        cur = start
        for c in chunks:
            c_dur = dur * (len(c) / total_chars)
            end = min(float(t["speech_end_s"]), cur + c_dur)
            cues.append(f"{idx}\n{fmt_srt(cur)} --> {fmt_srt(end)}\n{c}\n")
            cur = end
            idx += 1
    return "\n".join(cues) + "\n"


def build_clean_narration(timings: dict) -> dict:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    seg_files: list[Path] = []
    concat_list = CACHE_DIR / "voice-concat.txt"

    for s in timings["scenes"]:
        src = ROOT / s["wav"]
        seg = CACHE_DIR / f"voice-seg-{s['id']}.wav"
        lead_ms = int(round(float(s["lead_in_s"]) * 1000))
        tail_s = float(s["tail_pad_s"])
        # Clean broadcast voice chain: highpass 75 Hz, gentle presence/de-mud, exact lead/tail padding
        af = (
            f"highpass=f=75,equalizer=f=240:t=q:w=1.2:g=-1.5,equalizer=f=3200:t=q:w=1.4:g=1.2,"
            f"adelay={lead_ms}|{lead_ms},apad=pad_dur={tail_s:.3f}"
        )
        run(["ffmpeg", "-y", "-hide_banner", "-i", str(src), "-af", af, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(seg)])
        seg_files.append(seg)

    concat_list.write_text("\n".join(f"file '{p.resolve()}'" for p in seg_files) + "\n", "utf-8")
    raw_voice = CACHE_DIR / "voice-concat-raw.wav"
    run(["ffmpeg", "-y", "-hide_banner", "-f", "concat", "-safe", "0", "-i", str(concat_list), "-c:a", "pcm_s16le", str(raw_voice)])
    metrics = two_pass_loudnorm(raw_voice, VOICE_MASTER, target_i=-14.0, target_tp=-1.5, target_lra=7.0)
    return metrics


def mix_preset(name: str, preset: dict, target_i: float, target_tp: float, target_lra: float) -> dict:
    underscore = CACHE_DIR / f"underscore-{preset['music_variant']}.wav"
    pre_mix = CACHE_DIR / f"premix-{name}.wav"
    final_mix = CACHE_DIR / f"master-{name}.wav"
    out_wav = OUT_DIR / f"audio-mix-{name}.wav"

    base_db = float(preset["base_gain_db"])
    eq_hz = int(preset["speech_pocket_eq_hz"])
    eq_db = float(preset["speech_pocket_eq_db"])
    thresh = float(preset["duck_threshold"])
    ratio = float(preset["duck_ratio"])
    attack = int(preset["duck_attack_ms"])
    release = int(preset["duck_release_ms"])

    # Sidechain-duck the music bed using Marin's voice, carve the 2.4 kHz vocal pocket, then sum cleanly
    fc = (
        f"[0:a]asplit=2[v_sc][v_main];"
        f"[1:a]volume={base_db}dB,equalizer=f={eq_hz}:t=q:w=1.4:g={eq_db}[m_bed];"
        f"[m_bed][v_sc]sidechaincompress=threshold={thresh}:ratio={ratio}:attack={attack}:release={release}:makeup=1[m_ducked];"
        f"[v_main][m_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]"
    )
    run([
        "ffmpeg", "-y", "-hide_banner",
        "-i", str(VOICE_MASTER),
        "-i", str(underscore),
        "-filter_complex", fc,
        "-map", "[mixed]",
        "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
        str(pre_mix),
    ])
    metrics = two_pass_loudnorm(pre_mix, final_mix, target_i=target_i, target_tp=target_tp, target_lra=target_lra)
    shutil.copy2(final_mix, out_wav)
    return {
        "preset": name,
        "label": preset["label"],
        "base_gain_db": base_db,
        "master_wav": str(final_mix.relative_to(ROOT)),
        "out_wav": str(out_wav.relative_to(ROOT)),
        **metrics,
    }


def main() -> int:
    scenes_doc = json.loads(SCENES_PATH.read_text("utf-8"))
    cfg = json.loads(CONFIG_PATH.read_text("utf-8"))
    timings = json.loads(TIMINGS_PATH.read_text("utf-8"))

    print("Mastering clean Marin narration (-14.0 LUFS / -1.5 dBTP)...")
    voice_metrics = build_clean_narration(timings)
    print(f"  [voice] output={voice_metrics['output_lufs']:.2f} LUFS · peak={voice_metrics['output_true_peak_dbtp']:.2f} dBTP")

    srt_text = build_captions(scenes_doc, timings)
    (OUT_DIR / "captions.srt").write_text(srt_text, "utf-8")
    (ROOT / "captions.srt").write_text(srt_text, "utf-8")
    print(f"  [srt]   wrote video/captions.srt ({srt_text.count('-->')} cues)")

    st_cfg = cfg["soundtrack"]
    target_i = float(st_cfg["target_integrated_lufs"])
    target_tp = float(st_cfg["target_true_peak_dbtp"])
    target_lra = float(st_cfg["target_lra_lu"])

    mixes: dict[str, dict] = {}
    for name in ("restrained", "moderate", "cinematic"):
        m = mix_preset(name, st_cfg["presets"][name], target_i, target_tp, target_lra)
        mixes[name] = m
        print(f"  [mix]   {name:10s} output={m['output_lufs']:.2f} LUFS · peak={m['output_true_peak_dbtp']:.2f} dBTP · LRA={m['output_lra_lu']:.2f} LU")

    metrics_doc = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "voice_master": voice_metrics,
        "mixes": mixes,
    }
    METRICS_PATH.write_text(json.dumps(metrics_doc, indent=2) + "\n", "utf-8")

    # Emit authoritative scene-manifest.json combining scenes, verified timings, and audio metrics
    by_id = {s["id"]: s for s in scenes_doc["scenes"]}
    manifest_scenes = []
    for t in timings["scenes"]:
        sc = by_id[t["id"]]
        manifest_scenes.append({**sc, **t})
    manifest = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "project": scenes_doc["project"],
        "tagline": scenes_doc["tagline"],
        "total_duration_s": timings["total_duration_s"],
        "speech_total_s": timings["speech_total_s"],
        "within_target_window": timings["within_target_window"],
        "within_absolute_max": timings["within_absolute_max"],
        "narrator": {"provider": timings["provider"], "model": timings["model"], "voice": timings["voice"], "stt_model": timings["stt_model"]},
        "total_tts_stt_cost_usd": timings["total_cost_usd"],
        "audio_metrics": metrics_doc,
        "scenes": manifest_scenes,
    }
    SCENE_MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(f"Wrote video/scene-manifest.json ({timings['total_duration_s']:.2f}s total).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
