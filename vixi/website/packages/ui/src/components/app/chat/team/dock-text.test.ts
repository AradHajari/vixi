import { describe, expect, it } from "vitest";
import { cleanHelperTitle, cleanTask, shortLine, splitChanges, stepPhrase } from "./dock-text";

describe("cleanHelperTitle", () => {
  it.each([
    ["claude-code: The user requested to use Claude Code to implement is_even(n) in a file with unit tests.", "Claude Code · Implement is_even(n) in a file with unit tests"],
    ["Claude Code · Write is_even(n) with tests", "Claude Code · Write is_even(n) with tests"],
    ["codex: Use Codex to review the login change", "Codex · Review the login change"],
    ["The user wants me to fix the flaky test. It fails on CI.", "Fix the flaky test"],
    ["Draft the release notes from the merged PRs", "Draft the release notes from the merged PRs"],
  ])("%s", (raw, want) => expect(cleanHelperTitle(raw)).toBe(want));
  it("caps the task at 48 characters on a word", () => {
    const t = cleanTask("Rebuild the entire onboarding flow so that every screen follows the new design system");
    expect(t.length).toBeLessThanOrEqual(49);
    expect(t.endsWith("…")).toBe(true);
  });
  it("keeps underscores in identifiers", () => expect(cleanTask("Write is_even(n)")).toBe("Write is_even(n)"));
});

describe("splitChanges", () => {
  it("removes a pasted --stat block and lists the files", () => {
    const raw = "- **`is_even.py`**: defines is_even. A is_even.py A test_is_even.py is_even.py | 3 +++ test_is_even.py | 17 ++++ 2 files changed, 20 insertions(+)";
    const { text, changes } = splitChanges(raw);
    expect(text).toBe("- **`is_even.py`**: defines is_even.");
    expect(changes).toEqual({ files: [{ path: "is_even.py", status: "A" }, { path: "test_is_even.py", status: "A" }], added: 20, removed: 0 });
  });
  it("handles a stat block on its own lines", () => {
    const { text, changes } = splitChanges("Fixed the redirect.\n\n src/login.ts | 4 ++--\n 1 file changed, 2 insertions(+), 2 deletions(-)");
    expect(text).toBe("Fixed the redirect.");
    expect(changes).toMatchObject({ files: [{ path: "src/login.ts" }], added: 2, removed: 2 });
  });
  it("leaves plain prose alone", () => expect(splitChanges("All 15 tests passed.")).toEqual({ text: "All 15 tests passed.", changes: null }));
});

describe("stepPhrase", () => {
  const w = { editing: (f: string) => `Editing ${f}`, reading: (f: string) => `Reading ${f}`, tests: "Running tests", building: "Building" };
  it("maps edits, reads, tests and builds", () => {
    expect(stepPhrase("Editing a file", "is_even.py", w)).toBe("Editing is_even.py");
    expect(stepPhrase("Reading a file", "price.ts", w)).toBe("Reading price.ts");
    expect(stepPhrase("Running a command", "python3 -m unittest -v test_is_even", w)).toBe("Running tests");
    expect(stepPhrase("Running a command", "pnpm build", w)).toBe("Building");
    expect(stepPhrase("Running a command", "ls -la", w)).toBeNull();
  });
});

describe("shortLine", () => {
  it("is the first sentence, plain", () => expect(shortLine("**Done.** I added two new files. More text.")).toBe("Done. I added two new files"));
  it("cuts a long sentence at a word", () => expect(shortLine("word ".repeat(40), 40).endsWith("…")).toBe(true));
});
