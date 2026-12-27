"use client";

import { useNotesStore } from "@/lib/store/notes-store";
import { usePreferencesStore } from "@/lib/store/preferences-store";
import { useNavigationHistoryStore } from "@/lib/store/navigation-history-store";
import { useSharedStore } from "@/lib/store/shared-store";
import { useChatStore } from "@/lib/store/chat-store";
import { useJwOutbox } from "@/lib/offline/jwlibrary-outbox";
import { isFramed } from "@/lib/store/frame-utils";

/**
 * The workspace shows each tab as its own iframe of the real app, so several
 * windows of this origin run at once, each with its own copy of every zustand
 * store — and all persisting to the same IndexedDB / localStorage keys. Left
 * alone they would clobber each other (a frame writes its stale snapshot over
 * what another just saved) and replay the same outbox N times.
 *
 * This module keeps the copies converged instead:
 *  - every store change is broadcast as a small diff (BroadcastChannel) and
 *    applied by the other windows, so each one persists the SAME state;
 *  - a window that starts inside a frame asks the top window for a snapshot
 *    instead of fetching everything from the server again;
 *  - replaying an outbox takes a Web Lock, so only one window does it at a time.
 */

const CHANNEL = "study-notes:frames";
const SELF = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());

type Entity = { id: string };

interface EntityDiff<T extends Entity> {
  up: T[];
  rm: string[];
}

type Message =
  | { t: "hello"; from: string }
  | { t: "snapshot"; from: string; to: string; notes: ReturnType<typeof notesSnapshot>; keyed: Record<string, Record<string, unknown>> }
  | {
      t: "notes";
      from: string;
      notes?: EntityDiff<Entity>;
      folders?: EntityDiff<Entity>;
      tags?: EntityDiff<Entity>;
      ops?: { up: Record<string, unknown>; rm: string[] };
      hydrated?: boolean;
    }
  | { t: "keyed"; from: string; store: string; patch: Record<string, unknown> };

let channel: BroadcastChannel | null = null;
let started = false;
/** True while applying a message from another window, so it isn't echoed back. */
let applying = false;

/** Stores synced by whole top-level values (small, rarely written). */
const KEYED: Record<string, { store: { getState: () => unknown; setState: (p: object) => void; subscribe: (l: (s: never, p: never) => void) => () => void }; keys: string[] }> = {};

function register(name: string, store: (typeof KEYED)[string]["store"], keys: string[]) {
  KEYED[name] = { store, keys };
}

function notesSnapshot() {
  const s = useNotesStore.getState();
  return { notes: s.notes, folders: s.folders, tags: s.tags, pendingOps: s.pendingOps, hydrated: s.hydrated };
}

function keyedSnapshot(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, { store, keys }] of Object.entries(KEYED)) {
    const state = store.getState() as Record<string, unknown>;
    out[name] = Object.fromEntries(keys.map((k) => [k, state[k]]));
  }
  return out;
}

function diffEntities<T extends Entity>(prev: T[], next: T[]): EntityDiff<T> | undefined {
  if (prev === next) return undefined;
  const before = new Map(prev.map((e) => [e.id, e]));
  const up: T[] = [];
  const seen = new Set<string>();
  for (const e of next) {
    seen.add(e.id);
    if (before.get(e.id) !== e) up.push(e);
  }
  const rm = [...before.keys()].filter((id) => !seen.has(id));
  return up.length || rm.length ? { up, rm } : undefined;
}

function applyEntities<T extends Entity>(list: T[], diff: EntityDiff<Entity>): T[] {
  const gone = new Set(diff.rm);
  const incoming = new Map((diff.up as T[]).map((e) => [e.id, e]));
  const out: T[] = [];
  for (const e of list) {
    if (gone.has(e.id)) continue;
    const replacement = incoming.get(e.id);
    if (replacement) {
      out.push(replacement);
      incoming.delete(e.id);
    } else out.push(e);
  }
  return [...incoming.values(), ...out];
}

function post(message: Message) {
  try {
    channel?.postMessage(message);
  } catch {
    // A value that can't be cloned: skip it, the next change carries the rest.
  }
}

