"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { cn } from "@/lib/utils";
import type { BibleVerseHighlight } from "@/app/(app)/jwlibrary-actions";
import { JWLIBRARY_HIGHLIGHT_COLORS } from "@/lib/jwlibrary/constants";
import { commentPreview } from "@/lib/notes/comment-preview";
import { findTextRange } from "@/lib/jwlibrary/find-text-range";

/** Width of a card, and the gap between the text column and it. */
const CARD_WIDTH = 216;
const GAP = 22;
const STACK_GAP = 10;

type Side = "left" | "right";
/**
 * How much of a card is drawn. A card that has to sit far from its text (the
 * margin is crowded) gives up its cover and body first, so the margin never
 * becomes a wall of tall cards: full → compact (small cover, short text) →
 * mini (a line of text and a small rounded square).
 */
type Density = "full" | "compact" | "mini";

/** How far a card may sit from its text before it shrinks a step. */
const COMPACT_AFTER_PX = 80;
const MINI_AFTER_PX = 260;

/** What a card of each density takes before it has been measured. */
function estimateHeight(density: Density, hasCover: boolean): number {
  if (density === "mini") return 52;
  if (density === "compact") return hasCover ? 118 : 74;
  return hasCover ? 232 : 112;
}

interface HighlightCommentsRailProps {
  /** The element holding the verses — the notes' margin markers are read from it. */
  containerRef: RefObject<HTMLElement | null>;
  /** The positioned wrapper the rail is drawn into (the cards sit on either side of it). */
  wrapperRef: RefObject<HTMLElement | null>;
  highlights: BibleVerseHighlight[];
  /** "Salmos 37:3" — the small label on a card. */
  labelFor: (verse: number) => string;
  /** Opens the note in the editor panel. */
  onEdit: (highlight: BibleVerseHighlight) => void;
}

/** Where the line of text a note belongs to is, relative to the wrapper (px). */
interface Anchor {
  top: number;
  /** Vertical middle of that line. */
  mid: number;
  /** Where the line's text starts and ends. */
  left: number;
  right: number;
}

interface Placement {
  highlight: BibleVerseHighlight;
  side: Side;
  y: number;
  /** Where the text it belongs to is — the card may sit lower than this. */
  anchor: Anchor;
  density: Density;
  /** Position among the cards on its side — staggers the threads so they don't run along one another. */
  lane: number;
}

/**
 * Notes as small cards in the margins beside their highlights: a cover image
 * on top (when the note has one), the highlighted text as the title and the
 * formatted note underneath. Both margins are used; a card goes to whichever
 * side leaves it closest to its text, cards that would overlap stack, and
 * crowded ones shrink (see `Density`).
 *
 * Needs room: with no margin to spare (a phone, or a side panel open) it draws
 * nothing, and the square markers in the text stay the way in.
 */
