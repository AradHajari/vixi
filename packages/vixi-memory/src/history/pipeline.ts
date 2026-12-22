// User messages in, ranked candidates out: sentences → gate → secret check → admission → clusters.
import { admit } from "../core/admission.ts";
import { isFirstPerson } from "../core/entities.ts";
import type { InboxCandidate } from "../core/inbox.ts";
import { PERSONAL_SCOPE, repoForCwd } from "../core/scope.ts";
import { containsSecret } from "../core/scrub.ts";
import type { StorageAdapter } from "../core/storage.ts";
import { jaccard, trigrams } from "../core/views.ts";
import { knownHashes, statementHash } from "./inbox.ts";
import { createRepoDocs } from "./repoDocs.ts";
import { cueStrength, durableSentences, statementKind, typedText } from "./text.ts";
import type { HistoryMessage, HistorySource } from "./types.ts";

export const MAX_CANDIDATES = 60;
const CLUSTER_JACCARD = 0.6;
/** The store's own novelty threshold: at or above it a statement is already remembered. */
const REMEMBERED_JACCARD = 0.8;
/** Clustering compares statements pairwise; past this many the newest win. */
const MAX_STATEMENTS = 4_000;
const RECENCY_HALF_LIFE_MS = 180 * 86_400_000;
const MAX_QUOTE = 200;

interface Statement {
  readonly text: string;
  readonly hash: string;
  readonly grams: ReadonlySet<string>;
  readonly scope: string;
  readonly source: HistorySource;
  readonly session: string;
  readonly quote: string | null;
  readonly cue: number;
  readonly at: number;
}

export interface HistoryDigest {
  readonly add: (message: HistoryMessage) => void;
  readonly sessions: (source: HistorySource) => number;
  /** Best first, without anything offered before or already remembered. */
  readonly candidates: (options: {
    readonly db: StorageAdapter | null;
    readonly now: number;
  }) => ReadonlyArray<InboxCandidate>;
}

/** What surrounded the sentence, for the user to judge it by. Null when it adds nothing. */
const quoteFor = (message: string, sentence: string): string | null => {
  const flat = message.replace(/\s+/g, " ").trim();
  // Checked on the whole message: a cut could hide half a credential from the patterns.
  if (flat === sentence || containsSecret(flat)) return null;
  const at = Math.max(0, flat.indexOf(sentence));
  const start = Math.max(0, Math.min(at - 40, flat.length - MAX_QUOTE));
  return flat.slice(start, start + MAX_QUOTE).trim();
};

const similar = (a: ReadonlySet<string>, b: ReadonlySet<string>, threshold: number) =>
  Math.min(a.size, b.size) >= threshold * Math.max(a.size, b.size) && jaccard(a, b) >= threshold;

const sessionsOf = (members: ReadonlyArray<Statement>) =>
  new Set(members.map((member) => member.session)).size;

const remembered = (db: StorageAdapter | null) => {
  if (db === null) return [];
  return db
    .prepare("SELECT text, scope FROM memory WHERE state = 'active'")
    .all()
    .map((row) => ({ scope: String(row.scope), grams: trigrams(String(row.text)) }));
};

export const createDigest = (): HistoryDigest => {
  const statements: Array<Statement> = [];
  const sessions = new Map<HistorySource, Set<string>>();
  const repoDocs = createRepoDocs();

  return {
    add: (message) => {
      const text = typedText(message.text);
      if (text === "") return;
      const seen = sessions.get(message.source) ?? new Set();
      sessions.set(message.source, seen.add(message.sessionId));
      for (const sentence of durableSentences(text)) {
        if (containsSecret(sentence)) continue;
        const kind = statementKind(sentence);
        const repo = repoForCwd(message.cwd);
        const verdict = admit({
          statement: sentence,
          origin: "extractor",
          kind,
          repoDocs: repo === undefined ? undefined : repoDocs(repo.root),
        });
        if (verdict.status === "rejected") continue;
        statements.push({
          text: sentence,
          hash: statementHash(sentence),
          grams: trigrams(sentence),
          scope:
            kind === "preference" || isFirstPerson(sentence)
              ? PERSONAL_SCOPE
              : (repo?.id ?? PERSONAL_SCOPE),
          source: message.source,
          session: `${message.source}:${message.sessionId}`,
          quote: quoteFor(text, sentence),
          cue: cueStrength(sentence),
          at: message.at,
        });
      }
    },
    sessions: (source) => sessions.get(source)?.size ?? 0,
    candidates: ({ db, now }) => {
      // Newest first, so a cluster is worded the way the user last said it.
      const ordered = statements.toSorted((a, b) => b.at - a.at).slice(0, MAX_STATEMENTS);
      const clusters: Array<{ readonly lead: Statement; readonly members: Array<Statement> }> = [];
      for (const statement of ordered) {
        const home = clusters.find(
          ({ lead }) =>
            lead.scope === statement.scope &&
            (lead.hash === statement.hash || similar(lead.grams, statement.grams, CLUSTER_JACCARD)),
        );
        if (home === undefined) clusters.push({ lead: statement, members: [statement] });
        else home.members.push(statement);
      }
      const offered = db === null ? new Set<string>() : knownHashes(db);
      const active = remembered(db);
      return clusters
        .filter(
          ({ lead, members }) =>
            // A weak cue ("it never worked") counts only when several sessions repeat it.
            (members.some((member) => member.cue > 1) || sessionsOf(members) > 1) &&
            // Any wording counts: a dismissed statement must not come back rephrased.
            !members.some((member) => offered.has(member.hash)) &&
            !active.some(
              (memory) =>
                memory.scope === lead.scope &&
                similar(memory.grams, lead.grams, REMEMBERED_JACCARD),
            ),
        )
        .map(({ lead, members }): InboxCandidate => {
          const distinct = sessionsOf(members);
          const cue = Math.max(...members.map((member) => member.cue));
          const recency = 2 ** (-Math.max(0, now - lead.at) / RECENCY_HALF_LIFE_MS);
          return {
            hash: lead.hash,
            statement: lead.text,
            kind: statementKind(lead.text),
            scope: lead.scope,
            source: lead.source,
            quote: lead.quote,
            sessions: distinct,
            score: Math.round((cue + Math.log2(distinct) + recency) * 1000) / 1000,
            at: lead.at,
          };
        })
        .sort((a, b) => b.score - a.score || (a.hash < b.hash ? -1 : 1))
        .slice(0, MAX_CANDIDATES);
    },
  };
};
