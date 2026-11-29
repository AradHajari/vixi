// Pure helpers for leaving an account (sign-out, account deletion, a 401). Every step is attempted: one failing
// step (a native module, a full disk) must never leave the rest of the account's data on the phone.
export type WipeSteps = Record<string, () => unknown>;

/** Runs every step even when earlier ones throw; resolves with the names of the steps that failed. */
export async function runWipe(steps: WipeSteps): Promise<string[]> {
  const failed: string[] = [];
  await Promise.all(Object.entries(steps).map(async ([name, f]) => {
    try { await f(); } catch { failed.push(name); }
  }));
  return failed.sort();
}

/** Waits for `f` at most `ms`; never throws (the server call is best effort and must not hold the user hostage offline). */
export async function bestEffort(f: () => Promise<unknown>, ms: number): Promise<"ok" | "failed" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      f().then(() => "ok" as const, () => "failed" as const),
      new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), ms); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
