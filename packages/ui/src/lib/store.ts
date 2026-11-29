// Web SecretStore: IndexedDB (preferred) with a localStorage fallback (private mode / old browsers).
import type { SecretStore } from "@hermes/client";

const DB = "hermes";
const STORE = "kv";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function idbStore(): SecretStore {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = () => (dbp ??= openDb());
  const tx = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const d = await db();
    return new Promise<T>((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  return {
    get: async (k) => ((await tx("readonly", (s) => s.get(k))) as string | undefined) ?? null,
    set: async (k, v) => { await tx("readwrite", (s) => s.put(v, k)); },
    delete: async (k) => { await tx("readwrite", (s) => s.delete(k)); },
  };
}

export function localStore(prefix = "hermes:"): SecretStore {
  return {
    get: async (k) => { try { return localStorage.getItem(prefix + k); } catch { return null; } },
    set: async (k, v) => { try { localStorage.setItem(prefix + k, v); } catch { /* quota / disabled */ } },
    delete: async (k) => { try { localStorage.removeItem(prefix + k); } catch { /* ignore */ } },
  };
}

/** IndexedDB if it opens, else localStorage. */
export async function webStore(): Promise<SecretStore> {
  if (typeof indexedDB === "undefined") return localStore();
  try {
    const s = idbStore();
    await s.get("probe");
    return s;
  } catch {
    return localStore();
  }
}
