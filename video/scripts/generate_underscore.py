#!/usr/bin/env python3
"""Generate three original warm acoustic-ledger underscore variants for LedgerHound.

100% original procedural composition (MIT / CC0, zero third-party samples or
external Python dependencies; pure Python stdlib + FFmpeg).

Key & character: Warm F-major9 / D-minor9 acoustic-studio harmony (completely
distinct from Dead Reckoning's D-Dorian dark observatory bed), aligned to
LedgerHound's 7-scene business-owner arc:
  - restrained: ultra-subtle warm pad cushion, zero pulse
  - moderate:   warm pad + gentle felt-piano ledger pulse on scene beats
  - cinematic:  evolving stereo harmonics, soft bass anchor, and warm Fmaj9 closing swell

Each variant is normalized to -24.0 LUFS reference loudness at 48 kHz stereo PCM
so master_audio.py mix presets behave deterministically.
"""

from __future__ import annotations

import array
import json
import math
import re
import subprocess
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TIMINGS_PATH = ROOT / "cache" / "tts" / "render-timings.json"
CACHE_DIR = ROOT / "cache"
SR = 24000
REFERENCE_LUFS = -24.0

# Scene-by-scene relative musical arc (dB)
SCENE_ARC_DB = {
    "scene-01": 1.8,   # Warm inviting opening
    "scene-02": 0.0,   # Clean settled USDC ledger rhythm
    "scene-03": -0.6,  # Focused CoinGecko pricing section
    "scene-04": -1.0,  # Restrained under denser investigation narration
    "scene-05": 1.2,   # Confident harmonic lift for policy gate & owner approval
    "scene-06": 0.4,   # Grounded resolution over journal & Solana Explorer
    "scene-07": 2.4,   # Satisfying warm Fmaj9 tagline bloom & gentle tail fade
}

# Warm Fmaj9 -> Dm9 -> Bbmaj7 -> C6 chord progression (Hz)
CHORDS = [
    (174.61, 220.00, 261.63, 329.63, 392.00),  # Fmaj9  (F3 A3 C4 E4 G4)
    (146.83, 220.00, 261.63, 329.63, 349.23),  # Dm9    (D3 A3 C4 E4 F4)
    (116.54, 174.61, 220.00, 293.66, 349.23),  # Bbmaj7 (Bb2 F3 A3 D4 F4)
    (130.81, 196.00, 220.00, 261.63, 329.63),  # C6     (C3 G3 A3 C4 E4)
]

CLOSING_CHORD = (174.61, 220.00, 261.63, 329.63, 392.00, 523.25)  # Warm Fmaj9 + C5


def db_to_lin(db: float) -> float:
    return 10.0 ** (db / 20.0)


def scene_gain_at(t: float, windows: list[dict], xfade_s: float = 1.8) -> float:
    if not windows:
        return 1.0
    idx = 0
    for k, w in enumerate(windows):
        if t >= w["start_s"]:
            idx = k
    cur = windows[idx]
    g = db_to_lin(cur["gain_db"])
    if idx + 1 < len(windows):
        nxt = windows[idx + 1]
        dist = nxt["start_s"] - t
        if 0.0 <= dist < xfade_s:
            alpha = 0.5 * (1.0 - math.cos(math.pi * (1.0 - dist / xfade_s)))
            g = g * (1.0 - alpha) + db_to_lin(nxt["gain_db"]) * alpha
    return g


