import type { Editor } from "@tiptap/react";
import { relativePositionToAbsolutePosition, ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { PeerCursor } from "@/lib/collab/supabase-provider";
import { expandSectionsHiding } from "./find-in-note";

/**
 * Brings the place where another person's caret is to the middle of the screen
 * and flashes that line in their colour. Moves neither this person's caret nor
 * focus. False when the position no longer resolves.
 */
export function jumpToPeer(editor: Editor, cursor: PeerCursor, color: string): boolean {
  const sync = ySyncPluginKey.getState(editor.state);
  if (!sync?.binding) return false;
  const position = relativePositionToAbsolutePosition(
    sync.doc,
    sync.type,
    Y.createRelativePositionFromJSON(cursor.head),
    sync.binding.mapping
  );
  if (position === null) return false;
  const pos = Math.min(position, editor.state.doc.content.size);

  expandSectionsHiding(editor, pos);

  const { node } = editor.view.domAtPos(pos);
  const element = node instanceof Element ? node : node.parentElement;
  if (!element) return false;
  const block = element.closest("p, h1, h2, h3, li, tr") ?? element;
  block.scrollIntoView({ block: "center", behavior: "smooth" });
  // An animation leaves the DOM untouched, so ProseMirror has nothing to redraw.
  block.animate(
    [{ backgroundColor: `${color}55` }, { backgroundColor: `${color}55`, offset: 0.6 }, { backgroundColor: "transparent" }],
    { duration: 1600, easing: "ease-out" }
  );
  return true;
}
