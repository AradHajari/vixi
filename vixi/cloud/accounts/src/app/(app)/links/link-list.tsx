"use client";

import { useState } from "react";
import { Notice } from "@/components/form-bits";
import type { ShareDto } from "@/lib/shares";

const STATE_LABEL = { active: "Active", expired: "Expired", revoked: "Stopped" } as const;

function meta(s: ShareDto): string {
  const parts = [s.kind === "chat" ? "Chat" : "File", `shared ${new Date(s.createdAt).toLocaleDateString()}`];
  if (s.state === "active") parts.push(s.expiresAt ? `expires ${new Date(s.expiresAt).toLocaleDateString()}` : "no expiry");
  parts.push(s.opens === 1 ? "opened once" : `opened ${s.opens} times`);
  return parts.join(" · ");
}

export function LinkList({ initial }: { initial: ShareDto[] }) {
  const [items, setItems] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const stop = async (id: string) => {
    setError(null);
    const res = await fetch(`/api/shares/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) {
      setError("Couldn't stop sharing that link. Try again.");
      return;
    }
    setItems((xs) => xs.map((s) => (s.id === id ? { ...s, state: "revoked", revokedAt: new Date().toISOString() } : s)));
  };

  const copy = async (s: ShareDto) => {
    try {
      await navigator.clipboard.writeText(s.url);
      setCopied(s.id);
      setTimeout(() => setCopied((c) => (c === s.id ? null : c)), 1500);
    } catch {
      setError("Couldn't copy the link.");
    }
  };

  if (items.length === 0) {
    return <p className="muted text-[15px]">Nothing shared yet. Use Share on a chat or a file in Vixi to make a link.</p>;
  }
  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ul className="divide-y divide-line border border-line rounded-2xl" data-testid="share-list">
        {items.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-state={s.state}>
            <div className="min-w-0 flex-1">
              <p className="font-medium truncate">
                {s.state === "active" ? (
                  <a className="hover:underline" href={s.url} target="_blank" rel="noopener noreferrer">
                    {s.title}
                  </a>
                ) : (
                  s.title
                )}
              </p>
              <p className="muted text-[13px]">
                {s.state !== "active" ? `${STATE_LABEL[s.state]} · ` : ""}
                {meta(s)}
              </p>
            </div>
            {s.state === "active" ? (
              <div className="flex items-center gap-1">
                <button type="button" className="btn btn-ghost text-[14px]" onClick={() => void copy(s)}>
                  {copied === s.id ? "Copied" : "Copy link"}
                </button>
                <button type="button" className="btn btn-ghost text-[14px] text-danger" onClick={() => void stop(s.id)}>
                  Stop sharing
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
