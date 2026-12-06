import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (orig) => {
  const real = await orig<typeof import("node:fs")>();
  return { ...real, readdirSync: ((p: string, ...a: unknown[]) => (String(p).endsWith("public/dl") ? ["hermes_node-0.1.1-py3-none-any.whl"] : (real.readdirSync as (...x: unknown[]) => unknown)(p, ...a))) as typeof real.readdirSync };
});

const { GET } = await import("./route");
const tmp = mkdtempSync(join(tmpdir(), "node-sh-"));
let script = "";

beforeAll(async () => {
  script = await GET(new Request("https://app.example.test/install/node.sh")).text();
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Runs the generated installer on a fake machine: stub uv/uname/launchctl/systemctl, a stub connector, a scratch HOME. */
function run(os: "Darwin" | "Linux", opts: { oldService: boolean; paired: boolean; noSystemctl?: boolean; failBootstrapOnce?: boolean; bwrap?: "works" | "fails"; apt?: boolean; landlockSyscall?: boolean }) {
  const home = mkdtempSync(join(tmp, "home-"));
  const bin = join(home, "stubs");
  const log = join(home, "calls.log");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  const put = (p: string, body: string) => { writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); };
  put(join(home, ".local/bin/vixi-node"), `[ "$1" = status ] && echo "  paired:     ${opts.paired ? "yes, device d1" : "no"}"; [ "$1" = --version ] && echo "vixi-node 0.1.1"; exit 0`);
  put(join(bin, "uv"), "exit 0");
  put(join(bin, "curl"), "exit 0");
  put(join(bin, "uname"), `echo ${os}`);
  const flaky = opts.failBootstrapOnce ? `if [ "$1" = bootstrap ] && [ ! -f "${home}/failed" ]; then touch "${home}/failed"; echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi` : "";
  put(join(bin, "launchctl"), `echo "launchctl $*" >> "${log}"\n${flaky}`);
  if (!opts.noSystemctl) put(join(bin, "systemctl"), `echo "systemctl $*" >> "${log}"`);
  if (opts.bwrap) put(join(bin, "bwrap"), `echo "bwrap $*" >> "${log}"; exit ${opts.bwrap === "works" ? 0 : 1}`);
  if (opts.apt) put(join(bin, "apt-get"), "exit 0");
  // The host's own Landlock must not decide the outcome: no LSM list, and python3 answers the ABI query as told.
  put(join(bin, "python3"), `echo "python3 $*" >> "${log}"; exit ${opts.landlockSyscall ? 0 : 1}`);
  const agents = join(home, "Library/LaunchAgents");
  const units = join(home, ".config/systemd/user");
  if (opts.oldService) {
    if (os === "Darwin") { mkdirSync(agents, { recursive: true }); writeFileSync(join(agents, "dev.hermes.node.plist"), "old"); }
    else { mkdirSync(units, { recursive: true }); writeFileSync(join(units, "hermes-node.service"), "old"); }
  }
  const file = join(home, "install.sh");
  writeFileSync(file, script.replaceAll("/sys/kernel/security/lsm", join(home, "no-securityfs/lsm")));
  const out = execFileSync("/bin/sh", [file], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
  const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
  return { out, calls, agents, units };
}

describe("GET /install/node.sh", () => {
  it("serves a script that parses and names the vixi services", () => {
    const f = join(tmp, "gen.sh");
    writeFileSync(f, script);
    execFileSync("/bin/sh", ["-n", f]);
    expect(script).toContain("dev.vixi.node");
    expect(script).toContain("vixi-node.service");
  });

  it("macOS: updating from the old agent removes it, bootstraps dev.vixi.node, and skips the login step when paired", () => {
    const r = run("Darwin", { oldService: true, paired: true });
    expect(existsSync(join(r.agents, "dev.hermes.node.plist"))).toBe(false);
    expect(existsSync(join(r.agents, "dev.vixi.node.plist"))).toBe(true);
    expect(r.calls).toContain("bootout gui/");
    expect(r.calls).toMatch(/launchctl bootstrap gui\/\d+ .*dev\.vixi\.node\.plist/);
    expect(r.out).not.toContain("approve the code");
  });

  it("macOS: an already-paired computer is restarted even without an old agent", () => {
    expect(run("Darwin", { oldService: false, paired: true }).calls).toMatch(/launchctl bootstrap/);
  });

  it("macOS: a first install does not start anything and prints the login step", () => {
    const r = run("Darwin", { oldService: false, paired: false });
    expect(r.calls).not.toMatch(/launchctl bootstrap/);
    expect(r.out).toContain("approve the code");
  });

  it("macOS: old agent but not paired still starts the new one and prints the login step", () => {
    const r = run("Darwin", { oldService: true, paired: false });
    expect(r.calls).toMatch(/launchctl bootstrap/);
    expect(r.out).toContain("approve the code");
  });

  it("Linux: updating from hermes-node.service disables it and runs enable --now vixi-node", () => {
    const r = run("Linux", { oldService: true, paired: true });
    expect(existsSync(join(r.units, "hermes-node.service"))).toBe(false);
    expect(existsSync(join(r.units, "vixi-node.service"))).toBe(true);
    expect(r.calls).toContain("--user disable --now hermes-node.service");
    expect(r.calls).toContain("--user enable --now vixi-node");
    expect(r.out).not.toContain("approve the code");
  });

  it("macOS: a bootstrap that fails once (launchd still unloading) is retried and succeeds", () => {
    const r = run("Darwin", { oldService: true, paired: true, failBootstrapOnce: true });
    expect(r.calls.match(/launchctl bootstrap/g)).toHaveLength(2);
    expect(r.out).toContain("running again");
    expect(r.out).not.toContain("could not start");
  });

  it("Linux: a paired node without systemctl gets no login line, only how to start it", () => {
    const r = run("Linux", { oldService: false, paired: true, noSystemctl: true });
    expect(r.out).not.toContain("approve the code");
    expect(r.out).not.toMatch(/login/);
    expect(r.out).toContain("already paired; start it with:");
  });

  it("Linux: a first install enables nothing and prints the login step", () => {
    const r = run("Linux", { oldService: false, paired: false });
    expect(r.calls).not.toContain("enable --now vixi-node");
    expect(r.out).toContain("approve the code");
  });

  it("the Next steps name the real connector path (no literal $BIN/$API) and Safari only on a Mac", () => {
    for (const r of [run("Darwin", { oldService: true, paired: false }), run("Darwin", { oldService: false, paired: false })]) {
      expect(r.out).toMatch(/Next: .*\/\.local\/bin\/vixi-node login|1\. .*\/\.local\/bin\/vixi-node login/);
      expect(r.out).not.toContain("$BIN");
      expect(r.out).not.toContain("$API");
    }
    expect(run("Darwin", { oldService: false, paired: false }).out).toContain("browser enable safari");
    const linux = run("Linux", { oldService: false, paired: false });
    expect(linux.out).toMatch(/1\. .*vixi-node login/);
    expect(linux.out).toMatch(/2\. .*vixi-node workspaces add ~\/code/);
    expect(linux.out).toContain("3. systemctl --user enable --now vixi-node");
    expect(linux.out).not.toContain("safari");
    expect(linux.out).not.toContain("$BIN");
  });

  it("Linux: warns with the install command when neither Landlock nor a working bubblewrap is there (QA item 23)", () => {
    const none = run("Linux", { oldService: false, paired: false, apt: true });
    expect(none.out).toContain("no sandbox on this computer");
    expect(none.out).toContain("sudo apt-get install -y bubblewrap");
    const broken = run("Linux", { oldService: false, paired: false, bwrap: "fails" });
    expect(broken.calls).toContain("bwrap --ro-bind / / --dev /dev --proc /proc --unshare-all --share-net --die-with-parent true");
    expect(broken.calls).toContain("syscall(444");
    expect(broken.out).toContain("no sandbox on this computer");
    expect(run("Linux", { oldService: false, paired: false, bwrap: "works" }).out).not.toContain("no sandbox");
    expect(run("Darwin", { oldService: false, paired: false }).out).not.toContain("no sandbox");
    // Landlock seen through the ABI query (securityfs not mounted, no bubblewrap): no warning.
    const ll = run("Linux", { oldService: false, paired: false, landlockSyscall: true });
    expect(ll.out).not.toContain("no sandbox");
    expect(ll.calls).not.toContain("bwrap");
  });
});
