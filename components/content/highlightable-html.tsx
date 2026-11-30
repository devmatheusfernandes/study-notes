"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ParagraphHighlight } from "@/app/(app)/jwlibrary-actions";
import { SelectionPill, selectionPillPosition } from "./selection-pill";
import { getTokenRangeForSelection } from "@/lib/jwlibrary/paragraph-tokens";
import { drawParagraphHighlights, highlightFromClick, type HighlightClick } from "@/lib/jwlibrary/draw-highlights";

interface HighlightableHtmlProps {
  /** Trusted markup (already rewritten and sanitized at import/seed time) — rendered as-is. */
  html: string;
  className?: string;
  highlights: ParagraphHighlight[];
  /** A drawn highlight or note square was clicked. */
  onHighlightClick?: (click: HighlightClick) => void;
  /**
   * Set to let the user select text and tap a colour (or the note icon). Left
   * out for a read-only surface, such as a reference opened in a side panel.
   */
  onCreateHighlight?: (pid: string, startToken: number, endToken: number, colorIndex: number) => void;
  onPickSpan?: (pid: string, startToken: number, endToken: number, selectedText: string) => void;
  /** Set while something covers the text: the note squares are positioned by measuring, so they redraw once it shows again. */
  hidden?: boolean;
}

/** `selectionchange` fires continuously while the handles are still being dragged — wait for the selection to settle. */
const SELECTION_PROMPT_DELAY_MS = 350;

/**
 * An article rendered as plain HTML that can still carry the user's own marks.
 * The appendices, Perspicaz and the Guia de Pesquisa are not `.jwpub` chapters
 * the reader owns, but their paragraphs carry the archive's `data-pid` just the
 * same — which is all a highlight's BlockRange needs to find its text again.
 *
 * Same behaviour as JwpubChapterView's own highlight layer (marks, a coloured
 * square in the margin for every note, a colour pill under a selection), kept
 * separate because that view is bound to a publication the user imported.
 */
export function HighlightableHtml({
  html,
  className,
  highlights,
  onHighlightClick,
  onCreateHighlight,
  onPickSpan,
  hidden = false,
}: HighlightableHtmlProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canSelect = Boolean(onCreateHighlight || onPickSpan);
  // A stable object, so a re-render never rewrites the HTML (which would wipe the marks and the selection).
  const markup = useMemo(() => ({ __html: html }), [html]);

  useEffect(() => {
    const container = containerRef.current;
    if (container && !hidden) drawParagraphHighlights(container, highlights);
  }, [html, highlights, hidden]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !onHighlightClick) return;
    function handleClick(event: MouseEvent) {
      // A highlight that has only just been created still carries the id the
      // outbox will replay it under; it is real, so no special-casing is needed.
      const click = highlightFromClick(event.target as HTMLElement | null, highlights);
      if (click) onHighlightClick?.(click);
    }
    container.addEventListener("click", handleClick);
    return () => container.removeEventListener("click", handleClick);
  }, [highlights, onHighlightClick]);

  // `left`/`top` are relative to the wrapper — see selectionPillPosition.
  const [prompt, setPrompt] = useState<{ left: number; top: number; pid: string; range: Range } | null>(null);

  useEffect(() => {
    if (!canSelect) return;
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
      const anchor = range.commonAncestorContainer;
      const anchorEl = anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as Element);
      const paragraphEl = anchorEl?.closest<HTMLElement>("[data-pid]");
      if (!paragraphEl || !container.contains(paragraphEl) || !paragraphEl.dataset.pid) {
        setPrompt(null);
        return;
      }

      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setPrompt(null);
        return;
      }

      const pid = paragraphEl.dataset.pid;
      const cloned = range.cloneRange();
      delayTimer = setTimeout(() => {
        const wrapper = wrapperRef.current;
        if (wrapper) setPrompt({ ...selectionPillPosition(rect, wrapper), pid, range: cloned });
      }, SELECTION_PROMPT_DELAY_MS);
    }

    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      if (delayTimer) clearTimeout(delayTimer);
    };
  }, [canSelect]);

  const confirm = useCallback(
    (colorIndex?: number) => {
      if (!prompt) return;
      const paragraphEl = containerRef.current?.querySelector<HTMLElement>(`[data-pid="${CSS.escape(prompt.pid)}"]`);
      if (!paragraphEl) return;
      const tokenRange = getTokenRangeForSelection(paragraphEl, prompt.range);
      const selectedText = prompt.range.toString();
      window.getSelection()?.removeAllRanges();
      setPrompt(null);
      if (!tokenRange) return;
      if (colorIndex !== undefined) onCreateHighlight?.(prompt.pid, tokenRange.start, tokenRange.end, colorIndex);
      else onPickSpan?.(prompt.pid, tokenRange.start, tokenRange.end, selectedText);
    },
    [prompt, onCreateHighlight, onPickSpan]
  );

  return (
    <div ref={wrapperRef} className="relative">
      <div ref={containerRef} className={className} dangerouslySetInnerHTML={markup} data-zoomable-images />

      {canSelect && prompt && (
        <SelectionPill
          left={prompt.left}
          top={prompt.top}
          onColor={onCreateHighlight ? confirm : undefined}
          onNote={onPickSpan ? () => confirm() : undefined}
        />
      )}
    </div>
  );
}
