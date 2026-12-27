import { create } from "zustand";
import { isFramed, postToShell } from "@/lib/store/frame-utils";

export interface DockedNoteItem {
  id: string;
  title: string;
  /** The real page ("/notes/<id>…"); the framed screen is "/embed" + href. */
  href: string;
}

interface NoteDockStore {
  /** The note or publication pinned beside the page, or null when the dock is closed. */
  item: DockedNoteItem | null;
  dock: (item: DockedNoteItem) => void;
  close: () => void;
}

/** In-memory on purpose, like the chat dock: a reload starts without it. */
export const useNoteDockStore = create<NoteDockStore>((set) => ({
  item: null,
  // Inside a workspace tab there is no dock to open: ask the workspace for a column beside this one.
  dock: (item) => (isFramed() ? postToShell({ type: "workspace:open", href: item.href, beside: true }) : set({ item })),
  close: () => set((s) => (s.item === null ? s : { item: null })),
}));
