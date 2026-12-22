const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const randomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
};

/** Uniform in [0, 1), like `Math.random`. Injected to make a run reproducible. */
export type Random = () => number;

/** A ULID: 48-bit time then 80 random bits, Crockford base32, sortable by creation time. */
export const ulid = (now: number = Date.now(), random?: Random): string => {
  let time = "";
  let value = now;
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD[value % 32] + time;
    value = Math.floor(value / 32);
  }
  const digits =
    random === undefined
      ? Array.from(randomBytes(16), (byte) => byte % 32)
      : Array.from({ length: 16 }, () => Math.floor(random() * 32));
  return time + digits.map((digit) => CROCKFORD[digit]).join("");
};

export const randomDeviceId = (random?: Random): string =>
  Array.from(
    random === undefined
      ? randomBytes(8)
      : Array.from({ length: 8 }, () => Math.floor(random() * 256)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

/** FNV-1a, 32 bit, hex. Stable revision tags for text such as the primer. */
export const fnv1a = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};
