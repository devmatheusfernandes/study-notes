import type { StateStorage } from "zustand/middleware";

/**
 * The notes store's persistence: IndexedDB, which holds every note body and the
 * outbox where localStorage (~5 MB) gave up — and with it the unsynced edits.
 *
 * localStorage is still read, and written only if IndexedDB fails. Whatever is
 * found there on load (the copy from before this, a failed write, a tab still on
 * the old code) is combined with the database's and moved into it.
 */

/** Its own database: the offline copies' one has its own versions and lifetime. */
export const NOTES_DB_NAME = "study-notes-store";
const STORE = "kv";

interface Snapshot {
  state?: {
    notes?: { id: string }[];
    pendingOps?: Record<string, unknown>;
  };
}

/** `newer` wins; the unsynced ops and notes only `older` knows about are kept. */
function combine(newer: string, older: string): string {
  try {
    const a = JSON.parse(newer) as Snapshot;
    const b = JSON.parse(older) as Snapshot;
    if (!a.state || !b.state) return newer;
    const ids = new Set(a.state.notes?.map((n) => n.id));
    a.state.notes = [...(a.state.notes ?? []), ...(b.state.notes ?? []).filter((n) => !ids.has(n.id))];
    a.state.pendingOps = { ...b.state.pendingOps, ...a.state.pendingOps };
    return JSON.stringify(a);
  } catch {
    return newer;
  }
}

export function createIdbStorage(fallback: StateStorage): StateStorage {
  let opening: Promise<IDBDatabase> | null = null;
  let connection: IDBDatabase | null = null;
  // A write before the first read would replace the stored copy with an empty store.
  let loaded = false;

  function open(): Promise<IDBDatabase> {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(NOTES_DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        connection = request.result;
        // Sign-out in another tab deletes the database; don't hold it open.
        connection.onversionchange = () => {
          connection?.close();
          connection = null;
          opening = null;
        };
        resolve(request.result);
      };
      request.onerror = () => {
        opening = null;
        reject(request.error);
      };
    });
    return opening;
  }

  function run<T>(db: IDBDatabase, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  async function write(name: string, value: string) {
    // With the connection already open the transaction starts in the caller's
    // own tick, which is what lets a write survive the tab closing right after.
    await run(connection ?? (await open()), "readwrite", (store) => store.put(value, name));
    await fallback.removeItem(name);
  }

  return {
    async getItem(name) {
      const local = await fallback.getItem(name);
      try {
        const stored = ((await run(await open(), "readonly", (store) => store.get(name))) as string | undefined) ?? null;
        loaded = true;
        if (local === null) return stored;
        const value = stored === null ? local : combine(local, stored);
        await write(name, value).catch(() => {});
        return value;
      } catch {
        loaded = true;
        return local;
      }
    },
    async setItem(name, value) {
      if (!loaded) return;
      try {
        await write(name, value);
      } catch {
        await fallback.setItem(name, value);
      }
    },
    async removeItem(name) {
      await fallback.removeItem(name);
      try {
        await run(await open(), "readwrite", (store) => store.delete(name));
      } catch {
        // nothing stored
      }
    },
  };
}
