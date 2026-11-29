// Meeting-bot providers (E3.8). A provider joins a Zoom / Meet / Teams / Webex call with a named bot, records and
// transcribes it, and calls our webhook when it's done. Recall.ai is the first adapter; the interface keeps the service
// independent of it.
import { verifySvix } from "../email/inbound";

export interface TranscriptSegment { speaker: string; email: string | null; text: string; startS: number | null }
export interface CreateBotInput {
  meetingUrl: string; botName: string; joinAt: Date | null;
  /** Posted in the meeting chat when the bot joins (the AI disclosure). */
  chatNotice: string;
  metadata: Record<string, string>;
}
export type ProviderEvent =
  | { kind: "status"; botId: string; status: "joining" | "in_call" | "call_ended" | "failed"; detail: string | null }
  | { kind: "transcript_ready"; botId: string; transcriptId: string | null }
  | { kind: "ignored" };

export interface MeetingBotProvider {
  readonly name: string;
  createBot(i: CreateBotInput): Promise<{ id: string }>;
  /** Cancels a scheduled bot or makes a joined one leave. */
  removeBot(id: string): Promise<void>;
  /** The finished transcript (by its id, or found from the bot). */
  transcript(ref: { botId: string; transcriptId: string | null }): Promise<TranscriptSegment[]>;
  /** Webhook signature check over the raw body. */
  verifyWebhook(headers: Record<string, string | string[] | undefined>, body: string, nowMs: number): boolean;
  parseWebhook(body: unknown): ProviderEvent;
}

export class ProviderError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const STATUS: Record<string, "joining" | "in_call" | "call_ended" | "failed"> = {
  joining_call: "joining", in_waiting_room: "joining", in_call_not_recording: "in_call", in_call_recording: "in_call", recording_permission_allowed: "in_call",
  call_ended: "call_ended", done: "call_ended", fatal: "failed", recording_permission_denied: "failed",
};

/** Recall.ai (https://docs.recall.ai): `Authorization: Token <key>`, Svix-signed webhooks (`webhook-*` or `svix-*` headers). */
export class RecallProvider implements MeetingBotProvider {
  readonly name = "recall";
  constructor(private o: { baseUrl: string; apiKey: string; webhookSecret: string | null; fetch: typeof fetch }) {}

  private async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await this.o.fetch(`${this.o.baseUrl.replace(/\/$/, "")}${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Token ${this.o.apiKey}`, accept: "application/json", ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (!res.ok) throw new ProviderError(res.status, `Recall.ai ${path.split("/").slice(0, 4).join("/")} returned ${res.status}`);
    const t = await res.text();
    return (t ? JSON.parse(t) : {}) as T;
  }

  async createBot(i: CreateBotInput) {
    const r = await this.call<{ id?: string }>("/api/v1/bot/", { method: "POST", body: {
      meeting_url: i.meetingUrl, bot_name: i.botName.slice(0, 100),
      ...(i.joinAt ? { join_at: i.joinAt.toISOString() } : {}),
      chat: { on_bot_join: { send_to: "everyone", message: i.chatNotice.slice(0, 1000) } },
      recording_config: { transcript: { provider: { meeting_captions: {} } } },
      metadata: i.metadata,
    } });
    if (!r.id) throw new ProviderError(502, "Recall.ai didn't return a bot id");
    return { id: r.id };
  }

  async removeBot(id: string) {
    await this.call(`/api/v1/bot/${encodeURIComponent(id)}/`, { method: "DELETE" }).catch(async () => {
      await this.call(`/api/v1/bot/${encodeURIComponent(id)}/leave_call/`, { method: "POST", body: {} });
    });
  }

  async transcript(ref: { botId: string; transcriptId: string | null }): Promise<TranscriptSegment[]> {
    let tid = ref.transcriptId;
    if (!tid) {
      const bot = await this.call<{ recordings?: Array<{ media_shortcuts?: { transcript?: { id?: string } } }> }>(`/api/v1/bot/${encodeURIComponent(ref.botId)}/`);
      tid = bot.recordings?.[0]?.media_shortcuts?.transcript?.id ?? null;
      if (!tid) throw new ProviderError(404, "The meeting has no transcript");
    }
    const t = await this.call<{ data?: { download_url?: string }; download_url?: string }>(`/api/v1/transcript/${encodeURIComponent(tid)}/`);
    const url = t.data?.download_url ?? t.download_url;
    if (!url || !/^https:\/\//.test(url)) throw new ProviderError(502, "The transcript has no download link");
    const res = await this.o.fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new ProviderError(res.status, `Transcript download returned ${res.status}`);
    const parts = (await res.json()) as Array<{ participant?: { name?: string | null; email?: string | null }; speaker?: string; words?: Array<{ text?: string; start_timestamp?: { relative?: number } }> }>;
    return (Array.isArray(parts) ? parts : []).map((p) => ({
      speaker: (p.participant?.name ?? p.speaker ?? "Someone").slice(0, 100),
      email: p.participant?.email?.toLowerCase() ?? null,
      text: (p.words ?? []).map((w) => w.text ?? "").join(" ").replace(/\s+/g, " ").trim(),
      startS: p.words?.[0]?.start_timestamp?.relative ?? null,
    })).filter((s) => s.text);
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, body: string, nowMs: number) {
    if (!this.o.webhookSecret) return false;
    const pick = (k: string) => headers[`svix-${k}`] ?? headers[`webhook-${k}`];
    return verifySvix(this.o.webhookSecret, { "svix-id": pick("id"), "svix-timestamp": pick("timestamp"), "svix-signature": pick("signature") }, body, nowMs);
  }

  parseWebhook(body: unknown): ProviderEvent {
    const b = (body ?? {}) as { event?: string; data?: { bot?: { id?: string }; bot_id?: string; transcript?: { id?: string }; status?: { code?: string; message?: string; sub_code?: string }; data?: { code?: string; sub_code?: string } } };
    const ev = String(b.event ?? "");
    const botId = b.data?.bot?.id ?? b.data?.bot_id ?? "";
    if (!botId) return { kind: "ignored" };
    if (ev === "transcript.done") return { kind: "transcript_ready", botId, transcriptId: b.data?.transcript?.id ?? null };
    const code = ev === "bot.status_change" ? b.data?.status?.code ?? "" : ev.startsWith("bot.") ? ev.slice(4) : "";
    const status = STATUS[code];
    if (!status) return { kind: "ignored" };
    return { kind: "status", botId, status, detail: b.data?.status?.sub_code ?? b.data?.data?.sub_code ?? b.data?.status?.message ?? null };
  }
}
