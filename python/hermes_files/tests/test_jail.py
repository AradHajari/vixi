"""A jailed job (HERMES_FILES_JAIL, set by the files service for every request) only touches its own scratch directory:
path arguments, archive inputs, and whatever a document tries to pull in (images, linked files, URLs). Without the
variable (the plain CLI) nothing changes."""
from __future__ import annotations

import base64
import http.server
import json
import os
import threading
import zipfile
from pathlib import Path

import pytest

from conftest import hf, needs_ffmpeg, needs_lo, needs_pandoc, needs_weasy

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


@pytest.fixture
def jail(tmp_path):
    """(jail dir, a directory outside it holding another tenant's files, env for hf())."""
    j = tmp_path / "hf-job"
    other = tmp_path / "hf-other"
    for d in (j / "in", j / "out", j / "tmp", other):
        d.mkdir(parents=True)
    (j / "in" / "mine.txt").write_text("mine")
    (j / "in" / "mine.png").write_bytes(PNG)
    (other / "secret.txt").write_text("TOPSECRET-OTHER-TENANT")
    (other / "secret.png").write_bytes(PNG)
    return j, other, {"HERMES_FILES_JAIL": str(j), "HERMES_FILES_TMP": str(j / "tmp")}


def _spec(j: Path, **spec) -> str:
    p = j / "in" / "spec.json"
    p.write_text(json.dumps(spec))
    return str(p)


def test_archive_create_cannot_read_outside(jail):
    j, other, env = jail
    out = j / "out" / "x.zip"
    for bad in (str(other), str(other / "secret.txt"), "/tmp", str(j / ".." / "hf-other")):
        r = hf("archive", "create", "--out", out, j / "in" / "mine.txt", bad, env=env)
        assert r["ok"] is False and r["error"]["code"] == "forbidden", r
    assert not out.exists()
    (j / "in" / "link").symlink_to(other)  # a symlink out of the scratch is followed, then refused
    r = hf("archive", "create", "--out", out, j / "in" / "link" / "secret.txt", env=env)
    assert r["error"]["code"] == "forbidden"
    r = hf("archive", "create", "--out", out, j / "in", env=env)  # the walk skips what the link points at
    assert r["ok"] is True
    with zipfile.ZipFile(out) as z:
        assert sorted(z.namelist()) == ["in/mine.png", "in/mine.txt"]


def test_outputs_cannot_land_outside(jail):
    j, other, env = jail
    src = j / "in" / "mine.txt"
    assert hf("archive", "create", "--out", other / "x.zip", src, env=env)["error"]["code"] == "forbidden"
    (j / "out" / "esc").symlink_to(other)
    assert hf("archive", "create", "--out", j / "out" / "esc" / "x.zip", src, env=env)["error"]["code"] == "forbidden"
    assert hf("convert", src, "--to", "pdf", "--out", other / "x.pdf", env=env)["error"]["code"] == "forbidden"
    assert hf("inspect", src, "--out-dir", other, env=env)["error"]["code"] == "forbidden"
    assert hf("thumb", j / "in" / "mine.png", other / "t.webp", env=env)["error"]["code"] == "forbidden"
    assert sorted(p.name for p in other.iterdir()) == ["secret.png", "secret.txt"]


def test_inputs_and_specs_outside_are_forbidden(jail):
    j, other, env = jail
    for args in (("info", other / "secret.txt"), ("inspect", other / "secret.txt"), ("archive", "list", other / "secret.txt"),
                 ("create-chart", "--spec", other / "secret.txt", "--out", j / "out" / "c.png"),
                 ("create-chart", "--spec", "-", "--out", j / "out" / "c.png"),
                 ("speak", "--text-file", other / "secret.txt", "--out", j / "out" / "a.mp3")):
        r = hf(*args, env=env)
        assert r["ok"] is False and r["error"]["code"] == "forbidden", (args, r)
    assert hf("info", j / "in" / "mine.txt", env=env)["ok"] is True
    assert hf("info", other / "secret.txt")["ok"] is True  # no jail: the plain CLI is not restricted


def test_extract_is_capped_and_stays_inside(jail):
    j, other, env = jail
    z = j / "in" / "a.zip"
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("ok.txt", "fine")
        zf.writestr("../../hf-other/evil.txt", "x")
        zf.writestr("/abs.txt", "x")
    r = hf("archive", "extract", z, "--out", j / "out" / "d", "--max-bytes", str(10**15), env=env)
    assert r["ok"] is True and r["files"] == ["ok.txt"] and len(r["skipped"]) == 2
    assert not (other / "evil.txt").exists()
    assert hf("archive", "extract", z, "--out", other / "d", env=env)["error"]["code"] == "forbidden"


