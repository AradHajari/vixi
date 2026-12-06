"use client";

import { useState } from "react";
import { Notice } from "@/components/form-bits";

interface Device {
  id: string;
  platform: string;
  name: string | null;
  updatedAt: string;
}

const PLATFORM: Record<string, string> = { ios: "iPhone or iPad", android: "Android", macos: "Mac", windows: "Windows", web: "Browser" };

export function DeviceList({ initial }: { initial: Device[] }) {
  const [items, setItems] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const remove = async (id: string) => {
    setError(null);
    const res = await fetch(`/api/push/register/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) {
      setError("Couldn't remove that device. Try again.");
      return;
    }
    setItems((xs) => xs.filter((d) => d.id !== id));
  };
  if (items.length === 0) return <p className="muted text-[15px]">No devices yet. Sign in on the apps to get notifications.</p>;
  return (
    <div className="grid gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ul className="divide-y divide-line border border-line rounded-2xl">
        {items.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div>
              <p className="font-medium">{d.name || PLATFORM[d.platform] || d.platform}</p>
              <p className="muted text-[13px]">Last seen {new Date(d.updatedAt).toLocaleDateString()}</p>
            </div>
            <button type="button" className="btn btn-ghost text-[14px]" onClick={() => void remove(d.id)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
