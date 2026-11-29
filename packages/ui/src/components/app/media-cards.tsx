"use client";
// Media finder cards in chat (docs/MEDIA.md): the live download card (`hermes-download:<job>`: progress, Cancel, a
// player as soon as enough is buffered, then the file cards) and the where-to-watch / listen / read card for
// copyrighted titles (`hermes-title:<card>`: cover, year, synopsis, trailer, legal providers). Built from spans so
// they may sit inside a paragraph. Media play from signed edge URLs (client.mediaUrl), so a 4 GB film streams with
// Range instead of being fetched whole.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  downloadPercent, fileMediaPath, formatBytes, jobStreamPath, safeProviderUrl, srtToVtt, subtitleLang, trailerEmbedUrl,
  type MediaJob, type TitleCard,
} from "@hermes/client";
import { errorMessage } from "../../lib/hermes";
import { useT } from "../i18n/provider";
import { cx } from "../ui";
import { useApp } from "./app-root";
import { useFileUrl } from "./file-data";
import { FileCard } from "./files-ui";
import "./media-cards.css";

const ACTIVE = new Set(["downloading", "converting", "sharing"]);
const statusOf = (e: unknown) => (e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) || 0 : 0);

/** Polls a download while it runs (2 s visible, 10 s hidden); stops once it is done, failed or cancelled. */
export function useMediaJob(id: string): { job: MediaJob | null; gone: boolean; error: string | null; refresh: () => void; setJob: (j: MediaJob) => void } {
  const { client } = useApp();
  const [job, setJob] = useState<MediaJob | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ctrl = new AbortController();
    const loop = async () => {
      try {
        const j = await client.mediaJob(id, ctrl.signal);
        if (stop) return;
        setJob(j);
        setError(null);
        if (!ACTIVE.has(j.state)) return;
      } catch (e) {
        if (stop) return;
        if (statusOf(e) === 404) { setGone(true); return; }
        setError(errorMessage(e));
      }
      const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
      timer = setTimeout(loop, hidden ? 10_000 : 2_000);
    };
    void loop();
    return () => { stop = true; ctrl.abort(); if (timer) clearTimeout(timer); };
  }, [client, id, tick]);
  return { job, gone, error, refresh, setJob };
}

/** A subtitle file of the download as a WebVTT blob URL for <track> (SRT converted in the browser), or null. */
function useSubtitleTrack(fileId: string | null): string | null {
  const { url } = useFileUrl(fileId ?? "");
  const [vtt, setVtt] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    let made: string | null = null;
    fetch(url).then((r) => r.text()).then((text) => {
      if (!live) return;
      made = URL.createObjectURL(new Blob([srtToVtt(text)], { type: "text/vtt" }));
      setVtt(made);
    }).catch(() => {});
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [url]);
  return vtt;
}

type Subtitle = { id: string; name: string };

/** A <video>/<audio> fed by a signed, Range-capable edge URL for `path` (a stored file or a running download).
 * The URL goes on the element itself (not a <source>): only then does a failed load (a 503 "buffering" piece) fire
 * `error` on the element, so the player can pick up where it stopped. */
