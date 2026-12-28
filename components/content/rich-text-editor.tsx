"use client";

import { NoteHighlight } from "@/lib/tiptap/note-highlight";
import { CollapsibleHeadings } from "@/lib/tiptap/collapsible-headings";
import { FindInNote } from "@/lib/tiptap/find-in-note";
import { KeepScrollOnRemote } from "@/lib/tiptap/keep-scroll-on-remote";
import { jumpToPeer } from "@/lib/tiptap/jump-to-peer";
import { NoteFindBar } from "@/components/content/note-find-bar";
import { NoteOutline, type NoteOutlineOptions } from "@/components/content/note-outline";
import { useIsMobile } from "@/hooks/ui/use-device";
import { JWLIBRARY_HIGHLIGHT_COLORS } from "@/lib/jwlibrary/constants";
import { HighlightSwatch } from "@/components/ui/highlight-swatch";
import { convertPastedJwpubLinks } from "@/lib/notes/jwpub-paste";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useEditor, EditorContent, ReactNodeViewRenderer, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import Image from "@tiptap/extension-image";
import { ImageUploadNode } from "./image-upload-node-extension";
import { MAX_IMAGE_SIZE } from "@/lib/storage-config";
// Deliberately from @tiptap/extension-list (not the standalone
// @tiptap/extension-task-list / -task-item packages): StarterKit already
// wires up that package's ListKeymap for Enter/Tab/Backspace, and it isn't
// aware of the standalone packages' node types — with those, Enter inside a
// task item didn't split into a new one at all (silently a no-op).
import { TaskList, TaskItem } from "@tiptap/extension-list";
import Placeholder from "@tiptap/extension-placeholder";
import { Table, TableRow, TableHeader, TableCell } from "@tiptap/extension-table";
import { TaskItemNodeView } from "@/components/content/task-item-node-view";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { prosemirrorToYDoc } from "@tiptap/y-tiptap";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import * as Y from "yjs";
import type { SupabaseYjsProvider } from "@/lib/collab/supabase-provider";
import { toBase64 } from "@/lib/collab/base64";
import { useIdleCaretCss } from "@/lib/collab/use-idle-carets";
import {
  Bold,
  Italic,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  ListChecks,
  Highlighter,
  Eraser,
  X,
  Link2,
  Unlink,
  Check,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { notify } from "@/components/ui/toaster";
import { uploadNoteImage } from "@/app/(app)/note-images-actions";
import { NoteReferenceMark, NOTE_REFERENCE_MARK } from "@/lib/tiptap/note-reference-mark";
import { ParagraphIndent } from "@/lib/tiptap/paragraph-indent";
import {
  ReferenceSuggestion,
  type ReferenceSuggestionState,
} from "@/lib/tiptap/reference-suggestion";
import {
  buildReferenceSuggestions,
  namePartOf,
  publicationScopeOf,
  type NoteOption,
  type PublicationOption,
  type ReferenceSearchResults,
  type ReferenceSuggestionItem,
} from "@/lib/notes/reference-suggestions";
import {
  referenceFromElement,
  referenceToMarkAttributes,
  NOTE_REFERENCE_TRIGGER,
  type NoteReference,
} from "@/lib/notes/note-reference";
import { prefetchNoteReference, warmPastedReferences } from "@/lib/notes/reference-resolver";
import { ReferenceSuggestionMenu } from "@/components/content/reference-suggestion-menu";
import { isReferenceTitleIndexReady, searchReferenceTitles, warmReferenceTitleIndex } from "@/lib/notes/reference-title-index";
import { parseWolQueries } from "@/lib/notes/wol-query";
import { searchStrong } from "@/app/(app)/strong-actions";
import { searchGlossary, type GlossaryHit } from "@/app/(app)/glossary-actions";
import { parseGlossaryQuery } from "@/lib/glossary/query";
import { parseStrongQuery } from "@/lib/strong/query";
import type { StrongEntry } from "@/lib/strong/types";
import { lookupPerspicazTitle, lookupWolIssue, lookupWolReference, type WolHit } from "@/app/(app)/wol-lookup-actions";

const REFERENCE_SEARCH_DEBOUNCE_MS = 250;
const WOL_DEBOUNCE_MS = 250;
const EMPTY_SEARCH_RESULTS: ReferenceSearchResults = { chapters: [], videos: [] };
const STRONG_DEBOUNCE_MS = 200;

// Module-level, not inline in JSX: BubbleMenu (@tiptap/react/menus) puts
// `shouldShow` in a useEffect dependency array that, on every identity
// change, dispatches a ProseMirror transaction to push the new options into
// the plugin. An inline arrow function here would get a new identity on
// every render of RichTextEditor — including ones caused by typing in the
// unrelated title <input> above this component in note-editor.tsx — so
// every keystroke there was forcing a full editor transaction/plugin cycle
// (decorations, onUpdate → getHTML() over the whole doc) for no reason,
// which is heavy enough on a substantial note to make typing feel frozen.
// Links are opened with Ctrl/Cmd+click (a plain click just places the caret, so
// the text stays editable). Only web/mail protocols — never `javascript:`.
const LINK_OPTIONS = {
  openOnClick: false,
  HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
};

/** Adds https:// when the user typed a bare domain; leaves mailto:/tel:/http(s):// alone. */
function normalizeLinkHref(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  if (/^(https?:|mailto:|tel:)/i.test(value)) return value;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;
  return `https://${value}`;
}

// Only over selected text: a tapped image is a (non-empty) node selection, and
// the formatting pill has nothing to do there but cover it.
function bubbleMenuShouldShow({ state }: { state: Editor["state"] }) {
  const { from, to, empty } = state.selection;
  return !empty && state.doc.textBetween(from, to).length > 0;
}

/** Uploads an image to the note-images bucket and resolves to its public URL; throws with the server's message. */
async function uploadImageFile(file: File): Promise<string> {
  const formData = new FormData();
  formData.set("file", file);
  const { url, error } = await uploadNoteImage(formData);
  if (error || !url) throw new Error(error ?? "Falha ao enviar a imagem.");
  return url;
}

async function insertImageFile(editor: Editor, file: File, options?: { cover?: boolean }) {
  if (!file.type.startsWith("image/")) return;

  let url: string;
  try {
    url = await uploadImageFile(file);
  } catch (error) {
    notify.error("Não foi possível enviar a imagem", error instanceof Error ? error.message : undefined);
    return;
  }
  // Collapse to the end of whatever was selected first — inserting an image
  // over an active selection replaces it (standard ProseMirror behavior),
  // which would silently delete the user's selected text/content instead of
  // just adding the image where the cursor was.
  if (options?.cover) {
    const first = editor.state.doc.firstChild;
    if (first?.type.name === "image") {
      editor.view.dispatch(editor.state.tr.setNodeMarkup(0, undefined, { ...first.attrs, src: url }));
    } else {
      editor.chain().insertContentAt(0, { type: "image", attrs: { src: url } }).run();
    }
    return;
  }
  const end = editor.state.selection.to;
  editor.chain().focus().setTextSelection(end).setImage({ src: url }).run();
}

function ToolbarButton({
  active,
  onClick,
  label,
  children,
}: {
  active?: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      // Selection collapses on mousedown-then-blur — run before that happens.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "flex size-7 items-center justify-center rounded-full transition-colors",
        active ? "bg-primary/[0.18] text-accent" : "text-foreground/80 hover:bg-secondary"
      )}
    >
      {children}
    </button>
  );
}

