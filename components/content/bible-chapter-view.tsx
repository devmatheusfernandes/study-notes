"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { NotebookPen } from "lucide-react";
import { cn } from "@/lib/utils";
import type { BibleVerseRow } from "@/app/(app)/bible-actions";
import type { BibleVerseHighlight } from "@/app/(app)/jwlibrary-actions";
import { JWLIBRARY_HIGHLIGHT_COLORS } from "@/lib/jwlibrary/constants";
import { HighlightSwatch } from "@/components/ui/highlight-swatch";
import { verseMarkersToHtml } from "@/lib/bible/verse-markers";
import { HighlightCommentsRail } from "@/components/content/highlight-comments-rail";
import { wrapTokenRange, getTokenRangeForSelection, unwrapHighlightMarks } from "@/lib/jwlibrary/paragraph-tokens";

interface BibleChapterViewProps {
  verses: BibleVerseRow[];
  /** Selecting a span by dragging and tapping the plain note icon offers to anchor a new note to it (no highlight color). `selectedText` is for the editor's preview only. */
  onPickVerseSpan?: (verse: number, startToken: number, endToken: number, selectedText?: string) => void;
  /** Selecting a span and tapping a color swatch directly creates a highlight immediately — no editor, no note required. */
  onCreateHighlight?: (verse: number, startToken: number, endToken: number, colorIndex: number) => void;
  /** Fired whenever a verse is tapped or drag-selected — lets bible-reader.tsx refresh the references panel for whatever verse the reader is currently looking at, when that panel is open. A plain tap fires this without creating any actual text selection (see the click handler below) — it used to auto-select the whole verse, but that made every tap put the verse into an editable-looking selected state, which got in the way of just glancing at references. */
  onVerseSelected?: (verse: number) => void;
  /** A click landed inside this reading column but not on any verse (or a highlight/note marker within one) — e.g. the blank margin, or a superscription. Lets bible-reader.tsx clear its `selectedVerse` so the side panels go back to showing the whole chapter. */
  onBackgroundClick?: () => void;
  /** Imported/created highlights for this chapter — see getBibleChapterHighlights in jwlibrary-actions.ts. */
  highlights?: BibleVerseHighlight[];
  /** A highlight with an attached note was clicked — carries the highlight's own id/color too (not just the note), so the editor's color dropdown can recolor it directly. `colorIndex`/`userMarkId` are meaningless for a note created via "Anotar sem destaque" (no real UserMark) — see the identical comment in jwpub-chapter-view.tsx. `verse` lets the caller scope the Estudo panel's Pessoal tab to it instead of opening a separate note panel. */
  onHighlightNote?: (note: {
    id: string;
    title: string;
    content: string;
    userMarkId: string | null;
    colorIndex: number | null;
    verse: number;
  }) => void;
  /** A highlight with NO attached note was clicked — offers to recolor/annotate/delete it. `text` is the highlighted span's own plain text (read off the rendered `<mark>`), shown in place of a note since there isn't one. */
  onHighlightMark?: (highlight: BibleVerseHighlight & { text?: string }) => void;
  /** Scrolls to and briefly flashes this verse on mount — deep link from a jwlibrary Bible note, or from picking a cross reference (see bible-reader.tsx's `?verse=`/navigateTo). */
  targetVerse?: number | null;
  /** The verse currently narrowing the Estudo panel (bible-reader.tsx's `selectedVerse`) — rendered in `text-primary` so it's obvious at a glance which verse the panel is scoped to. `null` highlights nothing. */
  selectedVerse?: number | null;
  /** How many footnotes each verse has, keyed by verse number. */
  footnoteCountByVerse?: Map<number, number>;
  /** Verse numbers that have a study note. */
  studyNoteVerses?: Set<number>;
  /** Verses carrying marks or notes written on a Bible in another language — only a dot, since the marks can't be placed on this text. */
  otherLanguageVerses?: Set<number>;
  /** A footnote/study-note marker was clicked — opens the study panel on that tab. */
  onOpenStudy?: (verse: number, tab: "notas") => void;
  /** A footnote symbol or reference letter in the text was tapped — opens what it points at in the study panel. Without it the tap falls back to `onOpenStudy`. */
  onOpenMarker?: (verse: number, marker: { kind: "f" | "m"; id: number; letter: string }) => void;
  /** Notes float in the margin beside their highlights (when the column leaves room for them). */
  showComments?: boolean;
  /** "Salmos 37:3" — the label on a note card. */
  commentLabel?: (verse: number) => string;
}

