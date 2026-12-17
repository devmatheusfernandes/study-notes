"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Archive, ArchiveRestore, CheckCheck, MessageSquare, PanelRight, Trash2, X } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SegmentedPills } from "@/components/ui/segmented-pills";
import { ConfirmVault } from "@/components/ui/confirm-vault";
import { notify } from "@/components/ui/toaster";
import { useChatStore, type ChatConversation } from "@/lib/store/chat-store";
import { useChatDockStore } from "@/lib/store/chat-dock-store";
import { bulkDeleteConversations, bulkSetConversationStatus } from "@/app/(app)/chat-actions";

function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "agora";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(timestamp).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
}

interface ChatListProps {
  /** If true renders a compact version for the sidebar */
  compact?: boolean;
  /** Maximum items to show in compact mode */
  maxItems?: number;
  /** Called when a conversation link is followed — lets the mobile sidebar drawer close itself. */
  onNavigate?: () => void;
}

/**
 * The rows live at module scope on purpose — declaring one inside `ChatList`
 * would make it a new component *type* on every render, so React would unmount
 * and remount each row instead of updating it, replaying the entrance
 * animation. The sidebar re-renders on every navigation (it reads
 * `usePathname`), which made the recent-conversations list visibly flicker.
 */
function SidebarConversation({ conv, onNavigate }: { conv: ChatConversation; onNavigate?: () => void }) {
  const dock = useChatDockStore((s) => s.dock);
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0 }}
      className="group"
    >
      <div className="flex items-center gap-2.5 rounded-md px-3 py-2.5 transition-colors hover:bg-foreground/[0.07]">
        <Link href={`/chats/${conv.id}`} onClick={onNavigate} className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-accent/15 text-accent">
            <MessageSquare className="size-3.5" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[13.5px] font-medium text-foreground transition-colors group-hover:text-accent">
              {conv.title}
            </span>
            <span className="text-[11px] text-muted-foreground">{formatRelativeTime(conv.updatedAt)}</span>
          </div>
        </Link>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Abrir chat na lateral"
          title="Abrir chat na lateral"
          onClick={() => dock(conv.id)}
          className="hidden size-7 shrink-0 rounded-full text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 lg:inline-flex"
        >
          <PanelRight className="size-4" />
        </Button>
      </div>
    </motion.div>
  );
}

/** Hidden until the row is hovered or focused; always there on touch, where there is no hover. */
const REVEAL = "opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100";

