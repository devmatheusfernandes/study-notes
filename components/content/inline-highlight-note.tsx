"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { RichTextEditor } from "@/components/content/rich-text-editor";
import { queueCreateNote, queueUpdateNote } from "@/lib/offline/jwlibrary-mutations";
import type { CreateJwlibraryNoteInput } from "@/app/(app)/jwlibrary-actions";

const SAVE_DEBOUNCE_MS = 600;

/** The selected text, as a note title: one line, whitespace collapsed. */
export function selectionTitle(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

export type NewNoteInput = Omit<CreateJwlibraryNoteInput, "title" | "content" | "id" | "userMarkId">;

interface InlineHighlightNoteProps {
  /** The note being edited, or null to create one on the first keystroke. */
  note: { id: string; title: string; content: string } | null;
  /** Where a new note goes — read at the moment it is created, so a colour picked meanwhile counts. */
  createInput?: () => NewNoteInput;
  /** After every save (already applied to the outbox), with the highlight it created alongside, if any. */
  onSaved: (note: { id: string; title: string; content: string }, created?: { userMarkId?: string }) => void;
  /** Starting title for a new note — the selected text. Left untouched with no text written, it creates nothing. */
  defaultTitle?: string;
  /** Borderless title (no underline) — for a note shown as a card, where the card is the field. */
  plain?: boolean;
  /** Focus the title as soon as it mounts. */
  autoFocusTitle?: boolean;
}

/**
 * The title + text of a highlight note, edited right where it is — for side
 * panels, where opening the editor Vault would stack a second surface on top of
 * the one being read. Autosaves like JwlibraryNoteEditorVault and flushes
 * whatever is pending when it goes away.
 */
export function InlineHighlightNote({
  note,
  createInput,
  onSaved,
  defaultTitle = "",
  plain = false,
  autoFocusTitle = false,
}: InlineHighlightNoteProps) {
  const [title, setTitle] = useState(note?.title ?? defaultTitle);
  const [content, setContent] = useState(note?.content ?? "");

  const idRef = useRef(note?.id ?? null);
  const savedRef = useRef({ title: note?.title ?? "", content: note?.content ?? "" });
  const latestRef = useRef({ title, content });
  const saveRef = useRef<() => void>(() => {});

  useEffect(() => {
    latestRef.current = { title, content };
    saveRef.current = () => {
      const next = latestRef.current;
      if (next.title === savedRef.current.title && next.content === savedRef.current.content) return;
      if (idRef.current) {
        queueUpdateNote(idRef.current, next);
        savedRef.current = next;
        onSaved({ id: idRef.current, ...next });
        return;
      }
      // An image alone is a note too (no text needed).
      const hasText = /<img\b/i.test(next.content) || next.content.replace(/<[^>]*>/g, "").trim() !== "";
      // The prefilled title alone isn't a note — only an edited title or some text is.
      if (!createInput || (!hasText && (!next.title.trim() || next.title === defaultTitle))) return;
      const { noteId, userMarkId } = queueCreateNote({ ...createInput(), ...next });
      idRef.current = noteId;
      savedRef.current = next;
      onSaved({ id: noteId, ...next }, { userMarkId });
    };
  });

  useEffect(() => {
    const timer = setTimeout(() => saveRef.current(), SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [title, content]);

  // Going back (or closing the panel) inside the debounce window must not drop the text.
  useEffect(() => () => saveRef.current(), []);

  return (
    <div className="flex flex-col gap-2">
      {plain ? (
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Título"
          aria-label="Título da nota"
          autoFocus={autoFocusTitle}
          className="w-full bg-transparent font-heading text-[15px] outline-none placeholder:text-muted-foreground/70"
        />
      ) : (
        <Input
          variant="underline"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Título"
          aria-label="Título da nota"
          className="font-heading text-[15px]"
        />
      )}
      <RichTextEditor
        content={content}
        onChange={setContent}
        placeholder="Escreva sua nota…"
        className={cn(
          "text-[13.5px] [&_.ProseMirror]:text-[13.5px]",
          plain ? "[&_.ProseMirror]:min-h-12" : "[&_.ProseMirror]:min-h-40",
          // One image is the note's cover: first in the text, edge to edge, rounded.
          "[&_.ProseMirror>img:first-child]:mb-3 [&_.ProseMirror>img:first-child]:mt-0 [&_.ProseMirror>img:first-child]:max-h-48 [&_.ProseMirror>img:first-child]:w-full [&_.ProseMirror>img:first-child]:rounded-md [&_.ProseMirror>img:first-child]:object-cover"
        )}
      />
    </div>
  );
}
