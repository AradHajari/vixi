"""In-image integration: sidecar FileStore + plugin tools against the real hermes-files toolkit.

Run (after images/hermes-user/build.sh):
  docker run --rm --entrypoint sh -v $PWD/python/hermes_cloud:/src:ro -v $PWD/evals/fixtures/files:/fx:ro \
    -v $PWD/python/hermes_cloud/tests:/integ:ro hermes-user:files-dev -c "/opt/hermes-cloud/venv/bin/python /integ/toolkit_integration.py"
"""
import asyncio, json, os, shutil, sys, time, zipfile
from pathlib import Path

HOME = Path("/tmp/h")
shutil.rmtree(HOME, ignore_errors=True)
(HOME / "workspaces" / "outputs").mkdir(parents=True)
os.environ["HERMES_HOME"] = str(HOME)
sys.path.insert(0, "/src")

from hermes_cloud.files import FileStore  # noqa: E402
from hermes_cloud.hermes_plugin import files as plug  # noqa: E402

FX = Path("/fx")
FACTS = {
    "brief.docx": "MARIGOLD-42", "sales.xlsx": "160", "deck.pptx": "ZEBRA", "invoice.pdf": "INV-7731",
    "scanned.pdf": "5521", "people.csv": "Omar", "notes.md": "blue-otter-77", "script.py": "3.14159", "cube.stl": "",
    "bundle.zip": "", "tone.wav": "", "voice.m4a": "7742",
}
fails: list[str] = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""))
    if not ok:
        fails.append(name)


