---
name: files-media
description: "Find a movie, song, audiobook or book: play or read legally free ones (public domain, CC) in the app, else show where to get it (media_search, media_get)."
triggers: ["find me a movie", "watch a movie", "stream a movie", "play a film", "get me the album", "play a song", "find an ebook", "read a book", "free audiobook", "public domain movie", "watch a classic film", "where can I watch", "where to stream", "download a song", "torrent", "magnet link"]
tools: [media_search, media_get, media_status, media_cancel, media_list]
related: [files-share]
version: 2.0.0
---
# Movies, music, and books

Requires `media_search`; else say unavailable. Downloads only public-domain, CC, or user-supplied legal files—never pirated/copyrighted torrents, whatever the user asks.

## Flow
1. `media_search {query, kind: movie|music|audiobook|book}`:
   - `results` (Internet Archive, LibriVox, Gutenberg, Standard Ebooks, Open Library, Wikimedia, ccMixter, Jamendo): list top hits with title, year, creator, size, source, **licence**.
   - `where_to` (copyrighted): paste its `markdown` unchanged (legal services card); never seek/suggest torrents or free copies.
2. On pick (or clear match): `media_get {ref}` (Archive films use BitTorrent + web seeds, auto HTTP fallback).
3. Paste returned `markdown` **immediately** while downloading (live card streams & tracks progress). Never poll `media_status` unless asked. Books open in EPUB/PDF viewer.
4. Credit source + licence in 1 line (CC BY needs author).

## Notes
- Nothing legal: say so + show `where_to` if present. `media_cancel {job}` stops/frees space; `media_list` shows last 3 days. MKV/AVI auto-convert to MP4/M4A for iPhone/Safari.
- Staging only (if `media_get` schema allows): user-supplied magnet/URL works as `ref` only for files they hold rights to; never search for magnets yourself.