function ConversationCard({
  conv,
  selected,
  selecting,
  onToggleSelect,
  onSetStatus,
  onRequestDelete,
}: {
  conv: ChatConversation;
  selected: boolean;
  selecting: boolean;
  onToggleSelect: () => void;
  onSetStatus: (status: "active" | "archived") => void;
  onRequestDelete: () => void;
}) {
  const archived = conv.status === "archived";
  const body = (
    <>
      <span className="flex w-full items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-foreground transition-colors group-hover:text-accent">
          {conv.title}
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground">{formatRelativeTime(conv.updatedAt)}</span>
      </span>
      {conv.lastMessage && (
        <span className="line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground">{conv.lastMessage}</span>
      )}
    </>
  );
  const bodyClass = "flex min-w-0 flex-1 flex-col gap-0.5 text-left";

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0 }}
      className="group"
    >
      <div
        className={cn(
          "flex items-center gap-3 rounded-2xl border px-3 py-3 transition-colors",
          selected ? "border-primary bg-surface" : "border-transparent bg-secondary hover:bg-surface"
        )}
      >
        {/* The icon gives its place to the checkbox on hover and while selecting. */}
        <div className="relative flex size-8 shrink-0 items-center justify-center">
          <span
            className={cn(
              "absolute inset-0 flex items-center justify-center rounded-md bg-accent/15 text-accent transition-opacity group-hover:opacity-0 pointer-coarse:opacity-0",
              selecting && "opacity-0"
            )}
          >
            <MessageSquare className="size-3.5" />
          </span>
          <Checkbox
            checked={selected}
            onCheckedChange={onToggleSelect}
            aria-label={`Selecionar ${conv.title}`}
            className={cn(!selecting && REVEAL)}
          />
        </div>

        {/* While selecting, the whole row picks instead of opening. */}
        {selecting ? (
          <button type="button" onClick={onToggleSelect} className={bodyClass}>
            {body}
          </button>
        ) : (
          <Link href={`/chats/${conv.id}`} className={bodyClass}>
            {body}
          </Link>
        )}

        {!selecting && (
          <div className={cn("flex shrink-0 items-center gap-0.5", REVEAL)}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={archived ? "Restaurar" : "Arquivar"}
              title={archived ? "Restaurar" : "Arquivar"}
              onClick={() => onSetStatus(archived ? "active" : "archived")}
              className="size-8 rounded-full text-muted-foreground"
            >
              {archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Excluir"
              title="Excluir"
              onClick={onRequestDelete}
              className="size-8 rounded-full text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        )}
      </div>
    </motion.div>
  );
}

export function ChatList({ compact = false, maxItems, onNavigate }: ChatListProps) {
  const conversations = useChatStore((s) => s.conversations);
  const isLoaded = useChatStore((s) => s.isLoaded);

  if (!compact) return <ConversationsPage />;

  if (!isLoaded) {
    return (
      <div className="flex flex-col gap-1 py-0.5">
        {Array.from({ length: maxItems ?? 3 }).map((_, i) => (
          <div key={i} className="flex items-center gap-2.5 rounded-2xl px-3 py-2">
            <Skeleton className="size-7 shrink-0 rounded-xl" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-24 rounded-md" />
              <Skeleton className="h-2.5 w-10 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  const active = conversations.filter((c) => c.status === "active");
  return (
    <div className="flex flex-col gap-0.5">
      {active.slice(0, maxItems ?? 3).map((conv) => (
        <SidebarConversation key={conv.id} conv={conv} onNavigate={onNavigate} />
      ))}
      {active.length > (maxItems ?? 3) && (
        <Link href="/chats" className="px-3 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-accent">
          Ver todas →
        </Link>
      )}
    </div>
  );
}

/** /chats: the active and archived conversations, one at a time or in bulk. */
function ConversationsPage() {
  const conversations = useChatStore((s) => s.conversations);
  const isLoaded = useChatStore((s) => s.isLoaded);
  const selectedIds = useChatStore((s) => s.selectedIds);
  const setSelectedIds = useChatStore((s) => s.setSelectedIds);
  const removeConversation = useChatStore((s) => s.removeConversation);
  const updateConversation = useChatStore((s) => s.updateConversation);

  const [view, setView] = useState<"active" | "archived">("active");
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);

  const shown = conversations.filter((c) => c.status === view);
  // Only what is on screen can be acted on, whatever changed under the selection.
  const selected = shown.filter((c) => selectedIds.includes(c.id)).map((c) => c.id);
  const selecting = selected.length > 0;

  useEffect(() => () => setSelectedIds([]), [setSelectedIds]);

  function toggle(id: string) {
    setSelectedIds(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  }

  async function setStatus(ids: string[], status: "active" | "archived") {
    const res = await bulkSetConversationStatus(ids, status).catch(() => ({ error: "Sem conexão. Tente de novo." }));
    if (res.error) {
      notify.error(res.error);
      return;
    }
    ids.forEach((id) => updateConversation(id, { status }));
    setSelectedIds([]);
    const one = ids.length === 1;
    if (status === "archived") notify.success(one ? "Conversa arquivada." : `${ids.length} conversas arquivadas.`);
    else notify.success(one ? "Conversa restaurada." : `${ids.length} conversas restauradas.`);
  }

  async function remove(ids: string[]) {
    const res = await bulkDeleteConversations(ids).catch(() => ({ error: "Sem conexão. Tente de novo." }));
    if (res.error) {
      notify.error(res.error);
      return;
    }
    const docked = useChatDockStore.getState();
    if (docked.conversationId && ids.includes(docked.conversationId)) docked.close();
    ids.forEach(removeConversation);
    setSelectedIds([]);
    notify.success(ids.length === 1 ? "Conversa excluída." : `${ids.length} conversas excluídas.`);
  }

  const archivedCount = conversations.filter((c) => c.status === "archived").length;

  return (
    <div className="flex flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-heading text-lg">Conversas</h2>
        <SegmentedPills
          size="sm"
          aria-label="Quais conversas mostrar"
          value={view}
          onChange={(value) => {
            setSelectedIds([]);
            setView(value as "active" | "archived");
          }}
          options={[
            { value: "active", label: "Ativas" },
            { value: "archived", label: archivedCount ? `Arquivadas (${archivedCount})` : "Arquivadas" },
          ]}
        />
      </div>

      {!isLoaded ? (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-2xl" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {view === "active" ? "Nenhuma conversa ativa. Digite sua pergunta abaixo para começar." : "Nada arquivado."}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <AnimatePresence mode="popLayout">
            {shown.map((conv) => (
              <ConversationCard
                key={conv.id}
                conv={conv}
                selected={selected.includes(conv.id)}
                selecting={selecting}
                onToggleSelect={() => toggle(conv.id)}
                onSetStatus={(status) => void setStatus([conv.id], status)}
                onRequestDelete={() => setPendingDelete([conv.id])}
              />
            ))}
          </AnimatePresence>
        </div>
      )}

      <AnimatePresence>
        {selecting && (
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            transition={{ type: "spring", stiffness: 420, damping: 36 }}
            className="sticky bottom-0 z-30 mt-auto flex justify-center pb-[max(1rem,env(safe-area-inset-bottom))] pt-4"
          >
            <div className="flex w-full max-w-2xl flex-wrap items-center gap-2 rounded-3xl border border-border bg-surface-elevated px-4 py-2.5 shadow-[0_14px_34px_var(--shadow)]">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Cancelar seleção"
                onClick={() => setSelectedIds([])}
                className="rounded-full"
              >
                <X className="size-4" />
              </Button>
              <span className="text-[13.5px] text-foreground/90">
                {selected.length} {selected.length === 1 ? "selecionada" : "selecionadas"}
              </span>
              {selected.length < shown.length && (
                <Button variant="ghost" size="sm" leftIcon={<CheckCheck />} onClick={() => setSelectedIds(shown.map((c) => c.id))}>
                  Selecionar todas
                </Button>
              )}
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={view === "active" ? <Archive /> : <ArchiveRestore />}
                  onClick={() => void setStatus(selected, view === "active" ? "archived" : "active")}
                >
                  {view === "active" ? "Arquivar" : "Restaurar"}
                </Button>
                <Button variant="ghost" size="sm" leftIcon={<Trash2 />} onClick={() => setPendingDelete(selected)}>
                  Excluir
                </Button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <ConfirmVault
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title={pendingDelete && pendingDelete.length > 1 ? `Excluir ${pendingDelete.length} conversas?` : "Excluir conversa?"}
        description="As mensagens são excluídas permanentemente."
        confirmLabel="Excluir"
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete);
          setPendingDelete(null);
        }}
      />
    </div>
  );
}
