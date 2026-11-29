"""Audio/video: ffprobe metadata, evenly spaced video frames, local transcription (faster-whisper, CPU int8)."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

from .core import Result
from .sniff import Detected
from .util import FF_IN, ToolError, pil, run, tmp_dir

WHISPER_MODEL_DIR = os.environ.get("HERMES_FILES_WHISPER_MODEL", "/opt/files/models/faster-whisper-base")
TRANSCRIBE_MAX_S = 600  # per inspect call


def ffprobe(path: Path, timeout: float = 30) -> dict[str, Any]:
    cp = run(["ffprobe", "-v", "error", *FF_IN, "-print_format", "json", "-show_format", "-show_streams", "--", str(path)],
             timeout, tool="ffprobe", check=False)
    try:
        data = json.loads(cp.stdout or b"{}")
    except json.JSONDecodeError:
        data = {}
    if not data.get("streams") and not data.get("format"):
        raise ToolError("corrupt", "ffprobe could not read this media file")
    return data


def _num(v: Any) -> float | None:
    try:
        x = float(v)
        return x if x == x and x not in (float("inf"),) else None
    except (TypeError, ValueError):
        return None


def media_meta(path: Path) -> dict[str, Any]:
    d = ffprobe(path)
    fmt = d.get("format", {})
    out: dict[str, Any] = {}
    dur = _num(fmt.get("duration"))
    vstreams = [s for s in d.get("streams", []) if s.get("codec_type") == "video"
                and not (s.get("disposition") or {}).get("attached_pic")]
    astreams = [s for s in d.get("streams", []) if s.get("codec_type") == "audio"]
    if dur is None:
        for s in vstreams + astreams:
            dur = _num(s.get("duration"))
            if dur:
                break
    if dur is not None:
        out["durationS"] = round(dur, 3)
    if fmt.get("format_name"):
        out["container"] = fmt["format_name"]
    br = _num(fmt.get("bit_rate"))
    if br:
        out["bitRate"] = int(br)
    tags = {k.lower(): str(v)[:200] for k, v in (fmt.get("tags") or {}).items()
            if k.lower() in ("title", "artist", "album", "date", "genre", "comment", "creation_time", "encoder",
                             "album_artist", "track", "composer", "location", "com.apple.quicktime.location.iso6709")}
    if tags:
        out["tags"] = tags
    if astreams:
        a = astreams[0]
        out["audio"] = {k: v for k, v in {
            "codec": a.get("codec_name"), "sampleRate": int(_num(a.get("sample_rate")) or 0) or None,
            "channels": a.get("channels"), "channelLayout": a.get("channel_layout"),
            "bitRate": int(_num(a.get("bit_rate")) or 0) or None}.items() if v}
    if vstreams:
        v = vstreams[0]
        w, h = v.get("width"), v.get("height")
        rot = 0
        for sd in v.get("side_data_list", []) or []:
            if "rotation" in sd:
                rot = int(_num(sd["rotation"]) or 0)
        rot = rot or int(_num((v.get("tags") or {}).get("rotate")) or 0)
        if rot % 180 and w and h:
            w, h = h, w
        fps = None
        try:
            n, dd = (v.get("avg_frame_rate") or "0/0").split("/")
            fps = round(int(n) / int(dd), 3) if int(dd) else None
        except (ValueError, ZeroDivisionError):
            pass
        out["width"], out["height"] = w, h
        out["video"] = {k: val for k, val in {"codec": v.get("codec_name"), "fps": fps, "rotation": rot or None,
                                                "pixFmt": v.get("pix_fmt")}.items() if val}
    out["streams"] = len(d.get("streams", []))
    return out


def video_frame(path: Path, t: float, max_edge: int = 1568, timeout: float = 30):
    Image = pil()
    out = tmp_dir("frame") / "f.png"
    vf = f"scale='if(gt(iw,ih),min({max_edge},iw),-2)':'if(gt(iw,ih),-2,min({max_edge},ih))'"
    run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-ss", f"{max(t, 0):.3f}", *FF_IN, "-i", str(path),
         "-frames:v", "1", "-vf", vf, "-y", str(out)], timeout, tool="ffmpeg")
    if not out.exists() or out.stat().st_size == 0:
        raise ToolError("tool_failed", f"no frame at {t:.1f}s")
    img = Image.open(out)
    img.load()
    return img


def _ts(s: float) -> str:
    s = int(s)
    return f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60:02d}:{s % 60:02d}"


# ---------------------------------------------------------------- transcription

def whisper_available() -> bool:
    return (Path(WHISPER_MODEL_DIR) / "model.bin").is_file()


def extract_audio(path: Path, max_s: float | None, timeout: float = 300) -> Path:
    out = tmp_dir("audio") / "audio.wav"
    cmd = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", *FF_IN, "-i", str(path), "-vn", "-map", "0:a:0",
           "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le"]
    if max_s:
        cmd += ["-t", str(max_s)]
    run(cmd + ["-y", str(out)], timeout, tool="ffmpeg")
    if not out.exists() or out.stat().st_size <= 44:
        raise ToolError("no_audio", "no decodable audio stream")
    return out


_model = None


def _load_model():
    global _model
    if _model is None:
        if not whisper_available():
            raise ToolError("tool_missing", f"no local speech-to-text model at {WHISPER_MODEL_DIR}")
        # Busy-waiting OpenMP workers burned ~16x the CPU under host contention in tests; idle them instead.
        os.environ.setdefault("OMP_WAIT_POLICY", "PASSIVE")
        from faster_whisper import WhisperModel

        # Measured on arm64 (loaded host): 1-2 threads beat 4 on both CPU and wall time.
        threads = int(os.environ.get("HERMES_FILES_STT_THREADS", "0")) or min(2, os.cpu_count() or 1)
        _model = WhisperModel(WHISPER_MODEL_DIR, device="cpu", compute_type="int8", cpu_threads=threads,
                              local_files_only=True)
    return _model


def transcribe(path: Path, language: str | None = None, max_s: float | None = None,
               deadline: float | None = None) -> dict[str, Any]:
    """Returns {language, languageProbability, durationS, transcribedS, truncated, text, segments, cpuS}."""
    try:
        total = _num(ffprobe(path).get("format", {}).get("duration"))
    except ToolError:
        total = None
    wav = extract_audio(path, max_s)
    model = _load_model()
    t0, c0 = time.monotonic(), time.process_time()
    # Hand faster-whisper a float32 array (ffmpeg already resampled to 16 kHz mono), so PyAV is never used.
    import wave

    import numpy as np

    with wave.open(str(wav), "rb") as wf:
        audio = np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
    # Fewer temperature-fallback retries than the default six bound the worst case on repetitive audio.
    segments_iter, info = model.transcribe(audio, language=language or None, beam_size=1, vad_filter=True,
                                           condition_on_previous_text=False, temperature=(0.0, 0.4, 0.8))
    segs: list[dict[str, Any]] = []
    cut = False
    for s in segments_iter:
        segs.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()})
        if deadline and time.monotonic() > deadline:
            cut = True
            break
    done_s = float(info.duration)
    truncated = cut or (max_s is not None and total is not None and total > max_s + 0.5)
    return {
        "language": info.language,
        "languageProbability": round(float(info.language_probability), 3),
        "durationS": round(total, 3) if total is not None else round(done_s, 3),
        "transcribedS": round(segs[-1]["end"] if cut and segs else done_s, 3),
        "truncated": bool(truncated),
        "text": " ".join(s["text"] for s in segs).strip(),
        "segments": segs,
        "cpuS": round(time.process_time() - c0, 2),
        "wallS": round(time.monotonic() - t0, 2),
    }


def _add_transcript(path: Path, res: Result) -> None:
    if not whisper_available():
        res.note("no local speech-to-text model; transcribe with Hermes' transcription tool")
        return
    if res.opts.time_left() < 30:
        res.note("not enough time left in this call to transcribe")
        return
    try:
        tr = transcribe(path, max_s=TRANSCRIBE_MAX_S, deadline=res.opts.deadline - 15)
    except ToolError as e:
        if e.code == "no_audio":
            return
        res.note(f"transcription failed: {e.message}")
        return
    res.meta["transcript_language"] = tr["language"]
    res.meta["transcriptSeconds"] = tr["transcribedS"]
    if tr["truncated"]:
        res.note(f"transcript covers the first {_ts(tr['transcribedS'])} of {_ts(tr['durationS'])}; "
                 "use `hermes-files transcribe` for the rest")
    if not tr["segments"]:
        res.add("[transcript: no speech detected]")
        return
    lines = [f"[{_ts(s['start'])}] {s['text']}" for s in tr["segments"]]
    res.add("Transcript:\n" + "\n".join(lines))


def inspect_audio(path: Path, res: Result) -> None:
    res.meta.update(media_meta(path))
    _add_transcript(path, res)


def inspect_video(path: Path, res: Result) -> None:
    meta = media_meta(path)
    res.meta.update(meta)
    dur = meta.get("durationS") or 0
    if "video" in meta:
        n = min(res.opts.max_images, 8) or 0
        times = [dur * (k + 0.5) / n for k in range(n)] if dur and n else [0.0][:n]
        for t in times:
            if res.images_left <= 0 or res.opts.time_left() < 20:
                break
            try:
                res.add_image(video_frame(path, t), f"frame at {_ts(t)}", stem=f"frame-{int(t * 1000):09d}")
            except ToolError as e:
                res.note(f"frame at {t:.1f}s unavailable: {e.message}")
    if "audio" in meta:
        _add_transcript(path, res)
    else:
        res.note("video has no audio track")
