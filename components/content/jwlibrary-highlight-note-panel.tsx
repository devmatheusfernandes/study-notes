"use client";

import { JwpubSidePanel } from "./jwpub-side-panel";
import { JwlibraryHighlightDetail, type JwlibraryHighlightDetailProps } from "./jwlibrary-highlight-detail";

interface JwlibraryHighlightNotePanelProps extends JwlibraryHighlightDetailProps {
  open: boolean;
  onClose: () => void;
  /** Bump to bring the panel back to the top when another highlight is clicked while it is already open. */
  raiseKey?: number;
}

/**
 * Opened by clicking a highlight's margin marker (note attached) or the
 * highlight itself (no note) in the reader — same side-panel/Vault shell as
 * footnotes and Bible references. See JwlibraryHighlightDetail for the body.
 */
export function JwlibraryHighlightNotePanel({ open, onClose, raiseKey, ...detail }: JwlibraryHighlightNotePanelProps) {
  return (
    <JwpubSidePanel open={open} title={detail.note ? "Nota" : "Destaque"} onClose={onClose} raiseKey={raiseKey}>
      <JwlibraryHighlightDetail key={detail.note?.id ?? detail.highlightId ?? "none"} {...detail} />
    </JwpubSidePanel>
  );
}
