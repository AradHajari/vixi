// Pure rules for "Add a computer" (Devices): which actions the card offers on this host, and when "Connect this computer"
// has finished. Kept apart from the components so they are unit-tested (connect-computer-logic.test.ts).
import type { ComputerNode } from "@hermes/client";

/**
 * What the "Add a computer" card shows. A phone cannot pair a computer itself, it only approves a code the computer shows.
 * The desktop shell already has "Connect this computer" in the Computers group above, so only the code fallback here.
 * Everywhere else (a computer's browser) the one-click button comes first and the code form is folded away.
 */
export function pairCardView(host: { kind: "web" | "desktop" | "mobile"; connectThisComputer?: unknown }): { connect: boolean; codeOpen: boolean } {
  const onPhone = host.kind === "mobile";
  const shell = !!host.connectThisComputer;
  return { connect: !onPhone && !shell, codeOpen: onPhone || shell };
}

/** The computers online right now: snapshot taken when "Connect this computer" is pressed. */
export function onlineIds(nodes: Pick<ComputerNode, "id" | "online">[]): Set<string> {
  return new Set(nodes.filter((n) => n.online).map((n) => n.id));
}

/** The computer that came online since the snapshot (a new one, or one that was offline): that is the one just connected. */
export function newlyOnline<T extends Pick<ComputerNode, "id" | "online">>(before: ReadonlySet<string>, nodes: T[]): T | undefined {
  return nodes.find((n) => n.online && !before.has(n.id));
}

/* ---------------- "Connect this computer": why a click cannot (or need not) add one ---------------- */

export type ThisOs = "mac" | "windows" | "linux" | "other";
const sameOs = (os: string, mine: ThisOs): boolean =>
  mine === "mac" ? /^(mac|darwin)/i.test(os) : mine === "windows" ? /^win/i.test(os) : mine === "linux" ? /linux|ubuntu|debian|fedora|arch/i.test(os) : false;

export type ConnectCheck =
  /** Nothing in the way: start pairing. */
  | { kind: "go" }
  /** This very computer is already connected (the desktop shell knows its own node): say so, start nothing. */
  | { kind: "already"; name: string }
  /** The plan has no room for another computer. `maybeThis`: the one online computer of this OS, which may be this one. */
  | { kind: "upgrade"; maybeThis: string | null };

/**
 * Checked before "Connect this computer" starts, from what the app already knows (no extra request):
 * - the desktop shell's own node is in the computers list and online: already connected;
 * - the plan allows one computer and one is already paired: a second one would be refused (403 upgrade_required), and
 *   from a browser nobody would ever tell this page, so it says so itself.
 */
export function connectCheck(o: {
  computers: ReadonlyArray<Pick<ComputerNode, "id" | "name" | "os" | "online"> & { node_id?: string }> | null;
  /** Paired computers that count toward the plan's limit. */
  paired: number;
  /** The plan allows more than one computer (unknown plan = true: the server decides). */
  canAddAnother: boolean;
  /** The desktop shell's own node id, when it runs beside one. */
  localNodeId?: string | null;
  os: ThisOs;
}): ConnectCheck {
  const mine = o.localNodeId ? o.computers?.find((c) => c.node_id === o.localNodeId) : undefined;
  if (mine?.online) return { kind: "already", name: mine.name };
  if (!o.canAddAnother && o.paired >= 1 && !mine) {
    const here = (o.computers ?? []).filter((c) => c.online && sameOs(c.os, o.os));
    return { kind: "upgrade", maybeThis: here.length === 1 ? here[0]!.name : null };
  }
  return { kind: "go" };
}

/**
 * From a browser, while waiting for the Vixi app to pair: the one computer of this OS that was already online at the
 * click. If it is this computer, nothing new will ever come online, so the page says "if this is <name>, it is already
 * connected" instead of spinning for two minutes. Null when there is none, or several (no honest guess).
 */
export function maybeAlreadyConnected(before: ReadonlySet<string>, nodes: ReadonlyArray<Pick<ComputerNode, "id" | "name" | "os" | "online">>, os: ThisOs): string | null {
  const here = nodes.filter((n) => n.online && before.has(n.id) && sameOs(n.os, os));
  return here.length === 1 ? here[0]!.name : null;
}

/** A refused pairing that means "the plan has no room": the API error, or the same thing as text from a desktop shell. */
export function upgradeNeeded(e: unknown): string | null {
  const code = (e as { code?: unknown } | null)?.code;
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (code === "upgrade_required" || /upgrade_required/i.test(msg)) return msg.replace(/^.*upgrade_required:?\s*/i, "") || "";
  return /is part of Vixi AI .*Upgrade to /i.test(msg) ? msg : null;
}

/** Devices → "Open Vixi on your phone" QR: not inside the phone app itself (iOS/Android shell). */
export function showPhoneQr(host: { kind: "web" | "desktop" | "mobile"; platform?: string }): boolean {
  return host.kind !== "mobile" && host.platform !== "ios" && host.platform !== "android";
}
