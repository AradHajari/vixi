// File sizes for the downloads page. The installers live on the downloads nginx (/files on every website host), not
// in this build, so their sizes are read with a HEAD request at render time and kept in memory for an hour: a newly
// published installer shows its size within the hour, and a page view costs no request in between. A failed or slow
// HEAD just hides the size (and is retried after a minute), it never delays the page by more than the timeout.

const TTL_MS = 60 * 60_000;
const FAILED_TTL_MS = 60_000;
const TIMEOUT_MS = 1500;

type Entry = { bytes: number | null; until: number };
const cache = new Map<string, Entry>();
/** HEADs in flight, so a burst of first views after a restart or expiry asks once per file, not once per view. */
const inflight = new Map<string, Promise<number | null>>();
/** Without a configured web URL the origin comes from the Host header (any *.tavix.dev), so keep the map bounded. */
const MAX_ENTRIES = 64;

function remember(url: string, entry: Entry, at: number) {
  if (cache.size >= MAX_ENTRIES && !cache.has(url)) {
    for (const [k, e] of cache) if (e.until <= at) cache.delete(k);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  }
  cache.set(url, entry);
}

async function headSize(url: string, fetchImpl: typeof fetch): Promise<number | null> {
  try {
    const res = await fetchImpl(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const n = Number(res.headers.get("content-length"));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Size in bytes of each path (e.g. FILES.mac) on `origin`, null when unknown. */
export async function downloadSizes<K extends string>(
  origin: string,
  paths: Record<K, string>,
  { fetchImpl = fetch, now = Date.now }: { fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<Record<K, number | null>> {
  const base = origin.replace(/\/+$/, "");
  const entries = await Promise.all(
    (Object.entries(paths) as [K, string][]).map(async ([key, path]) => {
      const url = base + path;
      const hit = cache.get(url);
      if (hit && hit.until > now()) return [key, hit.bytes] as const;
      let pending = inflight.get(url);
      if (!pending) {
        pending = headSize(url, fetchImpl).then((bytes) => {
          const at = now();
          remember(url, { bytes, until: at + (bytes == null ? FAILED_TTL_MS : TTL_MS) }, at);
          return bytes;
        }).finally(() => inflight.delete(url));
        inflight.set(url, pending);
      }
      return [key, await pending] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<K, number | null>;
}

/** "120 MB" in the page's language (decimal megabytes, as Finder and Explorer show them). */
export function formatSize(bytes: number | null | undefined, locale: string): string | null {
  if (!bytes) return null;
  const mb = bytes / 1_000_000;
  return new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", unitDisplay: "short", maximumFractionDigits: mb < 10 ? 1 : 0 }).format(mb);
}

/** Tests only. */
export function clearDownloadSizeCache() {
  cache.clear();
  inflight.clear();
}
