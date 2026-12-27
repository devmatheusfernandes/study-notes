import { create } from "zustand";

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
  dock: (item) => set({ item }),
  close: () => set((s) => (s.item === null ? s : { item: null })),
}));