export function StreamPlayer({ path, video, className, autoPlay = false, growing = false, startAt = 0, onTime, onFail, subtitle }: {
  path: string; video: boolean; mime?: string; className?: string; autoPlay?: boolean; growing?: boolean; startAt?: number;
  onTime?: (t: number) => void; onFail?: () => void; subtitle?: Subtitle | null;
}) {
  const { client } = useApp();
  const t = useT("app.media");
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [retries, setRetries] = useState(0);
  const [round, setRound] = useState(0);
  const el = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const resumeAt = useRef(startAt);
  const track = useSubtitleTrack(video && subtitle ? subtitle.id : null);
  useEffect(() => {
    let live = true;
    setFailed(false);
    client.mediaUrl(path).then((u) => { if (live) setSrc(u); }, () => { if (live) { setFailed(true); onFail?.(); } });
    return () => { live = false; };
  }, [client, path, round]); // eslint-disable-line react-hooks/exhaustive-deps
  if (failed) {
    return (
      <span className="mc-player-error" role="alert">
        {t("player.failed")}
        <button type="button" className="mc-link-btn" onClick={() => { setFailed(false); setRetries(0); setSrc(null); setRound((n) => n + 1); }}>{t("download.retry")}</button>
      </span>
    );
  }
  if (!src) return <span className={cx("mc-player-wait", video && "is-video")} role="status" aria-busy="true">{t("player.loading")}</span>;
  // A piece that is not downloaded yet makes the element give up (503 "buffering"): start again where it stopped. A
  // stored file that fails twice really can't be played here (codec): say so instead of retrying forever.
  const onError = () => {
    const at = el.current?.currentTime || resumeAt.current;
    if (retries >= (growing ? 20 : 2)) { setFailed(true); onFail?.(); return; }
    resumeAt.current = at;
    setTimeout(() => setRetries((n) => n + 1), growing ? 2000 : 500);
  };
  const onLoaded = () => {
    const e = el.current;
    if (!e || !resumeAt.current) return;
    e.currentTime = resumeAt.current;
    if (autoPlay || retries) void e.play().catch(() => {});
  };
  const onTimeUpdate = () => { if (el.current) { resumeAt.current = el.current.currentTime; onTime?.(el.current.currentTime); } };
  const common = {
    ref: el, key: `${src}#${round}.${retries}`, src, controls: true, preload: "metadata" as const, autoPlay,
    onError, onLoadedMetadata: onLoaded, onTimeUpdate,
  };
  return video ? (
    <video {...common} className={cx("mc-video", className)} playsInline onClick={(e) => e.stopPropagation()}>
      {track && <track kind="subtitles" src={track} srcLang={subtitleLang(subtitle!.name) ?? "en"} label={subtitle!.name} default />}
    </video>
  ) : (
    <audio {...common} className={cx("mc-audio", className)} />
  );
}

function Bar({ pct, label, text }: { pct: number | null; label: string; text?: string }) {
  return (
    <span className="mc-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}
      aria-valuetext={text} data-indeterminate={pct == null || undefined}>
      <span className="mc-bar-fill" style={{ width: pct == null ? undefined : `${pct}%` }} />
    </span>
  );
}

function statusLine(job: MediaJob, t: ReturnType<typeof useT>): string {
  const p = job.progress ?? {};
  if (job.state === "converting") return typeof p.convertPct === "number" ? t("download.converting", { pct: p.convertPct }) : t("download.convertingNoPct");
  if (job.state === "sharing") return t("download.sharing");
  if (p.fetching_metadata) return t("download.peers", { peers: p.peers ?? 0 });
  if (!p.total) return t("download.starting");
  const bits = [t("download.progress", { pct: downloadPercent(job) ?? 0, total: formatBytes(p.total) })];
  if (p.speed) bits.push(t("download.speed", { speed: formatBytes(p.speed) }));
  if (p.eta) bits.push(t("download.eta", { eta: p.eta }));
  if (p.peers) bits.push(t("download.peerCount", { n: p.peers }));
  if (job.note) bits.push(t("download.switchedToDirect"));
  return bits.join(" · ");
}

