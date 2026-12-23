"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Vault, VaultContent, VaultDescription } from "@/components/ui/vault";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RichTextEditor } from "@/components/content/rich-text-editor";
import { BibleReferencePicker, type BibleReferenceValue } from "./bible-reference-picker";
import { JwlibraryTagChip } from "./jwlibrary-tag-chip";
import { JWLIBRARY_HIGHLIGHT_COLORS } from "@/lib/jwlibrary/constants";
import { HighlightColorName } from "@/components/ui/highlight-swatch";
import { queueCreateNote, queueSetHighlightColor, queueUpdateNote } from "@/lib/offline/jwlibrary-mutations";
import { useJwOutbox } from "@/lib/offline/jwlibrary-outbox";
import { selectionTitle } from "./inline-highlight-note";
import {
  listOwnPublications,
  listOwnJwlibraryTags,
  getJwlibraryNoteTagIds,
  addTagToJwlibraryNote,
  removeTagFromJwlibraryNote,
  createJwlibraryTag,
  type OwnPublication,
  type CreateJwlibraryNoteInput,
  type JwlibraryTagView,
} from "@/app/(app)/jwlibrary-actions";
import type { JwlibraryLocation } from "@/lib/jwlibrary/types";

/** Only what the editor actually reads/writes — a full JwlibraryNoteView (from the /jwlibrary list) satisfies this too, but so does the lighter note shape a reader's highlight click already has on hand (see jwpub-reader.tsx), with no extra fetch needed. */
export interface EditableJwlibraryNote {
  id: string;
  title: string;
  content: string;
  /** The attached UserMark's id, if any — lets the color dropdown below edit an existing highlight's color directly (via updateJwlibraryHighlightColor) instead of only being able to set one at creation time. */
  userMarkId?: string | null;
  /** The attached UserMark's current color, if any — initializes the dropdown when editing. */
  colorIndex?: number | null;
}

/** A location already fully decided before the Vault opens — used when the user picked a paragraph while reading (see jwpub-reader.tsx's picking mode). Skips the location step entirely. */
export interface PrefilledJwlibraryLocation {
  blockType: number;
  blockIdentifier: number | null;
  location: JwlibraryLocation;
  /** Shown under the title so the user knows what they're annotating, e.g. "Organizados, cap. 5 §21". */
  label: string;
  /** Set when the user selected a specific span of text (not just clicked the paragraph) — lets them also pick a highlight color for it. */
  tokenRange?: { start: number; end: number };
  /** Pre-selects a highlight color chip — set when the user tapped a color directly in the reader's selection popup instead of opening the editor first and choosing one there, or when attaching a note to a highlight that already has one (see existingUserMarkId). */
  initialColorIndex?: number | null;
  /** The raw selected text — previewed above the editor (when tokenRange is set) and used as a new note's starting title. */
  selectedText?: string;
  /** Set when adding a note to a highlight that already exists (see JwlibraryHighlightNotePanel's "Adicionar nota") — the note links to this UserMark instead of creating a new one. The color dropdown still shows (seeded from initialColorIndex above) but edits that UserMark directly instead of deferring to note creation. */
  existingUserMarkId?: string;
}

interface JwlibraryNoteEditorVaultProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Editing this note when set; otherwise creating a new one. */
  note?: EditableJwlibraryNote | null;
  prefilledLocation?: PrefilledJwlibraryLocation | null;
  /** Called after any successful create/update/delete so the caller can refresh its list. */
  onSaved: () => void;
  /** Fired synchronously the moment a color is picked for an *existing* UserMark (see activeUserMarkId below) — before the server call resolves — so a caller showing the live highlighted text (jwpub-reader.tsx/bible-reader.tsx) can recolor it instantly instead of waiting on a round trip. Callers without a live highlight to patch (the /jwlibrary list) can omit this and rely on onSaved instead. */
  onHighlightColorChanged?: (userMarkId: string, colorIndex: number) => void;
}

type LocationMode = "publication" | "bible";
const EMPTY_BIBLE_REF: BibleReferenceValue = { bookOrder: null, chapter: null, verse: null };

