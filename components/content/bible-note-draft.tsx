"use client";

import { useRef, useState } from "react";
import { HighlightSwatch } from "@/components/ui/highlight-swatch";
import { JWLIBRARY_HIGHLIGHT_COLORS } from "@/lib/jwlibrary/constants";
import { queueSetHighlightColor } from "@/lib/offline/jwlibrary-mutations";
import { bibleLocation, type PassageHighlight } from "@/hooks/use-bible-passage-highlights";
import { InlineHighlightNote, selectionTitle, type NewNoteInput } from "./inline-highlight-note";
import type { BiblePassageSpan } from "./bible-passage-text";

/**
 * A note being written on a selection in a side panel's Bible text — in place,
 * like the publication excerpts (see SidebarHighlightedHtml). Picking a colour
 * makes the note come with a highlight.
 */
export function BibleNoteDraft({
  bookOrder,
  span,
  text,
  onSaved,
}: {
  bookOrder: number;
  /** The first verse of the selection — a note anchors to a single block. */
  span: BiblePassageSpan;
  text: string;
  /** The note as it should now appear on the text. */
  onSaved: (highlight: PassageHighlight) => void;
}) {
  const [color, setColor] = useState<number | null>(null);
  const [created, setCreated] = useState<{ markId: string | null } | null>(null);
  // Refs too: the save that flushes on unmount must see the latest values.
  const colorRef = useRef<number | null>(null);
  const markIdRef = useRef<string | null>(null);

  function pickColor(next: number) {
    setColor(next);
    colorRef.current = next;
    if (markIdRef.current) queueSetHighlightColor(markIdRef.current, next);
  }

  return (
    <>
      <blockquote className="line-clamp-4 rounded-xl border-l-2 border-accent/50 bg-secondary/50 px-3 py-2 text-[13px] italic leading-relaxed text-muted-foreground">
        “{text}”
      </blockquote>
      {/* Once saved without a highlight there is no mark left to colour. */}
      {(!created || created.markId !== null) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {Object.keys(JWLIBRARY_HIGHLIGHT_COLORS).map((index) => (
            <HighlightSwatch
              key={index}
              size="md"
              colorIndex={Number(index)}
              selected={color === Number(index)}
              onClick={() => pickColor(Number(index))}
            />
          ))}
        </div>
      )}
      <InlineHighlightNote
        note={null}
        defaultTitle={selectionTitle(text)}
        createInput={(): NewNoteInput => ({
          blockType: 2,
          blockIdentifier: span.verse,
          location: bibleLocation(bookOrder, span.chapter),
          highlight:
            colorRef.current === null
              ? null
              : { colorIndex: colorRef.current, startToken: span.start, endToken: span.end },
        })}
        onSaved={(note, result) => {
          if (result) {
            markIdRef.current = result.userMarkId ?? null;
            setCreated({ markId: markIdRef.current });
          }
          const markId = markIdRef.current;
          onSaved({
            id: markId ?? `note:${note.id}`,
            chapter: span.chapter,
            verse: span.verse,
            colorIndex: markId ? colorRef.current : null,
            startToken: markId ? span.start : null,
            endToken: markId ? span.end : null,
            note,
          });
        }}
      />
      <span className="text-[11.5px] text-muted-foreground">Salva automaticamente.</span>
    </>
  );
}