export function HighlightCommentsRail({ containerRef, wrapperRef, highlights, labelFor, onEdit }: HighlightCommentsRailProps) {
  const [sides, setSides] = useState<Side[]>([]);
  const [anchors, setAnchors] = useState<Record<string, Anchor>>({});
  const [width, setWidth] = useState(0);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  // Each note's title (the words it was made on), read when measuring — see findTextRange.
  const titlesRef = useRef<Record<string, string>>({});

  const withNotes = useMemo(() => highlights.filter((h) => h.note), [highlights]);
  const previews = useMemo(() => {
    const map = new Map<string, ReturnType<typeof commentPreview>>();
    for (const h of withNotes) map.set(h.note!.id, commentPreview(h.note!.content));
    return map;
  }, [withNotes]);

  const measure = useCallback(() => {
    const wrapper = wrapperRef.current;
    const container = containerRef.current;
    if (!wrapper || !container) return;

    // The reading column is centred in its parent: whatever is left of it on
    // each side (minus the parent's padding) is the room for the cards.
    const sidesNow: Side[] = [];
    const parent = wrapper.parentElement;
    if (parent) {
      const style = getComputedStyle(parent);
      const parentRect = parent.getBoundingClientRect();
      const wrapperRect = wrapper.getBoundingClientRect();
      const needed = CARD_WIDTH + GAP;
      const leftFree = wrapperRect.left - parentRect.left - parseFloat(style.paddingLeft || "0");
      const rightFree = parentRect.right - parseFloat(style.paddingRight || "0") - wrapperRect.right;
      if (leftFree >= needed) sidesNow.push("left");
      if (rightFree >= needed) sidesNow.push("right");
      setSides((prev) => (prev.join() === sidesNow.join() ? prev : [...sidesNow]));
    }

    const wrapperRect = wrapper.getBoundingClientRect();
    setWidth(Math.round(wrapperRect.width));
    const active = sidesNow.length > 0;

    const next: Record<string, Anchor> = {};
    for (const marker of container.querySelectorAll<HTMLElement>(".jwlibrary-note-marker")) {
      const id = marker.dataset.jwlibraryNoteId;
      if (!id) continue;
      // With the cards showing, the little squares are redundant.
      marker.style.opacity = active ? "0" : "";
      marker.style.pointerEvents = active ? "none" : "";

      const verseEl = marker.closest<HTMLElement>("[data-verse]");
      const mark = container.querySelector<HTMLElement>(`mark[data-jwlibrary-note-id="${CSS.escape(id)}"]`);
      const verseRect = verseEl?.getBoundingClientRect();

      // Every line box of the verse, minus the square marker itself (it sits left of the text).
      let lineRects: DOMRect[] = [];
      if (verseEl && verseRect) {
        const range = document.createRange();
        range.selectNodeContents(verseEl);
        lineRects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.left >= verseRect.left - 1);
      }
      // No highlight of its own: find the words the note was made on, so the thread meets that line.
      const phrase = !mark && verseEl ? findTextRange(verseEl, titlesRef.current[id] ?? "") : null;
      const target = mark?.getClientRects()[0] ?? phrase?.getClientRects()[0] ?? lineRects[0] ?? marker.getBoundingClientRect();
      // The whole line the note sits on, so a thread can end where the text does.
      const sameLine = [target, ...lineRects.filter((r) => Math.abs(r.top - target.top) < 6)];
      next[id] = {
        top: Math.round(target.top - wrapperRect.top),
        mid: Math.round(target.top + target.height / 2 - wrapperRect.top),
        left: Math.round(Math.min(...sameLine.map((r) => r.left)) - wrapperRect.left),
        right: Math.round(Math.max(...sameLine.map((r) => r.right)) - wrapperRect.left),
      };
    }
    setAnchors((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [containerRef, wrapperRef]);

  // The highlights effect in BibleChapterView (a parent) draws the markers
  // AFTER this component's own effects ran, so watch the DOM instead of
  // assuming they are already there.
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const container = containerRef.current;
    if (!wrapper || !container) return;

    titlesRef.current = Object.fromEntries(withNotes.map((h) => [h.note!.id, h.note!.title]));
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    schedule();

    const resize = new ResizeObserver(schedule);
    resize.observe(wrapper);
    if (wrapper.parentElement) resize.observe(wrapper.parentElement);
    const mutations = new MutationObserver(schedule);
    mutations.observe(container, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);

    return () => {
      cancelAnimationFrame(frame);
      // Bring the squares back if the cards go away (toggle off, or the chapter changes).
      container.querySelectorAll<HTMLElement>(".jwlibrary-note-marker").forEach((marker) => {
        marker.style.opacity = "";
        marker.style.pointerEvents = "";
      });
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
    };
    // `highlights` too: a chapter change swaps the verses element (it is keyed),
    // so the observers have to be re-attached to the new one.
  }, [containerRef, wrapperRef, measure, highlights, withNotes]);

  // Where each card ends up: the side that leaves it nearest its text, pushed
  // down by the cards above it on that side, and shrunk if that is still far.
  const placements = useMemo<Placement[]>(() => {
    if (sides.length === 0) return [];
    const ordered = withNotes
      .map((h) => ({ highlight: h, anchor: anchors[h.note!.id] }))
      .filter((c): c is { highlight: BibleVerseHighlight; anchor: Anchor } => c.anchor !== undefined)
      .sort((a, b) => a.anchor.top - b.anchor.top);

    const floors: Record<Side, number> = { left: -Infinity, right: -Infinity };
    const counts: Record<Side, number> = { left: 0, right: 0 };
    const placed: Placement[] = [];

    for (const { highlight, anchor } of ordered) {
      const id = highlight.note!.id;
      const hasCover = (previews.get(id)?.images.length ?? 0) > 0;
      const isOpen = openId === id;

      // Prefer the right side on a tie: it is where the eye lands first.
      const side = [...sides].sort(
        (a, b) => Math.max(anchor.top, floors[a]) - Math.max(anchor.top, floors[b]) || (a === "right" ? -1 : 1)
      )[0];
      const y = Math.max(anchor.top, floors[side]);
      const displacement = y - anchor.top;
      const density: Density = isOpen
        ? "full"
        : displacement <= COMPACT_AFTER_PX
          ? "full"
          : displacement <= MINI_AFTER_PX
            ? "compact"
            : "mini";

      const height = heights[`${id}:${density}${isOpen ? ":open" : ""}`] ?? estimateHeight(density, hasCover);
      floors[side] = y + height + STACK_GAP;
      placed.push({ highlight, side, y, anchor, density, lane: counts[side]++ });
    }
    return placed;
  }, [sides, withNotes, anchors, heights, previews, openId]);

  // A card opened near the end of the chapter reaches past the last line of text.
  // Absolutely-positioned, it would be clipped by the scroll area (or sit under the
  // sticky bar), so the text column grows to hold the lowest card.
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    let bottom = 0;
    for (const p of placements) {
      const id = p.highlight.note!.id;
      const isOpen = openId === id;
      const h = heights[`${id}:${p.density}${isOpen ? ":open" : ""}`] ?? estimateHeight(p.density, (previews.get(id)?.images.length ?? 0) > 0);
      bottom = Math.max(bottom, p.y + h);
    }
    wrapper.style.minHeight = bottom > 0 ? `${Math.ceil(bottom + 24)}px` : "";
    return () => {
      wrapper.style.minHeight = "";
    };
  }, [placements, heights, openId, previews, wrapperRef]);

  const reportHeight = useCallback((key: string, height: number) => {
    setHeights((prev) => (prev[key] === height ? prev : { ...prev, [key]: height }));
  }, []);

  if (placements.length === 0) return null;

  return (
    <div aria-label="Notas dos destaques" data-verse-ui className="pointer-events-none absolute inset-0 hidden sm:block">
      {/* The threads, one layer under the cards: from a card out to the end (or start) of the line it belongs to. */}
      <svg aria-hidden width={width} height="1" className="pointer-events-none absolute left-0 top-0 overflow-visible">
        {placements.map((placement, index) => {
          const note = placement.highlight.note!;
          const color =
            placement.highlight.colorIndex !== null
              ? (JWLIBRARY_HIGHLIGHT_COLORS[placement.highlight.colorIndex]?.hex ?? "var(--muted-foreground)")
              : "var(--muted-foreground)";
          const hot = hoveredId === note.id || openId === note.id;
          const { side, y, anchor, lane } = placement;
          // Each thread turns at its own distance from the text, so neighbours don't run along one another.
          const turn = 5 + (lane % 4) * 4;
          const startX = side === "right" ? width + GAP : -GAP;
          const turnX = side === "right" ? width + turn : -turn;
          const endX = side === "right" ? anchor.right + 3 : anchor.left - 3;
          return (
            <g
              key={note.id}
              className="comment-thread-in"
              style={{ transition: "stroke-opacity 150ms, stroke-width 150ms", animationDelay: `${Math.min(index, 8) * 60 + 120}ms` }}
            >
              <path
                d={`M${startX},${y + 14} H${turnX} V${anchor.mid} H${endX}`}
                fill="none"
                stroke={color}
                strokeWidth={hot ? 1.75 : 1}
                strokeOpacity={hot ? 0.9 : 0.28}
              />
              <circle cx={endX} cy={anchor.mid} r={hot ? 2.5 : 1.75} fill={color} fillOpacity={hot ? 0.95 : 0.4} />
            </g>
          );
        })}
      </svg>
      {placements.map((placement, index) => {
        const note = placement.highlight.note!;
        return (
          <NoteCard
            key={note.id}
            index={index}
            placement={placement}
            preview={previews.get(note.id)!}
            label={labelFor(placement.highlight.verse)}
            open={openId === note.id}
            onToggle={() => setOpenId((cur) => (cur === note.id ? null : note.id))}
            onEdit={() => onEdit(placement.highlight)}
            onHeight={reportHeight}
            onHover={(on) => setHoveredId((cur) => (on ? note.id : cur === note.id ? null : cur))}
            containerRef={containerRef}
          />
        );
      })}
    </div>
  );
}