def test_html_document_only_embeds_the_jobs_own_images(jail):
    j, other, env = jail
    md = (f"# T\n\n![a]({other / 'secret.png'})\n\n![b][r]\n\n[r]: {other / 'secret.txt'}\n\n"
          f"<img src=\"file://{other / 'secret.png'}\">\n\n![mine]({j / 'in' / 'mine.png'})\n")
    out = j / "out" / "d.html"
    r = hf("create-document", "--format", "html", "--spec", _spec(j, markdown=md, images_base_dir=str(other)), "--out", out, env=env)
    assert r["ok"] is True, r
    html = out.read_text()
    assert base64.b64encode(b"TOPSECRET-OTHER-TENANT").decode() not in html
    assert html.count("data:image/png;base64,") == 1  # only the job's own image was read


@needs_weasy
def test_pdf_document_cannot_load_files_outside(jail):
    j, other, env = jail
    import pymupdf

    def images(md: str) -> int:
        out = j / "out" / "d.pdf"
        r = hf("create-document", "--format", "pdf", "--spec", _spec(j, markdown=md), "--out", out, env=env)
        assert r["ok"] is True, r
        with pymupdf.open(out) as d:
            return sum(len(p.get_images()) for p in d)

    assert images(f"![mine]({j / 'in' / 'mine.png'})\n") == 1
    assert images(f"![a][r]\n\n[r]: {other / 'secret.png'}\n\n<div style=\"background:url(file://{other / 'secret.png'})\">x</div>\n"
                  f"<object data=\"file://{other / 'secret.png'}\"></object>\n") == 0


def test_local_fetcher_blocks_network_and_outside_files(jail, monkeypatch):
    j, other, env = jail
    from hermes_files.util import local_fetcher

    assert local_fetcher().fetch((other / "secret.png").as_uri()) is not None  # no jail: local files are fine
    monkeypatch.setenv("HERMES_FILES_JAIL", str(j))
    f = local_fetcher()
    assert f.fetch((j / "in" / "mine.png").as_uri()) is not None
    for url in ((other / "secret.png").as_uri(), "file:///etc/passwd", "file://localhost/etc/passwd",
                (j / ".." / "hf-other" / "secret.png").as_uri().replace("hf-other", "hf%2Dother")):
        with pytest.raises(ValueError):
            f.fetch(url)
    with pytest.raises(ValueError):
        f.fetch("http://127.0.0.1:9/x")


def test_scrub_ast(jail, monkeypatch):
    j, other, env = jail
    monkeypatch.setenv("HERMES_FILES_JAIL", str(j))
    from hermes_files.create import scrub_ast

    def img(url):
        return {"t": "Image", "c": [["", [], []], [{"t": "Str", "c": "alt"}], [url, ""]]}

    keep = [img("data:image/png;base64,AAAA"), img(str(j / "in" / "mine.png")), img("mine.png")]
    drop = [img(str(other / "secret.png")), img("/etc/passwd"), img("../../hf-other/secret.png"), img("..%2F..%2Fhf-other/secret.png"),
            img("file:///etc/passwd"), img("http://169.254.169.254/latest"), img("//host/share/x.png")]
    blocks = [{"t": "Para", "c": keep + drop},
              {"t": "RawBlock", "c": ["html", f"<video src='{other}/v.mp4' poster=/etc/passwd></video><a href=\"https://x.test/\">l</a>"
                                              "<img src=\"data:image/png;base64,AA\"><style>p{background:url(/etc/passwd)}</style>"]},
              {"t": "RawBlock", "c": ["openxml", "<w:p/>"]},
              {"t": "Div", "c": [["", [], [["style", "background: url(/etc/passwd)"], ["data-x", "1"]]], []]}]
    out = scrub_ast(blocks, [j / "in"])
    para = out[0]["c"]
    assert para[:3] == keep and all(x["t"] == "Span" and x["c"][1] == [{"t": "Str", "c": "alt"}] for x in para[3:])
    raw = out[1]["c"][1]
    assert "v.mp4" not in raw and "poster" not in raw and "url(" not in raw  # nothing left that loads a file
    assert 'href="https://x.test/"' in raw and 'src="data:image/png;base64,AA"' in raw
    assert out[2] == blocks[2]
    assert out[3]["c"][0][2] == [["data-x", "1"]]
    assert scrub_ast(blocks, [j / "in"], raw_html=False)[1]["c"][1] == ""


