"""Audio recap: a study podcast script → one audio file (piper voices baked into the image, ffmpeg).

Spec: ``{segments: [{speaker: "A"|"B", text}], voices?: {A, B}, format?: mp3|m4a|ogg|wav, pause_s?: 0.45}``. With a
single installed voice, speaker B is the same voice shifted down in pitch (ffmpeg asetrate + atempo), so two hosts
stay distinguishable without a second model download.
"""
from __future__ import annotations

import re
import shutil
import wave
from pathlib import Path
from typing import Any, Callable

from ..tts import DEFAULT_VOICE, MIME, OUT_FORMATS, VOICES_DIR, available_voices, sentence_chunks
from ..util import FF_IN, ToolError, run, tmp_dir

MAX_SEGMENTS = 200
MAX_CHARS = 40_000
B_PITCH = 0.86  # speaker B: ~2.6 semitones lower

# (text, voice) -> (int16 mono PCM bytes, sample_rate); replaced in tests
Synth = Callable[[str, str], tuple[bytes, int]]


def _piper_synth() -> Synth:
    try:
        from piper import PiperVoice
    except ImportError as e:
        raise ToolError("tool_missing", "piper-tts is not installed") from e
    cache: dict[str, Any] = {}

    def synth(text: str, voice: str) -> tuple[bytes, int]:
        if voice not in cache:
            model = VOICES_DIR / f"{voice}.onnx"
            if not model.is_file():
                raise ToolError("unsupported", f"voice {voice} is not installed (available: {', '.join(available_voices()) or 'none'})")
            cache[voice] = PiperVoice.load(str(model), config_path=str(model) + ".json")
        pv = cache[voice]
        pcm = bytearray()
        for chunk in sentence_chunks(text):
            for audio in pv.synthesize(chunk):
                pcm += audio.audio_int16_bytes
            pcm += b"\x00\x00" * int(pv.config.sample_rate * 0.18)
        return bytes(pcm), int(pv.config.sample_rate)
    return synth


def _pitch_shift(pcm: bytes, rate: int, factor: float, work: Path, n: int) -> bytes:
    src, dst = work / f"b{n}.wav", work / f"b{n}-shift.wav"
    _write_wav(src, pcm, rate)
    run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *FF_IN, "-i", str(src), "-af",
         f"asetrate={int(rate * factor)},aresample={rate},atempo={1 / factor:.4f}", "-ac", "1", "-ar", str(rate),
         "-c:a", "pcm_s16le", str(dst)], 300, tool="ffmpeg")
    with wave.open(str(dst), "rb") as wf:
        return wf.readframes(wf.getnframes())


def _write_wav(p: Path, pcm: bytes, rate: int) -> None:
    with wave.open(str(p), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(pcm)


def recap(spec: dict[str, Any], out: Path, synth: Synth | None = None) -> dict[str, Any]:
    segs = spec.get("segments")
    if isinstance(spec.get("text"), str) and not segs:
        segs = [{"speaker": "A", "text": spec["text"]}]
    if not isinstance(segs, list) or not segs:
        raise ToolError("bad_args", "segments (or text) are required")
    if len(segs) > MAX_SEGMENTS:
        raise ToolError("bad_args", f"at most {MAX_SEGMENTS} segments")
    clean = []
    total = 0
    for i, s in enumerate(segs):
        if not isinstance(s, dict) or not isinstance(s.get("text"), str) or not re.search(r"\w", s["text"]):
            raise ToolError("bad_args", f"segments[{i}] needs text")
        spk = str(s.get("speaker") or "A").upper()[:1]
        if spk not in ("A", "B"):
            raise ToolError("bad_args", f"segments[{i}].speaker must be A or B")
        # strip markdown / LaTeX delimiters that would be read aloud
        text = re.sub(r"[*_`#>]|\$+", "", s["text"]).strip()
        total += len(text)
        clean.append((spk, text))
    if total > MAX_CHARS:
        raise ToolError("bad_args", f"script longer than {MAX_CHARS} characters")
    fmt = out.suffix.lower().lstrip(".")
    if fmt not in OUT_FORMATS:
        raise ToolError("bad_args", "output must end in .mp3, .m4a, .ogg, .opus, .flac or .wav")
    voices = spec.get("voices") if isinstance(spec.get("voices"), dict) else {}
    installed = available_voices()
    va = str(voices.get("A") or DEFAULT_VOICE)
    vb = str(voices.get("B") or next((v for v in installed if v != va), va))
    for v in (va, vb):
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", v):
            raise ToolError("bad_args", "invalid voice name")
    shift_b = vb == va and any(s == "B" for s, _ in clean)
    synth = synth or _piper_synth()
    pause = max(0.0, min(float(spec.get("pause_s") or 0.45), 3.0))
    work = tmp_dir("recap")
    try:
        pcm = bytearray()
        rate = None
        for n, (spk, text) in enumerate(clean):
            seg, r = synth(text, vb if spk == "B" else va)
            if rate is None:
                rate = r
            elif r != rate:
                raise ToolError("unsupported", "voices with different sample rates cannot be mixed")
            if spk == "B" and shift_b:
                seg = _pitch_shift(seg, r, B_PITCH, work, n)
            pcm += seg + b"\x00\x00" * int(r * pause)
        wav = work / "recap.wav"
        _write_wav(wav, bytes(pcm), rate or 22050)
        duration = len(pcm) / 2 / float(rate or 22050)
        out.parent.mkdir(parents=True, exist_ok=True)
        if fmt == "wav":
            shutil.move(str(wav), out)
        else:
            run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *FF_IN, "-i", str(wav),
                 *OUT_FORMATS[fmt], str(out)], 600, tool="ffmpeg")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {"ok": True, "path": str(out), "mime": MIME[fmt], "durationS": round(duration, 2), "segments": len(clean),
            "voices": {"A": va, "B": vb + (" (pitch-shifted)" if shift_b else "")}}
