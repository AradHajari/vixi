import { FILE_LINK_TOKEN_RE, type PublicFileLink } from "@hermes/protocol";
import { runtimeConfig } from "@vixi/ui/lib/env";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { shareLocale } from "@/lib/share-locale";
import { getAppMessages } from "@/lib/i18n/app-messages";
import { SharedFile, type SharedFileState } from "@/components/share/shared-file";

/** Control's public metadata for a link: no owner, no path; never wakes the owner's Vixi. */
async function load(token: string): Promise<{ state: SharedFileState; link: PublicFileLink | null }> {
  if (!FILE_LINK_TOKEN_RE.test(token)) return { state: "stopped", link: null };
  try {
    const res = await fetch(`${runtimeConfig().apiUrl}/v1/public/file-links/${token}`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (res.ok) return { state: "ready", link: (await res.json()) as PublicFileLink };
    if (res.status === 410) {
      const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
      // Revoked and unknown look the same (a stopped link can't be told from a guess); only expiry is said as such.
      return { state: body?.error?.code === "expired" ? "expired" : "stopped", link: null };
    }
    if (res.status === 404) return { state: "stopped", link: null };
    return { state: res.status === 429 ? "rateLimited" : "error", link: null };
  } catch {
    return { state: "error", link: null };
  }
}

export default async function SharedFilePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ e?: string }> }) {
  const [{ token }, { e }] = await Promise.all([params, searchParams]);
  const locale = await shareLocale();
  const all = await getAppMessages(locale);
  const messages = { app: { share: ((all as { app?: { share?: Messages } }).app?.share ?? {}) } } as Messages;
  const { state, link } = await load(token);
  return <SharedFile locale={locale} messages={messages} state={state === "ready" && e === "unavailable" ? "unavailable" : state} link={link} />;
}
