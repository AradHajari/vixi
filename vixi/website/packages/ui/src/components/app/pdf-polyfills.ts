// The few newer built-ins PDF.js uses that its legacy build (pdfjs-dist/legacy, which bundles core-js for the rest:
// Map#getOrInsertComputed, iterator helpers, Uint8Array base64, URL.parse, …) leaves unpolyfilled. Loaded before PDF.js
// on the page (pdf-pages.tsx) and in its worker (pdf-worker.ts), so previews work in older WebKit: the iOS app's
// minimum is iOS 16.2, Promise.withResolvers arrived in iOS/Safari 17.4. No-ops where the engine has them.

type Resolvers<T> = { promise: Promise<T>; resolve: (v: T | PromiseLike<T>) => void; reject: (e?: unknown) => void };

const P = Promise as unknown as { withResolvers?: <T>() => Resolvers<T> };
if (typeof P.withResolvers !== "function") {
  Object.defineProperty(Promise, "withResolvers", {
    configurable: true, writable: true,
    value: function withResolvers<T>(this: PromiseConstructor): Resolvers<T> {
      let resolve!: Resolvers<T>["resolve"], reject!: Resolvers<T>["reject"];
      const promise = new (this ?? Promise)<T>((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    },
  });
}

// ArrayBuffer#transfer / #transferToFixedLength (Safari 17.4): a copy of the requested length. The original isn't
// detached, which PDF.js never relies on (it only drops its reference).
const AB = ArrayBuffer.prototype as unknown as Record<string, unknown>;
for (const name of ["transfer", "transferToFixedLength"]) {
  if (typeof AB[name] === "function") continue;
  Object.defineProperty(ArrayBuffer.prototype, name, {
    configurable: true, writable: true,
    value: function (this: ArrayBuffer, length?: number): ArrayBuffer {
      const n = length === undefined ? this.byteLength : Math.max(0, Math.floor(length));
      const out = new ArrayBuffer(n);
      new Uint8Array(out).set(new Uint8Array(this, 0, Math.min(n, this.byteLength)));
      return out;
    },
  });
}

export {};
