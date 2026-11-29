import { describe, expect, it, vi } from "vitest";
import { fakeIpc } from "./fake-ipc";
import { tauriHost } from "./host-tauri";
import type { AppInfo } from "./ipc";

const info: AppInfo = {
  version: "0.1.0", env: "staging", apiUrl: "https://api-staging.vixi.example", edgeUrl: "https://edge-staging.vixi.example", webUrl: "https://www-staging.vixi.example",
  os: "macos", deviceName: "Test Mac", tray: true, updatesConfigured: false, nodeBundled: true, nativeApproval: true, logDir: "/tmp",
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("tauriHost", () => {
  it("describes the install: platform, runtime, origin, caps", () => {
    const { ipc } = fakeIpc();
    const h = tauriHost(ipc, info);
    expect(h.platform).toBe("macos");
    expect(h.kind).toBe("desktop");
    expect(h.runtime).toEqual({ apiUrl: info.apiUrl, edgeUrl: info.edgeUrl, androidApkUrl: null, webUrl: info.webUrl });
    expect(h.origin()).toBe("https://www-staging.vixi.example");
    expect(h.device).toEqual({ name: "Test Mac", platform: "desktop" });
    expect(h.caps).toMatchObject({ files: true, nativeApproval: true, node: true, desktopChrome: true, dictate: false, camera: false, updates: false });
    h.dispose();
  });

  it("leaves approve out where there is no native approval", () => {
    const h = tauriHost(fakeIpc().ipc, { ...info, nativeApproval: false });
    expect("approve" in h).toBe(false);
    expect(h.caps.nativeApproval).toBe(false);
  });

  it("a connect-computer link shows the page and the pill but never starts pairing by itself", async () => {
    const { ipc, calls, emit } = fakeIpc({ pair_start: () => undefined });
    const h = tauriHost(ipc, info);
    const seen: string[] = [];
    h.onDeepLink?.((p: string) => seen.push(p));
    let pill = 0;
    const on = () => { pill += 1; };
    window.addEventListener("vixi:connect-computer", on);
    await tick();
    emit("deep-link", "tavix://connect-computer");
    await tick();
    window.removeEventListener("vixi:connect-computer", on);
    expect(calls.filter((c) => c.cmd === "pair_start")).toEqual([]);
    expect(pill).toBe(1);
    expect(seen).toContain("/app/connections");
    h.dispose();
  });

  it("'Connect this computer' on a computer that is already connected says so and starts no pairing", async () => {
    const { ipc, calls } = fakeIpc({ computer_state: () => ({ paired: true, name: "VIXI-WIN11" }), pair_start: () => undefined });
    const h = tauriHost(ipc, info);
    await expect(h.connectThisComputer!()).rejects.toThrow("already connected as VIXI-WIN11");
    expect(calls.filter((c) => c.cmd === "pair_start")).toEqual([]);
    h.dispose();
  });

  it("'Connect this computer' pairs when this computer is not connected", async () => {
    const { ipc, calls } = fakeIpc({ computer_state: () => ({ paired: false, name: "" }), pair_start: () => undefined });
    const h = tauriHost(ipc, info);
    await h.connectThisComputer!();
    expect(calls.filter((c) => c.cmd === "pair_start")).toHaveLength(1);
    h.dispose();
  });

  it("offers 'Connect automatically' (localCli) on macOS only", () => {
    expect(tauriHost(fakeIpc().ipc, info).caps.localCli).toBe(true);
    expect(tauriHost(fakeIpc().ipc, { ...info, os: "windows" }).caps.localCli).toBe(false);
    expect(tauriHost(fakeIpc().ipc, { ...info, os: "linux" }).caps.localCli).toBe(false);
  });

  it("stores secrets in the keychain under a prefix", async () => {
    const store = new Map<string, string>();
    const { ipc, calls } = fakeIpc({
      secret_get: (a) => store.get(a.key as string) ?? null,
      secret_set: (a) => { store.set(a.key as string, a.value as string); },
      secret_delete: (a) => { store.delete(a.key as string); },
    });
    const s = await tauriHost(ipc, info).secrets!();
    await s.set("tokens", "abc");
    expect(await s.get("tokens")).toBe("abc");
    expect(calls[0]!.args.key).toBe("hermes.tokens");
    await s.delete("tokens");
    expect(await s.get("tokens")).toBeNull();
  });

  it("tells the shell about sign-in and sign-out through the token store, and nothing for other keys (item 75)", async () => {
    const store = new Map<string, string>();
    const { ipc, calls } = fakeIpc({
      secret_get: (a) => store.get(a.key as string) ?? null,
      secret_set: (a) => { store.set(a.key as string, a.value as string); },
      secret_delete: (a) => { store.delete(a.key as string); },
      session_state: () => undefined,
    });
    const s = await tauriHost(ipc, info).secrets!();
    const sessions = () => calls.filter((c) => c.cmd === "session_state").map((c) => c.args.signedIn);
    expect(await s.get("hermes.tokens")).toBeNull(); // launch, signed out
    await s.set("hermes.deviceKey", "k");
    await s.set("hermes.tokens", "{}"); // sign-in
    expect(await s.get("hermes.tokens")).toBe("{}");
    await s.delete("hermes.tokens"); // sign-out
    expect(sessions()).toEqual([false, true, true, false]);
  });

  it("authSession opens the system browser and resolves with the deep link that comes back", async () => {
    const { ipc, calls, emit } = fakeIpc({ open_external: () => undefined });
    const h = tauriHost(ipc, info);
    await tick();
    const p = h.authSession!("https://accounts.google.com/x");
    await tick();
    expect(calls.at(-1)).toEqual({ cmd: "open_external", args: { url: "https://accounts.google.com/x" } });
    emit("deep-link", "tavix://auth/callback?exchange=EX1");
    await expect(p).resolves.toBe("tavix://auth/callback?exchange=EX1");
  });

  it("authSession ignores unrelated links, supersedes an older attempt and times out", async () => {
    vi.useFakeTimers();
    const { ipc, emit } = fakeIpc({ open_external: () => undefined });
    const h = tauriHost(ipc, info, { timeoutMs: 1000 });
    const first = h.authSession!("https://a.example/1");
    const firstErr = first.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(0);
    const second = h.authSession!("https://a.example/2");
    const secondErr = second.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(0);
    expect(await firstErr).toMatch(/started again/);
    emit("deep-link", "tavix://connections");
    await vi.advanceTimersByTimeAsync(1001);
    expect(await secondErr).toMatch(/timed out/);
    vi.useRealTimers();
  });

  it("authSession fails when the browser cannot be opened", async () => {
    const { ipc } = fakeIpc({ open_external: () => { throw new Error("no browser"); } });
    await expect(tauriHost(ipc, info).authSession!("https://x.example")).rejects.toThrow("no browser");
  });

  it("delivers deep links to subscribers, buffering the ones that arrive early", async () => {
    const { ipc, emit } = fakeIpc();
    const h = tauriHost(ipc, info);
    await tick();
    emit("deep-link", "tavix://payments");
    const got: string[] = [];
    const off = h.onDeepLink!((p) => got.push(p));
    expect(got).toEqual(["/app/payments"]);
    emit("deep-link", "vixi://connections");
    expect(got).toEqual(["/app/payments", "/app/connections"]);
    off();
    emit("deep-link", "vixi://devices");
    expect(got).toHaveLength(2);
  });

  it("turns a Quick Ask into a send URL with a fresh native nonce", async () => {
    const { ipc, emit } = fakeIpc();
    let injected = "";
    const h = tauriHost(ipc, info, { nonce: () => "n".repeat(24), setQuickAskGlobal: (n) => { injected = n; } });
    await tick();
    const got: string[] = [];
    h.onDeepLink!((p) => got.push(p));
    emit("quick-ask", { text: "what is on my calendar" });
    expect(injected).toBe("n".repeat(24));
    expect(got).toEqual([`/app?q=what+is+on+my+calendar&send=1&qn=${"n".repeat(24)}`]);
  });

  it("picks files through the dialog and reads only what was picked", async () => {
    const { ipc, calls } = fakeIpc({
      pick_files: () => [{ path: "/a/b.png", name: "b.png", size: 3, mime: "image/png" }],
      read_picked: () => [1, 2, 3],
    });
    const files = await tauriHost(ipc, info).pickFiles!({ accept: ["image/*"] });
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ name: "b.png", type: "image/png", size: 3, path: "/a/b.png" });
    expect(files[0]!.blob.size).toBe(3);
    expect(calls[0]).toEqual({ cmd: "pick_files", args: { accept: ["image/*"], multiple: true } });
  });

  it("refuses files over 64 MB before reading them", async () => {
    const { ipc, calls } = fakeIpc({ pick_files: () => [{ path: "/x", name: "big.mov", size: 65 * 1024 * 1024, mime: "video/quicktime" }] });
    await expect(tauriHost(ipc, info).pickFiles!()).rejects.toThrow(/larger than 64 MB/);
    expect(calls.some((c) => c.cmd === "read_picked")).toBe(false);
  });

  it("saves a blob through the native save dialog", async () => {
    const { ipc, calls } = fakeIpc({ save_file_target: () => "/tmp/my notes.txt", save_file: () => true });
    await tauriHost(ipc, info).saveFile!("notes.txt", new Blob(["hi"]));
    expect(calls.map((c) => c.cmd)).toEqual(["save_file_target", "save_file"]);
    expect(calls[0]!.args).toEqual({ name: "notes.txt" });
    expect(new Uint8Array(calls[1]!.args.raw as ArrayBuffer)).toEqual(new Uint8Array([104, 105]));
    expect(calls[1]!.args.headers).toEqual({ "x-save-path": "%2Ftmp%2Fmy%20notes.txt" });
  });

  it("sends no bytes when the save dialog is cancelled", async () => {
    const { ipc, calls } = fakeIpc({ save_file_target: () => null });
    await tauriHost(ipc, info).saveFile!("notes.txt", new Blob(["hi"]));
    expect(calls.map((c) => c.cmd)).toEqual(["save_file_target"]);
  });

  it("asks for Touch ID and returns the answer; cancel is null", async () => {
    let answer: string | null = "once";
    const { ipc, calls } = fakeIpc({ native_approve: () => answer });
    const h = tauriHost(ipc, info);
    expect(await h.approve!({ title: "Pay", body: "$5" })).toBe("once");
    expect(calls[0]!.args).toMatchObject({ title: "Pay", body: "$5" });
    answer = null;
    expect(await h.approve!({ title: "Pay" })).toBeNull();
  });

  it("no presence check on this computer: the in-app card's own Allow stands, as once and never wider", async () => {
    const { ipc } = fakeIpc({ native_approve: () => "unavailable" });
    expect(await tauriHost(ipc, info).approve!({ title: "Pay" })).toBe("once");
  });

  it("has the Safari switch on a Mac with the helper: reads the node's browsers and flips them through computer_set_browser", async () => {
    let state: Record<string, unknown> = { reachable: true, browsers: [] };
    const { ipc, calls } = fakeIpc({ computer_state: () => state, computer_set_browser: () => ["safari"] });
    const h = tauriHost(ipc, info);
    expect(await h.safari!.enabled()).toBe(false);
    await h.safari!.set(true);
    expect(calls.at(-1)).toEqual({ cmd: "computer_set_browser", args: { browser: "safari", on: true } });
    state = { reachable: true, browsers: ["safari"] };
    expect(await h.safari!.enabled()).toBe(true);
    state = { reachable: false, browsers: [] };
    expect(await h.safari!.enabled()).toBeNull(); // helper not running: the switch is disabled
    expect("safari" in tauriHost(ipc, { ...info, os: "windows" })).toBe(false);
    expect("safari" in tauriHost(ipc, { ...info, nodeBundled: false })).toBe(false);
  });

  it("has the Vixi Chrome window switch (no extension) wherever the helper is bundled, any OS", async () => {
    let state: Record<string, unknown> = { reachable: true, browsers: ["safari"] };
    const { ipc, calls } = fakeIpc({ computer_state: () => state, computer_set_browser: () => ["safari", "vixi-chrome"] });
    const h = tauriHost(ipc, { ...info, os: "windows" });
    expect(await h.vixiChrome!.enabled()).toBe(false);
    await h.vixiChrome!.set(true);
    expect(calls.at(-1)).toEqual({ cmd: "computer_set_browser", args: { browser: "vixi-chrome", on: true } });
    state = { reachable: true, browsers: ["vixi-chrome"] };
    expect(await h.vixiChrome!.enabled()).toBe(true);
    state = { reachable: false };
    expect(await h.vixiChrome!.enabled()).toBeNull();
    expect("vixiChrome" in tauriHost(ipc, { ...info, nodeBundled: false })).toBe(false);
  });

  it("notifies through the OS", async () => {
    const { ipc, calls } = fakeIpc({ notify: () => undefined });
    await tauriHost(ipc, info).notify!({ title: "Done", body: "Your file is ready" });
    expect(calls[0]).toEqual({ cmd: "notify", args: { title: "Done", body: "Your file is ready", chatId: null } });
  });

  it("share falls back to the clipboard when the webview has no share sheet", async () => {
    const { ipc, calls } = fakeIpc({ copy_text: () => undefined });
    await tauriHost(ipc, info).share!({ text: "Look", url: "https://tavix.dev/x" });
    expect(calls[0]).toEqual({ cmd: "copy_text", args: { text: "Look\nhttps://tavix.dev/x" } });
  });

  it("tells Rust the UI has painted", () => {
    const { ipc, calls } = fakeIpc({ window_ready: () => undefined });
    tauriHost(ipc, info).ready!();
    expect(calls[0]!.cmd).toBe("window_ready");
  });
});

