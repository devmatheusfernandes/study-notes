"use client";

import { useRef, useState } from "react";
import { Folder, FolderInput, Lock, LockOpen, MoreHorizontal, Upload, Users } from "lucide-react";
import type { CardAction } from "./note-card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmVault } from "@/components/ui/confirm-vault";
import { extractDiscoveredItems, type DiscoveredFile } from "@/lib/import-notes";
import {
  FOLDER_DRAG_MIME,
  hasDraggedFolderId,
  hasDraggedNoteIds,
  readDraggedFolderId,
  readDraggedNoteIds,
} from "@/lib/note-drag";

export interface FolderCardProps {
  /** Identifies this card as a drag source / drop target for folder-into-folder moves. */
  folderId?: string;
  name: string;
  itemCount: number;
  onOpen?: () => void;
  onRename?: (name: string) => void;
  onDelete?: () => void;
  /** Behind the lock: the name stays visible so it can be found, but the item count is hidden and it can't be renamed until unlocked. */
  masked?: boolean;
  /** Locked on its own (not only through a parent folder) — picks "Trancar" vs "Destrancar". */
  lockedDirectly?: boolean;
  onToggleLock?: () => void;
  onDropItems?: (items: DiscoveredFile[]) => void;
  /** Called with the dragged note/file ids when they're dropped here to move them into this folder. */
  onDropNoteIds?: (ids: string[]) => void;
  /** Opens the "move to…" picker for this folder (the touch-friendly path; dragging does the same on desktop). */
  onMove?: () => void;
  /** Called with the dragged folder's id when it's dropped here to nest it inside this folder. */
  onDropFolderId?: (id: string) => void;
  /** Opens the share vault (owner side). */
  onShare?: () => void;
  /** Shared (by you, or with you) — a small people icon by the name. */
  shared?: boolean;
  /** Replaces the item count line (e.g. "de Ana · pode editar" on a folder shared with you). */
  caption?: string;
  /** Extra menu entries (e.g. "Importar para mim"). */
  extraActions?: CardAction[];
}