def synth_variant(variant: str, duration_s: float, windows: list[dict], out_wav: Path) -> None:
    n_samples = int(round(duration_s * SR))
    buf = array.array("h", [0] * (n_samples * 2))

    closing_start = windows[-1]["start_s"] if windows else duration_s * 0.90
    chord_len = 8.0
    pulse_interval = 2.0 if variant == "moderate" else 1.5 if variant == "cinematic" else 0.0

    # Variant character parameters
    pad_richness = 0.20 if variant == "restrained" else 0.35 if variant == "moderate" else 0.55
    pulse_gain = 0.0 if variant == "restrained" else 0.14 if variant == "moderate" else 0.22
    bass_gain = 0.10 if variant == "restrained" else 0.16 if variant == "moderate" else 0.26
    shimmer_gain = 0.0 if variant == "restrained" else 0.05 if variant == "moderate" else 0.13
    arc_scale = 0.65 if variant == "restrained" else 1.0 if variant == "moderate" else 1.35

    two_pi = 2.0 * math.pi
    inv_sr = 1.0 / SR

    for i in range(n_samples):
        t = i * inv_sr
        # Smooth fade-in (1.6s) and fade-out (2.6s)
        env = 1.0
        if t < 1.6:
            env *= 0.5 * (1.0 - math.cos(math.pi * (t / 1.6)))
        if t > duration_s - 2.6:
            rem = max(0.0, (duration_s - t) / 2.6)
            env *= 0.5 * (1.0 - math.cos(math.pi * rem))

        dyn = 1.0 + (scene_gain_at(t, windows) - 1.0) * arc_scale

        in_closing = t >= closing_start
        if in_closing:
            notes = CLOSING_CHORD
            root_hz = 87.31  # F2 warm bass root
            chord_env = 1.0
        else:
            c_idx = int(t / chord_len) % len(CHORDS)
            c_pos = (t % chord_len) / chord_len
            notes = CHORDS[c_idx]
            root_hz = notes[0] * 0.5
            # Smooth breath across each 8-second bar
            chord_env = 0.82 + 0.18 * math.sin(math.pi * c_pos)

        # Warm stereo pad (detuned fundamental + soft 2nd harmonic)
        l_pad = 0.0
        r_pad = 0.0
        slow_lfo = 0.5 + 0.5 * math.sin(two_pi * 0.11 * t)
        for k, f in enumerate(notes):
            det = 1.0 + (0.0012 if k % 2 == 0 else -0.0011)
            ph_l = two_pi * f * t
            ph_r = two_pi * (f * det) * t + (0.35 * k)
            s_l = math.sin(ph_l) + pad_richness * 0.25 * math.sin(2.0 * ph_l)
            s_r = math.sin(ph_r) + pad_richness * 0.25 * math.sin(2.0 * ph_r)
            w = 0.22 / len(notes)
            l_pad += s_l * w
            r_pad += s_r * w

        # Soft sub-bass warmth
        bass = math.sin(two_pi * root_hz * t) * bass_gain * (0.85 + 0.15 * slow_lfo)

        # Felt-piano pluck pulse (moderate & cinematic only)
        p_l = 0.0
        p_r = 0.0
        if pulse_interval > 0.0:
            beat_idx = int(t / pulse_interval)
            bt = t - beat_idx * pulse_interval
            if bt < 1.4:
                note_hz = notes[(beat_idx * 2 + (1 if in_closing else 0)) % len(notes)] * 2.0
                # Soft felt-hammer attack (18ms) + exponential decay
                att = min(1.0, bt / 0.018)
                dec = math.exp(-bt * (3.2 if variant == "moderate" else 2.5))
                tone = (math.sin(two_pi * note_hz * t) + 0.18 * math.sin(two_pi * note_hz * 2.0 * t)) * att * dec * pulse_gain
                pan = 0.35 + 0.30 * ((beat_idx % 3) / 2.0)
                p_l = tone * (1.0 - pan * 0.5)
                p_r = tone * (0.5 + pan * 0.5)

        # Gentle high air shimmer for cinematic closing & transitions
        shim = 0.0
        if shimmer_gain > 0.0:
            shim_hz = 523.25 if not in_closing else 698.46
            shim = math.sin(two_pi * shim_hz * t) * shimmer_gain * (0.25 + 0.75 * slow_lfo) * (1.4 if in_closing else 0.7)

        out_l = (l_pad * chord_env + bass + p_l + shim * 0.9) * env * dyn
        out_r = (r_pad * chord_env + bass + p_r + shim * 1.1) * env * dyn

        # Soft tanh warmth limiter
        out_l = math.tanh(out_l * 1.45) * 0.75
        out_r = math.tanh(out_r * 1.45) * 0.75

        buf[2 * i] = max(-32767, min(32767, int(out_l * 32767)))
        buf[2 * i + 1] = max(-32767, min(32767, int(out_r * 32767)))

    raw_wav = out_wav.with_suffix(".raw.wav")
    raw_wav.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(raw_wav), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(buf.tobytes())

    # Warm analog lowpass + resample to 48 kHz + exact -24.0 LUFS reference normalization
    lp_hz = 3200 if variant == "restrained" else 4200 if variant == "moderate" else 5600
    pre_filt = f"highpass=f=45,lowpass=f={lp_hz},aecho=0.8:0.7:45|75:0.22|0.14"

    probe = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", str(raw_wav), "-af", f"{pre_filt},loudnorm=I={REFERENCE_LUFS}:TP=-2.0:LRA=7:print_format=json", "-f", "null", "-"],
        check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", probe.stderr, re.DOTALL)
    if not m:
        raise RuntimeError("Could not parse loudnorm stats for underscore")
    st = json.loads(m.group(0))
    norm_af = (
        f"{pre_filt},loudnorm=I={REFERENCE_LUFS}:TP=-2.0:LRA=7:"
        f"measured_I={st['input_i']}:measured_TP={st['input_tp']}:"
        f"measured_LRA={st['input_lra']}:measured_thresh={st['input_thresh']}:"
        f"offset={st['target_offset']}:linear=true"
    )
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-i", str(raw_wav), "-af", norm_af, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(out_wav)],
        check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    raw_wav.unlink(missing_ok=True)


def main() -> int:
    timings = json.loads(TIMINGS_PATH.read_text("utf-8"))
    duration_s = float(timings["total_duration_s"])
    windows = [
        {"id": s["id"], "start_s": float(s["start_s"]), "end_s": float(s["end_s"]), "gain_db": float(SCENE_ARC_DB.get(s["id"], 0.0))}
        for s in timings["scenes"]
    ]
    for variant in ("restrained", "moderate", "cinematic"):
        out = CACHE_DIR / f"underscore-{variant}.wav"
        print(f"  [music] synthesizing {variant} ({duration_s:.2f}s) -> {out.name}")
        synth_variant(variant, duration_s, windows, out)
    print("Generated all 3 underscore variants at -24.0 LUFS reference.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
