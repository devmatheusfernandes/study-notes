import { create } from "zustand";
import { deleteAllConversations } from "@/app/(app)/chat-actions";
import { notify } from "@/components/ui/toaster";

export interface ChatSource {
  noteId?: string;
  videoId?: string;
  /** Set for `estudo_pessoal` sources — jwlibrary_notes has no `notes` row/id to reuse `noteId` for. */
  jwlibraryNoteId?: string;
  type: string;
  title: string;
  chapterTitle?: string;
  documentId?: number;
  snippet?: string;
  videoUrl?: string;
  coverImage?: string;
  durationFormatted?: string;
  subtitlesUrl?: string;
  /** Set for `biblia` sources — book/chapter/verse to link straight into /bible. */
  bookOrder?: number;
  chapter?: number;
  firstVerse?: number;
  /** Set for sources with no note/video id of their own — a Perspicaz article, the Research Guide entry of a verse, an article on WOL. */
  href?: string;
  /** "12:34" — where the cited passage starts in the video. */
  startTime?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources: ChatSource[];
  /** True when the search found sources but the model itself couldn't confirm any of them actually answered the question. */
  sourcesUncertain?: boolean;
  createdAt: number;
  isStreaming?: boolean;
}

export interface ChatConversation {
  id: string;
  title: string;
  status: "active" | "archived" | "trashed";
  updatedAt: number;
  /** Plain-text start of the latest message, as of the last load. */
  lastMessage?: string;
}

interface ChatStore {
  conversations: ChatConversation[];
  /** Picked on /chats for a bulk action; the composer steps aside while any is. */
  selectedIds: string[];
  setSelectedIds: (ids: string[]) => void;
  isLoaded: boolean;
  messages: ChatMessage[];
  isStreaming: boolean;
  /** What the server is doing right now ("Procurando vídeos…"); shown in the composer until the first word arrives. */
  streamStatus: string | null;
  activeConversationId: string | null;

  setConversations: (conversations: ChatConversation[]) => void;
  addConversation: (conversation: ChatConversation) => void;
  removeConversation: (id: string) => void;
  updateConversation: (id: string, patch: Partial<ChatConversation>) => void;
  /** Settings "danger zone" — removes every conversation (all statuses), including any not yet loaded here. */
  clearAllConversations: () => void;

  setMessages: (messages: ChatMessage[]) => void;
  addUserMessage: (content: string) => void;
  startAssistantStream: () => void;
  setStreamStatus: (status: string | null) => void;
  appendDelta: (content: string) => void;
  finishStream: (sources: ChatSource[], sourcesUncertain?: boolean) => void;
  failStream: (errorMessage: string) => void;

  setActiveConversationId: (id: string | null) => void;
}

export const useChatStore = create<ChatStore>((set, get) => ({
  conversations: [],
  selectedIds: [],
  setSelectedIds: (selectedIds) => set({ selectedIds }),
  isLoaded: false,
  messages: [],
  isStreaming: false,
  streamStatus: null,
  activeConversationId: null,

  setConversations: (conversations) => set({ conversations, isLoaded: true }),

  addConversation: (conversation) =>
    set((s) => ({
      conversations: [conversation, ...s.conversations],
    })),

  removeConversation: (id) =>
    set((s) => ({
      conversations: s.conversations.filter((c) => c.id !== id),
    })),

  updateConversation: (id, patch) =>
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === id ? { ...c, ...patch } : c
      ),
    })),

  // A rare, explicit "danger zone" action from Settings, not a routine edit —
  // no offline outbox here; a failure just rolls back and shows a toast.
  clearAllConversations: () => {
    const prevConversations = get().conversations;
    const prevMessages = get().messages;
    const prevActiveId = get().activeConversationId;

    set({ conversations: [], messages: [], activeConversationId: null });

    void deleteAllConversations()
      .then((res) => {
        if (res.error) {
          set({ conversations: prevConversations, messages: prevMessages, activeConversationId: prevActiveId });
          notify.error("Não foi possível excluir as conversas", res.error);
        }
      })
      .catch(() => {
        set({ conversations: prevConversations, messages: prevMessages, activeConversationId: prevActiveId });
        notify.error("Não foi possível excluir as conversas");
      });
  },

  setMessages: (messages) => set({ messages }),

  addUserMessage: (content) =>
    set((s) => ({
      messages: [
        ...s.messages,
        {
          id: `temp-${Date.now()}`,
          role: "user" as const,
          content,
          sources: [],
          createdAt: Date.now(),
        },
      ],
    })),

  startAssistantStream: () =>
    set((s) => ({
      isStreaming: true,
      streamStatus: "Enviando…",
      messages: [
        ...s.messages,
        {
          id: `stream-${Date.now()}`,
          role: "assistant" as const,
          content: "",
          sources: [],
          createdAt: Date.now(),
          isStreaming: true,
        },
      ],
    })),

  setStreamStatus: (streamStatus) => set({ streamStatus }),

  appendDelta: (content) =>
    set((s) => ({
      streamStatus: null,
      messages: s.messages.map((m, i) =>
        i === s.messages.length - 1 && m.isStreaming
          ? { ...m, content: m.content + content }
          : m
      ),
    })),

  finishStream: (sources, sourcesUncertain) =>
    set((s) => ({
      isStreaming: false,
      streamStatus: null,
      messages: s.messages.map((m, i) =>
        i === s.messages.length - 1 && m.isStreaming
          ? { ...m, isStreaming: false, sources, sourcesUncertain }
          : m
      ),
    })),

  failStream: (errorMessage) =>
    set((s) => ({
      isStreaming: false,
      streamStatus: null,
      messages: s.messages.map((m, i) =>
        i === s.messages.length - 1 && m.isStreaming
          ? { ...m, isStreaming: false, content: errorMessage }
          : m
      ),
    })),

  setActiveConversationId: (id) => set({ activeConversationId: id }),
}));
