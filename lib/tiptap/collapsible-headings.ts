import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface CollapsibleHeadingsOptions {
  /** Read on every render of the decorations, so it can follow a breakpoint without recreating the editor. */
  isEnabled: () => boolean;
  /**
   * Set for a shared note: what is collapsed is then this device's own view,
   * kept in localStorage under this key — never written into the document,
   * which Yjs would sync to everyone (one person collapsing a section used to
   * fold it shut under another who was typing in it).
   */
  localStorageKey?: string | null;
}

interface CollapseState {
  /** Null: the state lives in the heading's `collapsed` attribute. */
  localKeys: Set<string> | null;
}

const COLLAPSIBLE_HEADINGS_KEY = new PluginKey<CollapseState>("collapsibleHeadings");

/** Meta carried by a transaction that flips sections in local mode. */
type LocalCollapseMeta = { key: string; collapsed: boolean }[];

/** A chevron pointing right; CSS turns it to point down while the section is open. */
const CHEVRON_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

export interface TopLevelChild {
  node: PMNode;
  pos: number;
}

export function topLevelChildren(doc: PMNode): TopLevelChild[] {
  const children: TopLevelChild[] = [];
  doc.forEach((node, offset) => children.push({ node, pos: offset }));
  return children;
}

/**
 * Index (exclusive) where the section opened by `children[index]` ends: the
 * next heading of the same or a higher level (`h2` ends at the next `h2` or
 * `h1`), or the end of the document. Everything in between is its body.
 */
export function sectionEnd(children: TopLevelChild[], index: number): number {
  const level = children[index].node.attrs.level as number;
  let end = index + 1;
  while (end < children.length) {
    const next = children[end].node;
    if (next.type.name === "heading" && (next.attrs.level as number) <= level) break;
    end++;
  }
  return end;
}

/** FNV-1a — keeps heading text (note content) out of localStorage. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * A heading's identity for local mode: level + text + which repeat of that
 * same heading it is. Positions can't be used — a remote Yjs update replaces
 * the whole document, which would map every stored position away. Editing a
 * heading's text opens its section again, which is harmless.
 */
