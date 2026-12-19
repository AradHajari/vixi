export const TOKEN_STORAGE_KEY = "memory-ui-token";

/**
 * Stands in for a token when the browser signed in through a single-use exchange link: the
 * server then knows it by an HttpOnly cookie that scripts never see, so nothing secret is stored.
 */
export const COOKIE_SESSION = "cookie-session";

/** `#token=abc&x=1` → `abc`. */
export const tokenFromHash = (hash: string): string | null => {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return value === null || value === "" ? null : value;
};

/**
 * `memory ui` opens `/#token=…`: keep it in sessionStorage (survives reloads, not new tabs) and
 * strip it from the address bar and history so it is not shared by copy-pasting the URL. An
 * exchange link lands on `/#session=cookie` instead.
 */
export const takeToken = (input: {
  readonly hash: string;
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly clearHash: () => void;
}): string | null => {
  const params = new URLSearchParams(input.hash.replace(/^#/, ""));
  const fromHash =
    tokenFromHash(input.hash) ?? (params.get("session") === "cookie" ? COOKIE_SESSION : null);
  if (fromHash !== null) {
    input.storage.setItem(TOKEN_STORAGE_KEY, fromHash);
    input.clearHash();
    return fromHash;
  }
  return input.storage.getItem(TOKEN_STORAGE_KEY);
};
