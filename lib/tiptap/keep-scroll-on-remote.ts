import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

/**
 * Keeps the screen still while someone else edits a shared note.
 *
 * y-tiptap calls `scrollIntoView()` on remote changes whenever the local caret
 * is visible, so a long paste by the other person dragged this screen along.
 * That scroll is swallowed here, and the block being looked at is held where it
 * was when text lands above it (Safari has no native scroll anchoring).
 *
 * The note scrolls with the window (see note-editor.tsx).
 */
export const KeepScrollOnRemote = Extension.create<object, { applyingRemote: boolean }>({
  name: "keepScrollOnRemote",

  addStorage() {
    return { applyingRemote: false };
  },

  dispatchTransaction({ transaction, next }) {
    const sync = transaction.getMeta(ySyncPluginKey);
    // This person's own undo/redo arrives the same way, and should scroll to what it changed.
    if (!sync?.isChangeOrigin || sync.isUndoRedoOperation) {
      next(transaction);
      return;
    }

    const anchors = visibleAnchors(this.editor.view);
    this.storage.applyingRemote = true;
    try {
      next(transaction);
    } finally {
      this.storage.applyingRemote = false;
    }

    // The first one that survived the change; a rewritten block is replaced in the DOM.
    const anchor = anchors.find(({ element }) => element.isConnected);
    if (!anchor) return;
    const moved = anchor.element.getBoundingClientRect().top - anchor.top;
    if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: "instant" });
  },

  addProseMirrorPlugins() {
    const storage = this.storage;
    return [new Plugin({ props: { handleScrollToSelection: () => storage.applyingRemote } })];
  },
});

const ANCHOR_CANDIDATES = 6;

/** Blocks on screen, best first: the one holding the caret, then from the top down. */
function visibleAnchors(view: EditorView): { element: Element; top: number }[] {
  const blocks = view.dom.querySelectorAll("p, h1, h2, h3, li, img, tr");
  const anchors: { element: Element; top: number }[] = [];

  const caretNode = view.hasFocus() ? window.getSelection()?.focusNode : null;
  const caretElement = caretNode instanceof Element ? caretNode : caretNode?.parentElement;
  const caretBlock = caretElement?.closest("p, h1, h2, h3, li, tr");
  if (caretBlock && view.dom.contains(caretBlock)) {
    const rect = caretBlock.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < window.innerHeight) anchors.push({ element: caretBlock, top: rect.top });
  }

  for (const element of blocks) {
    const rect = element.getBoundingClientRect();
    // Height 0: inside a collapsed section.
    if (rect.height === 0 || rect.top < 0) continue;
    if (rect.top >= window.innerHeight) break;
    anchors.push({ element, top: rect.top });
    if (anchors.length >= ANCHOR_CANDIDATES) break;
  }
  return anchors;
}
