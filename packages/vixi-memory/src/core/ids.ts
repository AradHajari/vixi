const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const randomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
};

/** A ULID: 48-bit time then 80 random bits, Crockford base32, sortable by creation time. */
export const ulid = (now: number = Date.now()): string => {
  let time = "";
  let value = now;
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD[value % 32] + time;
    value = Math.floor(value / 32);
  }
  let random = "";
  for (const byte of randomBytes(16)) random += CROCKFORD[byte % 32];
  return time + random;
};

export const randomDeviceId = (): string =>
  Array.from(randomBytes(8), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** FNV-1a, 32 bit, hex. Stable revision tags for text such as the primer. */
export const fnv1a = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};
