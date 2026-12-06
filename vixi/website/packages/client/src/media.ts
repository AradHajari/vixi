// Media finder (docs/MEDIA.md): the live download card (`hermes-download:<job>`), the where-to-watch card
// (`hermes-title:<card>`) and signed media URLs (the edge's `/m/<token>`, so <video>/<audio> can stream with Range).
import { FILES_EDGE_PATH } from "@hermes/protocol";

export const DOWNLOAD_SCHEME = "hermes-download:";
export const TITLE_SCHEME = "hermes-title:";
export const MEDIA_JOB_RE = /^m_[0-9a-f]{10}$/;
export const TITLE_CARD_RE = /^w_[0-9a-f]{10}$/;

export interface MediaLicence { name: string; url?: string | null; attribution?: boolean; commercial?: boolean; derivatives?: boolean }

export interface MediaStreamState {
  name: string; mime: string; size: number;
  /** The browser can play this container while it downloads (MP4/MOV/WebM, MP3/M4A/FLAC/WAV/Ogg). */
  playable: boolean;
  /** Enough of the start (and an MP4's index) is on disk to start playback. */
  ready: boolean;
  /** Bytes on disk from the start without a gap. */
  buffered: number;
  fraction: number;
  complete: boolean;
}

export interface MediaJob {
  id: string; title?: string | null; kind?: string | null;
  state: "downloading" | "converting" | "sharing" | "done" | "failed" | "cancelled";
  source?: string | null; license?: MediaLicence | null; via?: "http" | "torrent" | null;
  /** The credit line an attribution licence (CC BY…) asks for when the work is shared. */
  attribution?: string | null;
  progress?: { done?: number; total?: number; speed?: number; eta?: string | null; peers?: number; seeds?: number; fetching_metadata?: boolean; convertPct?: number | null; reason?: string | null };
  stream?: MediaStreamState | null;
  files?: Array<{ id: string; name: string; kind?: string; size?: number; mime?: string }>;
  error?: string; note?: string;
}

export interface TitleCard {
  id: string; kind: "movie" | "music" | "book"; title?: string | null; year?: number | string | null; by?: string | null;
  synopsis?: string | null; hasImage?: boolean; verb?: "watch" | "listen" | "read";
  trailer?: { youtube?: string; url: string } | null;
  links: Array<{ name: string; url: string }>;
  providers?: Array<{ name: string; type: string }> | null;
  page?: string | null;
}

/** The job id in a `hermes-download:` link, or null. */
export function hermesDownloadId(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(DOWNLOAD_SCHEME)) return null;
  const id = url.slice(DOWNLOAD_SCHEME.length).split(/[?#]/)[0]!;
  return MEDIA_JOB_RE.test(id) ? id : null;
}

/** The card id in a `hermes-title:` link, or null. */
export function hermesTitleId(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(TITLE_SCHEME)) return null;
  const id = url.slice(TITLE_SCHEME.length).split(/[?#]/)[0]!;
  return TITLE_CARD_RE.test(id) ? id : null;
}

export const mediaJobPath = (id: string) => `${FILES_EDGE_PATH}/media/${encodeURIComponent(id)}`;
/** The instance path a signed URL plays: a stored file's bytes or a running download's stream. */
export const fileMediaPath = (fileId: string) => `/hermes-cloud/files/${encodeURIComponent(fileId)}`;
export const jobStreamPath = (jobId: string) => `/hermes-cloud/files/media/${encodeURIComponent(jobId)}/stream`;

/** "42% · 3.1 MB/s · 2m10s left · 12 peers" for the card (sizes in the caller's formatter). */
export function downloadPercent(job: Pick<MediaJob, "state" | "progress">): number | null {
  const p = job.progress;
  if (job.state === "converting") return typeof p?.convertPct === "number" ? p.convertPct : null;
  if (!p?.total) return null;
  return Math.max(0, Math.min(100, Math.floor((100 * (p.done ?? 0)) / p.total)));
}

/** Only https links leave the app from a title card (an agent can't slip a javascript: or app-internal URL in). */
export function safeProviderUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try { const u = new URL(url); return u.protocol === "https:" ? u.toString() : null; } catch { return null; }
}

/** YouTube's privacy-enhanced embed for a trailer id (11 chars), or null. */
export function trailerEmbedUrl(youtube: string | null | undefined): string | null {
  return youtube && /^[\w-]{11}$/.test(youtube) ? `https://www.youtube-nocookie.com/embed/${youtube}?autoplay=1&rel=0` : null;
}

/** An SRT (or WebVTT) subtitle file as WebVTT, which is all a <track> plays. */
export function srtToVtt(text: string): string {
  const body = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").trim();
  if (body.startsWith("WEBVTT")) return `${body}\n`;
  // 00:01:02,345 --> 00:01:04,000 : WebVTT wants a dot before the milliseconds.
  const cues = body.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  return `WEBVTT\n\n${cues}\n`;
}

/** A subtitle file name's language tag ("film.en.srt" → "en"), or null. */
export function subtitleLang(name: string): string | null {
  const m = /\.([a-z]{2,3}(?:-[A-Za-z]{2,4})?)\.(?:srt|vtt)$/i.exec(name);
  return m ? m[1]!.toLowerCase() : null;
}
