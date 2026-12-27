"use client";

import { useId } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronLeft, X } from "lucide-react";
import { useDevice } from "@/hooks/ui/use-device";
import { Vault, VaultContent, VaultTitle } from "@/components/ui/vault";
import { useSidePanelSlot } from "./side-panel-stack";
import { EmbeddedPanelProvider, useEmbeddedPanel } from "./embedded-panel-context";

/**
 * The padding a panel's body gives its content, as variables: a card that should touch the panel's edges
 * (the highlight note) cancels exactly this much with negative margins, whichever host it is in.
 */
type PadVars = React.CSSProperties & { "--panel-px": string; "--panel-pt": string };
const PAD_PANEL = { "--panel-px": "1.25rem", "--panel-pt": "1.25rem" } as PadVars;
const PAD_EMBEDDED = { "--panel-px": "1rem", "--panel-pt": "1rem" } as PadVars;
/** The Vault's header leaves a 0.75rem gap above the body. */
const PAD_VAULT = { "--panel-px": "0", "--panel-pt": "0" } as PadVars;

interface JwpubSidePanelProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  /** Desktop panel width in px. Defaults to the footnote panel's width. */
  width?: number;
  /** See useSidePanelSlot's `raiseKey`. */
  raiseKey?: number;
  /** Small line under the title (e.g. the citation as typed). */
  subtitle?: string | null;
  /** Small mono line ABOVE the title — a publication reference ("w14 1/5 p. 6") with the article's name as the title. */
  eyebrow?: string | null;
  /** Icon buttons shown beside the close button. */
  headerActions?: React.ReactNode;
  /** Back button at the left of the header that steps back *inside* this panel (e.g. from a note to the text), ahead of the stack's own back. */
  onBack?: () => void;
  /**
   * Panels this one opens (a citation, an excerpt, an appendix). On desktop they
   * render INSIDE this panel, covering its body with a back arrow, so a
   * reference replaces what is shown instead of opening a second panel; on
   * mobile they are rendered as siblings and each is its own Vault sheet.
   */
  overlays?: React.ReactNode;
}

/**
 * Shared shell for the reader's auxiliary surfaces (footnotes, bible
 * references): a `Vault` sheet on mobile, a side panel that pushes the
 * chapter content on desktop — never a modal. It's a flex sibling of
 * `JwpubReader`'s main column (not `fixed`), so animating its width is what
 * makes the reader content shrink alongside it instead of the panel floating
 * over it.
 *
 * `sticky top-0 h-dvh` pins it to the viewport (same pattern as the app's own
 * left sidebar, components/layout/sidebar.tsx) — the reader has no internal
 * scroll container of its own (the page itself scrolls, see JwpubReader's
 * `min-h-dvh`), so without this the panel would scroll away with the chapter
 * text instead of staying in view.
 *
 * On desktop every panel shares ONE slot (see `SidePanelStackProvider`):
 * opening a second one collapses the first to zero width rather than putting
 * two sidebars side by side, and the visible panel grows a back button that
 * pops the stack. Panels underneath stay mounted at width 0, so going back
 * restores them with their scroll position and loaded content intact.
 */