function headingKeys(children: TopLevelChild[]): Map<number, string> {
  const keys = new Map<number, string>();
  const seen = new Map<string, number>();
  for (const { node, pos } of children) {
    if (node.type.name !== "heading") continue;
    const base = `${node.attrs.level}|${hash(node.textContent.trim())}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    keys.set(pos, `${base}|${n}`);
  }
  return keys;
}

/** Positions of the top-level headings currently collapsed, whichever mode the editor is in. */
export function collapsedHeadings(state: EditorState, children = topLevelChildren(state.doc)): Set<number> {
  const local = COLLAPSIBLE_HEADINGS_KEY.getState(state)?.localKeys ?? null;
  const collapsed = new Set<number>();
  if (local) {
    for (const [pos, key] of headingKeys(children)) if (local.has(key)) collapsed.add(pos);
  } else {
    for (const { node, pos } of children) if (node.type.name === "heading" && node.attrs.collapsed) collapsed.add(pos);
  }
  return collapsed;
}

/**
 * Collapses or opens the section of the top-level heading at `pos` as part of
 * `tr` (built from `state`, before any change to the document). Dispatch `tr`
 * afterwards — in local mode it changes no document, so `tr.docChanged` stays false.
 */
export function setHeadingCollapsed(state: EditorState, tr: Transaction, pos: number, collapsed: boolean) {
  const local = COLLAPSIBLE_HEADINGS_KEY.getState(state)?.localKeys ?? null;
  if (local) {
    const key = headingKeys(topLevelChildren(state.doc)).get(pos);
    if (!key) return;
    const meta = (tr.getMeta(COLLAPSIBLE_HEADINGS_KEY) as LocalCollapseMeta | undefined) ?? [];
    tr.setMeta(COLLAPSIBLE_HEADINGS_KEY, [...meta, { key, collapsed }]);
    return;
  }
  const node = state.doc.nodeAt(pos);
  if (!node || node.type.name !== "heading") return;
  tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed });
}

function readLocalKeys(storageKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function writeLocalKeys(storageKey: string, keys: Set<string>) {
  try {
    if (keys.size === 0) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, JSON.stringify([...keys]));
  } catch {
    // Storage full or unavailable — the state still holds for this session.
  }
}

/**
 * Apple-Notes-style collapsible sections: every heading gets a small chevron
 * on its left that hides/shows the blocks beneath it, up to the next heading
 * of the same or higher level.
 *
 * The collapsed state is an attribute on the heading (`data-collapsed`), so it
 * is saved with the note and survives a reload — except in a shared note
 * (`localStorageKey`), where it is kept per device instead. Hiding is purely visual — a
 * decoration adds a class, the text stays in the document — so search, card
 * previews, vectorization and copy all still see the whole note.
 *
 * A chevron only appears on a heading that has something under it.
 */
export const CollapsibleHeadings = Extension.create<CollapsibleHeadingsOptions>({
  name: "collapsibleHeadings",

  addOptions() {
    return { isEnabled: () => true };
  },

  addGlobalAttributes() {
    return [
      {
        types: ["heading"],
        attributes: {
          collapsed: {
            default: false,
            parseHTML: (element) => element.getAttribute("data-collapsed") === "true",
            renderHTML: (attributes) => (attributes.collapsed ? { "data-collapsed": "true" } : {}),
          },
        },
      },
    ];
  },

  addKeyboardShortcuts() {
    return {
      // A new paragraph started at the end of a collapsed heading would land
      // inside the hidden section and vanish as it is typed — open it first.
      Enter: ({ editor }) => {
        const { state } = editor;
        const { $from } = state.selection;
        if ($from.depth !== 1 || $from.parent.type.name !== "heading") return false;
        const pos = $from.before(1);
        if (collapsedHeadings(state).has(pos)) {
          const tr = state.tr;
          setHeadingCollapsed(state, tr, pos, false);
          editor.view.dispatch(tr);
        }
        return false; // let the normal Enter run
      },
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;

    return [
      new Plugin<CollapseState>({
        key: COLLAPSIBLE_HEADINGS_KEY,
        state: {
          init: () => ({
            localKeys: options.localStorageKey ? readLocalKeys(options.localStorageKey) : null,
          }),
          apply(tr, value) {
            const meta = tr.getMeta(COLLAPSIBLE_HEADINGS_KEY) as LocalCollapseMeta | undefined;
            if (!meta || !value.localKeys) return value;
            const localKeys = new Set(value.localKeys);
            for (const { key, collapsed } of meta) {
              if (collapsed) localKeys.add(key);
              else localKeys.delete(key);
            }
            if (options.localStorageKey) writeLocalKeys(options.localStorageKey, localKeys);
            return { localKeys };
          },
        },
        props: {
          decorations(state) {
            if (!options.isEnabled()) return null;

            const children = topLevelChildren(state.doc);
            const collapsedSet = collapsedHeadings(state, children);
            const decorations: Decoration[] = [];

            children.forEach((child, index) => {
              if (child.node.type.name !== "heading") return;
              const end = sectionEnd(children, index);
              if (end === index + 1) return; // nothing underneath

              const collapsed = collapsedSet.has(child.pos);
              decorations.push(
                Decoration.node(child.pos, child.pos + child.node.nodeSize, { class: "has-collapse" })
              );

              decorations.push(
                Decoration.widget(
                  child.pos + 1,
                  (view, getPos) => {
                    const button = document.createElement("button");
                    button.type = "button";
                    button.className = "heading-collapse-toggle";
                    button.contentEditable = "false";
                    button.setAttribute("aria-label", collapsed ? "Expandir seção" : "Recolher seção");
                    button.setAttribute("aria-expanded", String(!collapsed));
                    button.innerHTML = CHEVRON_SVG;
                    // Don't steal the caret/selection from the text.
                    button.addEventListener("mousedown", (event) => event.preventDefault());
                    button.addEventListener("click", () => {
                      const widgetPos = getPos();
                      if (widgetPos === undefined) return;
                      const headingPos = widgetPos - 1;
                      const { state: current } = view;
                      const heading = current.doc.nodeAt(headingPos);
                      if (!heading || heading.type.name !== "heading") return;

                      const nowCollapsed = !collapsedHeadings(current).has(headingPos);
                      const tr = current.tr;
                      setHeadingCollapsed(current, tr, headingPos, nowCollapsed);

                      // A caret left inside what just got hidden would type into nothing — park it on the heading.
                      if (nowCollapsed) {
                        const all = topLevelChildren(current.doc);
                        const at = all.findIndex((c) => c.pos === headingPos);
                        if (at !== -1) {
                          const last = all[sectionEnd(all, at) - 1];
                          const hiddenFrom = headingPos + heading.nodeSize;
                          const hiddenTo = last.pos + last.node.nodeSize;
                          const { from } = current.selection;
                          if (from >= hiddenFrom && from < hiddenTo) {
                            tr.setSelection(TextSelection.near(tr.doc.resolve(hiddenFrom - 1), -1));
                          }
                        }
                      }
                      view.dispatch(tr);
                    });
                    return button;
                  },
                  // The key carries the state so the chevron is rebuilt (and re-aimed) when it flips.
                  { side: -1, key: `collapse-${child.pos}-${collapsed}`, ignoreSelection: true }
                )
              );

              if (collapsed) {
                for (let i = index + 1; i < end; i++) {
                  const hidden = children[i];
                  decorations.push(
                    Decoration.node(hidden.pos, hidden.pos + hidden.node.nodeSize, { class: "note-collapsed" })
                  );
                }
              }
            });

            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});
