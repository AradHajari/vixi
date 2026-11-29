"use client";
// "p. 4" in an answer: a small chip that jumps to that page of the cited file. If the file's card is on screen it opens
// its reader at the page (right in the chat); otherwise the full preview opens there. Never a new tab.
import { useState } from "react";
import { useT } from "../i18n/provider";
import { citePage } from "./files-ui";
import { FilePreview } from "./file-preview-lazy";
import { useFileMeta } from "./file-data";

export function PageCite({ id, page, label }: { id: string; page: number; label: string }) {
  const t = useT("app.files.preview.reader");
  const meta = useFileMeta(id);
  const [full, setFull] = useState(false);
  const name = meta?.name || "";
  return (
    <>
      <button type="button" className="pr-cite" aria-label={name ? `${name}, ${t("citePage", { n: page })}` : t("citePage", { n: page })}
        title={t("goToPage", { n: page })} onClick={() => { if (!citePage(id, page)) setFull(true); }}>
        {label && !/^\s*$/.test(label) ? label : t("pageShort", { n: page })}
      </button>
      {full && <FilePreview items={[{ id, name: name || id, mime: meta?.mime, size: meta?.size, kind: meta?.kind, page }]} onClose={() => setFull(false)} />}
    </>
  );
}
