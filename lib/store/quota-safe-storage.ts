import type { StateStorage } from "zustand/middleware";

/**
 * localStorage with a ~5 MB ceiling. The notes store persists every note body
 * plus the outbox in one item, so a big library (or a queued handwriting save)
 * can exceed it, and an unguarded `setItem` then throws from inside `set()`.
 *
 * On a quota error we retry with a slimmer snapshot — only what must survive a
 * closed tab (notes with an unsynced op, folders, tags, the outbox). Every other
 * note is on the server and comes back on the next hydrate. If even that does
 * not fit, we give up quietly: memory and the server still have the data.
 */
export function createQuotaSafeStorage(slim: (state: Record<string, unknown>) => Record<string, unknown>): StateStorage {
  return {
    getItem: (name) => localStorage.getItem(name),
    removeItem: (name) => localStorage.removeItem(name),
    setItem: (name, value) => {
      try {
        localStorage.setItem(name, value);
        return;
      } catch {
        // fall through to the slim snapshot
      }
      try {
        const parsed = JSON.parse(value) as { state?: Record<string, unknown> };
        if (parsed.state) parsed.state = slim(parsed.state);
        localStorage.setItem(name, JSON.stringify(parsed));
      } catch {
        try {
          localStorage.removeItem(name);
        } catch {
          // nothing more to do
        }
        console.warn(`[persist] "${name}" não coube no localStorage; mantido só em memória.`);
      }
    },
  };
}
