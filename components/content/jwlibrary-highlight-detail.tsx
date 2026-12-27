"use client";

import { useEffect, useRef, useState } from "react";
import { MoreHorizontal, Plus, Trash2, X } from "lucide-react";
import { ConfirmVault } from "@/components/ui/confirm-vault";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { notify } from "@/components/ui/toaster";
import { JWLIBRARY_HIGHLIGHT_COLORS } from "@/lib/jwlibrary/constants";
import { HighlightSwatch } from "@/components/ui/highlight-swatch";
import { cn } from "@/lib/utils";
import { queueDeleteHighlight, queueDeleteNote, queueSetHighlightColor } from "@/lib/offline/jwlibrary-mutations";
import {
  addTagToJwlibraryNote,
  createJwlibraryTag,
  getJwlibraryNoteTagIds,
  listOwnJwlibraryTags,
  removeTagFromJwlibraryNote,
  type CreateJwlibraryNoteInput,
  type JwlibraryTagView,
} from "@/app/(app)/jwlibrary-actions";
import { InlineHighlightNote, selectionTitle } from "./inline-highlight-note";
import type { EditableJwlibraryNote } from "./jwlibrary-note-editor-vault";

/**
 * The user's tag list, kept between cards: every open of a highlight used to wait on a round trip
 * (and Server Actions run one at a time, behind whatever else the page had queued) before it could
 * show or suggest a tag. A card now starts from the last list and refreshes it in the background.
 */
let tagsCache: JwlibraryTagView[] | null = null;
let warming = false;

/** Fetches the tag list ahead of time (readers call it on mount) so the first card already has it. */
export function warmJwlibraryTags() {
  if (tagsCache || warming) return;
  warming = true;
  void listOwnJwlibraryTags()
    .then((r) => {
      if (r.tags && !tagsCache) tagsCache = r.tags;
    })
    .catch(() => {})
    .finally(() => {
      warming = false;
    });
}

/** Where a note written on a note-less highlight is anchored — what the editor needs to create it. */
export type HighlightNoteAnchor = Pick<CreateJwlibraryNoteInput, "blockType" | "blockIdentifier" | "location">;

export interface JwlibraryHighlightDetailProps {
  /** The highlight's note, or null when it has none yet — then the card is empty and the first keystroke creates it. */
  note: EditableJwlibraryNote | null;
  /** Called after the note (or the bare highlight) is deleted, so the caller can drop its highlight/marker. */
  onDeleted: () => void;
  /** The backing UserMark's id, when the note hangs off a highlight. */
  highlightId?: string | null;
  /** The highlight's current colour. */
  colorIndex?: number | null;
  /** The highlighted span's own plain text, shown over an empty card so the user sees what they are annotating. */
  highlightText?: string;
  /** Where a new note goes (needed only when `note` is null). */
  anchor?: HighlightNoteAnchor;
  /** After each autosave (also the first one, which creates the note), so the caller's copy follows. */
  onNoteSaved?: (note: { id: string; title: string; content: string }) => void;
  /** Called after the highlight's colour was changed. */
  onColorChanged?: (colorIndex: number) => void;
}

/**
 * One highlight's note — the same place to read and to edit, like JW Library's: a flat card tinted
 * with the highlight's colour, title and text editable where they are (autosaved), tags below, the
 * options behind "⋯". Focus inside the card is "editing": only then do the colour swatches show, the
 * tags gain an "×" and a "+" appears. A highlight with no note yet shows the same card, empty.
 */
