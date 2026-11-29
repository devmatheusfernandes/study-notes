"use client";

import { useEffect, useRef } from "react";
import { drawParagraphHighlights, highlightFromClick } from "@/lib/jwlibrary/draw-highlights";
import type { BibleVerseRow } from "@/app/(app)/bible-actions";
import type { ParagraphHighlight } from "@/app/(app)/jwlibrary-actions";
import type { PassageHighlight } from "@/hooks/use-bible-passage-highlights";

interface BiblePassageTextProps {
  verses: BibleVerseRow[];
  highlights: PassageHighlight[];
  /** A mark or a note's square was tapped; `text` is the highlighted span, for a mark with no note. */
  onOpenHighlight: (highlight: PassageHighlight, text?: string) => void;
  /** Set while something else covers the text — the squares can only be measured once it shows again. */
  hidden?: boolean;
}

/** Verse numbers repeat across chapters, so a passage's paragraphs are keyed by both. */
const verseKey = (chapter: number, verse: number) => `${chapter}:${verse}`;

/**
 * A Bible passage as a side panel shows it, with the user's highlights painted
 * on it and a square in the margin for every note, as in the readers.
 */
export function BiblePassageText({ verses, highlights, onOpenHighlight, hidden = false }: BiblePassageTextProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const spansChapters = verses.length > 0 && verses[0].chapter !== verses[verses.length - 1].chapter;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || hidden) return;
    const paragraphs: ParagraphHighlight[] = highlights.map((h) => ({ ...h, pid: verseKey(h.chapter, h.verse) }));
    drawParagraphHighlights(container, paragraphs);

    function handleClick(event: MouseEvent) {
      const click = highlightFromClick(event.target as HTMLElement | null, paragraphs);
      if (!click) return;
      const highlight = highlights.find((h) => h.id === click.highlight.id);
      if (highlight) onOpenHighlight(highlight, click.kind === "mark" ? click.text : undefined);
    }

    container.addEventListener("click", handleClick);
    return () => container.removeEventListener("click", handleClick);
  }, [verses, highlights, hidden, onOpenHighlight]);

  return (
    <div ref={containerRef} className="text-[14.5px] leading-relaxed text-foreground/90">
      {verses.map((verse, index) => (
        <div key={verse.id}>
          {spansChapters && (index === 0 || verse.chapter !== verses[index - 1].chapter) && (
            <span className="mt-3 block font-mono text-[10px] tracking-[0.08em] text-muted-foreground">
              CAPÍTULO {verse.chapter}
            </span>
          )}
          {verse.isSuperscription ? (
            <p className="my-2 whitespace-pre-line italic text-muted-foreground">{verse.text ?? ""}</p>
          ) : (
            <p
              data-pid={verse.verse === null ? undefined : verseKey(verse.chapter, verse.verse)}
              data-verse={verse.verse ?? undefined}
              className="relative my-2"
            >
              {/* parNum: the verse number is not a word, so highlight token indices skip it. */}
              <span className="parNum mr-1.5 font-mono text-[11px] text-muted-foreground">{verse.verse}</span>
              {/* whitespace-pre-line: verse text carries real \n for poetry (see bible-chapter-view.tsx). */}
              <span className="whitespace-pre-line">
                {verse.text ?? <span className="italic text-muted-foreground">texto não disponível nesta tradução</span>}
              </span>
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