/** Roughly half the selection pill's rendered width (6 swatches + divider + note button), used only to keep it inside the viewport. */
const SELECTION_POPUP_HALF_WIDTH = 110;

/**
 * Every `[data-verse]` paragraph the selection actually covers, each paired
 * with the selection clipped to that one verse.
 *
 * A single-verse selection has its `commonAncestorContainer` inside the
 * verse, but a selection spanning two or more lands on the container instead
 * — so this walks the verses and intersects, rather than climbing up from
 * the range. Verses the range only grazes (it ends exactly at a boundary, so
 * the clipped piece is empty or whitespace) are dropped, which is what keeps
 * a drag that stops right at the start of the next verse from creating a
 * pointless zero-width highlight on it.
 */
function versesInRange(container: HTMLElement, range: Range): { verse: number; range: Range }[] {
  const result: { verse: number; range: Range }[] = [];

  for (const el of container.querySelectorAll<HTMLElement>("[data-verse]")) {
    if (!range.intersectsNode(el)) continue;
    const verse = Number(el.dataset.verse);
    if (!Number.isFinite(verse)) continue;

    const clipped = document.createRange();
    clipped.selectNodeContents(el);
    // Pull each boundary inward to whichever of the two ranges is narrower
    // there — leaving the verse's own boundary in place where the selection
    // runs past it (the middle verses of a long drag).
    if (range.compareBoundaryPoints(Range.START_TO_START, clipped) > 0) {
      clipped.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, clipped) < 0) {
      clipped.setEnd(range.endContainer, range.endOffset);
    }
    if (clipped.collapsed || clipped.toString().trim() === "") continue;

    result.push({ verse, range: clipped });
  }

  return result;
}

/**
 * Bible-reading counterpart to jwpub-chapter-view.tsx — same highlight/note
 * mechanics (word-token ranges via lib/jwlibrary/paragraph-tokens.ts, the
 * 6-color selection popup, margin note markers), but verses render as plain
 * JSX (bible_verses.text is always plain text, never HTML, unlike a .jwpub
 * chapter) instead of dangerouslySetInnerHTML, and there's no footnote/
 * "Your answer" machinery to progressively enhance.
 */