@needs_pandoc
@pytest.mark.parametrize("fmt", ["docx", "epub"])
def test_pandoc_document_cannot_embed_files_outside(jail, fmt):
    j, other, env = jail
    data = "data:image/png;base64," + base64.b64encode(PNG).decode()
    md = (f"# T\n\ntext\n\n![mine]({j / 'in' / 'mine.png'})\n\n![inline]({data})\n\n![a][r]\n\n[r]: {other / 'secret.png'}\n\n"
          f"![t][s]\n\n[s]: {other / 'secret.txt'}\n\n"
          f"```{{=html}}\n<video src=\"{other / 'secret.txt'}\"></video><img src='{other / 'secret.png'}'>\n```\n\n\\pagebreak\n\nend\n")
    out = j / "out" / f"d.{fmt}"
    r = hf("create-document", "--format", fmt, "--spec", _spec(j, markdown=md, title="T"), "--out", out, env=env)
    assert r["ok"] is True, r
    with zipfile.ZipFile(out) as z:
        media = [n for n in z.namelist() if "media/" in n and not n.endswith("/")]
        blob = b"".join(z.read(n) for n in z.namelist())
    assert len(media) == 2, media  # the job's own file and the data: image; nothing from the other tenant
    assert b"TOPSECRET-OTHER-TENANT" not in blob and b"secret" not in blob
    # Same document without the jail (plain CLI, one pandoc run): identical apart from what the jail refuses.
    out2 = j / "out" / f"plain.{fmt}"
    r2 = hf("create-document", "--format", fmt, "--spec", _spec(j, markdown="# T\n\ntext\n\n\\pagebreak\n\nend\n", title="T"), "--out", out2)
    r3 = hf("create-document", "--format", fmt, "--spec", _spec(j, markdown="# T\n\ntext\n\n\\pagebreak\n\nend\n", title="T"),
            "--out", j / "out" / f"jailed.{fmt}", env=env)
    assert r2["outline"] == r3["outline"] and abs(r2["size"] - r3["size"]) < 200


@needs_ffmpeg
def test_ffmpeg_never_opens_a_url(tmp_path):
    hits: list[str] = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            hits.append(self.path)
            self.send_response(404)
            self.end_headers()

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        from hermes_files.media import ffprobe
        from hermes_files.util import ToolError

        m3u = tmp_path / "a.m3u8"
        m3u.write_text(f"#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nhttp://127.0.0.1:{srv.server_address[1]}/seg.ts\n#EXT-X-ENDLIST\n")
        os.environ.pop("no_proxy", None)
        try:
            ffprobe(m3u)
        except ToolError:
            pass
        assert hits == []
    finally:
        srv.shutdown()
        srv.server_close()


@needs_lo
def test_libreoffice_profile_blocks_linked_files(tmp_path):
    """A document that links (not embeds) an image elsewhere on disk renders without it; an embedded one still shows."""
    import pymupdf
    from PIL import Image

    from hermes_files.util import libreoffice_convert, profile_xcu

    assert "BlockUntrustedRefererLinks" in profile_xcu() and "OOXMLRecalcMode" not in profile_xcu()
    assert "OOXMLRecalcMode" in profile_xcu(recalc=True)
    secret = tmp_path / "elsewhere" / "secret.png"
    secret.parent.mkdir()
    Image.new("RGB", (64, 64), (255, 0, 0)).save(secret)
    fodt = tmp_path / "doc" / "linked.fodt"
    fodt.parent.mkdir()
    fodt.write_text(f"""<?xml version="1.0" encoding="UTF-8"?>
<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
 xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
 xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"
 office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text">
<office:body><office:text><text:p>hello<draw:frame draw:name="i" text:anchor-type="as-char" svg:width="3cm" svg:height="3cm">
<draw:image xlink:href="{secret.as_uri()}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame></text:p>
</office:text></office:body></office:document>""")
    pdf = libreoffice_convert(fodt, "pdf", tmp_path / "o")
    with pymupdf.open(pdf) as d:
        assert "hello" in d[0].get_text()
        red = [1 for i in d[0].get_images() if pymupdf.Pixmap(d, i[0]).pixel(1, 1)[:3] == (255, 0, 0)]
    assert red == []



def test_matplotlib_config_is_per_job(jail, monkeypatch):
    j, _other, env = jail
    monkeypatch.delenv("MPLCONFIGDIR", raising=False)
    spec = _spec(j, type="bar", labels=["a", "b"], series=[{"name": "s", "values": [1, 2]}])
    hf("create-chart", "--spec", spec, "--out", j / "out" / "c.png", env=env)
    assert (j / "tmp" / "mpl").is_dir()  # not a shared /tmp/hermes-files/mpl another job could plant a matplotlibrc in
