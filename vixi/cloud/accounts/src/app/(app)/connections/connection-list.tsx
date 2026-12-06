"use client";

import { useState } from "react";
import { Notice } from "@/components/form-bits";

interface Connection {
  id: string;
  app: string;
  label: string;
  status: string;
}

const STATUS: Record<string, string> = {
  active: "Connected",
  expired: "Needs reconnecting: ask Vixi to use it again",
  failed: "Didn't finish connecting",
  revoked: "Access was revoked",
  inactive: "Not in use",
};

export function ConnectionList({ initial }: { initial: Connection[] }) {
  const [items, setItems] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const remove = async (id: string) => {
    setError(null);
    const res = await fetch(`/api/v1/connectors/accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) {
      setError("Couldn't disconnect that app. Try again.");
      return;
    }
    setItems((xs) => xs.filter((c) => c.id !== id));
  };
  if (items.length === 0) return <p className="muted text-[15px]">No apps yet. Ask Vixi to use Gmail, Calendar, GitHub or another app and it will connect it.</p>;
  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ul className="divide-y divide-line border border-line rounded-2xl">
        {items.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div>
              <p className="font-medium">{c.app}</p>
              <p className="muted text-[13px]">
                {c.label} · {STATUS[c.status] ?? c.status}
              </p>
            </div>
            <button type="button" className="btn btn-ghost text-[14px]" onClick={() => void remove(c.id)}>
              Disconnect
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
