"use client";
import { useState } from "react";
import { useT } from "./i18n/provider";
import { copyText } from "./ui";

export function CopyButton({ text, label, className = "btn btn-secondary btn-sm" }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  const t = useT("copy");
  return (
    <button
      type="button" className={className} aria-label={label ?? t("copy")}
      onClick={async () => { if (await copyText(text)) { setDone(true); setTimeout(() => setDone(false), 1500); } }}
    >
      {done ? t("copied") : t("copy")}
    </button>
  );
}
