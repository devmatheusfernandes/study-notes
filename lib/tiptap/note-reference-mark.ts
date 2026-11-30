import { Mark, InputRule, mergeAttributes } from "@tiptap/core";
import {
  REFERENCE_ATTRIBUTE,
  parseNoteReference,
  referenceToMarkAttributes,
} from "@/lib/notes/note-reference";

export const NOTE_REFERENCE_MARK = "noteReference";

export interface NoteReferenceOptions {
  /**
   * The .jwpub symbols currently in the user's library, read fresh on every
   * keystroke rather than captured once — the editor fetches them
   * asynchronously after mount, and re-creating the extension (and therefore
   * the whole editor) just to hand it a new Set would drop focus mid-typing.
   */
  getKnownSymbols: () => ReadonlySet<string>;
  HTMLAttributes: Record<string, unknown>;
}

/**
 * Text the user typed as "(mt 7:12)" or "(th 2)", marked up so it can be
 * clicked open in the reference side panel.
 *
 * A **mark**, not an atomic node, on purpose: the literal text the user typed
 * stays in the document, so the reference is still editable character by
 * character, still searchable, and still reads as plain "(mt 7:12)" to
 * everything that consumes the body as text — card previews
 * (lib/note-preview.ts), vectorization, the assistant. Only the click
 * behaviour and the styling are added on top.
 */
