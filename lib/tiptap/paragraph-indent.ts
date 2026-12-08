import { Extension, type CommandProps } from "@tiptap/core";

const INDENT_EM_PER_LEVEL = 2;
const MAX_INDENT_LEVEL = 8;
const INDENTABLE_TYPES = ["paragraph", "heading"];
// Lists only take the margin (never the first-line space), as a fallback for
// the first item, which can't nest.
const LIST_TYPES = ["bulletList", "orderedList", "taskList"];

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    paragraphIndent: {
      indent: () => ReturnType;
      outdent: () => ReturnType;
    };
  }
}

/**
 * Google Docs-style Tab/Shift-Tab for text that isn't inside a list, in two
 * stages: the first Tab indents only the first line (`firstLine`, a CSS
 * text-indent), and every further Tab moves the whole paragraph (`indent`, a
 * left margin). Shift-Tab takes a margin level back (then the first-line space).
 * Backspace at the very start of the paragraph goes the other way round, like
 * Docs: it removes the first-line space first and leaves the paragraph indented;
 * only the next ones pull the paragraph back. A Tab after that gives the space
 * back.
 *
 * List items already get Tab/Shift-Tab for free from
 * @tiptap/extension-list's ListKeymap (nests one level deeper / lifts out), so
 * this extension explicitly steps aside whenever the selection is inside a
 * listItem/taskItem — it must be added to the editor's extensions array AFTER
 * TaskList/TaskItem/StarterKit for that fallthrough to work: ProseMirror tries
 * each extension's keymap in registration order and stops at the first one
 * that returns true, so the list behaviour always gets first refusal.
 */
export const ParagraphIndent = Extension.create({
  name: "paragraphIndent",

  addGlobalAttributes() {
    return [
      {
        types: LIST_TYPES,
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element) => {
              const margin = parseFloat(element.style.marginLeft || "0");
              if (Number.isNaN(margin) || margin <= 0) return 0;
              return Math.min(MAX_INDENT_LEVEL, Math.round(margin / INDENT_EM_PER_LEVEL));
            },
            renderHTML: (attributes) => {
              const level = attributes.indent as number;
              if (!level) return {};
              return { style: `margin-left: ${level * INDENT_EM_PER_LEVEL}em` };
            },
          },
        },
      },
      {
        types: INDENTABLE_TYPES,
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element) => {
              const margin = parseFloat(element.style.marginLeft || "0");
              if (Number.isNaN(margin) || margin <= 0) return 0;
              return Math.min(MAX_INDENT_LEVEL, Math.round(margin / INDENT_EM_PER_LEVEL));
            },
            renderHTML: (attributes) => {
              const level = attributes.indent as number;
              if (!level) return {};
              return { style: `margin-left: ${level * INDENT_EM_PER_LEVEL}em` };
            },
          },
          firstLine: {
            default: false,
            parseHTML: (element) => parseFloat(element.style.textIndent || "0") > 0,
            renderHTML: (attributes) =>
              attributes.firstLine ? { style: `text-indent: ${INDENT_EM_PER_LEVEL}em` } : {},
          },
        },
      },
    ];
  },

  addCommands() {
    const step = (delta: 1 | -1) => () => ({ tr, state, dispatch }: CommandProps) => {
      const { from, to } = state.selection;
      let changed = false;

      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!INDENTABLE_TYPES.includes(node.type.name)) return;
        const level = (node.attrs.indent as number) ?? 0;
        const firstLine = Boolean(node.attrs.firstLine);
        let next = { indent: level, firstLine };
        if (delta === 1) {
          // The first-line space comes first, whatever the paragraph's own indent.
          if (!firstLine) next = { indent: level, firstLine: true };
          else next = { indent: Math.min(MAX_INDENT_LEVEL, level + 1), firstLine };
        } else if (level > 0) {
          next = { indent: level - 1, firstLine };
        } else {
          next = { indent: 0, firstLine: false };
        }
        if (next.indent === level && next.firstLine === firstLine) return;
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...next });
        changed = true;
      });

      if (changed && dispatch) dispatch(tr);
      return changed;
    };

    return {
      indent: step(1),
      outdent: step(-1),
    };
  },

  // Above the list extensions (default 100): inside a list the item-level
  // sink/lift is tried here first, and only when it has nothing to do — the
  // FIRST item of a list can't nest under a sibling that doesn't exist — the
  // whole list is shifted by a margin instead. Left to the list keymap alone,
  // Tab on a first item did nothing and the key fell through to the browser,
  // which moved focus out of the editor.
  priority: 200,

  addKeyboardShortcuts() {
    const itemType = () => (this.editor.isActive("taskItem") ? "taskItem" : "listItem");
    const inList = () => this.editor.isActive("listItem") || this.editor.isActive("taskItem");

    // The list the cursor is directly in (innermost), with its position.
    const currentList = () => {
      const { $from } = this.editor.state.selection;
      for (let d = $from.depth; d > 0; d--) {
        const node = $from.node(d);
        if (LIST_TYPES.includes(node.type.name)) return { node, pos: $from.before(d), depth: d };
      }
      return null;
    };

    const shiftList = (delta: 1 | -1) => {
      const list = currentList();
      if (!list) return false;
      const level = (list.node.attrs.indent as number) ?? 0;
      const next = Math.max(0, Math.min(MAX_INDENT_LEVEL, level + delta));
      if (next === level) return false;
      return this.editor
        .chain()
        .command(({ tr }) => {
          tr.setNodeMarkup(list.pos, undefined, { ...list.node.attrs, indent: next });
          return true;
        })
        .run();
    };

    return {
      // Always swallow Tab/Shift-Tab — even once a paragraph is already at
      // the min/max indent level — so the key never falls through to the
      // browser's default "move focus to the next element" behaviour while
      // the editor has focus.
      Tab: () => {
        if (inList()) {
          if (!this.editor.commands.sinkListItem(itemType())) shiftList(1);
          return true;
        }
        this.editor.commands.indent();
        return true;
      },
      "Shift-Tab": () => {
        if (inList()) {
          const list = currentList();
          const nested = list ? list.depth > 1 && this.editor.state.selection.$from.node(list.depth - 1).type.name === itemType() : false;
          // A nested item goes back out one level; a top-level list that was
          // shifted gets its margin back before the item leaves the list.
          if (!nested && list && ((list.node.attrs.indent as number) ?? 0) > 0) {
            shiftList(-1);
            return true;
          }
          this.editor.commands.liftListItem(itemType());
          return true;
        }
        this.editor.commands.outdent();
        return true;
      },
      Backspace: () => {
        const { empty, $from } = this.editor.state.selection;
        if (!empty || $from.parentOffset !== 0 || inList()) return false;
        if ($from.parent.attrs.firstLine) {
          return this.editor.commands.updateAttributes($from.parent.type.name, { firstLine: false });
        }
        // False when there is nothing to undo, so the key joins paragraphs as usual.
        return this.editor.commands.outdent();
      },
    };
  },
});
