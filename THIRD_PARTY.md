# Third-party software

Vixi uses software from other projects, under their own licenses. This page lists the copyleft parts, and the parts that
are built into the images. The full list of packages and versions is in `pnpm-lock.yaml`,
`python/hermes_files/requirements.lock` and the Dockerfiles in `images/`. A package's license text ships with the
package, inside the image or the app.

## Agent

| Software | License | Where |
|---|---|---|
| [hermes-agent](https://github.com/NousResearch/hermes-agent) (patched) | MIT, see [NOTICE](NOTICE) | user image |

## Copyleft software

| Software | License | Where |
|---|---|---|
| [PyMuPDF](https://github.com/pymupdf/PyMuPDF) and MuPDF | AGPL-3.0 (or commercial) | files image |
| [FFmpeg](https://ffmpeg.org) (Debian build) | GPL-2.0-or-later | files image |
| [aria2](https://aria2.github.io) | GPL-2.0-or-later, with an OpenSSL exception | where an image or skill installs it |
| [libvips](https://www.libvips.org) | LGPL-2.1-or-later | through `sharp`; its prebuilt package is LGPL-3.0-or-later |
| [libheif](https://github.com/strukturag/libheif) / libheif-js | LGPL-3.0 | control image (HEIC photos); the files image's imaging packages |
| [Piper](https://github.com/OHF-Voice/piper1-gpl) (`piper-tts`) and eSpeak NG | GPL-3.0-or-later | files image (speech) |
| [LibreOffice](https://www.libreoffice.org) | MPL-2.0 | files image |
| [Pandoc](https://pandoc.org) | GPL-2.0-or-later | files image |
| [The Unarchiver's `unar`](https://theunarchiver.com/command-line) | LGPL-2.1-or-later | files image |
| [7-Zip](https://www.7-zip.org) | LGPL-2.1-or-later, parts under other licenses | files image |
| [librsvg](https://gitlab.gnome.org/GNOME/librsvg) and Pango | LGPL-2.1-or-later | files image |
| [BusyBox](https://busybox.net) | GPL-2.0 | sandbox network holder (the official image) |
| [Universal Ctags](https://ctags.io) | GPL-2.0-or-later | devtools image |
| Lightning CSS, resvg, axe-core | MPL-2.0 | web build, control image, tests |
| Debian packages in every image | various; texts in `/usr/share/doc/*/copyright` | all images |

Run as separate services, under their own licenses: [PostgreSQL](https://www.postgresql.org/about/licence/) with
[pgvector](https://github.com/pgvector/pgvector), Redis 7, [Caddy](https://github.com/caddyserver/caddy) (Apache-2.0),
[LiteLLM](https://github.com/BerriAI/litellm) (MIT outside its `enterprise` folder) and, optionally,
[Ollama](https://github.com/ollama/ollama) (MIT).

Please open an issue if something is missing or wrong.
