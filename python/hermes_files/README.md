# hermes_files

Document/media toolkit behind the `hermes_cloud_files` agent tools (contract: `docs/FILES.md` §3–4). It runs as one
shared service container per worker (`images/hermes-files`, `scripts/worker-files-service.sh`; REBUILD-PLAN §2.9): the
venv `/opt/files` (CPython 3.12) with the CLI `/opt/files/bin/hermes-files` and `hermes_files/server.py` on
`172.17.0.1:8700`. Instances never run the CLI themselves: `hermes_cloud/hermes_plugin/files_client.py` POSTs
`argv + input files` as a tar to `/v1/run` and gets the same one JSON object (plus the output files) back.

Every subcommand prints **one JSON object** on stdout. Failures are `{"ok": false, "error": {"code", "message"}}`
with exit status 1; codes: `not_found`, `bad_args`, `unsupported`, `corrupt`, `encrypted`, `too_large`, `timeout`,
`tool_missing`, `tool_failed`, `no_thumbnail`, `no_audio`, `unsafe_archive`, `internal`. `--timeout S` (before the
subcommand, default 300) caps the whole call; every external tool also has its own timeout.

| Command | Result |
|---|---|
| `info PATH` | `{ok, kind, mime, size, format, width?, height?, pages?, durationS?, sha256}` |
| `inspect PATH [--pages 1-5] [--max-chars N] [--render] [--max-images N] [--out-dir D] [--no-ocr]` | `{ok, kind, mime, size, format, meta, text, truncated, images:[{path, caption, width, height}], notes}` |
| `thumb PATH OUT.webp [--size 512]` | `{ok, path, width, height}` or error `no_thumbnail` |
| `convert PATH --to FMT [--out PATH]` | `{ok, path, mime, size, …}` |
| `create-document --format pdf\|docx\|html\|odt\|epub\|pptx\|md --spec F.json --out PATH` | `{ok, path, mime, size, pages?, notes?}` |
| `create-spreadsheet --spec F.json --out PATH [--format xlsx\|ods\|csv]` | `{ok, path, mime, size, sheets, notes?}` |
| `edit-office PATH --spec F.json --out PATH` | edit an existing docx/pptx/xlsx keeping its formatting; spec `{operations: [{op, …}], allow_loss?}` (ops in `office_edit.py`) → `{ok, path, mime, size, applied: [{op, …counts}], …}` + docx `paragraphs, tables, outline` / pptx `slides, slide_titles` / xlsx `sheets, sheet_info, formulas?` |
| `archive create --out X.zip\|.tar.gz\|.7z FILES…` / `archive extract PATH --out DIR [--max-bytes N]` / `archive list PATH` | `{ok, path, …}` / `{ok, outDir, files, fileCount, bytes, skipped}` / `{ok, format, entries, entryCount, totalSize, encrypted, notes}` |
| `render3d PATH OUT.png [--views 1-4] [--size 800]` | `{ok, path, width, height}` |
| `transcribe PATH [--language xx] [--max-seconds N]` | `{ok, language, languageProbability, durationS, transcribedS, truncated, text, segments:[{start, end, text}], cpuS, wallS}` |
| `speak --text-file F [--voice en_US-lessac-medium] --out X.mp3\|wav\|ogg\|m4a` | `{ok, path, mime, durationS, voice, chunks}` |
| `edu math --spec F` | SymPy `{task: simplify\|factor\|expand\|solve\|diff\|integrate\|limit\|evaluate\|check, expr, var?, order?, lower?, upper?, to?, dir?, other?, at?}` → `{ok, result (ascii, client grammar), result_latex, steps:[{title, latex}], value?, solutions?, equivalent?}` |
| `edu verify --spec F` | quiz keys `{items:[{id, kind: numeric\|math, answer, check_expr?, tolerance?}]}` → `{ok, results:[{id, status: verified\|checked\|mismatch\|invalid\|skipped, computed?, message?}], allVerified}` |
| `edu graph-check --spec F` | GraphSpec (`{spec}`) validated like the apps (zod mirror + the expression grammar in `edu/expr.py`), LaTeX → ascii → `{ok, spec, warnings}` |
| `edu plot --spec F --out X.png\|svg` | GraphSpec → matplotlib image `{ok, path, mime, warnings}` |
| `edu pdf --spec F --out X.pdf` | `{kind: quiz\|test\|deck\|notes\|worksheet\|lesson\|chat\|document, title, …}` → WeasyPrint PDF with typeset math `{ok, path, pages}` (see `edu/pdf.py`) |
| `edu audio --spec F --out X.mp3` | `{segments:[{speaker: A\|B, text}]}` → two-voice (or narrator) recap with piper + ffmpeg `{ok, path, durationS}` |

Education (`hermes_files/edu/`, docs/education/CONTRACT.md §5): math in PDFs is typeset offline as inline SVG by
ziamath (STIX Two Math; fractions, integrals, matrices, cases), falling back to matplotlib mathtext and then to the
TeX source in monospace. LaTeX check expressions with calculus (`\int`, `\frac{d}{dx}`, `\lim`, `\sum`, matrices)
go through SymPy's lark LaTeX parser; everything else uses the same grammar as the apps.

Images returned by `inspect` are PNG/JPEG, ≤ 1568 px on the long edge and ≤ 3.5 MB, written to `--out-dir`
(default: a fresh directory under `/tmp/hermes-files`, override the root with `HERMES_FILES_TMP`).

Speech: `inspect` transcribes audio/video locally (faster-whisper `base`, CPU int8, first 10 min per call) into
`text` with `[mm:ss]` stamps and `meta.transcript_language`; `speak` uses piper (`en_US-lessac-medium`). Both models
are baked into the service image (`/opt/files/models`, sha256-pinned); nothing is downloaded at runtime.
Overrides: `HERMES_FILES_WHISPER_MODEL`, `HERMES_FILES_VOICES`, `HERMES_FILES_STT_THREADS`.

## Dependencies

`requirements.in` → `requirements.lock` (pinned + hashed, linux amd64/arm64, releases ≥ 14 days old):

```sh
uvx --from 'uv>=0.8' uv pip compile --universal --generate-hashes --python-version 3.12 \
  --exclude-newer "$(date -u -v-14d +%F 2>/dev/null || date -u -d '14 days ago' +%F)" requirements.in -o requirements.lock
```

System tools (LibreOffice, pandoc, tesseract, ffmpeg, 7-Zip/unar, rsvg-convert, Pango, fonts) come from
`images/hermes-files/Dockerfile`.

## Tests

The tests generate every fixture at runtime and drive the real CLI. They need LibreOffice, pandoc, tesseract,
ffmpeg and the baked models, so they run inside the image's test stage (native arch only; CI does not run them):

```sh
images/hermes-files/build.sh --target test --progress=plain
# extra pytest args: --build-arg PYTEST_ARGS="-q -rs -k pdf"
```

`tests/test_server.py` (stdlib only, runs anywhere) round-trips `files_client` through `server.py` with a fake CLI.

Locally, `pytest` works in any venv with `requirements.lock` installed (pyproject's `test` extra has only pytest:
`uv run --extra test --with-requirements requirements.lock pytest`); tests whose tools (LibreOffice, pandoc,
tesseract, ffmpeg, rsvg-convert, WeasyPrint's Pango) are missing are skipped.