/** y-tiptap passes the client id as a second argument, which the extension's own types leave out. */
function renderRemoteCaret(user: Record<string, string>, clientId?: number) {
  const caret = document.createElement("span");
  caret.className = "collaboration-carets__caret";
  caret.setAttribute("style", `border-color: ${user.color}`);
  caret.dataset.client = String(clientId);
  const label = document.createElement("div");
  label.className = "collaboration-carets__label";
  label.setAttribute("style", `background-color: ${user.color}`);
  label.textContent = user.name;
  caret.appendChild(label);
  return caret;
}

function renderRemoteSelection(user: Record<string, string>, clientId?: number) {
  return {
    class: "ProseMirror-yjs-selection",
    style: `background-color: ${user.color}33`,
    "data-client": String(clientId),
  };
}

export interface RichTextEditorHandle {
  /** Opens the find-in-note bar (Ctrl+Shift+F does the same) — for a trigger button outside this component. */
  openFind: () => void;
  /** Opens the native file picker to insert an image — for a trigger button that lives outside this component (see note-editor.tsx's header). */
  openImagePicker: () => void;
  /**
   * Opens the system file dialog straight away and inserts what is chosen — for a plain "Adicionar imagem" button.
   * With `cover`, the image goes first in the note (replacing the one already there), where a highlight note shows it as its cover.
   */
  pickImageFile: (options?: { cover?: boolean }) => void;
  /**
   * Selects the first case-insensitive occurrence of `text` and scrolls it
   * into view — used to jump straight to the match when a note is opened
   * from a search result (see note-editor.tsx). Returns whether a match was
   * found. Only ever matches within a single text node, so a term that
   * happens to straddle a bold/italic boundary won't be found — an accepted
   * gap rather than a real ProseMirror position-mapping cost for something
   * this cosmetic.
   */
  scrollToText: (text: string) => boolean;
  /** Scrolls to where someone else in a shared note is (or last was). False when they haven't been in the text. */
  scrollToPeer: (peer: { clientId: number; color: string }) => boolean;
}

/**
 * Collaborative mode (a shared note — see lib/collab/). The Yjs document is
 * the content: `content` is ignored, Tiptap's own undo history is swapped for
 * Yjs's (StarterKit's would undo other people's edits), and the remote
 * carets come from the provider's awareness.
 */
export interface RichTextEditorCollab {
  doc: Y.Doc;
  provider: SupabaseYjsProvider;
  user: { name: string; color: string };
  readOnly: boolean;
  /** Set while nobody has opened this note collaboratively yet: build the first Yjs state from this HTML. */
  seedHtml: string | null;
  onSeed: (seedB64: string) => Promise<void>;
  registerHtmlSource: (fn: () => string) => void;
}

