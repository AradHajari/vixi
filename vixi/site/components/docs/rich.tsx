import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { SELF_HOST } from "@/lib/downloads";
import { APP_URL, PRIVACY_EMAIL, RELEASES_URL, REPO_URL, SECURITY_EMAIL, SUPPORT_EMAIL, UPSTREAM_URL } from "@/lib/site";

/**
 * Long-form copy (docs, legal) is stored as plain strings in the message files, with three inline marks:
 * **bold**, `code` and [label](href). Placeholders like {appUrl} are filled from lib/site.ts and lib/downloads.ts,
 * so translators never touch URLs and the release only edits one constants file.
 */
export const PLACEHOLDERS: Record<string, string> = {
  appUrl: APP_URL,
  repoUrl: REPO_URL,
  releasesUrl: RELEASES_URL,
  upstreamUrl: UPSTREAM_URL,
  supportEmail: SUPPORT_EMAIL,
  privacyEmail: PRIVACY_EMAIL,
  securityEmail: SECURITY_EMAIL,
  selfHostInstall: SELF_HOST.install,
  selfHostCompose: SELF_HOST.compose,
};

export const fill = (text: string) => text.replace(/\{(\w+)\}/g, (m, k: string) => PLACEHOLDERS[k] ?? m);

const TOKEN = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;

export function Rich({ text }: { text: string }) {
  const s = fill(text);
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of s.matchAll(TOKEN)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const key = i++;
    if (m[1] !== undefined) out.push(<strong key={key}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<code key={key}>{m[2]}</code>);
    else {
      const href = m[4]!;
      const label = m[3]!;
      out.push(/^(https?:|mailto:)/.test(href) ? <a key={key} href={href}>{label}</a> : <Link key={key} href={href}>{label}</Link>);
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return <>{out.map((n, k) => <Fragment key={k}>{n}</Fragment>)}</>;
}

/** Plain text of a rich string (search index, meta descriptions). */
export const plain = (text: string) => fill(text).replace(TOKEN, (_m, b, c, l) => b ?? c ?? l ?? "");