export function FolderCard({
  folderId,
  name,
  itemCount,
  onOpen,
  onRename,
  onDelete,
  masked = false,
  lockedDirectly = false,
  onToggleLock,
  onDropItems,
  onDropNoteIds,
  onMove,
  onDropFolderId,
  onShare,
  shared = false,
  caption,
  extraActions = [],
}: FolderCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepth = useRef(0);

  function commit() {
    const next = draft.trim();
    if (next && next !== name) onRename?.(next);
    else setDraft(name);
    setEditing(false);
  }

  function hasFiles(event: React.DragEvent) {
    return Array.from(event.dataTransfer.types).includes("Files");
  }

  /** A folder being dragged over itself is never a valid target. */
  function isOwnFolder(event: React.DragEvent) {
    return (
      hasDraggedFolderId(event) &&
      !!folderId &&
      Array.from(event.dataTransfer.types).includes(`${FOLDER_DRAG_MIME}:${folderId}`.toLowerCase())
    );
  }

  function isDraggable(event: React.DragEvent) {
    if (hasDraggedFolderId(event)) return !!onDropFolderId && !isOwnFolder(event);
    return hasFiles(event) || hasDraggedNoteIds(event);
  }

  return (
    <div
      draggable={!!folderId && !!onDropFolderId && !editing && !masked}
      onDragStart={(e) => {
        if (!folderId) return;
        e.dataTransfer.setData(FOLDER_DRAG_MIME, folderId);
        // The id rides in the type list too: dataTransfer.getData is blocked during dragover, and
        // this is how a card tells it is being dragged over itself.
        e.dataTransfer.setData(`${FOLDER_DRAG_MIME}:${folderId}`, "1");
        e.dataTransfer.effectAllowed = "move";
      }}
      className={`relative cursor-pointer flex items-center gap-3 rounded-3xl p-4 text-left transition-all duration-200 ${
        isDragOver
          ? "bg-accent/20 ring-2 ring-accent scale-[1.02] shadow-lg"
          : "bg-primary/10 hover:bg-primary/15"
      }`}
      onDragEnter={(e) => {
        if (!isDraggable(e)) return;
        e.preventDefault();
        e.stopPropagation();
        dragDepth.current += 1;
        setIsDragOver(true);
      }}
      onDragOver={(e) => {
        if (!isDraggable(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = hasDraggedNoteIds(e) || hasDraggedFolderId(e) ? "move" : "copy";
      }}
      onDragLeave={(e) => {
        if (!isDraggable(e)) return;
        e.preventDefault();
        e.stopPropagation();
        dragDepth.current -= 1;
        if (dragDepth.current <= 0) {
          dragDepth.current = 0;
          setIsDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (!isDraggable(e)) return;
        e.preventDefault();
        e.stopPropagation();
        dragDepth.current = 0;
        setIsDragOver(false);

        if (hasDraggedFolderId(e)) {
          const id = readDraggedFolderId(e.dataTransfer);
          if (id && id !== folderId) onDropFolderId?.(id);
          return;
        }

        if (hasDraggedNoteIds(e)) {
          const ids = readDraggedNoteIds(e.dataTransfer);
          if (ids.length > 0) onDropNoteIds?.(ids);
          return;
        }

        void extractDiscoveredItems(e.dataTransfer).then((discovered) => {
          if (discovered.length > 0) {
            onDropItems?.(discovered);
          }
        });
      }}
    >
      <span
        className={`flex size-9 shrink-0 items-center justify-center rounded-xl transition-colors ${
          isDragOver ? "bg-accent text-accent-foreground" : "bg-background/70 text-accent"
        }`}
      >
        {isDragOver ? <Upload className="size-[18px] animate-bounce" /> : <Folder className="size-[18px]" />}
      </span>

      {editing ? (
        <input
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setDraft(name);
              setEditing(false);
            }
          }}
          aria-label={`Renomear pasta ${name}`}
          className="min-w-0 flex-1 rounded-lg bg-background px-2 py-1 font-heading text-[15px] outline-none ring-1 ring-ring"
        />
      ) : (
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 flex-col text-left cursor-pointer">
          <span className="flex min-w-0 items-center gap-1.5 font-heading text-[15px]">
            {(masked || lockedDirectly) && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Trancada" />}
            {shared && <Users className="size-3.5 shrink-0 text-muted-foreground" aria-label="Compartilhada" />}
            <span className="truncate">{name}</span>
          </span>
          <span className="text-[11.5px] text-muted-foreground">
            {isDragOver
              ? "Soltar aqui"
              : masked
                ? "Toque para desbloquear"
                : caption ?? `${itemCount} ${itemCount === 1 ? "item" : "itens"}`}
          </span>
        </button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Mais opções para ${name}`}
            className="shrink-0 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground"
          >
            <MoreHorizontal className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {onToggleLock && (
            <DropdownMenuItem onSelect={onToggleLock}>
              {lockedDirectly ? <LockOpen className="size-4" /> : <Lock className="size-4" />}
              {lockedDirectly ? "Destrancar pasta" : "Trancar pasta"}
            </DropdownMenuItem>
          )}
          {onRename && !masked && (
            <DropdownMenuItem
              onSelect={() => {
                setDraft(name);
                setEditing(true);
              }}
            >
              Renomear
            </DropdownMenuItem>
          )}
          {onMove && !masked && (
            <DropdownMenuItem onSelect={onMove}>
              <FolderInput className="size-4" />
              Mover para…
            </DropdownMenuItem>
          )}
          {onShare && !masked && (
            <DropdownMenuItem onSelect={onShare}>
              <Users className="size-4" />
              Compartilhar…
            </DropdownMenuItem>
          )}
          {extraActions.map((action) => (
            <DropdownMenuItem
              key={action.label}
              variant={action.destructive ? "destructive" : undefined}
              onSelect={action.onSelect}
            >
              {action.icon && <action.icon className="size-4" />}
              {action.label}
            </DropdownMenuItem>
          ))}
          {onDelete && (
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirmOpen(true)}>
              Excluir pasta
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {onDelete && (
        <ConfirmVault
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Excluir pasta?"
          description={`"${name}" será excluída. Notas, arquivos e subpastas dentro dela sobem de nível em vez de serem apagados.`}
          confirmLabel="Excluir pasta"
          onConfirm={onDelete}
        />
      )}
    </div>
  );
}
