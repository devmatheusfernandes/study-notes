/**
 * Leaf helpers shared by the stores and lib/store/cross-frame-sync.ts. Kept apart
 * from it because that module imports the stores (a cycle otherwise).
 */

/** True inside one of the workspace's tab frames (or any iframe of this app). */
export function isFramed(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/** Runs `fn` unless another window is already doing the same job (then resolves to `undefined`). */
export async function withExclusiveLock<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  return navigator.locks.request(`study-notes:${name}`, { ifAvailable: true }, async (lock) => (lock ? fn() : undefined));
}

/** Tells the workspace shell (the top window) something; a no-op outside a frame. */
export function postToShell(message: { type: string } & Record<string, unknown>) {
  if (!isFramed()) return;
  try {
    window.parent.postMessage(message, window.location.origin);
  } catch {
    // no parent to tell
  }
}
