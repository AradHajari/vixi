import { describe, expect, it } from "vitest";
import { ROOT_KEY, memberKey, type MemberKey } from "@hermes/client";
import { PushedEntry } from "./focus";

const A = memberKey("run_aaaaaa", "A"), B = memberKey("run_bbbbbb", "B"), A1 = memberKey("run_aaaaaa", "A1");

/** A browser history stack driven like the page: each URL that lands runs the controller's effect. */
function page(sid: string) {
  const p = new PushedEntry();
  const stack: Array<{ sid: string; key: MemberKey }> = [{ sid, key: ROOT_KEY }];
  let i = 0;
  let shown = stack[0]!;
  const land = () => { const prev = shown.key; shown = stack[i]!; p.landed(shown.sid, shown.key, prev, stack.length); };
  return {
    p,
    open(key: MemberKey) {   // useTeamFocusController.open
      if (shown.key === ROOT_KEY) { p.pushed(shown.sid, key); stack.splice(i + 1, Infinity, { sid: shown.sid, key }); i++; }
      else { p.replaced(shown.sid, key); stack[i] = { sid: shown.sid, key }; }
      land();
    },
    push(to: { sid: string; key: MemberKey }) { stack.splice(i + 1, Infinity, to); i++; land(); },   // a notification / push tap
    close() {   // useTeamFocusController.close → back or replace with the main chat
      if (p.takeBack(stack.length)) i--; else stack[i] = { sid: shown.sid, key: ROOT_KEY };
      land();
    },
    get at() { return shown; },
  };
}

describe("Back from a helper's chat goes to the main chat it belongs to (PushedEntry)", () => {
  it("opened from the main chat: Back goes back in history to it", () => {
    const pg = page("chat1");
    pg.open(A);
    pg.close();
    expect(pg.at).toEqual({ sid: "chat1", key: ROOT_KEY });
  });
  it("helper → sub-helper replaces the entry: Back still lands on the main chat", () => {
    const pg = page("chat1");
    pg.open(A); pg.open(A1);
    pg.close();
    expect(pg.at).toEqual({ sid: "chat1", key: ROOT_KEY });
  });
  it("a notification opens another chat's helper while one is open: Back lands on THAT chat's main thread, not the old helper", () => {
    const pg = page("chat1");
    pg.open(A);
    pg.push({ sid: "chat2", key: B });
    pg.close();
    expect(pg.at).toEqual({ sid: "chat2", key: ROOT_KEY });
  });
  it("a notification opens another helper of the same chat: Back lands on the main chat, not the previous helper", () => {
    const pg = page("chat1");
    pg.open(A);
    pg.push({ sid: "chat1", key: B });
    pg.close();
    expect(pg.at).toEqual({ sid: "chat1", key: ROOT_KEY });
  });
  it("a push for the helper already on screen (a duplicate entry): one Back still reaches the main chat", () => {
    const pg = page("chat1");
    pg.open(A);
    pg.push({ sid: "chat1", key: A });
    pg.close();
    expect(pg.at).toEqual({ sid: "chat1", key: ROOT_KEY });
  });
  it("a deep link straight into a helper: Back replaces with its main chat", () => {
    const pg = page("chat1");
    pg.push({ sid: "chat1", key: A });
    pg.close();
    expect(pg.at).toEqual({ sid: "chat1", key: ROOT_KEY });
    expect(pg.p.active).toBe(false);
  });
  it("a render at the main chat before the push lands keeps the entry", () => {
    const p = new PushedEntry();
    p.pushed("chat1", A);
    p.landed("chat1", ROOT_KEY, ROOT_KEY, 1);   // a streamed token re-renders the main chat first
    expect(p.active).toBe(true);
    p.landed("chat1", A, ROOT_KEY, 2);
    expect(p.takeBack(2)).toBe(true);
  });
});
