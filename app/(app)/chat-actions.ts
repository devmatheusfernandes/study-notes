"use server";

import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

export interface ChatConversationRow {
  id: string;
  title: string;
  status: "active" | "archived" | "trashed";
  updatedAt: number;
  lastMessage?: string;
}

export interface ChatSource {
  noteId: string;
  type: string;
  title: string;
  chapterTitle?: string;
  documentId?: number;
}

export interface ChatMessageRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources: ChatSource[];
  /** True when the retrieved sources were shown but the model itself couldn't confirm any of them answered the question. */
  sourcesUncertain: boolean;
  createdAt: number;
}

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

/** A message as two lines of plain text: the markdown marks are noise at that size. */
function toPreview(content: string | undefined): string | undefined {
  if (!content) return undefined;
  const text = content
    .slice(0, 600)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 220) || undefined;
}

export async function listConversations(): Promise<ChatConversationRow[]> {
  const { supabase, user } = await requireUser();
  // Not `[]`: the client would replace its cached conversations with nothing.
  if (!user) throw new Error("Sessão expirada.");

  const { data, error } = await supabase
    .from("chat_conversations")
    // The embedded limit applies per conversation: each one's latest message, for the list's preview.
    .select("id, title, status, updated_at, chat_messages(content, created_at)")
    .in("status", ["active", "archived"])
    .order("updated_at", { ascending: false })
    .order("created_at", { referencedTable: "chat_messages", ascending: false })
    .limit(1, { referencedTable: "chat_messages" });

  if (error || !data) return [];

  return data.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status as ChatConversationRow["status"],
    updatedAt: new Date(row.updated_at).getTime(),
    lastMessage: toPreview(row.chat_messages?.[0]?.content),
  }));
}

export async function createConversation(
  firstMessage: string
): Promise<{ conversationId?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const title = firstMessage.trim().slice(0, 60) || "Nova conversa";

  const { data: conversation, error: convError } = await supabase
    .from("chat_conversations")
    .insert({ user_id: user.id, title })
    .select("id")
    .single();

  if (convError || !conversation) return { error: "Não foi possível criar a conversa." };

  return { conversationId: conversation.id };
}

export async function addUserMessage(
  conversationId: string,
  content: string
): Promise<{ messageId?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  // Verify ownership via RLS
  const { data: conv } = await supabase
    .from("chat_conversations")
    .select("id")
    .eq("id", conversationId)
    .single();
  if (!conv) return { error: "Conversa não encontrada." };

  const { data: msg, error } = await supabase
    .from("chat_messages")
    .insert({
      conversation_id: conversationId,
      user_id: user.id,
      role: "user",
      content: content.trim(),
    })
    .select("id")
    .single();

  // Touch conversation updated_at
  await supabase
    .from("chat_conversations")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", conversationId);

  if (error || !msg) return { error: "Não foi possível salvar a mensagem." };
  return { messageId: msg.id };
}

// Cached per request — generateMetadata and the page component in
// app/(app)/chats/[id]/page.tsx both call this for the same conversationId,
// and without this they'd hit the DB twice (title/status + messages, each)
// before the page can even start rendering, stretching out how long the
// route's loading.tsx stays visible for no reason.
export const getConversationMessages = cache(async function getConversationMessages(
  conversationId: string
): Promise<{ messages: ChatMessageRow[]; title: string; status: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { messages: [], title: "", status: "active" };

  const { data: conv } = await supabase
    .from("chat_conversations")
    .select("title, status")
    .eq("id", conversationId)
    .single();

  if (!conv) return { messages: [], title: "", status: "active" };

  const { data, error } = await supabase
    .from("chat_messages")
    .select("id, role, content, sources, uncertain_sources, created_at")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });

  if (error || !data) return { messages: [], title: conv.title, status: conv.status };

  return {
    title: conv.title,
    status: conv.status,
    messages: data.map((row) => ({
      id: row.id,
      role: row.role as ChatMessageRow["role"],
      content: row.content,
      sources: (row.sources ?? []) as ChatSource[],
      sourcesUncertain: row.uncertain_sources ?? false,
      createdAt: new Date(row.created_at).getTime(),
    })),
  };
});

export async function bulkSetConversationStatus(ids: string[], status: "active" | "archived"): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (ids.length === 0 || (status !== "active" && status !== "archived")) return {};

  const { error } = await supabase.from("chat_conversations").update({ status }).in("id", ids);
  if (!error) return {};
  return { error: status === "archived" ? "Não foi possível arquivar." : "Não foi possível restaurar." };
}

export async function bulkDeleteConversations(ids: string[]): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (ids.length === 0) return {};

  const { error } = await supabase.from("chat_conversations").delete().in("id", ids);
  return error ? { error: "Não foi possível excluir." } : {};
}

/** Settings "danger zone" — removes every conversation for this user (all statuses); `chat_messages` rows cascade via the FK. */
export async function deleteAllConversations(): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { error } = await supabase.from("chat_conversations").delete().not("id", "is", null);
  return error ? { error: "Não foi possível excluir as conversas." } : {};
}

export async function renameConversation(
  id: string,
  title: string
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { error } = await supabase
    .from("chat_conversations")
    .update({ title: title.trim().slice(0, 120) })
    .eq("id", id);

  return error ? { error: "Não foi possível renomear." } : {};
}
