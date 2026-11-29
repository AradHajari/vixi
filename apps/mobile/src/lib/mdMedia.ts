// Which parts of a markdown block are stored files / pictures / lesson cards (lifted out as cards or chips below the text).
// Pure (no react-native), so vitest runs it in node.
import { hermesFileId } from "@hermes/client";
import { parseEduLink } from "@hermes/client/edu";
import type { Token, Tokens } from "marked";
import { mediaPathOf } from "./files";

type EduKind = NonNullable<ReturnType<typeof parseEduLink>>["kind"];
export interface MdMedia {
  files: Array<{ id: string; name: string }>;
  images: Array<{ src: string; alt: string; file?: string }>;
  paths: string[];
  edu: Array<{ kind: EduKind; id: string; label: string }>;
  onlyMedia: boolean;
}

const isMediaHref = (href: string) => !!(hermesFileId(href) || mediaPathOf(href) || parseEduLink(href));

/** The inline tokens with emphasis wrappers (`**[a.pdf](hermes-file:…)**`) opened up; links are kept whole. */
export function flatInline(tokens: Token[] | undefined): Token[] {
  const out: Token[] = [];
  for (const t of tokens ?? []) {
    if ((t.type === "strong" || t.type === "em" || t.type === "del") && (t as Tokens.Strong).tokens) out.push(...flatInline((t as Tokens.Strong).tokens));
    else out.push(t);
  }
  return out;
}

/** Links / images in a paragraph or list item that point at stored files or pictures. */
export function mediaOf(tokens: Token[] | undefined): MdMedia {
  const files: MdMedia["files"] = [];
  const paths: string[] = [];
  const edu: MdMedia["edu"] = [];
  const images: MdMedia["images"] = [];
  let onlyMedia = true;
  for (const t of flatInline(tokens)) {
    if (t.type === "image") {
      const im = t as Tokens.Image;
      images.push({ src: im.href, alt: im.text, file: hermesFileId(im.href) ?? undefined });
    } else if (t.type === "link" && isMediaHref((t as Tokens.Link).href)) {
      const l = t as Tokens.Link;
      const fid = hermesFileId(l.href), path = mediaPathOf(l.href), e = parseEduLink(l.href);
      if (fid) { if (!files.some((f) => f.id === fid)) files.push({ id: fid, name: l.text || "File" }); }
      else if (path) { if (!paths.includes(path)) paths.push(path); }
      else if (e) edu.push({ kind: e.kind, id: e.id, label: l.text.trim() });
    } else if (!(t.type === "text" && !(t as Tokens.Text).text.trim()) && t.type !== "br") onlyMedia = false;
  }
  return { files, images, paths, edu, onlyMedia: onlyMedia && files.length + images.length + paths.length + edu.length > 0 };
}