interface NoteCardProps {
  placement: Placement;
  preview: ReturnType<typeof commentPreview>;
  label: string;
  open: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onHeight: (key: string, height: number) => void;
  onHover: (on: boolean) => void;
  /** Position in the stack — staggers the entrance. */
  index: number;
  containerRef: RefObject<HTMLElement | null>;
}

function NoteCard({ index, placement, preview, label, open, onToggle, onEdit, onHeight, onHover, containerRef }: NoteCardProps) {
  const { highlight, side, y, density } = placement;
  const note = highlight.note!;
  const ref = useRef<HTMLDivElement>(null);
  const cover = preview.images[0];
  const color =
    highlight.colorIndex !== null
      ? (JWLIBRARY_HIGHLIGHT_COLORS[highlight.colorIndex]?.hex ?? "var(--muted-foreground)")
      : "var(--muted-foreground)";
  const hasText = preview.text !== "";
  const heightKey = `${note.id}:${density}${open ? ":open" : ""}`;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => onHeight(heightKey, Math.round(el.getBoundingClientRect().height)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [heightKey, onHeight]);

  // Pointing at the card lights up the text it belongs to: the highlight gets
  // stronger, and a note with no highlight tints its verse instead.
  function setTextHover(on: boolean) {
    onHover(on);
    const container = containerRef.current;
    if (!container) return;
    const marks = container.querySelectorAll<HTMLElement>(`mark[data-jwlibrary-note-id="${CSS.escape(note.id)}"]`);
    marks.forEach((mark) => {
      // Same colour, just stronger — no outline.
      mark.style.filter = on ? "saturate(2.2) brightness(0.85) contrast(1.1)" : "";
    });
    if (marks.length === 0) {
      // No highlight of its own: tint just the words the note was made on.
      const verse = container
        .querySelector<HTMLElement>(`.jwlibrary-note-marker[data-jwlibrary-note-id="${CSS.escape(note.id)}"]`)
        ?.closest<HTMLElement>("[data-verse]");
      const range = verse ? findTextRange(verse, note.title) : null;
      if (on && range && typeof Highlight !== "undefined") CSS.highlights.set("note-hover", new Highlight(range));
      else CSS.highlights?.delete("note-hover");
    }
  }

  const compact = density !== "full" && !open;
  const mini = density === "mini" && !open;
  const coverHeight = open ? "h-40" : density === "compact" ? "h-14" : "h-28";

  return (
    <div
      ref={ref}
      style={{ top: y, animationDelay: `${Math.min(index, 8) * 60}ms`, ...(side === "right" ? { left: `calc(100% + ${GAP}px)` } : { right: `calc(100% + ${GAP}px)` }), width: CARD_WIDTH }}
      onMouseEnter={() => setTextHover(true)}
      onMouseLeave={() => setTextHover(false)}
      className={cn(
        "comment-card-in pointer-events-auto absolute rounded-md border border-border bg-card text-foreground transition-[opacity,top,box-shadow] duration-200",
        open
          ? "z-10 opacity-100 shadow-[0_14px_36px_var(--shadow)]"
          : "opacity-90 shadow-[0_4px_14px_var(--shadow)] hover:opacity-100 hover:shadow-[0_8px_22px_var(--shadow)] focus-within:opacity-100"
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        onDoubleClick={onEdit}
        aria-expanded={open}
        title="Clique para abrir ou fechar · duplo clique para editar" className="block w-full overflow-hidden rounded-md text-left">
        {mini ? (
          <span className="flex items-center gap-2 p-2">
            {/* eslint-disable-next-line @next/next/no-img-element -- the app's own authenticated image route */}
            {cover && <img src={cover} alt="" className="size-9 shrink-0 rounded-sm object-cover" />}
            <span className="line-clamp-2 min-w-0 flex-1 text-[11.5px] leading-snug">{note.title || preview.text}</span>
          </span>
        ) : (
          <>
            {cover && (
              // The cover runs edge to edge, no padding — the card's own radius clips it.
              // eslint-disable-next-line @next/next/no-img-element -- the app's own authenticated image route
              <img src={cover} alt="" className={cn("w-full object-cover", coverHeight)} />
            )}
            <span className={cn("block", compact ? "px-2.5 pb-2 pt-2" : "px-3 pb-3 pt-2.5")}>
              <span className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">
                <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                <span className="truncate">{label}</span>
              </span>
              {note.title && (
                <span
                  className={cn(
                    "mt-1 block font-heading leading-snug",
                    compact ? "line-clamp-1 text-[12px]" : open ? "text-[13.5px]" : "line-clamp-2 text-[13.5px]"
                  )}
                >
                  {note.title}
                </span>
              )}
              {hasText && (
                <span
                  className={cn(
                    "mt-1 block text-[12px] leading-snug text-foreground/75",
                    open ? "" : compact ? "line-clamp-2" : cover ? "line-clamp-3" : "line-clamp-4"
                  )}
                >
                  {preview.html ? (
                    <span
                      // Rebuilt by DOMPurify with a tag allow-list and no attributes — see comment-preview.ts.
                      className="[&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ml-4 [&_ol]:list-decimal [&_p]:my-0 [&_p+p]:mt-1 [&_ul]:list-disc"
                      dangerouslySetInnerHTML={{ __html: preview.html }}
                    />
                  ) : (
                    <span className="whitespace-pre-line">{preview.text}</span>
                  )}
                </span>
              )}
            </span>
          </>
        )}
      </button>

      {open && (
        <div className="flex flex-col gap-2 px-3 pb-3">
          {preview.images.length > 1 && (
            <span data-zoomable-images className="flex flex-wrap gap-1.5">
              {preview.images.slice(1).map((src) => (
                // eslint-disable-next-line @next/next/no-img-element -- the app's own authenticated image route
                <img key={src} src={src} alt="" className="size-16 rounded-sm bg-foreground/5 object-cover" />
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
