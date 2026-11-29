// S2 (owner notes p3): an answered "Run a command" card no longer sits under the answer as its own card. Once the command
// it was about has finished, the card folds into that command's terminal card / step row as a quiet status ("Allowed
// once"), so a chat with many commands reads as commands, not a list of approval cards. Waiting cards stay prominent, an
// expired card keeps its "Ask again", and a helper's card is never folded (it bubbles from another chat: the helper tree
// and the reload rebuild own it). Pure; a copy of packages/ui/src/components/app/chat/approval-fold.ts (keep the two in step).

/** The states a card folds in: answered, by the person, Auto or the timer. */
const FOLDS = new Set(["approved", "always", "denied", "auto", "timer"]);

export interface FoldableApproval {
  state: string;
  command: string;
  description?: string;
  helper?: unknown;
  cost?: unknown;
  overLimit?: unknown;
  what?: { id: string } | null;
  /** Vixi Auto / Ask-every-time keys: such a card is about a guarded action (a form, an upload, a payment...), which may be
   *  a browser or computer-use step, so it never folds by position alone (only when its command text matches). */
  autoKey?: string | null;
  askKey?: string | null;
  /** The turn's tool count when it was raised (web `UiApproval.after`): the step that asked is the last one started. */
  after?: { tools: number };
}
export interface FoldableCall { id: string; name: string; args: Record<string, unknown> | null; preview: string | null; status: string }

const str = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
/** The command a terminal step ran (same fields as the terminal card). */
export const callCommand = (c: FoldableCall): string => str(c.args?.command) || str(c.args?.cmd) || (c.preview && !/\(…\)$/.test(c.preview) ? str(c.preview) : "");

function sameCommand(a: FoldableApproval, cmd: string): boolean {
  if (!cmd) return false;
  const want = str(a.command);
  if (want && (want === cmd || (want.length >= 4 && (cmd.includes(want) || want.includes(cmd))))) return true;
  // Ask-every-time cards for a device command carry it in the description only ("Run a command on Mac: date").
  return cmd.length >= 4 && str(a.description).includes(cmd);
}

/** Tools that are never a shell command, even when a card names them in `command` ("browser_click"). */
const NOT_SHELL = /^(browser|computer|mouse|keyboard|screen|web|mcp|vision|image|send|message)_/i;

/**
 * True when nothing in the card says it is about anything but a plain command. Only such a card may fold by position (the
 * step running when it was raised, or the turn's only command): a browser form, a message sent as you or an upload that
 * happens in a turn with one `ls` must stay a card, never become the `ls` card's "Allowed once" (or "Denied").
 */
export function plainCommandAsk(a: FoldableApproval): boolean {
  if (a.autoKey || a.askKey) return false;
  if (a.what && (a.what.id === "sendAsYou" || a.what.id === "upload" || a.what.id === "changeInstructions")) return false;
  if (NOT_SHELL.test(str(a.command))) return false;
  return !/\b(cloud browser|browser|web page|form|as you|upload)\b/i.test(str(a.description));
}

/** True when a card may fold at all (answered, the main chat's own, about a command). */
export function canFold(a: FoldableApproval): boolean {
  return FOLDS.has(a.state) && !a.helper && !a.cost && !a.overLimit && a.what?.id !== "changeInstructions";
}

/**
 * Which step each answered card folds into: approval index → call id. A card folds only into a finished command step of
 * the same turn (`isCommand`), one card per step: the step running the same command (the one that was running when it
 * was raised first); else, for a plain command card only (`plainCommandAsk`), on web the step that was running when it
 * was raised, or, when the turn ran one command and had one such card, that command. Anything else stays a card where it was.
 */
export function foldApprovals(approvals: readonly FoldableApproval[], calls: readonly FoldableCall[], isCommand: (c: FoldableCall) => boolean): Map<number, string> {
  const out = new Map<number, string>();
  const cmds = calls.map((c, i) => ({ c, i, cmd: isCommand(c) ? callCommand(c) : null })).filter((x) => x.cmd !== null);
  const taken = new Set<string>();
  const foldable = approvals.map((a, k) => ({ a, k })).filter(({ a }) => canFold(a));
  const unmatched: typeof foldable = [];
  for (const { a, k } of foldable) {
    const hits = cmds.filter((x) => !taken.has(x.c.id) && sameCommand(a, x.cmd!));
    const raisedAt = a.after ? a.after.tools - 1 : -1;
    let hit = hits.find((x) => x.i === raisedAt) ?? (a.after ? [...hits].reverse().find((x) => x.i < a.after!.tools) : undefined) ?? hits[0];
    if (!hit && a.after && plainCommandAsk(a)) { const x = cmds.find((y) => y.i === raisedAt && !taken.has(y.c.id)); if (x) hit = x; }
    if (!hit) { unmatched.push({ a, k }); continue; }
    taken.add(hit.c.id);
    out.set(k, hit.c.id);
  }
  if (unmatched.length === 1 && foldable.length === 1 && cmds.length === 1 && !taken.has(cmds[0]!.c.id) && plainCommandAsk(unmatched[0]!.a)) out.set(unmatched[0]!.k, cmds[0]!.c.id);
  // A step still running keeps its card in view until it ends (the person sees what they allowed while it works).
  for (const [k, id] of out) if (calls.find((c) => c.id === id)?.status === "running") out.delete(k);
  return out;
}
