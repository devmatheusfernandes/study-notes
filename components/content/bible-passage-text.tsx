"use client";

import { cn } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import { drawParagraphHighlights, highlightFromClick } from "@/lib/jwlibrary/draw-highlights";
import { getTokenRangeForSelection } from "@/lib/jwlibrary/paragraph-tokens";
import type { BibleVerseRow } from "@/app/(app)/bible-actions";
import type { ParagraphHighlight } from "@/app/(app)/jwlibrary-actions";
import type { PassageHighlight } from "@/hooks/use-bible-passage-highlights";
import { SelectionPill, selectionPillPosition } from "./selection-pill";
import { BibleVerseText } from "./bible-verse-text";

/** Word tokens `start`..`end` of one verse. */
export interface BiblePassageSpan {
  chapter: number;
  verse: number;
  start: number;
  end: number;
}

interface BiblePassageTextProps {
  verses: BibleVerseRow[];
  highlights: PassageHighlight[];
  /** A mark or a note's square was tapped; `text` is the highlighted span, for a mark with no note. */
  onOpenHighlight: (highlight: PassageHighlight, text?: string) => void;
  /** A colour was picked for a selection — one span per verse it touches. */
  onCreateHighlight: (spans: BiblePassageSpan[], colorIndex: number) => void;
  /** The note button was tapped for a selection; the note anchors to its first verse. */
  onPickSpan: (span: BiblePassageSpan, selectedText: string) => void;
  /** Set while something else covers the text — the squares can only be measured once it shows again. */
  hidden?: boolean;
  /** Verses of this chapter to stand out — the passage a "contexto" view was opened from. */
  focus?: { chapter: number; from: number; to: number } | null;
}

/** `selectionchange` fires continuously while the handles are still being dragged — wait for the selection to settle. */
const SELECTION_PROMPT_DELAY_MS = 350;

/** Verse numbers repeat across chapters, so a passage's paragraphs are keyed by both. */
const verseKey = (chapter: number, verse: number) => `${chapter}:${verse}`;

/** The verses a selection covers, each with the selection clipped to it (same rule as bible-chapter-view.tsx). */
function versesInRange(container: HTMLElement, range: Range): { pid: string; range: Range }[] {
  const result: { pid: string; range: Range }[] = [];
  for (const el of container.querySelectorAll<HTMLElement>("[data-pid]")) {
    if (!range.intersectsNode(el)) continue;
    const clipped = document.createRange();
    clipped.selectNodeContents(el);
    if (range.compareBoundaryPoints(Range.START_TO_START, clipped) > 0) {
      clipped.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, clipped) < 0) {
      clipped.setEnd(range.endContainer, range.endOffset);
    }
    if (clipped.collapsed || clipped.toString().trim() === "") continue;
    result.push({ pid: el.dataset.pid!, range: clipped });
  }
  return result;
}

/**
 * A Bible passage as a side panel shows it, with the user's highlights painted
 * on it, a square in the margin for every note, and — as in the readers — a
 * colour/note pill under a text selection.
 */
export function BiblePassageText({
  verses,
  highlights,
  onOpenHighlight,
  onCreateHighlight,
  onPickSpan,
  hidden = false,
  focus = null,
}: BiblePassageTextProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const spansChapters = verses.length > 0 && verses[0].chapter !== verses[verses.length - 1].chapter;
  const [prompt, setPrompt] = useState<{
    left: number;
    top: number;
    verses: { pid: string; range: Range }[];
  } | null>(null);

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

  useEffect(() => {
    let delayTimer: ReturnType<typeof setTimeout> | null = null;

    function handleSelectionChange() {
      if (delayTimer) clearTimeout(delayTimer);
      const container = containerRef.current;
      const selection = window.getSelection();
      if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        setPrompt(null);
        return;
      }
      const range = selection.getRangeAt(0);
      const selected = versesInRange(container, range);
      const rect = range.getBoundingClientRect();
      if (selected.length === 0 || (rect.width === 0 && rect.height === 0)) {
        setPrompt(null);
        return;
      }
      delayTimer = setTimeout(() => {
        const wrapper = containerRef.current?.parentElement;
        if (wrapper) setPrompt({ ...selectionPillPosition(rect, wrapper), verses: selected });
      }, SELECTION_PROMPT_DELAY_MS);
    }

    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      if (delayTimer) clearTimeout(delayTimer);
    };
  }, []);

  function confirm(colorIndex?: number) {
    if (!prompt) return;
    const spans: BiblePassageSpan[] = [];
    for (const { pid, range } of prompt.verses) {
      const el = containerRef.current?.querySelector<HTMLElement>(`[data-pid="${pid}"]`);
      if (!el) continue;
      const tokens = getTokenRangeForSelection(el, range);
      const [chapter, verse] = pid.split(":").map(Number);
      if (tokens) spans.push({ chapter, verse, start: tokens.start, end: tokens.end });
    }
    const selectedText = prompt.verses.map((v) => v.range.toString()).join(" ");
    window.getSelection()?.removeAllRanges();
    setPrompt(null);
    if (spans.length === 0) return;
    if (colorIndex !== undefined) onCreateHighlight(spans, colorIndex);
    else onPickSpan(spans[0], selectedText);
  }

  return (
    <div className="relative">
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
                className={cn(
                  "relative my-2",
                  focus &&
                    verse.verse !== null &&
                    verse.chapter === focus.chapter &&
                    verse.verse >= focus.from &&
                    verse.verse <= focus.to &&
                    "-mx-2 rounded-xl bg-accent/15 px-2 py-1"
                )}
              >
                {/* parNum: the verse number is not a word, so highlight token indices skip it. */}
                <span className="parNum mr-1.5 font-mono text-[11px] text-muted-foreground">{verse.verse}</span>
                {/* whitespace-pre-line: verse text carries real \n for poetry (see bible-chapter-view.tsx). */}
                {verse.text ? (
                  <BibleVerseText text={verse.text} markers={verse.markers} />
                ) : (
                  <span className="italic text-muted-foreground">texto não disponível nesta tradução</span>
                )}
              </p>
            )}
          </div>
        ))}
      </div>
      {prompt && !hidden && (
        <SelectionPill left={prompt.left} top={prompt.top} onColor={confirm} onNote={() => confirm()} />
      )}
    </div>
  );
}
