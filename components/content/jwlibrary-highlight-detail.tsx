"use client";

import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { Check, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmVault } from "@/components/ui/confirm-vault";
import { JWLIBRARY_HIGHLIGHT_COLORS } from "@/lib/jwlibrary/constants";
import { HighlightSwatch } from "@/components/ui/highlight-swatch";
import { queueDeleteHighlight, queueDeleteNote, queueSetHighlightColor } from "@/lib/offline/jwlibrary-mutations";
import {
  listOwnJwlibraryTags,
  getJwlibraryNoteTagIds,
  type JwlibraryTagView,
} from "@/app/(app)/jwlibrary-actions";
import { JwlibraryTagChip } from "./jwlibrary-tag-chip";
import { InlineHighlightNote } from "./inline-highlight-note";
import type { EditableJwlibraryNote } from "./jwlibrary-note-editor-vault";

export interface JwlibraryHighlightDetailProps {
  note: EditableJwlibraryNote | null;
  /** Unused for a note, which is edited in place; kept so existing callers still type-check. */
  onEdit?: () => void;
  /** After each autosave of the in-place editor, so the caller's copy of the note follows. */
  onNoteSaved?: (note: { id: string; title: string; content: string }) => void;
  /** Called after the note (or the bare highlight) is deleted, so the caller can drop its highlight/marker. */
  onDeleted: () => void;
  /** The backing UserMark's id — when `note` is null and this is set, shows the note-less highlight controls (recolor / add note / delete). */
  highlightId?: string | null;
  /** The highlight's current color, for the note-less controls. */
  colorIndex?: number | null;
  /** The highlighted span's own plain text — shown when there is no note, so the user can still see what they highlighted. */
  highlightText?: string;
  /** Opens the editor vault to attach a new note to this highlight. */
  onAddNote?: () => void;
  /** Called after the highlight's color was changed. */
  onColorChanged?: (colorIndex: number) => void;
}

/**
 * One highlight or note, read where it is: the body of the readers' own
 * highlight panel, and what takes the place of the text in a Bible side panel
 * when a mark or a note's square is tapped. With a note: read-only, with edit
 * and delete. Without one: recolor / add a note / delete.
 */
