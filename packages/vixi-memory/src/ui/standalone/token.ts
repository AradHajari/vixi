export const TOKEN_STORAGE_KEY = "memory-ui-token";

/** `#token=abc&x=1` → `abc`. */
export const tokenFromHash = (hash: string): string | null => {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return value === null || value === "" ? null : value;
};

/**
 * The CLI opens `/#token=…`: keep it in sessionStorage (survives reloads, not new tabs) and strip
 * it from the address bar and history so it is not shared by copy-pasting the URL.
 */
export const takeToken = (input: {
  readonly hash: string;
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly clearHash: () => void;
}): string | null => {
  const fromHash = tokenFromHash(input.hash);
  if (fromHash !== null) {
    input.storage.setItem(TOKEN_STORAGE_KEY, fromHash);
    input.clearHash();
    return fromHash;
  }
  return input.storage.getItem(TOKEN_STORAGE_KEY);
};
