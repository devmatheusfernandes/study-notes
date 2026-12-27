"use client";

import { NotebookPen } from "lucide-react";
import { HighlightSwatch } from "@/components/ui/highlight-swatch";
import { JWLIBRARY_HIGHLIGHT_COLORS } from "@/lib/jwlibrary/constants";

/** Roughly half the pill's rendered width, used only to keep it inside its container. */
const PILL_HALF_WIDTH = 110;

/**
 * Where the pill goes for a selection, relative to the wrapper that holds it —
 * not the viewport: inside a Vault (which is transformed) a `position: fixed`
 * pill would land somewhere else entirely. Always BELOW the selection, since the
 * mobile OS draws its own "Copiar / Selecionar tudo" bar over the top of one.
 */
export function selectionPillPosition(selection: DOMRect, wrapper: HTMLElement) {
  const box = wrapper.getBoundingClientRect();
  const half = Math.min(PILL_HALF_WIDTH, box.width / 2);
  return {
    left: Math.min(Math.max(selection.left + selection.width / 2 - box.left, half), box.width - half),
    top: Math.min(selection.bottom + 10, window.innerHeight - 52) - box.top,
  };
}

/** The colour swatches and note button offered under a text selection. */
export function SelectionPill({
  left,
  top,
  onColor,
  onNote,
  selectedColor,
  noteLabel = "Anotar sem destaque",
}: {
  left: number;
  top: number;
  onColor?: (colorIndex: number) => void;
  onNote?: () => void;
  /** Set when the pill is for an existing highlight: its current colour. */
  selectedColor?: number | null;
  noteLabel?: string;
}) {
  return (
    <div
      data-selection-pill
      // Pressing a button must not move the selection: it would collapse, the pill would unmount
      // before the click lands, and it took several taps to get through.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.preventDefault()}
      style={{ left, top, transform: "translateX(-50%)" }}
      className="absolute z-50 flex items-center gap-1 whitespace-nowrap rounded-full bg-card px-2 py-1.5 shadow-[0_8px_20px_var(--shadow)]"
    >
      {onColor &&
        Object.keys(JWLIBRARY_HIGHLIGHT_COLORS).map((index) => (
          <HighlightSwatch
            key={index}
            colorIndex={Number(index)}
            selected={selectedColor === Number(index)}
            onClick={() => onColor(Number(index))}
          />
        ))}
      {onColor && onNote && <span className="mx-0.5 h-5 w-px bg-border" />}
      {onNote && (
        <button
          type="button"
          onClick={onNote}
          aria-label={noteLabel}
          title={noteLabel}
          className="flex size-6 items-center justify-center rounded-full text-accent transition-colors hover:bg-accent/10"
        >
          <NotebookPen className="size-3.5" />
        </button>
      )}
    </div>
  );
}