export const NoteReferenceMark = Mark.create<NoteReferenceOptions>({
  name: NOTE_REFERENCE_MARK,

  // Outermost mark. Otherwise a citation like "<em>nwt</em> 1782" renders as
  // two reference chips, because the italic mark (lower rank) nests outside
  // and splits the reference's span at every formatting change.
  priority: 1000,

  // Typing straight after a reference must produce ordinary text, not more
  // reference — the mark ends where the closing parenthesis does.
  inclusive: false,

  // Nothing else should merge into it, and it carries no formatting meaning.
  excludes: "",

  addOptions() {
    return {
      getKnownSymbols: () => new Set<string>(),
      HTMLAttributes: {},
    };
  },

  addAttributes() {
    return {
      kind: {
        default: null,
        parseHTML: (element) => element.getAttribute(REFERENCE_ATTRIBUTE),
        renderHTML: (attributes) =>
          attributes.kind ? { [REFERENCE_ATTRIBUTE]: attributes.kind } : {},
      },
      bookOrder: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-book"),
        renderHTML: (attributes) =>
          attributes.bookOrder !== null ? { "data-ref-book": String(attributes.bookOrder) } : {},
      },
      bookName: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-book-name"),
        renderHTML: (attributes) =>
          attributes.bookName ? { "data-ref-book-name": String(attributes.bookName) } : {},
      },
      chapter: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-chapter"),
        renderHTML: (attributes) =>
          attributes.chapter !== null ? { "data-ref-chapter": String(attributes.chapter) } : {},
      },
      startVerse: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-verse"),
        renderHTML: (attributes) =>
          attributes.startVerse !== null ? { "data-ref-verse": String(attributes.startVerse) } : {},
      },
      endVerse: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-verse-end"),
        renderHTML: (attributes) =>
          attributes.endVerse !== null ? { "data-ref-verse-end": String(attributes.endVerse) } : {},
      },
      verses: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-verses"),
        renderHTML: (attributes) =>
          attributes.verses ? { "data-ref-verses": String(attributes.verses) } : {},
      },
      symbol: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-symbol"),
        renderHTML: (attributes) =>
          attributes.symbol ? { "data-ref-symbol": String(attributes.symbol) } : {},
      },
      documentId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-document-id"),
        renderHTML: (attributes) =>
          attributes.documentId !== null && attributes.documentId !== undefined
            ? { "data-ref-document-id": String(attributes.documentId) }
            : {},
      },
      publicationId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-publication-id"),
        renderHTML: (attributes) =>
          attributes.publicationId ? { "data-ref-publication-id": String(attributes.publicationId) } : {},
      },
      isGlobal: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-global") === "1",
        renderHTML: (attributes) => (attributes.isGlobal ? { "data-ref-global": "1" } : {}),
      },
      videoId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-video-id"),
        renderHTML: (attributes) =>
          attributes.videoId ? { "data-ref-video-id": String(attributes.videoId) } : {},
      },
      verseFirst: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-verse-first"),
        renderHTML: (attributes) =>
          attributes.verseFirst !== null && attributes.verseFirst !== undefined
            ? { "data-ref-verse-first": String(attributes.verseFirst) }
            : {},
      },
      verseLast: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-verse-last"),
        renderHTML: (attributes) =>
          attributes.verseLast !== null && attributes.verseLast !== undefined
            ? { "data-ref-verse-last": String(attributes.verseLast) }
            : {},
      },
      extractIds: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-extract-ids"),
        renderHTML: (attributes) =>
          attributes.extractIds ? { "data-ref-extract-ids": String(attributes.extractIds) } : {},
      },
      pubNoteId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-pub-note"),
        renderHTML: (attributes) =>
          attributes.pubNoteId ? { "data-ref-pub-note": String(attributes.pubNoteId) } : {},
      },
      mepsId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-meps-id"),
        renderHTML: (attributes) =>
          attributes.mepsId !== null && attributes.mepsId !== undefined
            ? { "data-ref-meps-id": String(attributes.mepsId) }
            : {},
      },
      pubrefPid: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-pubref-pid"),
        renderHTML: (attributes) =>
          attributes.pubrefPid ? { "data-ref-pubref-pid": String(attributes.pubrefPid) } : {},
      },
      pubrefQuery: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-pubref-query"),
        renderHTML: (attributes) =>
          attributes.pubrefQuery ? { "data-ref-pubref-query": String(attributes.pubrefQuery) } : {},
      },
      pubrefSnapshot: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-pubref-snapshot"),
        renderHTML: (attributes) =>
          attributes.pubrefSnapshot ? { "data-ref-pubref-snapshot": String(attributes.pubrefSnapshot) } : {},
      },
      paragraphs: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-paragraphs"),
        renderHTML: (attributes) =>
          attributes.paragraphs ? { "data-ref-paragraphs": String(attributes.paragraphs) } : {},
      },
      strongId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-strong"),
        renderHTML: (attributes) =>
          attributes.strongId ? { "data-ref-strong": String(attributes.strongId) } : {},
      },
      strongSnapshot: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-strong-snapshot"),
        renderHTML: (attributes) =>
          attributes.strongSnapshot ? { "data-ref-strong-snapshot": String(attributes.strongSnapshot) } : {},
      },
      linkedNoteId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ref-note-id"),
        renderHTML: (attributes) =>
          attributes.linkedNoteId ? { "data-ref-note-id": String(attributes.linkedNoteId) } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: `span[${REFERENCE_ATTRIBUTE}]` }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        // Styled from globals.css rather than utility classes so the same look
        // applies wherever a note body is rendered, not just inside the editor.
        //
        // Deliberately no role/tabindex: this is editable text the caret moves
        // through, not a widget, and a tabindex on an inline span inside a
        // contenteditable hijacks Tab.
        class: "note-reference",
      }),
      0,
    ];
  },

  addCommands() {
    return {
      // Used by the slash menu, which already knows exactly what it inserted.
      setNoteReference:
        (attributes: Record<string, unknown>) =>
        ({ commands }) =>
          commands.setMark(this.name, attributes),
      unsetNoteReference:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  addInputRules() {
    return [
      new InputRule({
        // Fires on the closing parenthesis. `textBefore` here is the block's
        // text up to the cursor plus the character being typed, and that
        // final ")" is NOT yet in the document — the handler inserts it (see
        // run() in @tiptap/core: a matched rule swallows the keystroke).
        find: /\(([^()\n]{1,80})\)$/,
        handler: ({ state, range, match, chain }) => {
          const reference = parseNoteReference(match[1], this.options.getKnownSymbols());
          // Not a reference — return null so the rule is skipped entirely and
          // ProseMirror inserts the ")" itself, leaving the prose untouched.
          if (!reference) return null;

          const attributes = referenceToMarkAttributes(reference);
          const markType = state.schema.marks[this.name];
          if (!markType) return null;

          chain()
            .command(({ tr }) => {
              // Put the swallowed ")" back, then mark "(…)" as a whole so the
              // parentheses read as part of the chip instead of stray text.
              tr.insertText(")", range.to);
              tr.addMark(range.from, range.to + 1, markType.create(attributes));
              tr.removeStoredMark(markType);
              return true;
            })
            .run();
        },
      }),
    ];
  },
});

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    [NOTE_REFERENCE_MARK]: {
      setNoteReference: (attributes: Record<string, unknown>) => ReturnType;
      unsetNoteReference: () => ReturnType;
    };
  }
}