export function JwlibraryNoteEditorVault({
  open,
  onOpenChange,
  note,
  prefilledLocation,
  onSaved,
  onHighlightColorChanged,
}: JwlibraryNoteEditorVaultProps) {
  const isEdit = !!note;
  const isPrefilled = !!prefilledLocation;
  // The UserMark this vault can recolor directly (immediately, via
  // updateJwlibraryHighlightColor) rather than deferring to note creation —
  // either a highlight a note is being attached to, or one an existing note
  // already carries. Null when there's no highlight yet to recolor (a brand
  // new span hasn't been turned into one until this note/highlight saves).
  const [createdUserMarkId, setCreatedUserMarkId] = useState<string | null>(null);
  const activeUserMarkId =
    prefilledLocation?.existingUserMarkId ?? (isEdit ? (note?.userMarkId ?? null) : createdUserMarkId);
  // Whether there's any highlight to show/edit a color for — either a fresh
  // span just selected (not a highlight yet) or an already-existing one.
  const showColorPicker = Boolean(prefilledLocation?.tokenRange) || Boolean(activeUserMarkId);

  // A new note on a selection starts titled with the selected text.
  const defaultTitle = isEdit ? "" : selectionTitle(prefilledLocation?.selectedText);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [createdId, setCreatedId] = useState<string | null>(null);

  const [mode, setMode] = useState<LocationMode>("publication");
  const [publications, setPublications] = useState<OwnPublication[]>([]);
  const [publicationId, setPublicationId] = useState("");
  const [bibleRef, setBibleRef] = useState<BibleReferenceValue>(EMPTY_BIBLE_REF);
  const [highlightColor, setHighlightColor] = useState<number | null>(null);

  const [tags, setTags] = useState<JwlibraryTagView[]>([]);
  const [tagsLoading, setTagsLoading] = useState(false);
  const [noteTagIds, setNoteTagIds] = useState<string[]>([]);
  const [tagQuery, setTagQuery] = useState("");
  // Guards the one-time flush (below) of tags picked before a brand-new note existed.
  const flushedTagsRef = useRef(false);

  // Reset every field the moment the Vault (re-)opens for a specific
  // note/target — done during render (React's documented pattern for
  // resetting state on a prop change), same as tag-picker-vault.tsx's
  // wasOpen guard, so switching between "edit note A" → "edit note B"
  // doesn't leak the previous note's draft.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTitle(note?.title ?? defaultTitle);
      setContent(note?.content ?? "");
      setCreatedId(note?.id ?? null);
      setCreatedUserMarkId(null);
      setMode("publication");
      setPublicationId("");
      setBibleRef(EMPTY_BIBLE_REF);
      setHighlightColor(prefilledLocation?.initialColorIndex ?? note?.colorIndex ?? null);
      setNoteTagIds([]);
      setTagQuery("");
    }
  }

  // Resets the one-time tag-flush guard whenever the vault opens — done in an
  // effect (not the render-time reset block above) since refs shouldn't be
  // written during render.
  useEffect(() => {
    if (open) flushedTagsRef.current = false;
  }, [open]);

  useEffect(() => {
    if (open && !isEdit && !isPrefilled) {
      void listOwnPublications().then((result) => setPublications(result.publications ?? []));
    }
  }, [open, isEdit, isPrefilled]);

  // The tag *list* doesn't depend on this note existing — fetched as soon as
  // the vault opens so the row (or its skeleton, while this is in flight)
  // shows immediately, even before the note has ever been saved.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setTagsLoading(true);
    });
    void listOwnJwlibraryTags().then((result) => {
      if (cancelled) return;
      setTags(result.tags ?? []);
      setTagsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // This note's own *assigned* tags only exist server-side once it's been
  // saved — only relevant when editing a note that already existed. A
  // brand-new note's selection lives purely in local state (staged) until
  // its first autosave, then gets flushed to the server just below.
  useEffect(() => {
    if (!open || !isEdit || !note) return;
    void getJwlibraryNoteTagIds(note.id).then((result) => setNoteTagIds(result.tagIds ?? []));
  }, [open, isEdit, note]);

  // Flushes any tags picked before the note existed, the moment its first
  // autosave creates it.
  useEffect(() => {
    if (!createdId || isEdit || flushedTagsRef.current) return;
    flushedTagsRef.current = true;
    // The note may still be in the offline outbox — tags need it to exist on the server first.
    void useJwOutbox
      .getState()
      .sync()
      .then(() => Promise.all(noteTagIds.map((tagId) => addTagToJwlibraryNote(createdId, tagId))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flush once with whatever was staged at that moment, not on every noteTagIds change
  }, [createdId, isEdit]);

  const filteredTags = useMemo(() => {
    const q = tagQuery.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter((t) => (t.name ?? "").toLowerCase().includes(q));
  }, [tags, tagQuery]);

  // A tag can be picked before the note has ever been saved — staged locally
  // and flushed to the server by the effect above once the first autosave
  // creates it. Once `createdId` exists, toggles apply immediately as before.
  function toggleNoteTag(tagId: string) {
    const wasActive = noteTagIds.includes(tagId);
    setNoteTagIds((prev) => (wasActive ? prev.filter((t) => t !== tagId) : [...prev, tagId]));
    if (!createdId) return;
    void useJwOutbox
      .getState()
      .sync()
      .then(() => (wasActive ? removeTagFromJwlibraryNote(createdId, tagId) : addTagToJwlibraryNote(createdId, tagId)))
      .catch(() => {});
  }

  async function handleCreateAndAssignTag() {
    const name = tagQuery.trim();
    if (!name) return;
    const result = await createJwlibraryTag(name);
    if (!result.id) return;
    setTagQuery("");
    const refreshed = await listOwnJwlibraryTags();
    setTags(refreshed.tags ?? []);
    const tagId = result.id;
    setNoteTagIds((prev) => [...prev, tagId]);
    if (createdId) {
      void useJwOutbox
        .getState()
        .sync()
        .then(() => addTagToJwlibraryNote(createdId, tagId))
        .catch(() => {});
    }
  }

  const locationReady =
    isEdit ||
    isPrefilled ||
    (mode === "publication"
      ? publicationId !== ""
      : bibleRef.bookOrder !== null && bibleRef.chapter !== null && bibleRef.verse !== null);

  function buildCreateInput(): CreateJwlibraryNoteInput | null {
    if (prefilledLocation) {
      return {
        title,
        content,
        blockType: prefilledLocation.blockType,
        blockIdentifier: prefilledLocation.blockIdentifier,
        location: prefilledLocation.location,
        attachToUserMarkId: prefilledLocation.existingUserMarkId,
        highlight:
          !prefilledLocation.existingUserMarkId && prefilledLocation.tokenRange && highlightColor !== null
            ? {
                colorIndex: highlightColor,
                startToken: prefilledLocation.tokenRange.start,
                endToken: prefilledLocation.tokenRange.end,
              }
            : null,
      };
    }
    if (mode === "publication") {
      const pub = publications.find((p) => p.id === publicationId);
      if (!pub) return null;
      return {
        title,
        content,
        blockType: 0,
        blockIdentifier: null,
        location: {
          bookNumber: null,
          chapterNumber: null,
          keySymbol: pub.symbol,
          mepsLanguage: pub.mepsLanguageIndex,
          issueTagNumber: pub.issueTagNumber,
          mepsDocumentId: null,
          track: null,
          locationType: 1,
        },
      };
    }
    if (bibleRef.bookOrder === null || bibleRef.chapter === null || bibleRef.verse === null) return null;
    return {
      title,
      content,
      blockType: 2,
      blockIdentifier: bibleRef.verse,
      location: {
        bookNumber: bibleRef.bookOrder,
        chapterNumber: bibleRef.chapter,
        keySymbol: null,
        mepsLanguage: null,
        issueTagNumber: null,
        mepsDocumentId: null,
        track: null,
        locationType: 0,
      },
    };
  }

  // Tracks the live debounce timer (if any) so closing the Vault can flush
  // it immediately instead of just cancelling it — see handleClose below.
  const pendingSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Saves go through the offline outbox (see lib/offline/jwlibrary-mutations.ts):
  // the note gets its id here, immediately, and the write reaches the server now
  // or when the connection returns. Awaiting sync() before onSaved() keeps the
  // old order for a caller that refetches — the write has been tried by then.
  async function performSave() {
    if (createdId) {
      queueUpdateNote(createdId, { title, content });
    } else {
      const input = buildCreateInput();
      if (!input) return;
      const { noteId, userMarkId } = queueCreateNote(input);
      setCreatedId(noteId);
      setCreatedUserMarkId(userMarkId ?? null);
    }
    await useJwOutbox.getState().sync();
    onSaved();
  }

  // Debounced autosave — same 600ms shape as note-editor.tsx's, just calling
  // server actions directly instead of a local-first store, since these
  // notes have no offline outbox behind them.
  useEffect(() => {
    if (!open || !locationReady) return;
    if (!title.trim() && !content.trim()) return;
    // The prefilled title alone doesn't create a note — opening and closing must leave nothing behind.
    if (!createdId && title === defaultTitle && !/<img\b/i.test(content) && !content.replace(/<[^>]*>/g, "").trim()) return;

    pendingSaveTimerRef.current = setTimeout(() => {
      pendingSaveTimerRef.current = null;
      void performSave();
    }, 600);

    return () => {
      if (pendingSaveTimerRef.current) {
        clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- performSave closes over mode/publicationId/bibleRef/highlightColor via buildCreateInput, already listed below
  }, [title, content, createdId, locationReady, open, mode, publicationId, bibleRef, highlightColor, defaultTitle]);

  // Closing the Vault (X button, backdrop tap, swipe-down, Escape — all
  // funnel through Vault's own onOpenChange) used to just let the effect's
  // cleanup above cancel any pending debounced save, silently dropping
  // whatever was typed in the last 600ms. Flushing it here instead means the
  // user never has to wait for "salvo" before it's safe to close.
  function handleOpenChange(next: boolean) {
    if (!next && pendingSaveTimerRef.current) {
      clearTimeout(pendingSaveTimerRef.current);
      pendingSaveTimerRef.current = null;
      void performSave();
    }
    onOpenChange(next);
  }

  // When a UserMark already exists (editing a note that has one, or
  // attaching a new note to a highlight created standalone), a color pick
  // recolors it right away instead of waiting on note creation — there's no
  // "Sem destaque" case here, an existing UserMark always has a real color.
  // Optimistic when the caller passed onHighlightColorChanged (jwpub-reader.tsx/
  // bible-reader.tsx, which can patch the live highlighted text instantly):
  // fire it before the server call resolves, only falling back to onSaved's
  // full refresh if the update actually fails. Callers with no live highlight
  // to patch (the /jwlibrary list) keep the old await-then-refresh shape.
  // Otherwise (a fresh span not yet turned into a highlight), just stage the
  // choice locally — buildCreateInput folds it into the highlight created
  // alongside the note on first save.
  async function handleColorSelect(index: number | null) {
    setHighlightColor(index);
    if (!activeUserMarkId || index === null) return;

    onHighlightColorChanged?.(activeUserMarkId, index);
    queueSetHighlightColor(activeUserMarkId, index);
    if (!onHighlightColorChanged) {
      await useJwOutbox.getState().sync();
      onSaved();
    }
  }

  return (
    <>
      <Vault open={open} onOpenChange={handleOpenChange}>
        {/* noPadding: the padding is applied per section below instead of by
            VaultContent's own wrapper. The header and footer are `sticky`, and
            a sticky element sticks to its containing block's *padding* edge —
            with the wrapper's own top/bottom padding, scrolled text would
            show through the strips above and below them. */}
        <VaultContent aria-label={isEdit ? "Editar nota" : "Nova nota"} noPadding>
          {/* The title IS the heading — "Nova nota"/"Editar nota" told the user
              nothing the surface didn't already say. VaultContent still carries
              the accessible name for screen readers. */}
          <div className="sticky top-0 z-10 bg-background px-6 pb-1 pt-2">
            <Input
              variant="underline"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Título"
              aria-label="Título da nota"
              className="font-heading text-lg"
            />
            {isPrefilled && (
              <VaultDescription className="pt-1.5 text-left">{prefilledLocation.label}</VaultDescription>
            )}
          </div>

          <div className="flex flex-col gap-2.5 px-6 pb-4 pt-2">
            {isPrefilled && prefilledLocation.tokenRange && prefilledLocation.selectedText && (
              <blockquote className="line-clamp-3 rounded-xl border-l-2 border-accent/50 bg-secondary/50 px-3 py-2 text-[13px] italic leading-relaxed text-muted-foreground">
                “{prefilledLocation.selectedText}”
              </blockquote>
            )}
            {!isEdit && !isPrefilled && (
              <div className="flex flex-col gap-3">
                <div className="flex gap-2">
                  <Button
                    variant={mode === "publication" ? "default" : "outline"}
                    size="sm"
                    fullWidth
                    onClick={() => setMode("publication")}
                  >
                    Publicação
                  </Button>
                  <Button
                    variant={mode === "bible" ? "default" : "outline"}
                    size="sm"
                    fullWidth
                    onClick={() => setMode("bible")}
                  >
                    Versículo bíblico
                  </Button>
                </div>

                {mode === "publication" ? (
                  <Select value={publicationId} onValueChange={setPublicationId}>
                    <SelectTrigger>
                      <SelectValue placeholder="Escolha uma publicação" />
                    </SelectTrigger>
                    <SelectContent>
                      {publications.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <BibleReferencePicker value={bibleRef} onChange={setBibleRef} />
                )}
              </div>
            )}

            {locationReady ? (
              <>
                <RichTextEditor
                  content={content}
                  onChange={setContent}
                  placeholder="Escreva sua nota…"
                  className="[&_.ProseMirror>img:first-child]:mb-3 [&_.ProseMirror>img:first-child]:mt-0 [&_.ProseMirror>img:first-child]:max-h-48 [&_.ProseMirror>img:first-child]:w-full [&_.ProseMirror>img:first-child]:rounded-md [&_.ProseMirror>img:first-child]:object-cover"
                />
              </>
            ) : (
              <p className="py-6 text-center text-[13px] text-muted-foreground">
                Escolha onde essa nota se conecta pra continuar.
              </p>
            )}
          </div>

          {/* Colour and tags stay pinned to the bottom of the sheet while the
              note scrolls above them — they used to sit after the editor, so
              reaching them meant scrolling the title out of view. */}
          {locationReady && (
            <div className="sticky bottom-0 z-10 flex flex-col gap-2 border-t border-border bg-background px-6 pb-6 pt-3">
              <div className="flex items-center gap-2">
                {showColorPicker && (
                  <Select
                    value={highlightColor !== null ? String(highlightColor) : "none"}
                    onValueChange={(v) => void handleColorSelect(v === "none" ? null : Number(v))}
                  >
                    <SelectTrigger className="w-36 shrink-0" aria-label="Cor do destaque">
                      <SelectValue placeholder="Destacar" />
                    </SelectTrigger>
                    <SelectContent>
                      {!activeUserMarkId && <SelectItem value="none">Sem destaque</SelectItem>}
                      {Object.entries(JWLIBRARY_HIGHLIGHT_COLORS).map(([index, color]) => (
                        <SelectItem key={index} value={index}>
                          <span className="flex items-center gap-2">
                            <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: color.hex }} />
                            <HighlightColorName colorIndex={Number(index)} />
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={tagQuery}
                    onChange={(e) => setTagQuery(e.target.value)}
                    placeholder="Buscar tag"
                    aria-label="Buscar tag"
                    className="h-8 pl-8 pr-2 text-[12px]"
                  />
                </div>
              </div>
              <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                {tagsLoading ? (
                  <>
                    <Skeleton className="h-8 w-16 shrink-0 rounded-full" />
                    <Skeleton className="h-8 w-20 shrink-0 rounded-full" />
                    <Skeleton className="h-8 w-14 shrink-0 rounded-full" />
                  </>
                ) : (
                  <>
                    {filteredTags.map((tag) => (
                      <span key={tag.id} className="shrink-0">
                        <JwlibraryTagChip
                          tag={tag}
                          active={noteTagIds.includes(tag.id)}
                          onClick={() => toggleNoteTag(tag.id)}
                        />
                      </span>
                    ))}
                    {tagQuery.trim() !== "" && filteredTags.length === 0 && (
                      <button
                        type="button"
                        onClick={() => void handleCreateAndAssignTag()}
                        className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-dashed border-accent/50 px-2.5 text-[12px] text-accent transition-colors hover:bg-accent/10"
                      >
                        <Plus className="size-3" />
                        Criar &quot;{tagQuery.trim()}&quot;
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </VaultContent>
      </Vault>
    </>
  );
}
