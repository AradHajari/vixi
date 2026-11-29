// A promise-style confirmation that the app shell's <ConfirmHost> renders as the styled Modal (never window.confirm,
// which is a blocking browser dialog that ignores the theme). Without a host (tests, SSR) nothing is approved.
export interface ConfirmOptions { title: string; body?: string; confirmLabel?: string; danger?: boolean }
type Asker = (o: ConfirmOptions) => Promise<boolean>;

let host: Asker | null = null;

/** Called by <ConfirmHost> while mounted. */
export function registerConfirmHost(h: Asker | null): void {
  host = h;
}

export function askConfirm(o: ConfirmOptions): Promise<boolean> {
  return host ? host(o) : Promise.resolve(false);
}

/** Splits a "title\n\nbody" question into dialog parts. */
export function splitQuestion(message: string, confirmLabel?: string, danger?: boolean): ConfirmOptions {
  const [title = "", ...rest] = message.split(/\n\n+/);
  return { title, body: rest.join("\n\n") || undefined, confirmLabel, danger };
}