async def run(cmd, stdin, timeout):
    p = await asyncio.create_subprocess_exec(*cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    out, _ = await asyncio.wait_for(p.communicate(stdin), timeout)
    return p.returncode or 0, out.decode()


async def store_part():
    fs = FileStore(HOME)
    ids = {}
    for f in sorted(FX.iterdir()):
        if f.is_file() and not f.name.endswith(".py") or f.name == "script.py":
            t = time.time()
            info = await fs.register(f, name=f.name, mime=None, direction="in", session_id="s1", move=False)
            ids[f.name] = info["id"]
            mi = await fs.model_input(info["id"])
            thumb = await fs.thumbnail(info["id"])
            text = mi.get("text", "")
            fact = FACTS.get(f.name)
            if info["kind"] == "image":
                check(f"input {f.name}", "image" in mi, json.dumps(mi)[:200])
            else:
                check(f"input {f.name} ({info['kind']})", bool(text) and (not fact or fact in text), text[:300])
            print(f"     kind={info['kind']} thumb={thumb} {time.time() - t:.1f}s extras={ {k: info[k] for k in ('pages','width','durationS') if k in info} }")
    body = json.dumps({"message": "what is in these?", "attachments": list(ids.values())}).encode()
    t = time.time()
    out = await fs.rewrite_chat("POST", "/api/sessions/s1/chat/stream", body)
    msg = json.loads(out)["message"]
    kinds = [p["type"] for p in msg]
    check("rewrite_chat parts", kinds.count("image_url") == 1 and "<attachments>" in msg[1]["text"], str(kinds))
    check("rewrite digest has facts", all(v in msg[1]["text"] for v in FACTS.values() if v), "")
    print(f"     rewrite {time.time() - t:.1f}s, text part {len(msg[1]['text'])} chars")
    return fs


def tool(name, fn, params, want_ok=True):
    t = time.time()
    raw = fn(params)
    try:
        res = raw if isinstance(raw, dict) else json.loads(raw)
    except ValueError:
        res = {"text": raw}  # file_inspect without images returns plain text
    ok = res.get("ok", True) is not False and ("_multimodal" in res or res.get("text") or res.get("path") or res.get("files") or res.get("entries") or res.get("outDir"))
    check(f"tool {name}", bool(ok) == want_ok, json.dumps(res)[:400])
    print(f"     {time.time() - t:.1f}s")
    return res


async def main():
    fs = await store_part()
    # inspect (multimodal) on hard kinds
    for f, needs_img in (("scanned.pdf", True), ("cube.stl", True), ("voice.m4a", False), ("deck.pptx", False), ("photo.jpg", True)):
        r = tool(f"file_inspect {f}", plug.handle_inspect, {"path": str(FX / f), "render": True})
        if "_multimodal" in r:
            imgs = [c for c in r["content"] if c.get("type") == "image_url"]
            check(f"  {f} images", len(imgs) > 0 or not needs_img, f"{len(imgs)} images")
        elif needs_img:
            check(f"  {f} images", False, "no images")
        if f == "voice.m4a":
            check("  voice transcript", "7742" in json.dumps(r), json.dumps(r)[:300])
    img = HOME / "workspaces" / "chart.png"
    shutil.copy(FX / "photo.jpg", img)
    r = tool("document_create pdf+image", plug.handle_document, {"format": "pdf", "title": "Report", "markdown": "# Report\n\nSome text.\n\n![photo](chart.png)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"})
    pdf = r.get("path")
    for fmt in ("docx", "pptx", "html", "epub", "odt", "md"):
        tool(f"document_create {fmt}", plug.handle_document, {"format": fmt, "title": f"Doc {fmt}", "markdown": "# Title\n\n## Slide two\n\nBody ![p](chart.png)\n\n## Slide three\n\n- x\n- y\n"})
    r = tool("spreadsheet_create xlsx", plug.handle_spreadsheet, {"title": "sales", "sheets": [{"name": "Q", "rows": [["Region", "Q1"], ["N", 10], ["S", 20], ["Total", "=SUM(B2:B3)"]], "charts": [{"type": "bar", "data": "B2:B3", "categories": "A2:A3", "title": "Q1"}]}]})
    if r.get("path"):
        z = zipfile.ZipFile(r["path"])
        sheet = z.read("xl/worksheets/sheet1.xml").decode()
        check("  xlsx formula", "SUM(B2:B3)" in sheet)
        check("  xlsx chart", any(n.startswith("xl/charts/") for n in z.namelist()))
    tool("spreadsheet_create ods", plug.handle_spreadsheet, {"format": "ods", "sheets": [{"name": "A", "rows": [[1, 2]]}]})
    tool("file_convert docx->pdf", plug.handle_convert, {"path": str(FX / "brief.docx"), "to": "pdf"})
    tool("file_convert xlsx->csv", plug.handle_convert, {"path": str(FX / "sales.xlsx"), "to": "csv"})
    tool("file_convert jpg->webp", plug.handle_convert, {"path": str(FX / "photo.jpg"), "to": "webp"})
    tool("file_convert stl->glb", plug.handle_convert, {"path": str(FX / "cube.stl"), "to": "glb"})
    tool("file_convert wav->mp3", plug.handle_convert, {"path": str(FX / "tone.wav"), "to": "mp3"})
    if pdf:
        tool("file_convert pdf->png", plug.handle_convert, {"path": pdf, "to": "png"})
    r = tool("archive create", plug.handle_archive, {"action": "create", "files": [str(FX / "notes.md"), str(FX / "photo.jpg")], "output_path": "outputs/b.zip"})
    tool("archive list", plug.handle_archive, {"action": "list", "path": str(FX / "bundle.zip")})
    tool("archive extract", plug.handle_archive, {"action": "extract", "path": str(FX / "bundle.zip")})
    tool("speech_create", plug.handle_speech, {"text": "Hello from Hermes. Your report is ready."})
    tool("file_inspect bad path", plug.handle_inspect, {"path": "/nope/x.pdf"}, want_ok=False)
    # share via the store
    if pdf:
        res = await fs.share({"path": pdf, "sessionId": "s1"})
        check("share pdf", res.get("markdown", "").startswith("[") and "hermes-file:" in res["markdown"], json.dumps(res)[:200])
        res = await fs.share({"path": str(img)})
        check("share image inline", res.get("markdown", "").startswith("!["), json.dumps(res)[:200])
    for bad in ("/opt/data/.env", str(HOME / "config.yaml"), "/etc/passwd"):
        try:
            res = await fs.share({"path": bad})
            check(f"share refused {bad}", False, json.dumps(res)[:200])
        except Exception as e:  # noqa: BLE001
            check(f"share refused {bad}", True, str(e))
    print("\nFAILED:", fails if fails else "none")
    sys.exit(1 if fails else 0)


asyncio.run(main())