export function JwpubSidePanel({ open, title, onClose, children, width = 380, raiseKey, subtitle, eyebrow, headerActions, onBack, overlays }: JwpubSidePanelProps) {
  const { isMobile } = useDevice();
  const id = useId();
  // Inside a floating window there is no shared sidebar to join: this panel covers the window's own body.
  const embedded = useEmbeddedPanel();
  const { isTop, previousTitle, closeAll } = useSidePanelSlot({
    id,
    title,
    open,
    onClose,
    enabled: !isMobile && !embedded,
    raiseKey,
  });

  if (embedded) {
    return open ? (
      <div data-tint-host="" className={`absolute inset-0 z-10 flex flex-col ${embedded === "sidebar" ? "bg-sidebar" : "bg-background"}`}>
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
          <button
            type="button"
            onClick={onBack ?? onClose}
            aria-label="Voltar"
            title="Voltar"
            className="-ml-1.5 shrink-0 rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ChevronLeft className="size-4" />
          </button>
          <div className="mr-auto min-w-0">
            {eyebrow && <span className="block truncate font-mono text-[10.5px] leading-tight text-muted-foreground">{eyebrow}</span>}
            <span className="block truncate font-heading text-[14px]">{title}</span>
            {subtitle && <span className="block truncate font-mono text-[11px] text-muted-foreground">{subtitle}</span>}
          </div>
          {headerActions}
        </header>
        <div className="flex-1 overflow-y-auto overscroll-contain p-4" style={PAD_EMBEDDED}>
          {children}
        </div>
      </div>
    ) : null;
  }

  if (isMobile) {
    return (
      <>
      <Vault open={open} onOpenChange={(next) => !next && onClose()}>
        <VaultContent aria-label={title} data-tint-host="">
          <div className="flex items-start gap-2 pb-3">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                aria-label="Voltar ao trecho"
                className="-ml-1.5 shrink-0 rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <ChevronLeft className="size-4" />
              </button>
            )}
            <div className="mr-auto min-w-0">
              {eyebrow && <p className="truncate font-mono text-[11px] text-muted-foreground">{eyebrow}</p>}
              <VaultTitle className="font-heading text-base">{title}</VaultTitle>
              {subtitle && <p className="truncate font-mono text-[11px] text-muted-foreground">{subtitle}</p>}
            </div>
            {headerActions}
          </div>
          <div style={PAD_VAULT}>{children}</div>
        </VaultContent>
      </Vault>
      {overlays}
      </>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          // Only opacity and the inner slide are animated. Animating the aside's
          // `width` re-flowed the whole reading column (a big ProseMirror
          // document or a chapter) on every frame, which is what made panels
          // open choppy. The width now snaps once and the panel slides in on
          // the compositor.
          initial={{ opacity: 0 }}
          animate={{ opacity: isTop ? 1 : 0 }}
          // Leaves at once. A fade-out kept the old panel's full width for its
          // duration, so when one panel closes as another opens (a text, then a
          // subject) both sat side by side for a moment.
          exit={{ opacity: 0, width: 0, transition: { duration: 0 } }}
          transition={{ duration: 0.16, ease: "easeOut" }}
          style={{ width: isTop ? width : 0 }}
          // A collapsed panel is still in the DOM (that's what preserves its
          // scroll position), so it has to be taken out of the tab order and
          // the accessibility tree too — otherwise Tab lands on controls
          // nobody can see.
          inert={!isTop}
          data-tint-host=""
          className="sticky top-0 hidden h-dvh shrink-0 overflow-hidden border-l border-border bg-sidebar md:block"
        >
          <motion.div
            className="flex h-full flex-col"
            style={{ width }}
            initial={{ x: 32 }}
            animate={{ x: isTop ? 0 : 32 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          >
            <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-5">
              {(onBack || previousTitle) && (
                <button
                  type="button"
                  onClick={onBack ?? onClose}
                  aria-label={onBack ? "Voltar ao trecho" : `Voltar para ${previousTitle}`}
                  title={onBack ? "Voltar ao trecho" : `Voltar para ${previousTitle}`}
                  className="-ml-2 shrink-0 rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <ChevronLeft className="size-4" />
                </button>
              )}
              <div className="mr-auto min-w-0">
                {eyebrow && <span className="block truncate font-mono text-[10.5px] leading-tight text-muted-foreground">{eyebrow}</span>}
                <span className="block truncate font-heading text-base">{title}</span>
                {subtitle && <span className="block truncate font-mono text-[11px] text-muted-foreground">{subtitle}</span>}
              </div>
              {headerActions}
              <button
                type="button"
                onClick={closeAll}
                aria-label={previousTitle ? "Fechar painel" : `Fechar ${title.toLowerCase()}`}
                className="shrink-0 rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </header>
            {/*
              Padding lives on this INNER div, not on the scrollable one
              itself — a `position: sticky` child sticks to its containing
              block's *padding* edge, so `top-0` on a sticky element inside a
              container that has its own top padding leaves that padding's
              height uncovered by both the sticky element and `overflow`
              clipping (padding is inside the scrollport's border-box, so
              scrolled-past content keeps rendering through it). Verified:
              this is exactly what made a scrolled-past note's last line
              bleed through above BibleStudyPanel's sticky "versículo N"
              divider. Moving the padding one level in gives the scrollport
              itself zero padding, so `top-0` sits flush with its real edge
              and fully covers whatever scrolls underneath.
            */}
            <div className="relative min-h-0 flex-1">
              <div className="h-full overflow-y-auto overscroll-contain">
                <div className="p-5" style={PAD_PANEL}>
                  {children}
                </div>
              </div>
              {/* In-place navigation: whatever this panel opens covers its body, with a back arrow (see EmbeddedPanelKind). */}
              {overlays && <EmbeddedPanelProvider value="sidebar">{overlays}</EmbeddedPanelProvider>}
            </div>
          </motion.div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
