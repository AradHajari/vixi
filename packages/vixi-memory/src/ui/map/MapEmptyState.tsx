import { msg, part, plural } from "gt-i18n";
import { useState } from "react";

import { useApp } from "../hooks.ts";
import { RingsMark } from "../icons.tsx";

/** One message holds the headline and the lead, so a translation stays whole. */
const splitHeadline = (text: string): readonly [string, string] => {
  const [first] = new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text);
  const headline = first?.segment ?? text;
  return [headline.trim().replace(/[.。]$/u, ""), text.slice(headline.length).trim()];
};

/** What a new memory looks like: nothing, and two ways to start. */
export function MapEmptyState({
  onAdd,
  onReview,
}: {
  readonly onAdd: () => void;
  /** Opens the queue where memories found in past chats wait for approval. */
  readonly onReview: () => void;
}) {
  const { client, t, refresh, report } = useApp();
  const [scan, setScan] = useState<"idle" | "running" | { readonly found: number }>("idle");
  const bootstrap = client.bootstrap?.bind(client);
  const run = async () => {
    if (!bootstrap) return;
    setScan("running");
    try {
      // Applying only fills the review queue. Nothing becomes a memory until the user keeps it.
      const { candidates } = await bootstrap({ apply: true });
      setScan({ found: candidates.length });
      refresh();
      if (candidates.length > 0 && client.checkup) onReview();
    } catch (error) {
      setScan("idle");
      report(error);
    }
  };
  const count = typeof scan === "object" ? scan.found : null;
  const [headline, lead] = splitHeadline(
    t(msg("Your memory starts empty. It grows from what you tell your agents.")),
  );
  return (
    <section className="vm-hero vm-card vm-rise">
      <RingsMark size={96} />
      <h2 className="vm-hero-title">{headline}</h2>
      {lead === "" ? null : <p className="vm-hero-lead">{lead}</p>}
      <div className="vm-hero-actions">
        <button type="button" className="vm-button vm-button-primary" onClick={onAdd}>
          {t(msg("Add first memory"))}
        </button>
        {bootstrap ? (
          <button
            type="button"
            className="vm-button"
            disabled={scan === "running"}
            onClick={() => void run()}
          >
            {scan === "running"
              ? t(msg("Reading past chats…"))
              : t(msg("Bootstrap from past chats"))}
          </button>
        ) : null}
      </div>
      {count === null ? null : (
        <p role="status" className="vm-notice">
          {count === 0
            ? t(msg("Nothing worth remembering turned up in your past chats."))
            : t(
                msg`${plural(
                  { count },
                  {
                    one: part`${{ count }} possible memory is waiting for your review.`,
                    other: part`${{ count }} possible memories are waiting for your review.`,
                  },
                )}`,
              )}
        </p>
      )}
    </section>
  );
}
