"""speak: text -> speech with piper-tts (onnxruntime CPU) and a voice baked into the image; ffmpeg encodes."""

from __future__ import annotations

import os
import re
import shutil
import wave
from pathlib import Path
from typing import Any

from .util import FF_IN, ToolError, run, tmp_dir

VOICES_DIR = Path(os.environ.get("HERMES_FILES_VOICES", "/opt/files/models/piper"))
DEFAULT_VOICE = "en_US-lessac-medium"
MAX_CHARS = 50_000
CHUNK_CHARS = 600
OUT_FORMATS = {"mp3": ["-c:a", "libmp3lame", "-q:a", "3"], "wav": ["-c:a", "pcm_s16le"],
               "ogg": ["-c:a", "libopus", "-b:a", "64k"], "m4a": ["-c:a", "aac", "-b:a", "128k"],
               "opus": ["-c:a", "libopus", "-b:a", "64k"], "flac": ["-c:a", "flac"]}
MIME = {"mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg", "m4a": "audio/mp4", "opus": "audio/ogg",
        "flac": "audio/flac"}


def available_voices() -> list[str]:
    if not VOICES_DIR.is_dir():
        return []
    return sorted(p.name[:-5] for p in VOICES_DIR.glob("*.onnx"))


def sentence_chunks(text: str, limit: int = CHUNK_CHARS) -> list[str]:
    text = re.sub(r"[ \t]+", " ", text.replace("\r", ""))
    paras = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    chunks: list[str] = []
    for para in paras:
        para = para.replace("\n", " ")
        sentences = re.split(r"(?<=[.!?;:…])\s+", para)
        cur = ""
        for s in sentences:
            while len(s) > limit:  # a run-on "sentence": split at a comma/space
                cut = max(s.rfind(",", 0, limit), s.rfind(" ", 0, limit))
                cut = cut if cut > limit // 3 else limit - 1
                if cur:
                    chunks.append(cur)
                    cur = ""
                chunks.append(s[: cut + 1].strip())
                s = s[cut + 1:].strip()
            if cur and len(cur) + 1 + len(s) > limit:
                chunks.append(cur)
                cur = s
            else:
                cur = f"{cur} {s}".strip()
        if cur:
            chunks.append(cur)
    return [c for c in chunks if re.search(r"\w", c)]


def speak(text_file: str, out: str, voice: str | None = None) -> dict[str, Any]:
    src = Path(text_file)
    if not src.is_file():
        raise ToolError("not_found", f"{text_file} does not exist")
    raw = src.read_bytes()[: MAX_CHARS * 4 + 4]
    from .util import decode_bytes

    text, _ = decode_bytes(raw)
    notes: list[str] = []
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS]
        notes.append(f"text truncated to {MAX_CHARS} characters")
    if not re.search(r"\w", text):
        raise ToolError("bad_args", "text file has nothing to speak")
    outp = Path(out)
    fmt = outp.suffix.lower().lstrip(".")
    if fmt not in OUT_FORMATS:
        raise ToolError("bad_args", "output must end in .mp3, .wav, .ogg, .m4a, .opus or .flac")
    voice = voice or DEFAULT_VOICE
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", voice):
        raise ToolError("bad_args", "invalid voice name")
    model = VOICES_DIR / f"{voice}.onnx"
    if not model.is_file():
        raise ToolError("unsupported", f"voice {voice} is not installed (available: {', '.join(available_voices()) or 'none'})")
    try:
        from piper import PiperVoice
    except ImportError as e:
        raise ToolError("tool_missing", "piper-tts is not installed") from e
    pv = PiperVoice.load(str(model), config_path=str(model) + ".json")
    work = tmp_dir("tts")
    wav_path = work / "speech.wav"
    chunks = sentence_chunks(text)
    try:
        with wave.open(str(wav_path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(pv.config.sample_rate)
            silence = b"\x00\x00" * int(pv.config.sample_rate * 0.25)
            for k, chunk in enumerate(chunks):
                for audio in pv.synthesize(chunk):
                    wf.writeframes(audio.audio_int16_bytes)
                if k < len(chunks) - 1:
                    wf.writeframes(silence)
        with wave.open(str(wav_path), "rb") as wf:
            duration = wf.getnframes() / float(wf.getframerate())
        outp.parent.mkdir(parents=True, exist_ok=True)
        if fmt == "wav":
            shutil.move(str(wav_path), outp)
        else:
            run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *FF_IN, "-i", str(wav_path),
                 *OUT_FORMATS[fmt], str(outp)], 600, tool="ffmpeg")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    res: dict[str, Any] = {"ok": True, "path": str(outp), "mime": MIME[fmt], "durationS": round(duration, 3),
                           "voice": voice, "chunks": len(chunks)}
    if notes:
        res["notes"] = notes
    return res