interface RichTextEditorProps {
  content: string;
  onChange: (html: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  /** The user's ingested .jwpub publications — what makes "(th 2)" recognisable as a reference at all. */
  publications?: PublicationOption[];
  /** The user's own notes, offered as "@" mentions by title (excludes this note itself — see note-editor.tsx). */
  notes?: NoteOption[];
  /** Called when a reference in the text is clicked, so the host can open its side panel. */
  onReferenceClick?: (reference: NoteReference) => void;
  /** Set for a shared note. Must not change after mount — key the component on it. */
  collab?: RichTextEditorCollab;
  /** Read-only (non-collaborative) rendering — a viewer's fallback snapshot. */
  readOnly?: boolean;
  /** The list of headings beside the text (see note-outline.tsx). */
  outline?: NoteOutlineOptions;
}

export const RichTextEditor = forwardRef<RichTextEditorHandle, RichTextEditorProps>(function RichTextEditor(
  { content, onChange, placeholder, autoFocus, className, publications, notes, onReferenceClick, collab, readOnly = false, outline },
  ref
) {
  const seeded = useRef(false);
  // Fixed for the editor's lifetime (the host keys this component on collab mode).
  const collabDoc = collab?.doc;
  const collabProvider = collab?.provider;
  const collabUserName = collab?.user.name;
  const collabUserColor = collab?.user.color;
  const { css: idleCaretCss, reveal: revealCaret } = useIdleCaretCss(collabProvider?.awareness, collabDoc);
  const collabExtensions = useMemo(
    () =>
      collabDoc && collabProvider
        ? [
            StarterKit.configure({ undoRedo: false, link: LINK_OPTIONS }),
            Collaboration.configure({ document: collabDoc }),
            CollaborationCaret.configure({
              provider: collabProvider,
              user: { name: collabUserName, color: collabUserColor },
              // The library's own markup plus `data-client`, which is how an idle one gets hidden.
              render: renderRemoteCaret,
              selectionRender: renderRemoteSelection,
            }),
            KeepScrollOnRemote,
          ]
        : [StarterKit.configure({ link: LINK_OPTIONS })],
    [collabDoc, collabProvider, collabUserName, collabUserColor]
  );

  /* --------------------------------------------------------------- *
   * References — "(mt 7:12)" input rule + the "/" menu
   *
   * Everything the extensions need to read at runtime goes through a ref:
   * `useEditor` builds its extension list exactly once, so anything captured
   * directly would freeze at its first-render value (an empty publication
   * list, a stale item array).
   * --------------------------------------------------------------- */
  const [suggestion, setSuggestion] = useState<ReferenceSuggestionState | null>(null);
  // The highlighted row is stored together with the query it belongs to, so a
  // new query resets it by derivation instead of by an effect that would
  // render once with a stale highlight before correcting itself.
  const [highlight, setHighlight] = useState<{ query: string; index: number }>({
    query: "",
    index: 0,
  });
  // Set when Escape dismisses the menu, cleared once the caret leaves that
  // trigger — otherwise the plugin would immediately reopen it, since the
  // "/" is still sitting in the document.
  const dismissedAt = useRef<number | null>(null);
  const suggestionRef = useRef(suggestion);

  const knownSymbols = useMemo(
    () => new Set((publications ?? []).map((p) => p.symbol)),
    [publications]
  );
  const symbolsRef = useRef(knownSymbols);

  // The title/video search half of the menu — debounced since it's a server
  // round trip, unlike the synchronous Bible-book/symbol matching above.
  const [searchResults, setSearchResults] = useState<ReferenceSearchResults>(EMPTY_SEARCH_RESULTS);
  const [isSearching, setIsSearching] = useState(false);
  const searchRequestRef = useRef(0);

  useEffect(() => {
    // Once the query names a known publication ("it esdras", "it "), search
    // only inside that one publication — and unlike the general search
    // below, an empty query is allowed: with the publication already picked,
    // browsing its chapter list is exactly as useful as filtering it.
    const scope = suggestion ? publicationScopeOf(suggestion.query, symbolsRef.current) : null;
    const namePart = scope ? namePartOf(scope.rest) : suggestion ? namePartOf(suggestion.query) : "";
    const requestId = ++searchRequestRef.current;

    if (!scope && namePart.length < 2) {
      // Deferred a tick rather than set synchronously in the effect body —
      // same pattern note-reference-surface.tsx uses for its own load states.
      queueMicrotask(() => {
        if (searchRequestRef.current !== requestId) return;
        setSearchResults(EMPTY_SEARCH_RESULTS);
        setIsSearching(false);
      });
      return;
    }

    // With the title index on the device the search is a few milliseconds of
    // filtering: no debounce, and no "buscando…" row flashing for one frame.
    const local = isReferenceTitleIndexReady();
    if (!local) {
      queueMicrotask(() => {
        if (searchRequestRef.current === requestId) setIsSearching(true);
      });
    }
    const timer = setTimeout(() => {
      void searchReferenceTitles(namePart, scope ? { publicationSymbol: scope.symbol } : undefined).then(
        (result) => {
          // A later keystroke may have started a newer search — a slow response
          // to a stale query must not overwrite results for what's typed now.
          if (searchRequestRef.current !== requestId) return;
          setSearchResults(result);
          setIsSearching(false);
        }
      );
    }, local ? 0 : REFERENCE_SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [suggestion]);

  // Publications not in the library, resolved through WOL. Only fires when the
  // text has a shape WOL can answer (see lib/notes/wol-query.ts), after a longer
  // debounce than the local searches since it's a trip to an external site.
  const [wolHits, setWolHits] = useState<{ query: string; hits: WolHit[] }>({ query: "", hits: [] });
  const wolRequestRef = useRef(0);
  const wolQuery = suggestion?.query ?? "";
  // True from the moment the text looks like a WOL reference until the answer
  // (or failure) arrives — drives the menu's "buscando…" row.
  const [wolPending, setWolPending] = useState(false);
  useEffect(() => {
    const candidates = parseWolQueries(wolQuery);
    const requestId = ++wolRequestRef.current;
    if (candidates.length === 0) {
      queueMicrotask(() => {
        if (wolRequestRef.current === requestId) setWolPending(false);
      });
      return;
    }
    queueMicrotask(() => {
      if (wolRequestRef.current === requestId) setWolPending(true);
    });
    const timer = setTimeout(() => {
      void Promise.all(
        candidates.map(async (candidate) => {
          try {
            if (candidate.kind === "insight") return (await lookupPerspicazTitle(candidate.title)).hits ?? [];
            if (candidate.kind === "issue") return (await lookupWolIssue(candidate.q, candidate.label)).hits ?? [];
            return (await lookupWolReference(candidate.q, candidate.label, candidate.para)).hits ?? [];
          } catch {
            return []; // offline / WOL unreachable: the row just doesn't appear
          }
        })
      ).then((groups) => {
        if (wolRequestRef.current !== requestId) return;
        const seen = new Set<number>();
        const hits = groups.flat().filter((h) => !seen.has(h.mepsDocumentId) && seen.add(h.mepsDocumentId));
        setWolHits({ query: wolQuery, hits });
        setWolPending(false);
      });
    }, WOL_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [wolQuery]);

  // Strong's dictionary: a number ("G26"), a spelling ("agape") or "strong amor".
  const [strongHits, setStrongHits] = useState<{ query: string; hits: StrongEntry[] }>({ query: "", hits: [] });
  const strongRequestRef = useRef(0);
  // Drives the menu's "buscando…" row, like wolPending above.
  const [strongPending, setStrongPending] = useState(false);
  useEffect(() => {
    const requestId = ++strongRequestRef.current;
    const searching = !!parseStrongQuery(wolQuery);
    queueMicrotask(() => {
      if (strongRequestRef.current === requestId) setStrongPending(searching);
    });
    if (!searching) return;
    const timer = setTimeout(() => {
      void searchStrong(wolQuery)
        .then((result) => {
          if (strongRequestRef.current === requestId) setStrongHits({ query: wolQuery, hits: result.hits });
        })
        .catch(() => {}) // offline: the rows just don't appear
        .finally(() => {
          if (strongRequestRef.current === requestId) setStrongPending(false);
        });
    }, STRONG_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [wolQuery]);

  // The Bible glossary: "gloss alma".
  const [glossaryHits, setGlossaryHits] = useState<{ query: string; hits: GlossaryHit[] }>({ query: "", hits: [] });
  const glossaryRequestRef = useRef(0);
  // Drives the menu's "buscando…" row, like wolPending above.
  const [glossaryPending, setGlossaryPending] = useState(false);
  useEffect(() => {
    const requestId = ++glossaryRequestRef.current;
    const searching = !!parseGlossaryQuery(wolQuery);
    queueMicrotask(() => {
      if (glossaryRequestRef.current === requestId) setGlossaryPending(searching);
    });
    if (!searching) return;
    const timer = setTimeout(() => {
      void searchGlossary(wolQuery)
        .then((result) => {
          if (glossaryRequestRef.current === requestId) setGlossaryHits({ query: wolQuery, hits: result.hits });
        })
        .catch(() => {}) // offline: the rows just don't appear
        .finally(() => {
          if (glossaryRequestRef.current === requestId) setGlossaryPending(false);
        });
    }, STRONG_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [wolQuery]);

  const items = useMemo(
    () =>
      suggestion
        ? buildReferenceSuggestions(suggestion.query, publications ?? [], notes ?? [], {
            ...searchResults,
            // Ignore results that belong to an earlier keystroke.
            wol: wolHits.query === suggestion.query ? wolHits.hits : [],
            strong: strongHits.query === suggestion.query ? strongHits.hits : [],
            glossary: glossaryHits.query === suggestion.query ? glossaryHits.hits : [],
          })
        : [],
    [suggestion, publications, notes, searchResults, wolHits, strongHits, glossaryHits]
  );
  const activeIndex = highlight.query === (suggestion?.query ?? "") ? highlight.index : 0;
  const setActiveIndex = useCallback(
    (next: number | ((current: number) => number)) =>
      setHighlight((current) => {
        const base = current.query === (suggestionRef.current?.query ?? "") ? current.index : 0;
        return {
          query: suggestionRef.current?.query ?? "",
          index: typeof next === "function" ? next(base) : next,
        };
      }),
    []
  );

  // Load/refresh the local title index as soon as a note is open, so the very
  // first "@" already searches on the device instead of the server.
  useEffect(() => {
    warmReferenceTitleIndex();
  }, []);

  // Warm the highlighted row's content while the menu is still open, so by the
  // time Enter lands (and the reference is clicked afterwards) the text is in
  // the resolver's cache. Short delay: arrowing/typing past a row shouldn't
  // queue a Server Action for every one it touches.
  const activeItem = items[activeIndex];
  useEffect(() => {
    if (!activeItem || activeItem.type !== "insert") return;
    const timer = setTimeout(() => prefetchNoteReference(activeItem.reference), 120);
    return () => clearTimeout(timer);
  }, [activeItem]);

  const itemsRef = useRef(items);
  const activeIndexRef = useRef(activeIndex);

  const editorRef = useRef<Editor | null>(null);

  // onReferenceClick is a prop, so it needs the ref treatment; the two
  // suggestion callbacks below are stable useCallbacks and are handed to the
  // extension directly.
  const referenceClickRef = useRef(onReferenceClick);

  // Phone-width screens are too tight for the collapse chevrons and for a
  // reference side panel that opens by itself; tablets and up get both.
  const isMobile = useIsMobile();
  const isMobileRef = useRef(isMobile);

  const applyItem = useCallback((item: ReferenceSuggestionItem) => {
    const editor = editorRef.current;
    const active = suggestionRef.current;
    if (!editor || !active) return;

    // Inserted as an explicit text node, never as a string: `insertContentAt`
    // parses a string as HTML, which collapses the trailing space these rows
    // depend on ("/Mateus " would land as "/Mateus", so the chapter the user
    // types next would run into the name).
    if (item.type === "prefix") {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: active.from, to: active.to },
          { type: "text", text: `${NOTE_REFERENCE_TRIGGER}${item.text}` }
        )
        .run();
      return;
    }

    // Also on commit: covers a row chosen by click/tap (no hover on touch).
    prefetchNoteReference(item.reference);

    const end = active.from + item.text.length;
    editor
      .chain()
      .focus()
      .insertContentAt({ from: active.from, to: active.to }, { type: "text", text: item.text })
      .setTextSelection({ from: active.from, to: end })
      .setMark(NOTE_REFERENCE_MARK, referenceToMarkAttributes(item.reference))
      .setTextSelection(end)
      .unsetMark(NOTE_REFERENCE_MARK)
      // Trailing space so typing continues outside the reference.
      .insertContent({ type: "text", text: " " })
      .run();

    // Open what was just inserted in the side panel, so it doesn't need a
    // click afterwards. Not on a phone — there the panel covers the note.
    if (!isMobileRef.current) referenceClickRef.current?.(item.reference);
  }, []);

  const handleSuggestionKeyDown = useCallback(
    (event: KeyboardEvent) => {
      const current = itemsRef.current;
      const active = suggestionRef.current;
      if (active && dismissedAt.current === active.from) return false;

      if (event.key === "Escape") {
        dismissedAt.current = active?.from ?? null;
        setSuggestion(null);
        return true;
      }
      if (current.length === 0) return false;

      if (event.key === "ArrowDown") {
        setActiveIndex((index) => (index + 1) % current.length);
        return true;
      }
      if (event.key === "ArrowUp") {
        setActiveIndex((index) => (index - 1 + current.length) % current.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        applyItem(current[activeIndexRef.current] ?? current[0]);
        return true;
      }
      return false;
    },
    // Both are stable useCallbacks, so this handler's identity never changes
    // — which is what lets the extension hold on to it for the editor's life.
    [applyItem, setActiveIndex]
  );

  const handleSuggestionUpdate = useCallback((next: ReferenceSuggestionState | null) => {
    if (!next) {
      dismissedAt.current = null;
      setSuggestion(null);
      return;
    }
    if (dismissedAt.current !== null && dismissedAt.current !== next.from) {
      dismissedAt.current = null;
    }
    if (dismissedAt.current === next.from) {
      setSuggestion(null);
      return;
    }
    // Keep the previous object when nothing meaningful changed, so React can
    // bail out of the re-render.
    //
    // This is load-bearing, not an optimisation: `useEditor` re-runs
    // `editor.setOptions()` after every render (its `compareOptions` checks
    // extension identity, and this component builds a fresh extensions array
    // and `editorProps` each time), setOptions calls `view.updateState()`,
    // and that fires this plugin's `update()` again. Handing back a new
    // object every time made that cycle self-sustaining — render → setOptions
    // → updateState → setSuggestion → render — until React gave up with
    // "Maximum update depth exceeded". `rect` is derived from `from`/`to`, so
    // comparing the positions and the query covers it.
    setSuggestion((current) =>
      current && current.from === next.from && current.to === next.to && current.query === next.query
        ? current
        : next
    );
  }, []);

  // Clicking outside the editor and outside the menu itself closes it —
  // otherwise it's stuck open (typing inside the editor is the only thing
  // that naturally re-triggers the plugin's own `view.update`, so a click
  // that lands elsewhere on the page, e.g. dismissing the publication-scoped
  // search mode from lib/notes/reference-suggestions.ts, wouldn't do
  // anything on its own). A menu row's own onMouseDown already calls
  // preventDefault (see reference-suggestion-menu.tsx), so a selection click
  // never reaches this listener as a "click".
  useEffect(() => {
    if (!suggestion) return;
    function handlePointerDown(event: MouseEvent) {
      const targetNode = event.target as Node | null;
      if (!targetNode) return;
      if (editorRef.current?.view.dom.contains(targetNode)) return;
      if ((targetNode as HTMLElement).closest?.("[data-reference-menu]")) return;
      dismissedAt.current = suggestionRef.current?.from ?? null;
      setSuggestion(null);
    }
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [suggestion]);

  const getKnownSymbols = useCallback(() => symbolsRef.current, []);

  // Own React node view instead of Tiptap's default (a bare native
  // checkbox) — reuses the app's animated Checkbox primitive. Memoized so
  // the extension identity is stable across renders (useEditor recreates
  // the editor if its extensions array changes).
  const CustomTaskItem = useMemo(
    () =>
      TaskItem.extend({
        addNodeView() {
          return ReactNodeViewRenderer(TaskItemNodeView);
        },
      }),
    []
  );

  // Warms pasted citations once the note settles (see warmPastedReferences).
  const warmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleWarm = useCallback((dom: HTMLElement) => {
    if (warmTimer.current) clearTimeout(warmTimer.current);
    warmTimer.current = setTimeout(() => void warmPastedReferences(dom), 1200);
  }, []);
  useEffect(() => () => {
    if (warmTimer.current) clearTimeout(warmTimer.current);
  }, []);

  // The bubble swaps its tools for the six highlight colours (+ remove) rather
  // than growing wider — it has to fit a phone.
  const [showHighlightColors, setShowHighlightColors] = useState(false);
  // Same idea for links: the bubble swaps its tools for a URL field (Ctrl/Cmd+K).
  const [linkEditing, setLinkEditing] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const linkInputRef = useRef<HTMLInputElement>(null);

  // Find in note. Ctrl/Cmd+Shift+F opens it from anywhere on the note screen
  // (the browser's own Ctrl+F is left alone; it can't see inside collapsed
  // sections), Esc closes it.
  const [findOpen, setFindOpen] = useState(false);
  const [findSeed, setFindSeed] = useState("");
  const [findSignal, setFindSignal] = useState(0);

  const editor = useEditor({
    immediatelyRender: false,
    autofocus: autoFocus ? "end" : false,
    extensions: [
      ...collabExtensions,
      NoteHighlight,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Image.configure({ HTMLAttributes: { class: "max-w-full" } }),
      ImageUploadNode.configure({
        accept: "image/*",
        maxSize: MAX_IMAGE_SIZE,
        upload: uploadImageFile,
        onError: (error) => notify.error("Não foi possível enviar a imagem", error.message),
      }),
      TaskList,
      CustomTaskItem,
      // Tables only arrive by pasting (no toolbar button); `resizable` stays off.
      Table,
      TableRow,
      TableHeader,
      TableCell,
      Placeholder.configure({ placeholder: placeholder ?? "Comece a escrever…" }),
      /* These three callbacks read refs, but only ever from a ProseMirror
         plugin event (a keystroke, a click) — never while rendering, which is
         what the rule is guarding against. */
       
      FindInNote,
      CollapsibleHeadings.configure({
        isEnabled: () => !isMobileRef.current,
        // Shared note: each person's own folding, not synced (see collapsible-headings.ts).
        localStorageKey: collabProvider ? `study-notes:collapsed:${collabProvider.noteId}` : null,
      }),
      NoteReferenceMark.configure({ getKnownSymbols }),
      ReferenceSuggestion.configure({
        char: NOTE_REFERENCE_TRIGGER,
        onUpdate: handleSuggestionUpdate,
        onKeyDown: handleSuggestionKeyDown,
      }),
       
      // Last on purpose: ProseMirror tries each extension's Tab/Shift-Tab
      // binding in registration order and stops at the first one that
      // returns true, so list nesting (ListKeymap/TaskItem, via StarterKit
      // and TaskList/CustomTaskItem above) and the "@" reference suggestion
      // popup (ReferenceSuggestion above) both get first refusal — this one
      // only fires once neither of those wants the key.
      ParagraphIndent,
    ],
    content: collab ? undefined : content,
    editorProps: {
      attributes: {
        class:
          "min-h-[50vh] w-full flex-1 outline-none text-base leading-relaxed text-foreground/90 [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul[data-type=taskList]]:my-2 [&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]]:flex [&_ul[data-type=taskList]]:flex-col [&_ul[data-type=taskList]]:gap-0.5 [&_ul[data-type=taskList]]:pl-0 [&_img]:my-2 [&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_th]:border-b [&_th]:border-border [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_td]:border-b [&_td]:border-border/60 [&_td]:px-2 [&_td]:py-1.5 [&_td_p]:my-0 [&_th_p]:my-0 [&_a[href]]:text-accent [&_a[href]]:underline [&_a[href]]:underline-offset-2 [&_a[href]]:cursor-text [&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:leading-tight [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:leading-snug [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:leading-snug",
      },
      // Clicking a reference opens it. Handled here rather than with a DOM
      // listener so the caret still lands where the user clicked — the text
      // stays fully editable, the panel is purely additive.
      handleClick: (_view, _pos, event) => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest("a[href]");
        if (anchor && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          window.open(anchor.getAttribute("href") ?? "", "_blank", "noopener,noreferrer");
          return true;
        }
        const element = target?.closest("[data-note-ref]");
        if (!element) return false;
        const reference = referenceFromElement(element);
        if (!reference) return false;
        // Without this, the click's native default action is free to run
        // alongside our own handling — harmless in a normal browser tab, but
        // an installed PWA (desktop and mobile alike) can interpret that
        // leftover default as opening the current page in a new window. This
        // doesn't affect caret placement: ProseMirror computes that from the
        // click coordinates itself, before handleClick even runs, not from
        // the DOM event's default action.
        event.preventDefault();
        referenceClickRef.current?.(reference);
        return false;
      },
      handleDOMEvents: {
        // Warms the reference the pointer is over, so by the time the click
        // lands its content is already in the resolver's cache and the panel
        // opens with the text rather than a skeleton. Resolution is a Server
        // Action, and Next dispatches those one at a time per client — a
        // head start of even a few hundred milliseconds is the difference
        // between "instant" and "waiting for a round trip".
        //
        // Safe to fire liberally: `prefetchNoteReference` de-duplicates
        // in-flight requests, caches only successes, and swallows failures.
        pointerover: (_view, event) => {
          const element = (event.target as HTMLElement | null)?.closest("[data-note-ref]");
          if (!element) return false;
          const reference = referenceFromElement(element);
          if (reference) prefetchNoteReference(reference);
          return false; // never handled — hovering must not affect editing
        },
      },
      handleKeyDown: (_view, event) => {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
          const current = editorRef.current;
          if (!current || !current.isEditable) return false;
          // A caret inside a link edits that link: select it whole first.
          if (current.state.selection.empty && current.isActive("link")) {
            current.chain().extendMarkRange("link").run();
          }
          if (current.state.selection.empty) return false;
          event.preventDefault();
          setLinkValue((current.getAttributes("link").href as string | undefined) ?? "");
          setShowHighlightColors(false);
          setLinkEditing(true);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith("image/"));
        if (files.length === 0 || !editor) return false;
        event.preventDefault();
        void (async () => {
          for (const file of files) await insertImageFile(editor, file);
        })();
        return true;
      },
      // A passage copied out of a .jwpub reader arrives with its citations as
      // links; turn them into note references before ProseMirror parses it.
      transformPastedHTML: (html) => convertPastedJwpubLinks(html),
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
        if (files.length === 0 || !editor) return false;
        event.preventDefault();
        void (async () => {
          for (const file of files) await insertImageFile(editor, file);
        })();
        return true;
      },
    },
    onCreate: ({ editor }) => scheduleWarm(editor.view.dom),
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML());
      scheduleWarm(editor.view.dom);
    },
    // Themed to match the app's dark "Organic" tokens instead of Tiptap's defaults.
    // A viewer reads only; an editor waits for the first state to be seeded.
    editable: collab ? !collab.readOnly && collab.seedHtml === null : !readOnly,
  });

  // `editable` in the options above only counts at creation — useEditor doesn't
  // push a later change into the view. A collaborative editor starts read-only
  // while the first state is seeded and must unlock once it lands.
  const desiredEditable = collab ? !collab.readOnly && collab.seedHtml === null : !readOnly;
  useEffect(() => {
    if (editor && editor.isEditable !== desiredEditable) editor.setEditable(desiredEditable, false);
  }, [editor, desiredEditable]);

  // Collaborative: the host persists an HTML snapshot of the doc (notes.body).
  const registerHtmlSource = collab?.registerHtmlSource;
  useEffect(() => {
    if (!editor || !registerHtmlSource) return;
    registerHtmlSource(() => editor.getHTML());
  }, [editor, registerHtmlSource]);

  // Collaborative, first open ever: build the Yjs state from the stored HTML
  // with this editor's own schema, and hand it to the host, which stores it
  // only if nobody beat us to it (and applies whichever state won).
  const seedHtml = collab?.seedHtml ?? null;
  const onSeed = collab?.onSeed;
  const seedSent = useRef(false);
  useEffect(() => {
    if (!editor || seedHtml === null || !onSeed || seedSent.current) return;
    seedSent.current = true;
    const dom = new window.DOMParser().parseFromString(`<body>${seedHtml}</body>`, "text/html").body;
    const node = ProseMirrorDOMParser.fromSchema(editor.schema).parse(dom);
    const seedDoc = prosemirrorToYDoc(node, "default");
    void onSeed(toBase64(Y.encodeStateAsUpdate(seedDoc))).finally(() => seedDoc.destroy());
  }, [editor, seedHtml, onSeed]);

  useImperativeHandle(ref, () => ({
    openImagePicker: () => {
      editor?.chain().focus().setImageUploadNode().run();
    },
    pickImageFile: (options) => {
      if (!editor) return;
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.multiple = true;
      input.onchange = () => {
        // One after another: each insert lands where the previous one left the cursor.
        void (async () => {
          for (const file of Array.from(input.files ?? [])) await insertImageFile(editor, file, options);
        })();
      };
      input.click();
    },
    openFind: () => openFindBar(),
    scrollToPeer: ({ clientId, color }) => {
      const cursor = collabProvider?.lastCursorOf(clientId);
      if (!editor || !cursor || !jumpToPeer(editor, cursor, color)) return false;
      revealCaret(clientId);
      return true;
    },
    scrollToText: (text: string) => {
      const target = text.trim().toLowerCase();
      if (!editor || !target) return false;

      let range: { from: number; to: number } | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (range || !node.isText) return !range;
        const idx = (node.text ?? "").toLowerCase().indexOf(target);
        if (idx !== -1) range = { from: pos + idx, to: pos + idx + target.length };
        return !range;
      });
      if (!range) return false;

      // `focus()` after the selection, not before — a ProseMirror selection
      // set on an unfocused editor doesn't get the browser's native
      // selection-highlight rendering, so without this the jump would be
      // silent (right position, nothing visibly marked).
      editor.chain().setTextSelection(range).focus().scrollIntoView().run();
      return true;
    },
  }));

  // All of the above refs are refreshed here rather than during render:
  // every reader of them (an input rule, a keydown, a click) runs after
  // effects have flushed, so this is always the value they see.
  useEffect(() => {
    editorRef.current = editor;
    symbolsRef.current = knownSymbols;
    itemsRef.current = items;
    activeIndexRef.current = activeIndex;
    suggestionRef.current = suggestion;
    referenceClickRef.current = onReferenceClick;
    isMobileRef.current = isMobile;
  });

  // Adopt persisted content once (e.g. once localStorage rehydrates) without
  // fighting the user's own typing on every keystroke.
  useEffect(() => {
    if (!editor || seeded.current || collabDoc) return;
    if (content) {
      seeded.current = true;
      editor.commands.setContent(content);
    }
  }, [editor, content, collabDoc]);

  function openFindBar() {
    if (!editor) return;
    const { from, to, empty } = editor.state.selection;
    const selected = empty ? "" : editor.state.doc.textBetween(from, to, " ");
    // A short, single-line selection seeds the box; a long one is a block, not a search term.
    if (!findOpen) setFindSeed(selected.length > 0 && selected.length <= 80 && !/\n/.test(selected) ? selected : "");
    setFindOpen(true);
    setFindSignal((n) => n + 1);
  }
  const openFindBarRef = useRef(openFindBar);
  useEffect(() => {
    openFindBarRef.current = openFindBar;
  });

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      // Ctrl/Cmd+Shift+F — plain Ctrl+F stays the browser's own find.
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openFindBarRef.current();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (linkEditing) linkInputRef.current?.focus();
  }, [linkEditing]);

  // The field belongs to one selection: once it collapses, the bubble is gone
  // and the next one must open on the normal tools again.
  useEffect(() => {
    if (!editor) return;
    const reset = () => {
      if (editor.state.selection.empty) setLinkEditing(false);
    };
    editor.on("selectionUpdate", reset);
    return () => {
      editor.off("selectionUpdate", reset);
    };
  }, [editor]);

  if (!editor) return null;

  function applyLink() {
    if (!editor) return;
    const href = normalizeLinkHref(linkValue);
    const chain = editor.chain().focus().extendMarkRange("link");
    if (href) chain.setLink({ href }).run();
    else chain.unsetLink().run();
    setLinkEditing(false);
  }

  return (
    <div className={cn("relative", className)}>
      {findOpen && (
        <NoteFindBar
          editor={editor}
          initialQuery={findSeed}
          focusSignal={findSignal}
          onClose={() => setFindOpen(false)}
        />
      )}
      <BubbleMenu
        editor={editor}
        shouldShow={bubbleMenuShouldShow}
        className="flex items-center gap-0.5 rounded-full border border-border bg-card p-1 shadow-lg"
      >
        {linkEditing ? (
          <>
            <Input
              ref={linkInputRef}
              type="text"
              inputMode="url"
              value={linkValue}
              onChange={(e) => setLinkValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setLinkEditing(false);
                  editor.commands.focus();
                }
              }}
              placeholder="Cole ou digite o link"
              aria-label="Endereço do link"
              className="h-7 w-52 px-3 text-xs"
            />
            <ToolbarButton label="Aplicar link" onClick={applyLink}>
              <Check className="size-3.5" />
            </ToolbarButton>
            {editor.isActive("link") && (
              <ToolbarButton
                label="Remover link"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setLinkEditing(false);
                }}
              >
                <Unlink className="size-3.5" />
              </ToolbarButton>
            )}
            <ToolbarButton
              label="Cancelar"
              onClick={() => {
                setLinkEditing(false);
                editor.commands.focus();
              }}
            >
              <X className="size-3.5" />
            </ToolbarButton>
          </>
        ) : showHighlightColors ? (
          <>
            {Object.entries(JWLIBRARY_HIGHLIGHT_COLORS).map(([index, { hex }]) => (
              <HighlightSwatch
                key={index}
                size="xs"
                colorIndex={Number(index)}
                // Selection collapses on mousedown-then-blur — run before that happens.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  editor.chain().focus().setNoteHighlight(hex).run();
                  setShowHighlightColors(false);
                }}
                selected={editor.isActive("highlight", { color: hex })}
                className="mx-0.5"
              />
            ))}
            {editor.isActive("highlight") && (
              <>
                <span className="mx-0.5 h-4 w-px bg-border" />
                <ToolbarButton
                  label="Remover destaque"
                  onClick={() => {
                    editor.chain().focus().unsetNoteHighlight().run();
                    setShowHighlightColors(false);
                  }}
                >
                  <Eraser className="size-3.5" />
                </ToolbarButton>
              </>
            )}
            <ToolbarButton label="Voltar" onClick={() => setShowHighlightColors(false)}>
              <X className="size-3.5" />
            </ToolbarButton>
          </>
        ) : (
          <>
        <ToolbarButton
          label="Negrito"
          active={editor.isActive("bold")}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label="Itálico"
          active={editor.isActive("italic")}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label="Lista de tarefas"
          active={editor.isActive("taskList")}
          onClick={() => editor.chain().focus().toggleTaskList().run()}
        >
          <ListChecks className="size-3.5" />
        </ToolbarButton>
        <span className="mx-0.5 h-4 w-px bg-border" />
        <ToolbarButton
          label="Alinhar à esquerda"
          active={editor.isActive({ textAlign: "left" })}
          onClick={() => editor.chain().focus().setTextAlign("left").run()}
        >
          <AlignLeft className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label="Centralizar"
          active={editor.isActive({ textAlign: "center" })}
          onClick={() => editor.chain().focus().setTextAlign("center").run()}
        >
          <AlignCenter className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label="Alinhar à direita"
          active={editor.isActive({ textAlign: "right" })}
          onClick={() => editor.chain().focus().setTextAlign("right").run()}
        >
          <AlignRight className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label="Justificar"
          active={editor.isActive({ textAlign: "justify" })}
          onClick={() => editor.chain().focus().setTextAlign("justify").run()}
        >
          <AlignJustify className="size-3.5" />
        </ToolbarButton>
        <span className="mx-0.5 h-4 w-px bg-border" />
        <ToolbarButton
          label="Destacar"
          active={editor.isActive("highlight")}
          onClick={() => setShowHighlightColors(true)}
        >
          <Highlighter className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label="Link (Ctrl+K)"
          active={editor.isActive("link")}
          onClick={() => {
            setLinkValue((editor.getAttributes("link").href as string | undefined) ?? "");
            setLinkEditing(true);
          }}
        >
          <Link2 className="size-3.5" />
        </ToolbarButton>
          </>
        )}
      </BubbleMenu>

      {idleCaretCss && <style>{idleCaretCss}</style>}

      {/* Collapsing only exists where the chevrons do — not on phones. */}
      {outline && <NoteOutline editor={editor} {...outline} canCollapse={!isMobile} />}

      <EditorContent editor={editor} data-zoomable-images />

      {suggestion && (
        <ReferenceSuggestionMenu
          items={items}
          activeIndex={activeIndex}
          rect={suggestion.rect}
          isSearching={isSearching || wolPending || strongPending || glossaryPending}
          onSelect={applyItem}
          onHover={setActiveIndex}
        />
      )}
    </div>
  );
});
