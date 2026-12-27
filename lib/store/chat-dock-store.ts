import { create } from "zustand";
import { isFramed, postToShell } from "@/lib/store/frame-utils";

interface ChatDockStore {
  /** The conversation pinned to the side, or null when the dock is closed. */
  conversationId: string | null;
  dock: (conversationId: string) => void;
  close: () => void;
}

/**
 * In-memory on purpose: the dock shows whatever `useChatStore` holds, and that
 * store isn't persisted either, so a reload starts without it.
 */
export const useChatDockStore = create<ChatDockStore>((set) => ({
  conversationId: null,
  // Inside a workspace tab there is no dock to open: ask the workspace for a column beside this one.
  dock: (conversationId) =>
    isFramed() ? postToShell({ type: "workspace:open", href: `/chats/${conversationId}`, beside: true }) : set({ conversationId }),
  close: () => set((s) => (s.conversationId === null ? s : { conversationId: null })),
}));
