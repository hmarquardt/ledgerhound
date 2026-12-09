#!/usr/bin/env python3
"""Closed-loop independent Whisper STT narration verifier for LedgerHound.

Never trusts the synthesis model's self-reported transcript. Transcribes each
rendered WAV independently with OpenAI `whisper-1` and verifies verbatim fidelity
against the canonical scene narration after harmless numeric/punctuation normalization.
"""

from __future__ import annotations

import difflib
import json
import os
import re
import urllib.request
import uuid
from pathlib import Path

WHISPER_PROMPT_GLOSSARY = (
    "LedgerHound, Solana, Mainnet, Devnet, Circle USDC, CoinGecko, "
    "Claude Sonnet 5.5, Cloudflare Workers, lamports, auditable accounting journal, "
    "overpayment, You run your business. We'll follow the money."
)

REQUIRED_TAGLINE = (
    "you run your business",
    "we ll follow the money",
)

CONSEQUENTIAL_SLIPS = {
    ("mainnet", "magnet"),
    ("devnet", "defnet"),
    ("solana", "salana"),
    ("auditable", "audible"),
    ("lamports", "lampposts"),
    ("overpayment", "overpayments"),
    ("token", "taken"),
    ("memo", "memory"),
}

# Equivalent canonical spoken/written normalizations so Whisper's numeric formatting
# (e.g., "$61.18" vs "sixty-one dollars and eighteen cents", "0.03" vs "zero point zero three")
# compares fairly while still catching any missing/wrong digit or word.
PHRASE_EQUIVALENTS = [
    (r"\b1,?001\b", "one thousand one"),
    (r"\b1,?002\b", "one thousand two"),
    (r"\b1,?003\b", "one thousand three"),
    (r"\b1,?004\b", "one thousand four"),
    (r"\$10(?:\.00)?\b", "ten dollar"),
    (r"\b10[- ]dollar\b", "ten dollar"),
    (r"\bten[- ]dollar\b", "ten dollar"),
    (r"\$7\.50\b", "seven dollars fifty"),
    (r"\b7\.50\b", "seven dollars fifty"),
    (r"\$5(?:\.00)?\b", "five dollars"),
    (r"\$61\.18\b", "sixty one dollars and eighteen cents"),
    (r"\b61\.18\b", "sixty one dollars and eighteen cents"),
    (r"\$3\.06\b", "three dollars and six cents"),
    (r"\b3\.06\b", "three dollars and six cents"),
    (r"\b0\.03\b", "zero point zero three"),
    (r"\b5\.5\b", "five point five"),
    (r"\b11\s+cents\b", "eleven cents"),
    (r"\$0\.11\b", "eleven cents"),
    (r"\$1\.83\b", "one dollar eighty three"),
    (r"\b1\.83\b", "one dollar eighty three"),
    (r"\$0\.01\b", "one cent"),
    (r"\b1\s+cent\b", "one cent"),
    (r"\$27\.40\b", "twenty seven dollars forty"),
    (r"\$27\.39\b", "twenty seven dollars thirty nine"),
    (r"\b25,?000\b", "twenty five thousand"),
    (r"\bu[\s.-]?s[\s.-]?d[\s.-]?c\b", "usdc"),
    (r"\ba[\s.-]?i\b", "ai"),
    (r"\bledger\s+hound\b", "ledgerhound"),
    (r"\bcoin\s+gecko\b", "coingecko"),
    (r"\bmain\s+net\b", "mainnet"),
    (r"\bdev\s+net\b", "devnet"),
    (r"\bcloud\s+flare\b", "cloudflare"),
    (r"\bsol\b", "sol"),
    (r"\bsoul\b", "sol"),
    (r"\b1\b", "one"),
    (r"\b2\b", "two"),
    (r"\b3\b", "three"),
    (r"\b4\b", "four"),
    (r"\b5\b", "five"),
    (r"\b6\b", "six"),
    (r"\b0\b", "zero"),
    (r"\bwe'll\b", "we ll"),
    (r"\bwe’ll\b", "we ll"),
    (r"\bcan't\b", "cannot"),
    (r"\bowner's\b", "owners"),
    (r"\bowner’s\b", "owners"),
    (r"\bcoingecko's\b", "coingeckos"),
    (r"\bcoingecko’s\b", "coingeckos"),
    (r"\band\s+fifty\s+cents\b", "fifty"),
    (r"\band\s+eighty\s+three\s+cents\b", "eighty three"),
    (r"\band\s+forty\s+cents\b", "forty"),
    (r"\band\s+thirty\s+nine\s+cents\b", "thirty nine"),
    (r"\bdollars\s+and\s+fifty\b", "dollars fifty"),
    (r"\bdollar\s+and\s+eighty\s+three\b", "dollar eighty three"),
    (r"\bdollars\s+and\s+forty\b", "dollars forty"),
    (r"\bdollars\s+and\s+thirty\s+nine\b", "dollars thirty nine"),
    (r"\bzero\s+unallocated\b", "zero unallocated"),
    (r"\bten\s+dollars\b", "ten dollar"),
    (r"\bre[\s-]?checking\b", "rechecking"),
    (r"\bsmall[\s-]?business\b", "small business"),
    (r"\bread[\s-]?only\b", "read only"),
    (r"\bon[\s-]?chain\b", "on chain"),
]


