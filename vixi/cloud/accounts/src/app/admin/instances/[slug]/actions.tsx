"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Notice, Spinner } from "@/components/form-bits";

const ACTIONS = [
  { id: "wake", label: "Wake", confirm: null },
  { id: "sleep", label: "Sleep", confirm: "Put this agent to sleep now? Open chats lose their connection until it wakes." },
  { id: "restart", label: "Restart", confirm: "Restart this agent? Work in progress is interrupted." },
] as const;

type ActionId = (typeof ACTIONS)[number]["id"];

/** Wake, sleep and restart one agent (POST /api/admin/instances/<slug>/<action>). */
export function InstanceActions({ slug }: { slug: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<ActionId | null>(null);
  const [result, setResult] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  async function run(id: ActionId, confirmText: string | null) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(id);
    setResult(null);
    try {
      const res = await fetch(`/api/admin/instances/${encodeURIComponent(slug)}/${id}`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { message?: string; ready?: boolean };
      if (!res.ok) setResult({ kind: "error", text: body.message ?? `Failed (${res.status}).` });
      else
        setResult({
          kind: "success",
          text: id === "wake" ? (body.ready ? "Awake." : "Waking; refresh in a few seconds.") : id === "sleep" ? "Asleep." : "Restarted.",
        });
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {ACTIONS.map((a) => (
          <button
            key={a.id}
            type="button"
            className={a.id === "restart" ? "btn btn-primary" : "btn btn-secondary"}
            disabled={busy !== null}
            onClick={() => void run(a.id, a.confirm)}
          >
            {busy === a.id ? <Spinner label={`${a.label} in progress`} /> : null}
            {a.label}
          </button>
        ))}
        <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => router.refresh()}>
          Refresh
        </button>
      </div>
      {result ? (
        <div className="mt-3 max-w-[520px]">
          <Notice kind={result.kind}>{result.text}</Notice>
        </div>
      ) : null}
    </div>
  );
}