/** The live card media_get puts in the chat. */
export function DownloadCard({ id, name }: { id: string; name: string }) {
  const { client, toast } = useApp();
  const t = useT("app.media");
  const { job, gone, error, setJob } = useMediaJob(id);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  // Where the stream-while-downloading player was, so the finished file picks up there instead of from the start.
  const position = useRef(0);
  const title = job?.title || name;

  const cancel = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await client.cancelMediaJob(id);
      if (job) setJob({ ...job, state: r.state as MediaJob["state"] });
    } catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  };

  if (gone) return <FileCard name={title} note={t("download.unavailable")} className="md-file-error" />;
  if (!job) {
    return (
      <span className="mc-card is-loading" aria-busy="true">
        <span className="mc-head"><span className="mc-title">{title}</span></span>
        <Bar pct={null} label={t("download.aria", { title })} />
        {error && <span className="mc-meta">{error}</span>}
      </span>
    );
  }
  if (job.state === "done") {
    const files = job.files ?? [];
    const main = files.find((f) => f.kind === "video" || f.kind === "audio");
    const sub = main?.kind === "video" ? files.find((f) => /\.(srt|vtt)$/i.test(f.name)) : undefined;
    return (
      <span className="mc-done">
        {main && <StreamPlayer path={fileMediaPath(main.id)} video={main.kind === "video"} mime={main.mime}
          startAt={position.current} autoPlay={playing} subtitle={sub ? { id: sub.id, name: sub.name } : null} />}
        <span className="md-files">
          {files.map((f) => <FileCard key={f.id} id={f.id} name={f.name} size={f.size} kind={f.kind} mime={f.mime} />)}
        </span>
        <Credits job={job} />
      </span>
    );
  }
  if (job.state === "failed" || job.state === "cancelled") {
    return (
      <span className="mc-card" data-state={job.state} role="status">
        <span className="mc-head"><span className="mc-title">{title}</span></span>
        <span className="mc-meta mc-error">{job.state === "cancelled" ? t("download.cancelled") : `${t("download.failed")}${job.error ? `: ${job.error}` : ""}`}</span>
      </span>
    );
  }
  const s = job.stream;
  const video = (s?.mime ?? "").startsWith("video/") || job.kind === "movie";
  const pct = downloadPercent(job);
  const bufferPct = s && s.size ? Math.min(99, Math.floor((100 * s.buffered) / Math.max(1, Math.min(s.size, Math.max(4 << 20, s.size / 100))))) : 0;
  return (
    <span className="mc-card" data-state={job.state} aria-label={t("download.aria", { title })}>
      <span className="mc-head">
        <span className="mc-title">{title}</span>
        <button type="button" className="mc-cancel" onClick={cancel} disabled={busy} title={t("download.cancelTitle")}>{t("download.cancel")}</button>
      </span>
      <Bar pct={pct} label={t("download.aria", { title })} text={statusLine(job, t)} />
      {/* Not a live region: speed and ETA change every 2 s. The play button / hint below is (announced once ready). */}
      <span className="mc-meta">{statusLine(job, t)}</span>
      <span className="mc-live" aria-live="polite">
      {s && s.playable && job.state === "downloading" && (
        playing ? (
          <StreamPlayer path={jobStreamPath(id)} video={video} mime={s.mime} autoPlay growing onTime={(at) => { position.current = at; }} />
        ) : s.ready ? (
          <span className="mc-play-row">
            <button type="button" className="mc-play" onClick={() => setPlaying(true)}>{t("download.playNow")}</button>
            <span className="mc-hint">{t("download.playWhileDownloading")}</span>
          </span>
        ) : (
          <span className="mc-hint">{t("download.buffering", { pct: bufferPct })}</span>
        )
      )}
      {s && !s.playable && job.state === "downloading" && <span className="mc-hint">{t("download.playsWhenDone")}</span>}
      </span>
      <Credits job={job} />
    </span>
  );
}