export function BibleChapterView({
  verses,
  onPickVerseSpan,
  onCreateHighlight,
  onVerseSelected,
  highlights = [],
  otherLanguageVerses,
  onHighlightNote,
  onHighlightMark,
  onBackgroundClick,
  targetVerse,
  selectedVerse,
  footnoteCountByVerse,
  studyNoteVerses,
  onOpenStudy,
  onOpenMarker,
  showComments = false,
  commentLabel,
}: BibleChapterViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const hadHighlightsRef = useRef(false);
  const animateRef = useRef(false);

  // Highlight-note click listener, plus: tapping a verse (no drag) just
  // reports which verse was tapped (for the references panel) — it does
  // NOT select any text itself. Highlighting a verse is still done by
  // dragging across its text, same as a jwpub paragraph.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    function handleClick(event: MouseEvent) {
      const el = event.target as HTMLElement | null;

      // A footnote / reference letter in the text: same destination as the
      // verse-end "*" it replaces — the study panel on that verse.
      const letter = el?.closest<HTMLElement>("[data-marker]");
      if (letter) {
        const verse = Number(letter.closest<HTMLElement>("[data-verse]")?.dataset.verse);
        if (Number.isFinite(verse)) {
          if (onOpenMarker) {
            onOpenMarker(verse, {
              kind: letter.dataset.marker === "f" ? "f" : "m",
              id: Number(letter.dataset.id),
              letter: letter.dataset.l ?? "",
            });
          } else onOpenStudy?.(verse, "notas");
        }
        return;
      }

      const noteMark = el?.closest<HTMLElement>("[data-jwlibrary-note-id]");
      if (noteMark) {
        const noteId = noteMark.dataset.jwlibraryNoteId;
        const highlight = highlights.find((h) => h.note?.id === noteId);
        if (highlight?.note) {
          // See the identical guard in jwpub-chapter-view.tsx — highlight.id
          // is a placeholder (`note:<id>`), not a real UserMark id, for a
          // note created via "Anotar sem destaque".
          const hasRealMark = highlight.colorIndex !== null;
          onHighlightNote?.({
            ...highlight.note,
            userMarkId: hasRealMark ? highlight.id : null,
            colorIndex: highlight.colorIndex,
            verse: highlight.verse,
          });
        }
        return;
      }

      const usermarkEl = el?.closest<HTMLElement>("[data-jwlibrary-usermark-id]");
      if (usermarkEl) {
        const usermarkId = usermarkEl.dataset.jwlibraryUsermarkId;
        // See the identical guard in jwpub-chapter-view.tsx — a highlight
        // just created still carries its optimistic temp id until the
        // create round trip resolves; ignore a click that lands in that
        // window instead of letting "Adicionar nota" send a fake id to the
        // server.
        if (usermarkId?.startsWith("optimistic:")) return;
        const highlight = highlights.find((h) => h.id === usermarkId);
        if (highlight) {
          onHighlightMark?.({ ...highlight, text: usermarkEl.dataset.jwlibraryText });
          return;
        }
      }

      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;

      const verseEl = el?.closest<HTMLElement>("[data-verse]");
      if (!verseEl) {
        onBackgroundClick?.();
        return;
      }

      const verse = Number(verseEl.dataset.verse);
      if (Number.isFinite(verse)) onVerseSelected?.(verse);
    }

    container.addEventListener("click", handleClick);
    return () => container.removeEventListener("click", handleClick);
  }, [highlights, onHighlightNote, onHighlightMark, onVerseSelected, onBackgroundClick, onOpenStudy, onOpenMarker]);

  // Same delayed selection-popup mechanics as jwpub-chapter-view.tsx —
  // deliberately duplicated rather than shared: that logic was only just
  // calibrated there this session (the delay, the color popup), and
  // extracting a shared hook now would risk regressing the already-working
  // publication reader for a DRY win that isn't worth it for two call sites.
  const SELECTION_PROMPT_DELAY_MS = 350;
  /**
   * One entry per verse the selection touches — NOT a single verse. A drag
   * across "3 ... 4 ..." puts the range's `commonAncestorContainer` on the
   * container div rather than on either `<p data-verse>`, so the old
   * `closest("[data-verse]")` lookup came back null and the popup silently
   * refused to appear at all for any multi-verse selection. Each verse gets
   * its own clipped sub-range here, so confirming the popup creates one
   * highlight per verse — which is what the underlying model wants anyway:
   * a jwlibrary UserMark's BlockRange is scoped to a single block, so a span
   * crossing verses is genuinely several marks, not one.
   */
  const [selectionPrompt, setSelectionPrompt] = useState<{
    x: number;
    /** Viewport coordinates of the selection's own bounding box. */
    top: number;
    bottom: number;
    verses: { verse: number; range: Range }[];
  } | null>(null);

  useEffect(() => {
    let delayTimer: ReturnType<typeof setTimeout> | null = null;

    function handleSelectionChange() {
      if (delayTimer) clearTimeout(delayTimer);

      const container = containerRef.current;
      const selection = window.getSelection();
      if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        setSelectionPrompt(null);
        return;
      }

      const range = selection.getRangeAt(0);
      const verses = versesInRange(container, range);
      if (verses.length === 0) {
        setSelectionPrompt(null);
        return;
      }

      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelectionPrompt(null);
        return;
      }

      const snapshot = { x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom, verses };
      delayTimer = setTimeout(() => {
        setSelectionPrompt(snapshot);
        onVerseSelected?.(verses[0].verse);
      }, SELECTION_PROMPT_DELAY_MS);
    }

    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      if (delayTimer) clearTimeout(delayTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onVerseSelected intentionally not re-subscribed on every render; it's a stable callback from useCallback in bible-reader.tsx
  }, []);

  function confirmSelectionSpan(colorIndex?: number) {
    if (!selectionPrompt) return;

    const spans: { verse: number; start: number; end: number }[] = [];
    for (const { verse, range } of selectionPrompt.verses) {
      const verseEl = containerRef.current?.querySelector<HTMLElement>(`[data-verse="${verse}"]`);
      if (!verseEl) continue;
      const tokenRange = getTokenRangeForSelection(verseEl, range);
      if (tokenRange) spans.push({ verse, start: tokenRange.start, end: tokenRange.end });
    }
    const selectedText = selectionPrompt.verses.map((v) => v.range.toString()).join(" ");

    window.getSelection()?.removeAllRanges();
    setSelectionPrompt(null);
    if (spans.length === 0) return;

    if (colorIndex !== undefined) {
      // One UserMark per verse — see the comment on `selectionPrompt` above.
      for (const span of spans) onCreateHighlight?.(span.verse, span.start, span.end, colorIndex);
      return;
    }
    // A note anchors to exactly one block, so a multi-verse selection
    // contributes its first verse as the anchor and the whole selection as
    // the editor's preview text.
    onPickVerseSpan?.(spans[0].verse, spans[0].start, spans[0].end, selectedText);
  }

  // Draws highlights — identical mechanics to jwpub-chapter-view.tsx's own
  // effect, keyed by verse number instead of a paragraph's data-pid.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // Always unwrap first — see jwpub-chapter-view.tsx's identical effect for why.
    unwrapHighlightMarks(container);
    // Animate only the pass that follows an empty one (a chapter change clears
    // the list first), so later edits don't replay it.
    const animate = !hadHighlightsRef.current && highlights.length > 0;
    hadHighlightsRef.current = highlights.length > 0;
    animateRef.current = animate;
    let drawIndex = 0;
    if (highlights.length === 0) return;

    for (const highlight of highlights) {
      const el = container.querySelector<HTMLElement>(`[data-verse="${highlight.verse}"]`);
      if (!el) continue;

      // A note created via "Anotar sem destaque" has no UserMark at all
      // (colorIndex/startToken/endToken all null) — see the identical branch
      // in jwpub-chapter-view.tsx.
      if (highlight.colorIndex === null || highlight.startToken === null || highlight.endToken === null) {
        if (!highlight.note) continue;
        el.style.position = "relative";
        const marker = document.createElement("span");
        marker.className = "jwlibrary-note-marker";
        marker.dataset.jwlibraryNoteId = highlight.note.id;
        Object.assign(marker.style, {
          position: "absolute",
          left: "-14px",
          top: "0px",
          width: "8px",
          height: "8px",
          borderRadius: "2px",
          backgroundColor: "var(--muted-foreground)",
          cursor: "pointer",
        });
        el.insertBefore(marker, el.firstChild);
        continue;
      }

      const colorHex = JWLIBRARY_HIGHLIGHT_COLORS[highlight.colorIndex]?.hex ?? JWLIBRARY_HIGHLIGHT_COLORS[1].hex;
      const mark = wrapTokenRange(el, highlight.startToken, highlight.endToken, colorHex, highlight.id, highlight.note?.id);
      // Stamped so a note-less highlight's click handler can show the
      // highlighted text itself — see JwlibraryHighlightNotePanel's highlightText prop.
      if (mark) mark.dataset.jwlibraryText = mark.textContent ?? "";

      // Draw the highlight in like a pen, but only when the chapter's
      // highlights first arrive — not when one is added/recolored later,
      // which redraws every mark through this same effect.
      if (mark && animateRef.current) {
        mark.style.setProperty("--hl", colorHex);
        mark.style.backgroundColor = "transparent";
        mark.style.animationDelay = `${drawIndex * 120}ms`;
        mark.classList.add("jwlibrary-highlight-draw");
        drawIndex++;
      }

      if (highlight.note && mark) {
        el.style.position = "relative";
        const marker = document.createElement("span");
        marker.className = "jwlibrary-note-marker";
        marker.dataset.jwlibraryNoteId = highlight.note.id;
        Object.assign(marker.style, {
          position: "absolute",
          left: "-14px",
          top: `${mark.offsetTop}px`,
          width: "8px",
          height: "8px",
          borderRadius: "2px",
          backgroundColor: colorHex,
          cursor: "pointer",
        });
        el.insertBefore(marker, el.firstChild);
      }
    }
  }, [verses, highlights]);

  // Deep-link scroll — same pattern as jwpub-chapter-view.tsx's `?pid=` effect.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !targetVerse) return;

    const el = container.querySelector(`[data-verse="${targetVerse}"]`);
    if (!el) return;

    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("ring-2", "ring-accent", "bg-accent/20", "rounded-xl", "p-2.5", "transition-all", "duration-500");

    const timer = setTimeout(() => {
      el.classList.remove("ring-2", "ring-accent", "bg-accent/20");
    }, 4500);

    return () => clearTimeout(timer);
  }, [verses, targetVerse]);

  function openHighlightNote(highlight: BibleVerseHighlight) {
    if (!highlight.note) return;
    onHighlightNote?.({
      ...highlight.note,
      userMarkId: highlight.colorIndex !== null ? highlight.id : null,
      colorIndex: highlight.colorIndex,
      verse: highlight.verse,
    });
  }

  return (
    <>
      <div ref={wrapperRef} className="relative mx-auto w-full max-w-2xl">
      <motion.div
        key={verses[0]?.id ?? "empty"}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: "easeOut" }}
        ref={containerRef}
        data-bible-markers-tappable=""
        className="w-full text-[15px] leading-relaxed text-foreground/90"
      >
        {/*
          `whitespace-pre-line` (here and in the other two surfaces that render
          verse text) is what makes poetry actually break: bible_verses.text
          carries real `\n` for 7.560 verses — see data/NWT_structure.md — and
          without this the browser's default `white-space: normal` collapses
          each one into a space, running Psalms together as prose. `pre-line`
          rather than `pre-wrap`/`pre`: newlines are preserved, but every
          other run of whitespace still collapses and lines still wrap.

          It's on the inner <span> for a verse, not the <p>, purely to keep it
          off the `parNum` span's layout. Word-token indexing
          (lib/jwlibrary/paragraph-tokens.ts) is unaffected either way — it
          walks text nodes, so a CSS property can't move a token index.
        */}
        {verses.map((v) =>
          v.isSuperscription ? (
            <p key={v.id} className="my-4 whitespace-pre-line italic text-muted-foreground">
              {v.text}
            </p>
          ) : (
            <p
              key={v.id}
              data-verse={v.verse ?? undefined}
              className={cn(
                "relative my-3 text-pretty",
                v.verse !== null && v.verse === selectedVerse && "text-primary"
              )}
            >
              <span
                className={cn(
                  "parNum mr-1.5 select-none align-super font-mono text-[11px]",
                  v.verse !== null && v.verse === selectedVerse ? "text-primary" : "text-muted-foreground"
                )}
              >
                {v.verse}
              </span>
              {(() => {
                const html = v.text ? verseMarkersToHtml(v.text, v.markers) : null;
                // Letters drawn where the footnotes/references belong. Verses without markers (not seeded, or
                // the few the source doesn't line up on) render exactly as before.
                return html ? (
                  <span className="whitespace-pre-line" dangerouslySetInnerHTML={{ __html: html }} />
                ) : (
                  <span className="whitespace-pre-line">{v.text ?? "texto não disponível nesta tradução"}</span>
                );
              })()}
              {/*
                Markers go at the END of the verse, not inline at the word that
                produced them: the source has no word-level position for either
                footnotes or study notes (that would need BibleChapter.Content's
                own markers, which aren't in data/nwt_st.sqlite). `.verse-affordance`
                keeps these out of word-token indexing — see
                lib/jwlibrary/paragraph-tokens.ts.
              */}
              {v.verse !== null &&
              ((!v.markers?.length && footnoteCountByVerse?.get(v.verse)) ||
                studyNoteVerses?.has(v.verse) ||
                otherLanguageVerses?.has(v.verse)) ? (
                <span className="verse-affordance ml-1 inline-flex select-none items-center gap-1 align-super">
                  {!v.markers?.length && footnoteCountByVerse?.get(v.verse) ? (
                    <button
                      type="button"
                      onClick={() => onOpenStudy?.(v.verse!, "notas")}
                      aria-label={`Notas de rodapé do versículo ${v.verse}`}
                      className="font-mono text-[11px] text-muted-foreground transition-colors hover:text-accent"
                    >
                      *
                    </button>
                  ) : null}
                  {studyNoteVerses?.has(v.verse) ? (
                    <button
                      type="button"
                      onClick={() => onOpenStudy?.(v.verse!, "notas")}
                      aria-label={`Nota de estudo do versículo ${v.verse}`}
                      className="size-1.5 rounded-full bg-accent/60 transition-colors hover:bg-accent"
                    />
                  ) : null}
                  {otherLanguageVerses?.has(v.verse) ? (
                    <span
                      role="img"
                      aria-label={`O versículo ${v.verse} tem marcações em outro idioma`}
                      title="Marcações em outro idioma"
                      className="size-1.5 rounded-full border border-muted-foreground/70"
                    />
                  ) : null}
                </span>
              ) : null}
            </p>
          )
        )}
      </motion.div>
      {showComments && (
        <HighlightCommentsRail
          containerRef={containerRef}
          wrapperRef={wrapperRef}
          highlights={highlights}
          labelFor={commentLabel ?? ((verse) => `v. ${verse}`)}
          onEdit={openHighlightNote}
        />
      )}
      </div>

      {selectionPrompt && (
        // Sibling of the motion.div above, not nested inside it — same
        // reasoning as jwpub-chapter-view.tsx's identical popup.
        <div
          data-verse-ui
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => e.preventDefault()}
          style={{
            position: "fixed",
            // Clamped horizontally so the pill can't hang off either edge
            // when the selection sits near one.
            left: Math.min(Math.max(selectionPrompt.x, SELECTION_POPUP_HALF_WIDTH + 8), window.innerWidth - SELECTION_POPUP_HALF_WIDTH - 8),
            // BELOW the selection, never above it: Android/iOS draw their own
            // non-suppressible "Copiar / Selecionar tudo / Compartilhar" bar
            // directly over the top of a text selection, which covered this
            // pill completely. Clamped to the viewport bottom rather than
            // flipped back above it, so it stays out from under that bar even
            // for a selection that ends near the bottom of the screen.
            top: Math.min(selectionPrompt.bottom + 10, window.innerHeight - 52),
            transform: "translateX(-50%)",
          }}
          className="z-50 flex items-center gap-1 whitespace-nowrap rounded-full bg-card px-2 py-1.5 shadow-[0_8px_20px_var(--shadow)]"
        >
          {Object.keys(JWLIBRARY_HIGHLIGHT_COLORS).map((index) => (
            <HighlightSwatch key={index} colorIndex={Number(index)} onClick={() => confirmSelectionSpan(Number(index))} />
          ))}
          <span className="mx-0.5 h-5 w-px bg-border" />
          <button
            type="button"
            onClick={() => confirmSelectionSpan()}
            aria-label="Anotar sem destaque"
            title="Anotar sem destaque"
            className="flex size-6 items-center justify-center rounded-full text-accent transition-colors hover:bg-accent/10"
          >
            <NotebookPen className="size-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