function onMessage(event: MessageEvent<Message>) {
  const m = event.data;
  if (!m || m.from === SELF) return;
  applying = true;
  try {
    switch (m.t) {
      case "hello": {
        // Only the top window answers, so a page of N frames gets one snapshot, not N.
        if (!isFramed()) post({ t: "snapshot", from: SELF, to: m.from, notes: notesSnapshot(), keyed: keyedSnapshot() });
        break;
      }
      case "snapshot": {
        if (m.to !== SELF) break;
        useNotesStore.setState({
          notes: m.notes.notes,
          folders: m.notes.folders,
          tags: m.notes.tags,
          pendingOps: m.notes.pendingOps,
          hydrated: m.notes.hydrated || useNotesStore.getState().hydrated,
        });
        for (const [name, patch] of Object.entries(m.keyed)) KEYED[name]?.store.setState(patch);
        resolveSnapshot?.(true);
        break;
      }
      case "notes": {
        useNotesStore.setState((s) => {
          const patch: Partial<ReturnType<typeof useNotesStore.getState>> = {};
          if (m.notes) patch.notes = applyEntities(s.notes, m.notes) as typeof s.notes;
          if (m.folders) patch.folders = applyEntities(s.folders, m.folders) as typeof s.folders;
          if (m.tags) patch.tags = applyEntities(s.tags, m.tags) as typeof s.tags;
          if (m.hydrated !== undefined && m.hydrated) patch.hydrated = true;
          if (m.ops) {
            const next = { ...s.pendingOps, ...(m.ops.up as typeof s.pendingOps) };
            for (const key of m.ops.rm) delete next[key];
            patch.pendingOps = next;
          }
          return patch;
        });
        break;
      }
      case "keyed": {
        KEYED[m.store]?.store.setState(m.patch);
        break;
      }
    }
  } finally {
    applying = false;
  }
}

let resolveSnapshot: ((got: boolean) => void) | null = null;

/** Starts broadcasting this window's store changes and applying the other windows'. Idempotent. */
export function startCrossFrameSync() {
  if (started || typeof BroadcastChannel === "undefined") return;
  started = true;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = onMessage;

  register("preferences", usePreferencesStore as never, [
    "viewMode",
    "jwlibraryViewMode",
    "selectedSourceFilters",
    "highlightLabels",
    "bibleLibrary",
    "primaryBible",
    "bibleResolved",
    "showOutline",
    "penOnly",
    "rsvpWpm",
    "rsvpMode",
    "showComments",
  ]);
  register("history", useNavigationHistoryStore as never, ["entries"]);
  register("shared", useSharedStore as never, ["notes", "folders", "invites", "outgoingNoteIds", "outgoingFolderIds", "collabRoles", "loaded"]);
  register("chat", useChatStore as never, ["conversations", "isLoaded"]);
  register("jwOutbox", useJwOutbox as never, ["ops"]);

  useNotesStore.subscribe((state, prev) => {
    if (applying) return;
    const message: Extract<Message, { t: "notes" }> = { t: "notes", from: SELF };
    let changed = false;
    if (state.hydrated !== prev.hydrated) {
      message.hydrated = state.hydrated;
      changed = true;
    }
    for (const key of ["notes", "folders", "tags"] as const) {
      const d = diffEntities<Entity>(prev[key], state[key]);
      if (d) {
        message[key] = d;
        changed = true;
      }
    }
    if (state.pendingOps !== prev.pendingOps) {
      const up: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(state.pendingOps)) if (prev.pendingOps[k] !== v) up[k] = v;
      const rm = Object.keys(prev.pendingOps).filter((k) => !(k in state.pendingOps));
      if (Object.keys(up).length || rm.length) {
        message.ops = { up, rm };
        changed = true;
      }
    }
    if (changed) post(message);
  });

  for (const [name, { store, keys }] of Object.entries(KEYED)) {
    store.subscribe(((state: Record<string, unknown>, prev: Record<string, unknown>) => {
      if (applying) return;
      const patch: Record<string, unknown> = {};
      for (const k of keys) if (state[k] !== prev[k]) patch[k] = state[k];
      if (Object.keys(patch).length) post({ t: "keyed", from: SELF, store: name, patch });
    }) as never);
  }
}

/**
 * Asks the top window for the stores' current contents. Resolves true when it
 * answered, false after `timeoutMs` (no workspace around: the caller loads from
 * the server as usual).
 */
export function requestSnapshot(timeoutMs = 1500): Promise<boolean> {
  startCrossFrameSync();
  if (!channel || !isFramed()) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      resolveSnapshot = null;
      resolve(false);
    }, timeoutMs);
    resolveSnapshot = (got) => {
      clearTimeout(timer);
      resolveSnapshot = null;
      resolve(got);
    };
    post({ t: "hello", from: SELF });
  });
}