def normalize_tokens(text: str) -> list[str]:
    s = text.lower().strip()
    s = s.replace("—", " ").replace("–", " ").replace("-", " ")
    for pat, repl in PHRASE_EQUIVALENTS:
        s = re.sub(pat, repl, s)
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s.split() if s else []


def transcribe_audio_whisper(wav_path: Path, model: str = "whisper-1") -> tuple[str, float]:
    token = os.environ.get("OPENAI_API_KEY")
    if not token:
        raise RuntimeError("OPENAI_API_KEY is not set.")

    boundary = f"----LedgerHoundWhisper{uuid.uuid4().hex}"
    wav_bytes = wav_path.read_bytes()

    parts: list[bytes] = []
    def add_field(name: str, value: str) -> None:
        parts.append(f"--{boundary}\r\n".encode())
        parts.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode())
        parts.append(f"{value}\r\n".encode())

    add_field("model", model)
    add_field("language", "en")
    add_field("prompt", WHISPER_PROMPT_GLOSSARY)
    add_field("response_format", "json")
    parts.append(f"--{boundary}\r\n".encode())
    parts.append(
        f'Content-Disposition: form-data; name="file"; filename="{wav_path.name}"\r\n'
        f"Content-Type: audio/wav\r\n\r\n".encode()
    )
    parts.append(wav_bytes)
    parts.append(b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    body = b"".join(parts)

    req = urllib.request.Request(
        "https://api.openai.com/v1/audio/transcriptions",
        data=body,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    # Whisper-1 pricing: $0.006 / minute
    import wave
    with wave.open(str(wav_path), "rb") as w:
        dur_s = w.getnframes() / float(w.getframerate())
    cost_usd = round((dur_s / 60.0) * 0.006, 6)
    return str(payload.get("text", "")).strip(), cost_usd


def verify_transcript(canonical: str, observed: str, check_tagline: bool = False) -> dict:
    ref_tokens = normalize_tokens(canonical)
    hyp_tokens = normalize_tokens(observed)

    sm = difflib.SequenceMatcher(a=ref_tokens, b=hyp_tokens)
    issues: list[str] = []
    slips: list[str] = []

    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            continue
        ref_seg = " ".join(ref_tokens[i1:i2])
        hyp_seg = " ".join(hyp_tokens[j1:j2])
        if tag == "replace":
            for a, b in zip(ref_tokens[i1:i2], hyp_tokens[j1:j2]):
                if (a, b) in CONSEQUENTIAL_SLIPS:
                    slips.append(f"consequential slip: '{a}' -> '{b}'")
            issues.append(f"substitution: expected '{ref_seg}', got '{hyp_seg}'")
        elif tag == "delete":
            issues.append(f"omission: missing '{ref_seg}'")
        elif tag == "insert":
            issues.append(f"insertion: extra '{hyp_seg}'")

    if check_tagline:
        joined = " ".join(hyp_tokens)
        for req_phrase in REQUIRED_TAGLINE:
            if req_phrase not in joined:
                issues.append(f"missing required tagline phrase: '{req_phrase}'")

    similarity = round(sm.ratio(), 4)
    passed = len(issues) == 0 and len(slips) == 0
    return {
        "passed": passed,
        "similarity": similarity,
        "ref_word_count": len(ref_tokens),
        "hyp_word_count": len(hyp_tokens),
        "issues": issues,
        "slips": slips,
    }