function Credits({ job }: { job: MediaJob }) {
  const t = useT("app.media");
  const lic = job.license;
  if (!job.source && !lic) return null;
  const licUrl = safeProviderUrl(lic?.url ?? null);
  return (
    <span className="mc-credits">
      {job.attribution && <span className="mc-attribution">{t("download.credit", { text: job.attribution })}</span>}
      {job.source && <span>{t("download.fromSource", { source: job.source })}{job.via === "torrent" ? ` · ${t("download.viaTorrent")}` : ""}</span>}
      {lic && (
        <span>
          {" · "}
          {licUrl ? <a href={licUrl} target="_blank" rel="noopener noreferrer nofollow">{t("download.licence", { name: lic.name })}</a> : t("download.licence", { name: lic.name })}
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- where to watch / listen / read

function useTitleCard(id: string) {
  const { client } = useApp();
  const [card, setCard] = useState<TitleCard | null>(null);
  const [gone, setGone] = useState(false);
  const [img, setImg] = useState<string | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    let url: string | null = null;
    client.titleCard(id, ctrl.signal).then(async (c) => {
      setCard(c);
      if (!c.hasImage) return;
      const r = await client.titleCardImage(id, ctrl.signal);
      url = URL.createObjectURL(await r.blob());
      if (ctrl.signal.aborted) URL.revokeObjectURL(url); else setImg(url);
    }).catch((e) => { if (!ctrl.signal.aborted && statusOf(e) === 404) setGone(true); });
    return () => { ctrl.abort(); if (url) URL.revokeObjectURL(url); };
  }, [client, id]);
  return { card, gone, img };
}

export function TitleCardView({ id, name }: { id: string; name: string }) {
  const t = useT("app.media");
  const { card, gone, img } = useTitleCard(id);
  const [trailer, setTrailer] = useState(false);
  const [more, setMore] = useState(false);
  if (gone) return <FileCard name={name} note={t("title.unavailable")} className="md-file-error" />;
  if (!card) return <span className="mc-title-card is-loading" aria-busy="true"><span className="mc-cover files-thumb-shimmer" /><span className="mc-body"><span className="mc-title">{name}</span></span></span>;
  const verb = card.verb ?? (card.kind === "movie" ? "watch" : card.kind === "music" ? "listen" : "read");
  const embed = trailerEmbedUrl(card.trailer?.youtube);
  const trailerUrl = safeProviderUrl(card.trailer?.url);
  const heading = [card.title || name, card.year ? `(${card.year})` : null].filter(Boolean).join(" ");
  const synopsis = card.synopsis ?? "";
  const long = synopsis.length > 260;
  return (
    <span className="mc-title-card" role="group" aria-label={t("title.aria", { title: heading, verb })} data-kind={card.kind}>
      <span className="mc-cover" data-kind={card.kind}>
        {img ? <img src={img} alt="" draggable={false} /> : <span className="mc-cover-empty" aria-hidden>{(card.title || name).slice(0, 1)}</span>}
      </span>
      <span className="mc-body">
        <span className="mc-title">{heading}</span>
        {card.by && <span className="mc-meta">{card.by}</span>}
        {synopsis && (
          <span className="mc-synopsis" data-clamped={long && !more ? true : undefined}>
            {long && !more ? `${synopsis.slice(0, 260).trimEnd()}…` : synopsis}
            {long && <button type="button" className="mc-link-btn" onClick={() => setMore((m) => !m)}>{more ? t("title.less") : t("title.more")}</button>}
          </span>
        )}
        <span className="mc-note">{t("title.copyrighted")}</span>
        {(embed || trailerUrl) && (
          trailer && embed ? (
            <span className="mc-trailer">
              <iframe src={embed} title={t("title.trailer")} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" />
              {trailerUrl && <a className="mc-link-btn" href={trailerUrl} target="_blank" rel="noopener noreferrer nofollow">{t("title.trailerOnYoutube")}</a>}
            </span>
          ) : embed ? (
            <button type="button" className="mc-play" onClick={() => setTrailer(true)}>{t("title.trailer")}</button>
          ) : (
            <a className="mc-play" href={trailerUrl!} target="_blank" rel="noopener noreferrer nofollow">{t("title.trailerOnYoutube")}</a>
          )
        )}
        <span className="mc-where">{t(`title.${verb}`)}</span>
        <span className="mc-providers">
          {card.links.map((l) => {
            const href = safeProviderUrl(l.url);
            return href ? <a key={l.name} className="mc-provider" href={href} target="_blank" rel="noopener noreferrer nofollow" title={t("title.openOn", { name: l.name })}>{l.name}</a> : null;
          })}
        </span>
      </span>
    </span>
  );
}