describe("watchKeychain", () => {
  it("announces a slow keychain call and clears when it finishes", async () => {
    const { watchKeychain, KEYCHAIN_WAIT_EVENT } = await import("./host-tauri");
    const seen: boolean[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<boolean>).detail);
    window.addEventListener(KEYCHAIN_WAIT_EVENT, on);
    let release!: (v: string | null) => void;
    const store = watchKeychain({ get: () => new Promise<string | null>((r) => { release = r; }), set: async () => undefined, delete: async () => undefined }, 20);
    const p = store.get("k");
    await new Promise((r) => setTimeout(r, 60));
    expect(seen).toEqual([true]);
    release("v");
    expect(await p).toBe("v");
    expect(seen).toEqual([true, false]);
    await store.set("a", "b");
    expect(seen).toEqual([true, false]);
    window.removeEventListener(KEYCHAIN_WAIT_EVENT, on);
  });

  it("does not show for a prompt denial, shows once for overlapping slow calls, hides when the last returns", async () => {
    const { watchKeychain, KEYCHAIN_WAIT_EVENT } = await import("./host-tauri");
    const seen: boolean[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<boolean>).detail);
    window.addEventListener(KEYCHAIN_WAIT_EVENT, on);
    const denied = watchKeychain({ get: async () => { throw new Error("denied"); }, set: async () => undefined, delete: async () => undefined }, 20);
    await expect(denied.get("k")).rejects.toThrow("denied");
    expect(seen).toEqual([]);
    const rel: Array<(v: string | null) => void> = [];
    const hang = () => new Promise<string | null>((r) => { rel.push(r); });
    const a = watchKeychain({ get: hang, set: async () => undefined, delete: async () => undefined }, 20);
    const p1 = a.get("x"), p2 = a.get("y");
    await new Promise((r) => setTimeout(r, 60));
    expect(seen).toEqual([true]);
    rel[0]!(null); await p1;
    expect(seen).toEqual([true]);
    rel[1]!(null); await p2;
    expect(seen).toEqual([true, false]);
    window.removeEventListener(KEYCHAIN_WAIT_EVENT, on);
  });

  it("reads the keychain once per key and keeps writes in step", async () => {
    const { keychainStore } = await import("./host-tauri");
    const calls: string[] = [];
    const ipc = { invoke: async (cmd: string) => { calls.push(cmd); return cmd === "secret_get" ? "tok" : undefined; }, listen: async () => () => undefined } as never;
    const s = keychainStore(ipc, "p.");
    expect(await s.get("t")).toBe("tok");
    expect(await s.get("t")).toBe("tok");
    expect(calls).toEqual(["secret_get"]);
    await s.delete("t");
    expect(await s.get("t")).toBeNull();
    expect(calls).toEqual(["secret_get", "secret_delete"]);
  });
});
