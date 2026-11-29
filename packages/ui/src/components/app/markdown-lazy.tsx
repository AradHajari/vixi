"use client";
// The reply renderer (GFM, math, code, cards: react-markdown + micromark + the edu block parser) is split out of the
// first load (sf3-bundle) and fetched right after it, in parallel with the chat's history read, so a reply nearly never
// waits for it. If one does, its text shows as plain paragraphs in the same box until the renderer arrives.
import type { ComponentProps } from "react";
import { cx } from "../ui";
import { lazyPart } from "../lazy-part";
import type { Markdown as MarkdownImpl } from "./markdown";

type Props = ComponentProps<typeof MarkdownImpl>;
export const Markdown = lazyPart<Props>(async () => (await import("./markdown")).Markdown as unknown as React.ComponentType<Props>,
  (p) => <div className={cx("tvx-md", p.className)} style={{ whiteSpace: "pre-wrap" }}>{p.text}</div>, { soon: true });