export function JwlibraryHighlightDetail({
  note,
  onDeleted,
  highlightId = null,
  colorIndex,
  highlightText,
  anchor,
  onNoteSaved,
  onColorChanged,
}: JwlibraryHighlightDetailProps) {
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [noteId, setNoteId] = useState<string | null>(note?.id ?? null);
  const [focused, setFocused] = useState(false);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [allTags, setAllTags] = useState<JwlibraryTagView[]>(() => tagsCache ?? []);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const cardRef = useRef<HTMLDivElement>(null);

  // Tags picked before the note exists (it is created ~600ms after the first keystroke) wait here.
  const queuedTagIds = useRef<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    void listOwnJwlibraryTags()
      .then((all) => {
        if (cancelled || !all.tags) return;
        setAllTags((prev) => [...all.tags!, ...prev.filter((t) => t.id.startsWith("tmp-"))]);
      })
      .catch(() => {
        // Offline: the cached list (if any) stays.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    tagsCache = allTags.filter((t) => !t.id.startsWith("tmp-"));
  }, [allTags]);

  // The note's own tags, only for a note that already existed when the card opened. One created
  // here starts with none, and asking would just overwrite what the user has picked meanwhile.
  const openedNoteId = useRef(note?.id ?? null);
  useEffect(() => {
    const id = openedNoteId.current;
    if (!id) return;
    let cancelled = false;
    void getJwlibraryNoteTagIds(id)
      .then((mine) => {
        if (cancelled || !mine.tagIds) return;
        setTagIds((prev) => [...new Set([...prev, ...mine.tagIds!])]);
      })
      .catch(() => {
        // Offline: the note shows without its tags.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The note now exists: write the tags picked while it didn't.
  useEffect(() => {
    if (!noteId || queuedTagIds.current.length === 0) return;
    const ids = queuedTagIds.current;
    queuedTagIds.current = [];
    for (const id of ids) {
      void addTagToJwlibraryNote(noteId, id).then((result) => {
        if (!result.error) return;
        setTagIds((prev) => prev.filter((t) => t !== id));
        notify.error(result.error);
      });
    }
  }, [noteId]);

  // Leaving the card ends editing and drops whatever is in the tag field: it is as often a search as a
  // name, so a tag is only created on purpose (Enter or "Criar"). Blur alone isn't enough to notice:
  // a click on an inert area of the panel (or the page) can leave the tag field "focused" as far as
  // React knows, so the card stayed in editing mode until the field was emptied by hand.
  const leaveRef = useRef<() => void>(() => {});
  useEffect(() => {
    leaveRef.current = () => {
      setFocused(false);
      setAdding(false);
      setQuery("");
    };
  });
  useEffect(() => {
    if (!focused) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Element | null;
      if (!target || cardRef.current?.contains(target)) return;
      // Menus/vaults opened from the card live in portals; using them is not leaving.
      if (target.closest('[role="menu"], [role="dialog"], [data-radix-popper-content-wrapper]')) return;
      leaveRef.current();
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [focused]);

  const editing = focused;
  const hex = colorIndex != null ? JWLIBRARY_HIGHLIGHT_COLORS[colorIndex]?.hex : undefined;
  // In a Vault (marked `data-tint-host`) the whole sheet takes the highlight's colour and the card
  // dissolves into it, so the two are the same shade; side panels and windows keep their own colour.
  useEffect(() => {
    if (!hex) return;
    const card = cardRef.current;
    const host = card?.closest<HTMLElement>("[data-tint-host]");
    if (!card || !host) return;
    const base = getComputedStyle(host).backgroundColor;
    host.style.backgroundColor = `color-mix(in srgb, ${hex} 16%, ${base})`;
    card.style.backgroundColor = "transparent";
    return () => {
      host.style.backgroundColor = "";
      card.style.backgroundColor = "";
    };
  }, [hex]);

  const noteTags = allTags.filter((t) => tagIds.includes(t.id));
  const typed = query.trim().toLowerCase();
  const suggestions = allTags.filter(
    (t) => !tagIds.includes(t.id) && (!typed || (t.name ?? "").toLowerCase().includes(typed))
  );
  const exact = allTags.find((t) => (t.name ?? "").toLowerCase() === typed);

  /** Saves a tag on the note — or, if the note isn't created yet, remembers it for when it is. */
  async function persistTag(tagId: string) {
    if (!noteId) {
      queuedTagIds.current.push(tagId);
      return;
    }
    const result = await addTagToJwlibraryNote(noteId, tagId);
    if (result.error) {
      setTagIds((prev) => prev.filter((id) => id !== tagId));
      notify.error(result.error);
    }
  }

  /** The chip shows at once; the write follows. */
  async function addTag(tag: JwlibraryTagView) {
    setTagIds((prev) => (prev.includes(tag.id) ? prev : [...prev, tag.id]));
    await persistTag(tag.id);
  }

  /** Enter in the tag field: an existing tag by that name, else a new one (shown at once, created behind it). */
  async function submitTag() {
    const name = query.trim();
    if (!name) return;
    setQuery("");
    if (exact) {
      if (!tagIds.includes(exact.id)) await addTag(exact);
      return;
    }
    const temp: JwlibraryTagView = { id: `tmp-${crypto.randomUUID()}`, tagType: 1, name };
    setAllTags((prev) => [...prev, temp]);
    setTagIds((prev) => [...prev, temp.id]);
    const created = await createJwlibraryTag(name);
    if (!created.id) {
      setAllTags((prev) => prev.filter((t) => t.id !== temp.id));
      setTagIds((prev) => prev.filter((id) => id !== temp.id));
      notify.error(created.error ?? "Não foi possível criar a etiqueta.");
      return;
    }
    const real: JwlibraryTagView = { id: created.id, tagType: 1, name };
    setAllTags((prev) => prev.map((t) => (t.id === temp.id ? real : t)));
    setTagIds((prev) => prev.map((id) => (id === temp.id ? real.id : id)));
    await persistTag(real.id);
  }

  async function removeTag(tag: JwlibraryTagView) {
    setTagIds((prev) => prev.filter((id) => id !== tag.id));
    queuedTagIds.current = queuedTagIds.current.filter((id) => id !== tag.id);
    if (!noteId) return;
    const result = await removeTagFromJwlibraryNote(noteId, tag.id);
    if (result.error) {
      setTagIds((prev) => [...prev, tag.id]);
      notify.error(result.error);
    }
  }

  // Optimistic: the caller drops the highlight/note immediately; the write goes
  // through the offline outbox (see lib/offline/jwlibrary-mutations.ts).
  function handleDelete() {
    setConfirmDeleteOpen(false);
    if (noteId) {
      const id = noteId;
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

  if (!note && !anchor) return <p className="text-[13.5px] text-muted-foreground">Nota não encontrada.</p>;

  return (
    <>
      <div
        ref={cardRef}
        onFocusCapture={() => setFocused(true)}
        onBlur={(e) => {
          if (cardRef.current?.contains(e.relatedTarget as Node | null)) return;
          leaveRef.current();
        }}
        // Touches the panel's edges and header: cancels the padding the host's body gives its content.
        style={{
          marginInline: "calc(var(--panel-px, 0px) * -1)",
          marginTop: "calc(var(--panel-pt, 0px) * -1)",
          ...(hex ? { backgroundColor: `${hex}1a` } : null),
        }}
        className={cn("relative flex flex-col gap-3 px-4 py-3", !hex && "bg-foreground/[0.05]")}
      >
        <div className="absolute right-1.5 top-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Opções da nota"
                className="p-1.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <MoreHorizontal className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDeleteOpen(true)}>
                <Trash2 className="size-4" />
                {noteId ? "Excluir nota" : "Excluir destaque"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="pr-6">
          <InlineHighlightNote
            plain
            note={note}
            // The highlighted text is the title until the user writes another: a note never starts untitled.
            defaultTitle={selectionTitle(highlightText)}
            createInput={
              anchor
                ? () => ({
                    blockType: anchor.blockType,
                    blockIdentifier: anchor.blockIdentifier,
                    location: anchor.location,
                    attachToUserMarkId: highlightId,
                  })
                : undefined
            }
            onSaved={(next) => {
              setNoteId(next.id);
              onNoteSaved?.(next);
            }}
          />
        </div>

        {editing && highlightId && (
          <div className="flex flex-wrap items-center gap-1.5">
            {Object.keys(JWLIBRARY_HIGHLIGHT_COLORS).map((index) => (
              <HighlightSwatch
                key={index}
                size="xs"
                colorIndex={Number(index)}
                selected={colorIndex === Number(index)}
                onClick={() => handleColorChange(Number(index))}
              />
            ))}
          </div>
        )}

        {(noteTags.length > 0 || editing) && (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {noteTags.map((tag) => (
                <span
                  key={tag.id}
                  className="flex h-6 items-center gap-1 border border-foreground/25 px-2 text-[11.5px] text-foreground/80"
                >
                  {tag.name || "Sem nome"}
                  {editing && (
                    <button
                      type="button"
                      aria-label={`Remover etiqueta ${tag.name}`}
                      onClick={() => void removeTag(tag)}
                      className="text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </span>
              ))}
              {editing && (
                <button
                  type="button"
                  aria-label="Adicionar etiqueta"
                  title="Adicionar etiqueta"
                  onClick={() => setAdding((v) => !v)}
                  className="flex size-6 items-center justify-center border border-foreground/25 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <Plus className="size-3.5" />
                </button>
              )}
            </div>
            {editing && adding && (
              <div className="flex flex-col gap-1.5">
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void submitTag();
                    } else if (e.key === "Escape") {
                      setAdding(false);
                      setQuery("");
                    }
                  }}
                  placeholder="Etiqueta (Enter para criar ou adicionar)"
                  aria-label="Nome da etiqueta"
                  className="h-7 w-full border-b border-foreground/25 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground/70"
                />
                {(suggestions.length > 0 || (typed && !exact)) && (
                  // Keeps the focus in the field: a button that takes (or, on Safari, drops) it would end the editing.
                  <div className="flex flex-wrap gap-1.5" onMouseDown={(e) => e.preventDefault()}>
                    {suggestions.slice(0, 12).map((tag) => (
                      <button
                        key={tag.id}
                        type="button"
                        onClick={() => {
                          setQuery("");
                          void addTag(tag);
                        }}
                        className="flex h-6 items-center border border-dashed border-foreground/25 px-2 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground"
                      >
                        {tag.name || "Sem nome"}
                      </button>
                    ))}
                    {typed && !exact && (
                      <button
                        type="button"
                        onClick={() => void submitTag()}
                        className="flex h-6 items-center gap-1 border border-dashed border-accent/50 px-2 text-[11.5px] text-accent"
                      >
                        <Plus className="size-3" />
                        Criar &quot;{query.trim()}&quot;
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmVault
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title={noteId ? "Excluir nota?" : "Excluir destaque?"}
        description={
          noteId
            ? "O destaque associado deixa de mostrar essa nota. Essa ação não pode ser desfeita."
            : "Essa ação não pode ser desfeita."
        }
        confirmLabel="Excluir"
        onConfirm={handleDelete}
      />
    </>
  );
}