export function JwlibraryHighlightDetail({
  note: noteProp,
  onNoteSaved,
  onDeleted,
  highlightId = null,
  colorIndex,
  highlightText,
  onAddNote,
  onColorChanged,
}: JwlibraryHighlightDetailProps) {
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  // The note is edited right here; what was saved shows at once, before the caller's own copy catches up.
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<{ title: string; content: string } | null>(null);
  const note = noteProp && saved ? { ...noteProp, ...saved } : noteProp;
  const [tags, setTags] = useState<JwlibraryTagView[]>([]);

  const noteId = note?.id ?? null;
  // Re-read after an edit too: the editor vault can change the note's tags.
  const noteVersion = note ? `${note.title}\n${note.content}` : "";
  useEffect(() => {
    if (!noteId) {
      queueMicrotask(() => setTags([]));
      return;
    }
    let cancelled = false;
    void Promise.all([listOwnJwlibraryTags(), getJwlibraryNoteTagIds(noteId)])
      .then(([allTags, noteTags]) => {
        if (cancelled) return;
        const tagIds = new Set(noteTags.tagIds ?? []);
        setTags((allTags.tags ?? []).filter((t) => tagIds.has(t.id)));
      })
      .catch(() => {
        // Offline: the note shows without its tags.
      });
    return () => {
      cancelled = true;
    };
  }, [noteId, noteVersion]);

  // Optimistic: the caller drops the highlight/note immediately; the write goes
  // through the offline outbox (see lib/offline/jwlibrary-mutations.ts), which
  // sends it now or once the connection is back, and toasts if the server turns
  // it down.
  function handleDelete() {
    setConfirmDeleteOpen(false);
    if (note) {
      const id = note.id;
      onDeleted();
      queueDeleteNote(id);
    } else if (highlightId) {
      const id = highlightId;
      onDeleted();
      queueDeleteHighlight(id);
    }
  }

  function handleColorChange(index: number) {
    if (!highlightId) return;
    onColorChanged?.(index);
    queueSetHighlightColor(highlightId, index);
  }

  return (
    <>
      {note ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-1 self-end">
            {editing && (
              <button
                type="button"
                onClick={() => setEditing(false)}
                aria-label="Concluir edição"
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-accent transition-colors hover:bg-foreground/10"
              >
                <Check className="size-3.5" />
                Concluir
              </button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Opções da nota"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                >
                  <MoreHorizontal className="size-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setEditing(true)}>
                  <Pencil className="size-4" />
                  Editar
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDeleteOpen(true)}>
                  <Trash2 className="size-4" />
                  Excluir
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {editing ? (
            <InlineHighlightNote
              note={note}
              onSaved={(next) => {
                setSaved({ title: next.title, content: next.content });
                onNoteSaved?.(next);
              }}
            />
          ) : (
            <div
              role="button"
              tabIndex={0}
              onClick={(e) => {
                // A tap on the note starts editing — but not one on a link inside it.
                if (!(e.target as HTMLElement).closest("a")) setEditing(true);
              }}
              onKeyDown={(e) => e.key === "Enter" && setEditing(true)}
              title="Clique para editar"
              className="-mx-2 flex cursor-text flex-col gap-3 rounded-md px-2 py-1 transition-colors hover:bg-foreground/[0.05]"
            >
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <JwlibraryTagChip key={tag.id} tag={tag} active />
                ))}
              </div>
            )}
            {note.title && <span className="font-heading text-[15px]">{note.title}</span>}
            {note.content && (
              <div
                className="text-[13.5px] leading-relaxed text-foreground/90 [&_p]:my-2"
                // note.content is either plain text (imported) or Tiptap HTML
                // (created here) — sanitized the same way any other untrusted
                // HTML in this app is before rendering.
                dangerouslySetInnerHTML={{
                  __html: DOMPurify.sanitize(note.content, { USE_PROFILES: { html: true } }),
                }}
              />
            )}
            </div>
          )}
        </div>
      ) : highlightId ? (
        <div className="flex flex-col gap-4">
          {highlightText && (
            <blockquote className="rounded-xl border-l-2 border-accent/50 bg-secondary/50 px-3 py-2 text-[13px] italic leading-relaxed text-muted-foreground">
              “{highlightText}”
            </blockquote>
          )}
          <div className="flex flex-col gap-1.5">
            <span className="text-[11.5px] text-muted-foreground">Cor do destaque</span>
            <div className="flex items-center gap-1.5">
              {Object.keys(JWLIBRARY_HIGHLIGHT_COLORS).map((index) => (
                <HighlightSwatch
                  key={index}
                  size="md"
                  colorIndex={Number(index)}
                  selected={colorIndex === Number(index)}
                  onClick={() => handleColorChange(Number(index))}
                />
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={onAddNote}
              className="flex items-center gap-1.5 rounded-full px-2 py-1.5 text-[13px] text-accent transition-colors hover:bg-accent/10 self-start"
            >
              <Plus className="size-3.5" />
              Adicionar nota
            </button>
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(true)}
              className="flex items-center gap-1.5 rounded-full px-2 py-1.5 text-[13px] text-destructive transition-colors hover:bg-destructive/10 self-start"
            >
              <Trash2 className="size-3.5" />
              Excluir destaque
            </button>
          </div>
        </div>
      ) : (
        <p className="text-[13.5px] text-muted-foreground">Nota não encontrada.</p>
      )}

      <ConfirmVault
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title={note ? "Excluir nota?" : "Excluir destaque?"}
        description={
          note
            ? "O destaque associado deixa de mostrar essa nota. Essa ação não pode ser desfeita."
            : "Essa ação não pode ser desfeita."
        }
        confirmLabel="Excluir"
        onConfirm={handleDelete}
      />
    </>
  );
}
