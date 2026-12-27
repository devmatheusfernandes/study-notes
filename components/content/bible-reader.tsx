"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, Languages, Layers, MessageSquareText } from "lucide-react";
import { usePreferencesStore } from "@/lib/store/preferences-store";
import { RsvpButton } from "@/components/content/rsvp-button";
import { versesToHtml } from "@/lib/rsvp/verses";
import { cn } from "@/lib/utils";
import { mergeHighlightRange } from "@/lib/highlight-merge";
import { notify } from "@/components/ui/toaster";
import { useWakeLock } from "@/hooks/use-wake-lock";
import { SidebarToggleButton } from "@/components/layout/sidebar-toggle-button";
import { UserMenuClient } from "@/components/layout/user-menu-client";
import { HistoryVaultButton } from "@/components/layout/history-vault-button";
import { useNavigationHistoryStore } from "@/lib/store/navigation-history-store";
import { loadBibleChapterVerses } from "@/lib/offline/bible-offline";
import { primaryBibleMarkIdentity } from "@/lib/bible/mark-identity";
import { useBibleLibrary } from "@/hooks/use-bible-library";
import { NoBibleNotice } from "./no-bible-notice";
import { BibleLibraryVault } from "./bible-library-vault";
import {
  listBibleBooks,
  getBibleChapterCount,
  listBibleAppendixHeaders,
  type BibleBook,
  type BibleVerseRow,
  type BibleAppendixHeader,
} from "@/app/(app)/bible-actions";
import {
  getBibleChapterHighlights,
  createJwlibraryHighlight,
  deleteJwlibraryHighlight,
  type BibleVerseHighlight,
} from "@/app/(app)/jwlibrary-actions";
import { BIBLE_SEARCH_MIN_LENGTH } from "@/lib/bible/search-config";
import { refsOfPrintedMarkers } from "@/lib/bible/verse-markers";
import {
  useBibleCrossReferences,
  useChapterStudyContent,
  useBibleChapterVideos,
  useBibleResearchGuide,
} from "@/hooks/use-bible-study-data";
import { JW_MARKS_CHANGED_EVENT } from "@/lib/offline/jwlibrary-outbox";
import { JwlibraryHighlightDetail } from "./jwlibrary-highlight-detail";
import { BibleBookGrid } from "./bible-book-grid";
import { BibleChapterGrid } from "./bible-chapter-grid";
import { BibleChapterView } from "./bible-chapter-view";
import { BibleTabs, type BibleTab } from "./bible-tabs";
import { BibleMarkerDetail, type OpenBibleMarker } from "./bible-marker-detail";
import { BibleSearchInput } from "./bible-search-input";
import { BibleSearchResults } from "./bible-search-results";
import { BibleSearchDetailPanel, type BibleSearchDetail } from "./bible-search-detail-panel";
import {
  getNoteScriptureMentions,
  backfillNoteScriptureRefs,
  type NoteScriptureMention,
} from "@/app/(app)/note-scripture-actions";
import { BibleStudyPanel, type BibleStudyTab } from "./bible-study-panel";
import { BibleAppendixPage } from "./bible-appendix-surface";
import {
  GlobalPublicationReader,
  GLOBAL_PUBLICATION_LABELS,
  type GlobalPublicationSymbol,
} from "./global-publication-reader";
import { listGlobalPublicationSymbols } from "@/app/(app)/global-publications-actions";
import { JwpubChapterSkeleton } from "./jwpub-chapter-skeleton";
import type { PrefilledJwlibraryLocation } from "./jwlibrary-note-editor-vault";

interface BibleReaderProps {
  /** null when /bible was opened with no ?book=/?chapter= — starts on the book-grid screen instead of jumping straight to reading. */
  initialBookOrder: number | null;
  initialChapter: number | null;
  initialVerse?: number | null;
  /** From ?pub=/?doc= — a global publication's article to open straight away (an excerpt's "Abrir publicação" elsewhere in the app links here). */
  initialPublication?: { symbol: GlobalPublicationSymbol; documentId: number | null } | null;
  userEmail?: string;
}

type BibleScreen = "books" | "chapters" | "reading" | "search" | "appendix" | "publication";

interface BibleTopHeaderProps {
  title: string;
  onBack?: () => void;
  /** What the back arrow does on this screen — "Trocar de capítulo" while reading, "Sair da busca" on the results screen. */
  backLabel?: string;
  studyOpen?: boolean;
  onToggleStudy?: () => void;
  /** Notes floating beside their highlights — the button only shows where there is a chapter to read. */
  commentsOn?: boolean;
  onToggleComments?: () => void;
  /** Previous/next chapter — only where there is a chapter to turn from. */
  onPrevChapter?: () => void;
  onNextChapter?: () => void;
  prevDisabled?: boolean;
  nextDisabled?: boolean;
  /** Text the header's speed-reader button reads (HTML); no button when empty. */
  rsvpHtml?: string | null;
  userEmail?: string;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchSubmit: () => void;
  onSearchClear: () => void;
}

/**
 * The one sticky header row for all three /bible screens — BibleReader owns
 * this itself (SidebarToggleButton + UserMenuClient reused directly) instead
 * of the shared components/layout/header.tsx, because that component's
 * title is static per-page while this one changes with the current
 * book/chapter (and UserMenu, the version Header uses, is an async Server
 * Component that can't be rendered from inside a Client Component — hence
 * UserMenuClient + the email passed down from app/(app)/bible/page.tsx).
 * Previously this was a second bar stacked below the shared Header's own
 * "Bíblia" title, which is the redundant double-header this replaces.
 */
function BibleTopHeader({
  title,
  onBack,
  backLabel = "Trocar de capítulo",
  studyOpen,
  onToggleStudy,
  commentsOn,
  onToggleComments,
  onPrevChapter,
  onNextChapter,
  prevDisabled,
  nextDisabled,
  rsvpHtml,
  userEmail,
  searchQuery,
  onSearchQueryChange,
  onSearchSubmit,
  onSearchClear,
}: BibleTopHeaderProps) {
  const [libraryOpen, setLibraryOpen] = useState(false);
  return (
    // `relative` so the search field's mobile layout can cover this row rather
    // than push its contents around — see BibleSearchInput.
    <header className="@container sticky top-0 z-20 flex min-h-14 min-w-0 items-center gap-2 border-b border-border bg-background/85 px-4 pt-[env(safe-area-inset-top)] backdrop-blur-md sm:gap-3 sm:px-6 relative">
      <SidebarToggleButton />
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          aria-label={backLabel}
          className="shrink-0 rounded-full p-2 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
        </button>
      )}
      <h1 className="min-w-0 flex-1 truncate font-heading text-lg tracking-tight">{title}</h1>
      <div className="ml-auto flex items-center gap-1 sm:gap-2">
        {onPrevChapter && onNextChapter && (
          <div className="flex shrink-0 items-center">
            <button
              type="button"
              onClick={onPrevChapter}
              disabled={prevDisabled}
              aria-label="Capítulo anterior"
              title="Capítulo anterior"
              className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronLeft className="size-4" />
            </button>
            <button
              type="button"
              onClick={onNextChapter}
              disabled={nextDisabled}
              aria-label="Próximo capítulo"
              title="Próximo capítulo"
              className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
        )}
        <BibleSearchInput
          value={searchQuery}
          onChange={onSearchQueryChange}
          onSubmit={onSearchSubmit}
          onClear={onSearchClear}
        />
        <RsvpButton title={title} html={rsvpHtml} />
        <button
          type="button"
          onClick={() => setLibraryOpen(true)}
          aria-label="Bíblias"
          title="Bíblias"
          className="shrink-0 rounded-full p-2 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <Languages className="size-4" />
        </button>
        <BibleLibraryVault open={libraryOpen} onOpenChange={setLibraryOpen} />
        {onToggleComments && (
          <button
            type="button"
            onClick={onToggleComments}
            aria-label="Comentários"
            aria-pressed={commentsOn}
            title={commentsOn ? "Ocultar notas ao lado do texto" : "Mostrar notas ao lado do texto"}
            className={cn(
              "shrink-0 rounded-full p-2 transition-colors",
              commentsOn
                ? "bg-primary/[0.18] text-accent"
                : "text-muted-foreground hover:bg-secondary hover:text-foreground"
            )}
          >
            <MessageSquareText className="size-4" />
          </button>
        )}
        {onToggleStudy && (
          <button
            type="button"
            onClick={onToggleStudy}
            aria-label="Estudo"
            aria-pressed={studyOpen}
            className={cn(
              "shrink-0 rounded-full p-2 transition-colors",
              studyOpen
                ? "bg-primary/[0.18] text-accent"
                : "text-muted-foreground hover:bg-secondary hover:text-foreground"
            )}
          >
            <Layers className="size-4" />
          </button>
        )}
        <HistoryVaultButton />
        <UserMenuClient email={userEmail} />
      </div>
    </header>
  );
}

/**
 * `/bible`'s content — three full-page screens (book grid → chapter grid →
 * reading), matching the JW Library app's own Bible navigation rather than
 * a Vault/drawer picker. Only the reading screen is deep-linkable
 * (`?book=&chapter=&verse=`); moving between the three screens is local
 * state, not its own URL. Reading itself mirrors jwpub-reader.tsx closely
 * (chapter switching, highlighting, notes), reusing JwlibraryNoteEditorVault
 * for the actual editing. Unlike jwpub-reader.tsx, this reader has no
 * separate highlight/note panel — tapping a mark or a note's square opens it
 * inside the Estudo panel, in place of the tabs, with a back button.
 */
export function BibleReader(props: BibleReaderProps) {
  const { hasBible } = useBibleLibrary();
  // A new account has no Bible until it adds one.
  if (!hasBible) return <NoBibleNotice className="min-h-[60vh] justify-center" />;
  return <BibleReaderContent {...props} />;
}

function BibleReaderContent({
  initialBookOrder,
  initialChapter,
  initialVerse,
  initialPublication,
  userEmail,
}: BibleReaderProps) {
  const { primary } = useBibleLibrary();
  // The Bible every text below is read from (the wrapper above guarantees there is one).
  const bibleId = primary ?? undefined;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Long, hands-off reading — don't let the screen sleep mid-chapter.
  useWakeLock(true);

  const [books, setBooks] = useState<BibleBook[] | null>(null);
  useEffect(() => {
    void listBibleBooks(bibleId).then((result) => setBooks(result.books ?? []));
  }, [bibleId]);

  const [appendixHeaders, setAppendixHeaders] = useState<BibleAppendixHeader[] | null>(null);
  useEffect(() => {
    void listBibleAppendixHeaders(bibleId).then((result) => setAppendixHeaders(result.headers ?? []));
  }, [bibleId]);

  // Which appendix (by meps_document_id) the appendix page is showing —
  // opened either from the book-grid entry point or from a link inside a
  // study note / another appendix.
  const [openAppendixId, setOpenAppendixId] = useState<number | null>(null);

  // The shared publications (Perspicaz, the 2026 Guia de Pesquisa) the book
  // grid offers, once they've actually been imported (Configurações).
  const [importedPublications, setImportedPublications] = useState<GlobalPublicationSymbol[]>([]);
  useEffect(() => {
    void listGlobalPublicationSymbols().then(({ publications }) => {
      const symbols = new Set(publications.map((p) => p.symbol));
      setImportedPublications((["rsg", "it"] as const).filter((s) => symbols.has(s)));
    });
  }, []);
  const [publication, setPublication] = useState<{ symbol: GlobalPublicationSymbol; documentId: number | null } | null>(
    initialPublication ?? null
  );

  const [screen, setScreen] = useState<BibleScreen>(
    initialPublication ? "publication" : initialBookOrder !== null && initialChapter !== null ? "reading" : "books"
  );
  const [bookOrder, setBookOrder] = useState(initialBookOrder ?? 1);
  const [chapter, setChapter] = useState(initialChapter ?? 1);
  const [targetVerse, setTargetVerse] = useState<number | null>(initialVerse ?? null);
  const [chapterCount, setChapterCount] = useState<number | null>(null);
  // Which verse the study panel is scoped to; null means "the whole chapter".
  // Declared up here, not down with the rest of the panel state, because
  // enterReading below re-scopes it on every navigation and the React
  // Compiler refuses to memoize a callback that reads a binding declared
  // after it.
  const [selectedVerse, setSelectedVerse] = useState<number | null>(initialVerse ?? null);
  // Also declared up here rather than with the rest of the highlight/note
  // panel state below, for the same reason as selectedVerse above —
  // enterReading resets them on every chapter navigation.
  const [pendingNoteLocation, setPendingNoteLocation] = useState<PrefilledJwlibraryLocation | null>(null);
  // Id of the note the "new note" draft has created so far, to delete it from the panel.
  const [draftNoteId, setDraftNoteId] = useState<string | null>(null);
  // The highlight (with or without a note) open inside the Estudo panel.
  const [openHighlight, setOpenHighlight] = useState<{ id: string; text?: string } | null>(null);
  // The footnote symbol / reference letter tapped in the text, shown inside the Estudo panel.
  const [openMarker, setOpenMarker] = useState<OpenBibleMarker | null>(null);

  // --- Busca (header) ---
  //
  // `query` é o que está digitado; `submittedQuery` é o que a tela de
  // resultados realmente consulta, e só muda quando a pessoa pede a busca
  // (Enter ou o botão de pesquisar). Antes era um debounce de 350 ms por tecla,
  // que consultava palavras pela metade.
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  // O que um resultado da busca abriu na lateral (vídeo, artigo, trecho do Guia
  // ou documento do WOL). Some junto com a busca.
  const [searchDetail, setSearchDetail] = useState<BibleSearchDetail | null>(null);

  // Para onde voltar quando a busca é limpa — a tela em que a pessoa estava
  // antes de digitar, não sempre a grade de livros. Um ref, e não estado,
  // porque mudar isso nunca precisa provocar renderização por si só.
  const screenBeforeSearchRef = useRef<BibleScreen>("books");
  useEffect(() => {
    if (screen !== "search") screenBeforeSearchRef.current = screen;
  }, [screen]);

  const submitSearch = useCallback(() => {
    const trimmed = query.trim();
    if (trimmed.length < BIBLE_SEARCH_MIN_LENGTH) return;
    setSearchDetail(null);
    setSubmittedQuery(trimmed);
    setScreen("search");
  }, [query]);

  // Where "back" goes from an appendix or a publication page: the screen it
  // was opened from (the book grid, or the chapter being read when a study
  // note linked to an appendix). Opening one from inside another keeps the
  // original return point instead of bouncing between the two.
  const returnScreenRef = useRef<BibleScreen>("books");
  const leaveTo = useCallback(
    (next: BibleScreen) => {
      if (screen !== "appendix" && screen !== "publication" && screen !== "search") returnScreenRef.current = screen;
      setScreen(next);
    },
    [screen]
  );

  const openAppendix = useCallback(
    (mepsDocumentId: number) => {
      setOpenAppendixId(mepsDocumentId);
      leaveTo("appendix");
      window.scrollTo(0, 0);
    },
    [leaveTo]
  );

  const openPublication = useCallback(
    (symbol: GlobalPublicationSymbol, documentId: number | null = null) => {
      setPublication({ symbol, documentId });
      leaveTo("publication");
      window.scrollTo(0, 0);
    },
    [leaveTo]
  );

  const exitSearch = useCallback(() => {
    setSearchDetail(null);
    setSubmittedQuery("");
    setScreen(screenBeforeSearchRef.current);
  }, []);

  const currentBook = books?.find((b) => b.bookOrder === bookOrder) ?? null;
  const bookIndex = books?.findIndex((b) => b.bookOrder === bookOrder) ?? -1;

  useEffect(() => {
    // Reset before fetching, not just after — otherwise switching books
    // briefly shows the PREVIOUS book's chapter count (e.g. the chapter grid
    // flashing 50 buttons before snapping down to 10) instead of the
    // "carregando…" state bible-chapter-grid.tsx already has for `null`.
    queueMicrotask(() => setChapterCount(null));
    void getBibleChapterCount(bookOrder, bibleId).then((result) => setChapterCount(result.count ?? null));
  }, [bookOrder, bibleId]);

  function pickBook(order: number) {
    setBookOrder(order);
    setScreen("chapters");
  }

  const recordHistoryVisit = useNavigationHistoryStore((s) => s.recordVisit);

  const enterReading = useCallback(
    (nextBookOrder: number, nextChapter: number, verse?: number | null) => {
      setBookOrder(nextBookOrder);
      setChapter(nextChapter);
      setTargetVerse(verse ?? null);
      // The study panel is scoped to a verse of the CURRENT chapter, so any
      // navigation has to re-scope it: to the verse we are jumping to, or back
      // to the whole chapter when there isn't one.
      setSelectedVerse(verse ?? null);
      // A highlight/note panel left open from the previous chapter shouldn't
      // follow the reader into the new one showing stale content.
      setDraftNoteId(null);
      setOpenHighlight(null);
      setOpenMarker(null);
      setPendingNoteLocation(null);
      setScreen("reading");
      const params = new URLSearchParams(searchParams.toString());
      // Left over from arriving via ?pub=/?doc= — reading a chapter is a different screen now.
      params.delete("pub");
      params.delete("doc");
      params.set("book", String(nextBookOrder));
      params.set("chapter", String(nextChapter));
      if (verse) params.set("verse", String(verse));
      else params.delete("verse");
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });

      // Logged here rather than in a `screen`-watching effect: every real
      // navigation (chapter grid, prev/next, a cross-reference, a search
      // jump) funnels through this one function, so this is the single
      // place that's guaranteed to fire once per chapter actually opened —
      // an effect keyed on [screen, bookOrder, chapter] would also need to
      // special-case the initial deep-link load separately.
      const nextBookName = books?.find((b) => b.bookOrder === nextBookOrder)?.book;
      if (nextBookName) {
        recordHistoryVisit({
          id: `bible:${nextBookOrder}:${nextChapter}`,
          type: "bible",
          title: `${nextBookName} ${nextChapter}`,
          href: `/bible?book=${nextBookOrder}&chapter=${nextChapter}`,
        });
      }
    },
    [pathname, router, searchParams, books, recordHistoryVisit]
  );

  // The one case enterReading above doesn't cover: landing on /bible with
  // ?book=&chapter= already in the URL (a deep link, a bookmark, a reload)
  // starts straight on the reading screen without ever calling enterReading.
  // Runs once books have loaded (book name needed for the title) and only
  // while still on that initial chapter — enterReading takes over from here
  // for every navigation after this first one.
  const didRecordInitialVisit = useRef(false);
  useEffect(() => {
    if (didRecordInitialVisit.current || !books || screen !== "reading") return;
    didRecordInitialVisit.current = true;
    const bookName = books.find((b) => b.bookOrder === bookOrder)?.book;
    if (bookName) {
      recordHistoryVisit({
        id: `bible:${bookOrder}:${chapter}`,
        type: "bible",
        title: `${bookName} ${chapter}`,
        href: `/bible?book=${bookOrder}&chapter=${chapter}`,
      });
    }
  }, [books, screen, bookOrder, chapter, recordHistoryVisit]);

  async function goToPrevChapter() {
    if (chapter > 1) {
      enterReading(bookOrder, chapter - 1);
      return;
    }
    const prevBook = bookIndex > 0 && books ? books[bookIndex - 1] : null;
    if (!prevBook) return;
    const result = await getBibleChapterCount(prevBook.bookOrder, bibleId);
    enterReading(prevBook.bookOrder, result.count ?? 1);
  }

  function goToNextChapter() {
    if (chapterCount !== null && chapter < chapterCount) {
      enterReading(bookOrder, chapter + 1);
      return;
    }
    const nextBook = books && bookIndex !== -1 && bookIndex < books.length - 1 ? books[bookIndex + 1] : null;
    if (!nextBook) return;
    enterReading(nextBook.bookOrder, 1);
  }

  const isFirstChapter = bookIndex === 0 && chapter === 1;
  const isLastChapter =
    bookIndex !== -1 && books !== null && bookIndex === books.length - 1 && chapterCount !== null && chapter === chapterCount;

  const [verses, setVerses] = useState<BibleVerseRow[] | null>(null);
  const [isLoadingChapter, setIsLoadingChapter] = useState(false);

  // Verse cache, keyed "bookOrder-chapter" — filled by both the active-chapter
  // load below and the next-chapter prefetch right after it, same pattern as
  // JwpubReader's chapterHtmlCache: flipping forward while reading usually
  // hits the cache instead of a fresh round trip, and going back doesn't
  // refetch either.
  const chapterVerseCache = useRef(new Map<string, BibleVerseRow[]>());

  useEffect(() => {
    if (screen !== "reading") return;
    const key = `${bibleId}-${bookOrder}-${chapter}`;
    const cached = chapterVerseCache.current.get(key);
    if (cached) {
      setVerses(cached);
      setIsLoadingChapter(false);
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setIsLoadingChapter(true);
    });
    void loadBibleChapterVerses(bookOrder, chapter, bibleId).then((result) => {
      if (cancelled) return;
      const chapterVerses = result.verses ?? [];
      chapterVerseCache.current.set(key, chapterVerses);
      setVerses(chapterVerses);
      setIsLoadingChapter(false);
      if (result.error) notify.error("Não foi possível abrir o capítulo", result.error);
    });
    return () => {
      cancelled = true;
    };
  }, [screen, bookOrder, chapter, bibleId]);

  // Prefetches the next chapter's verses in the background as soon as the
  // current one settles — mirrors JwpubReader's next-chapter prefetch. Stays
  // within the current book; crossing into the next book also needs a fresh
  // chapterCount lookup, not worth prefetching speculatively here.
  useEffect(() => {
    if (screen !== "reading" || chapterCount === null || chapter >= chapterCount) return;
    const key = `${bibleId}-${bookOrder}-${chapter + 1}`;
    if (chapterVerseCache.current.has(key)) return;
    let cancelled = false;
    void loadBibleChapterVerses(bookOrder, chapter + 1, bibleId).then((result) => {
      if (!cancelled && result.verses) chapterVerseCache.current.set(key, result.verses);
    });
    return () => {
      cancelled = true;
    };
  }, [screen, bookOrder, chapter, chapterCount, bibleId]);

  const [highlights, setHighlights] = useState<BibleVerseHighlight[]>([]);
  // Verses marked on a Bible in another language: a dot, since those marks can't be placed on this text.
  const [otherLanguageVerses, setOtherLanguageVerses] = useState<Set<number>>(() => new Set());
  // Drop the previous chapter's highlights the moment the chapter changes —
  // they're keyed by verse number, so they'd otherwise paint onto the new
  // chapter's verses until its own fetch resolves. Adjusted during render
  // (not in the effect below) so there's no frame showing the stale marks.
  const highlightsChapterKey = `${bookOrder}:${chapter}`;
  const [seenHighlightsChapterKey, setSeenHighlightsChapterKey] = useState(highlightsChapterKey);
  if (seenHighlightsChapterKey !== highlightsChapterKey) {
    setSeenHighlightsChapterKey(highlightsChapterKey);
    setHighlights([]);
  }
  const refreshHighlights = useCallback(() => {
    void getBibleChapterHighlights(bookOrder, chapter, bibleId).then((result) => {
      if (!result.highlights) return;
      setHighlights(result.highlights);
      setOtherLanguageVerses(new Set(result.otherLanguageVerses ?? []));
    });
  }, [bookOrder, chapter, bibleId]);

  useEffect(() => {
    if (screen !== "reading") return;
    let cancelled = false;
    void getBibleChapterHighlights(bookOrder, chapter, bibleId).then((result) => {
      if (cancelled) return;
      setHighlights(result.highlights ?? []);
      setOtherLanguageVerses(new Set(result.otherLanguageVerses ?? []));
    });
    return () => {
      cancelled = true;
    };
  }, [screen, bookOrder, chapter, bibleId]);

  // The server turned a queued write down (or caught up): show what is really saved.
  useEffect(() => {
    window.addEventListener(JW_MARKS_CHANGED_EVENT, refreshHighlights);
    return () => window.removeEventListener(JW_MARKS_CHANGED_EVENT, refreshHighlights);
  }, [refreshHighlights]);

  // Footnotes + study notes for the whole chapter, in one request alongside
  // the verses. Fetching per chapter rather than per tapped verse means
  // opening the panel is instant and the in-text markers can be drawn
  // immediately — the worst chapter in the Bible is 92 footnotes (Salmo 119).
  // Served through the study cache (lib/cache/study-cache.ts): a chapter seen
  // before paints at once, then is quietly re-checked.
  const {
    footnotes,
    studyNotes,
    loading: isLoadingStudy,
  } = useChapterStudyContent({ bookOrder, chapter, enabled: screen === "reading", translationId: bibleId });

  // bible_footnotes stores `verse_id` (the global BibleVerseId) and no verse
  // number — there's no FK to embed through, so the mapping is done here with
  // the chapter's verses, which are already in memory, instead of paying for
  // a join server-side. See getChapterStudyContent.
  const verseNumberById = useMemo(
    () => new Map((verses ?? []).map((v) => [v.id, v.verse])),
    [verses]
  );

  const footnoteCountByVerse = useMemo(() => {
    const counts = new Map<number, number>();
    for (const footnote of footnotes) {
      const verse = verseNumberById.get(footnote.verseId);
      if (verse === null || verse === undefined) continue;
      counts.set(verse, (counts.get(verse) ?? 0) + 1);
    }
    return counts;
  }, [footnotes, verseNumberById]);

  const studyNoteVerses = useMemo(
    () => new Set(studyNotes.map((note) => note.verse).filter((v): v is number => v !== null)),
    [studyNotes]
  );

  // Study panel — hidden by default; while open, tapping/selecting any verse
  // (the same gesture that opens the highlight-color popup) re-scopes it to
  // that verse. While closed, no cross-reference/video/guide request is made.
  const [studyOpen, setStudyOpen] = useState(false);
  const showComments = usePreferencesStore((s) => s.showComments);
  const setShowComments = usePreferencesStore((s) => s.setShowComments);
  const [studyTab, setStudyTab] = useState<BibleStudyTab>("notas");

  const handleVerseSelected = useCallback((verse: number) => {
    // Moving on to a verse leaves whatever mark was open in the panel.
    setOpenHighlight(null);
    setOpenMarker(null);
    setSelectedVerse(verse);
  }, []);

  // The user's own notes that cite this chapter (the Pessoal tab). Keyed by
  // chapter so a slow response for the previous one can't show up under the
  // new one while its own fetch is still in flight.
  const mentionsKey = `${bookOrder}:${chapter}`;
  const [mentionsState, setMentionsState] = useState<{ key: string; list: NoteScriptureMention[] } | null>(null);
  const noteMentions = mentionsState?.key === mentionsKey ? mentionsState.list : [];
  const noteMentionsLoading = studyOpen && mentionsState?.key !== mentionsKey;
  const [mentionsVersion, setMentionsVersion] = useState(0);

  // Notes saved before the citation index existed get parsed here, a batch at
  // a time, the first time the Bible is opened — nothing for the user to run.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let previous = Infinity;
      for (;;) {
        const { remaining } = await backfillNoteScriptureRefs();
        if (cancelled) return;
        if (remaining === 0 || remaining >= previous) break;
        previous = remaining;
      }
      if (!cancelled && previous !== Infinity) setMentionsVersion((v) => v + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (screen !== "reading" || !studyOpen) return;
    let cancelled = false;
    void getNoteScriptureMentions(bookOrder, chapter).then((result) => {
      if (!cancelled) setMentionsState({ key: mentionsKey, list: result.mentions ?? [] });
    });
    return () => {
      cancelled = true;
    };
  }, [screen, studyOpen, bookOrder, chapter, mentionsKey, mentionsVersion]);

  const studyParams = { bookOrder, chapter, selectedVerse, enabled: studyOpen, translationId: bibleId };
  const { refs, refsLoading: isLoadingRefs, refsTruncated, refsSource, setRefsSource } =
    useBibleCrossReferences(studyParams);
  const { videos: panelVideos, videosLoading: isLoadingChapterVideos } = useBibleChapterVideos(studyParams);
  const {
    researchGuideEntries: panelResearchGuide,
    researchGuideExtracts,
    researchGuideLoading: isLoadingResearchGuide,
  } = useBibleResearchGuide(studyParams);

  const handleOpenMarker = useCallback((verse: number, marker: Omit<OpenBibleMarker, "verse">) => {
    setOpenHighlight(null);
    setPendingNoteLocation(null);
    setSelectedVerse(verse);
    setOpenMarker({ ...marker, verse });
    setStudyOpen(true);
  }, []);

  const handleOpenStudy = useCallback((verse: number, tab: BibleStudyTab) => {
    setOpenMarker(null);
    setOpenHighlight(null);
    setSelectedVerse(verse);
    setStudyTab(tab);
    setStudyOpen(true);
  }, []);

  function handleSelectReference(refBookOrder: number, refChapter: number, refVerse: number) {
    enterReading(refBookOrder, refChapter, refVerse);
  }

  // Footnotes carry a verse *id*; the panel groups and labels by verse
  // *number*, so the mapping happens once here. With no verse selected the
  // whole chapter goes through, which is the panel's default view.
  const panelFootnotes = useMemo(() => {
    const withVerse = footnotes.map((f) => ({ ...f, verse: verseNumberById.get(f.verseId) ?? null }));
    return selectedVerse === null ? withVerse : withVerse.filter((f) => f.verse === selectedVerse);
  }, [footnotes, verseNumberById, selectedVerse]);

  const panelStudyNotes = useMemo(
    () => (selectedVerse === null ? studyNotes : studyNotes.filter((n) => n.verse === selectedVerse)),
    [studyNotes, selectedVerse]
  );

  const handlePickVerseSpan = useCallback(
    (verse: number, startToken: number, endToken: number, selectedText?: string) => {
      setPendingNoteLocation({
        blockType: 2,
        blockIdentifier: verse,
        location: {
          bookNumber: bookOrder,
          chapterNumber: chapter,
          // This reader always presents the Study Bible experience (the
          // permanent "Estudo" panel with cross-references/notes/footnotes,
          // never a bare plain-NWT view) — so a note/highlight made here
          // should carry the same KeySymbol the real app writes for one made
          // in its own Study Bible screen ("nwtsty"), not a bare "Nota
          // geral" (which null previously produced unconditionally, mislabeling
          // every Bible note/highlight made in this app).
          ...primaryBibleMarkIdentity(),
          issueTagNumber: null,
          mepsDocumentId: null,
          track: null,
          locationType: 0,
        },
        label: `${currentBook?.book ?? ""} ${chapter}:${verse}`,
        tokenRange: { start: startToken, end: endToken },
        selectedText,
      });
      // The note is written in the Estudo panel, like an existing one is read there.
      setOpenHighlight(null);
      setDraftNoteId(null);
      setSelectedVerse(verse);
      setStudyOpen(true);
    },
    [bookOrder, chapter, currentBook]
  );

  // Selecting a span and tapping a color swatch directly creates a
  // "destaque puro" right away — no editor vault (see bible-chapter-view.tsx's
  // onCreateHighlight / jwpub-reader.tsx's mirrored handleCreateHighlight).
  // Drawn optimistically (temp `optimistic:` id) so the mark appears
  // instantly; refreshHighlights() afterward swaps it for the real row, or
  // it's rolled back on failure.
  const handleCreateHighlight = useCallback(
    (verse: number, startToken: number, endToken: number, colorIndex: number) => {
      // Overlapping marks in the same verse are merged into the new one, not stacked.
      const merged = mergeHighlightRange(
        highlights.filter((h) => h.verse === verse),
        startToken,
        endToken
      );
      startToken = merged.startToken;
      endToken = merged.endToken;
      const gone = new Set(merged.absorbedIds);
      for (const absorbedId of merged.absorbedIds) void deleteJwlibraryHighlight(absorbedId);

      const tempId = `optimistic:${crypto.randomUUID()}`;
      setHighlights((prev) => [
        ...prev.filter((h) => !gone.has(h.id)),
        { id: tempId, verse, colorIndex, startToken, endToken, note: null },
      ]);

      void createJwlibraryHighlight({
        blockType: 2,
        blockIdentifier: verse,
        location: {
          bookNumber: bookOrder,
          chapterNumber: chapter,
          ...primaryBibleMarkIdentity(),
          issueTagNumber: null,
          mepsDocumentId: null,
          track: null,
          locationType: 0,
        },
        colorIndex,
        startToken,
        endToken,
      }).then((result) => {
        if (result.error || !result.id) {
          setHighlights((prev) => prev.filter((h) => h.id !== tempId));
          notify.error("Não foi possível criar o destaque", result.error);
          return;
        }
        // See the identical comment in jwpub-reader.tsx's handleCreateHighlight
        // — patches the optimistic id in place instead of a second round trip.
        const realId = result.id;
        setHighlights((prev) => prev.map((h) => (h.id === tempId ? { ...h, id: realId } : h)));
      });
    },
    [bookOrder, chapter, highlights]
  );

  // A tap on a mark or a note's square opens it in the Estudo panel.
  const showHighlight = useCallback((id: string, verse: number, text?: string) => {
    setOpenHighlight({ id, text });
    setSelectedVerse(verse);
    setStudyOpen(true);
  }, []);

  const openHighlightMark = useCallback(
    (mark: BibleVerseHighlight & { text?: string }) => showHighlight(mark.id, mark.verse, mark.text),
    [showHighlight]
  );

  const handleViewHighlightNote = useCallback(
    (note: { id: string; verse: number }) => {
      const highlight = highlights.find((h) => h.note?.id === note.id);
      if (highlight) showHighlight(highlight.id, note.verse);
    },
    [highlights, showHighlight]
  );

  // Gone with its chapter or once deleted, which also closes the detail.
  const shown = openHighlight ? highlights.find((h) => h.id === openHighlight.id) : undefined;
  const shownNote = shown?.note
    ? { ...shown.note, userMarkId: shown.colorIndex !== null ? shown.id : null, colorIndex: shown.colorIndex }
    : null;

  // Marker id → printed letter, so the panel's reference list reads like the text ("b, c, d", not "a, b, c").
  const markerLetters = useMemo(() => {
    const letters = new Map<number, string>();
    for (const v of verses ?? []) for (const [, kind, letter, id] of v.markers ?? []) if (kind === "m") letters.set(id, letter);
    return letters;
  }, [verses]);

  const visibleRefs = useMemo(() => refsOfPrintedMarkers(refs, verses), [refs, verses]);

  const markerDetail =
    openMarker && books
      ? {
          title: `${currentBook?.book ?? ""} ${chapter}:${openMarker.verse}`,
          onBack: () => setOpenMarker(null),
          content: (
            <BibleMarkerDetail
              key={`${openMarker.kind}:${openMarker.id}`}
              marker={openMarker}
              bookOrder={bookOrder}
              chapter={chapter}
              books={books}
              footnote={footnotes.find((f) => f.index === openMarker.id)}
              onGo={handleSelectReference}
            />
          ),
        }
      : null;

  const highlightDetail = shown
    ? {
        title: shown.note ? "Nota" : "Destaque",
        onBack: () => setOpenHighlight(null),
        content: (
          <JwlibraryHighlightDetail
            // The mark's id, not the note's: that one appears on the first autosave and would remount the card mid-typing.
            key={shown.id}
            note={shownNote}
            highlightId={shown.colorIndex !== null ? shown.id : null}
            colorIndex={shown.colorIndex}
            highlightText={openHighlight?.text}
            onNoteSaved={(n) =>
              setHighlights((prev) =>
                prev.map((h) => (h.id === shown.id ? { ...h, note: { id: n.id, title: n.title, content: n.content } } : h))
              )}
            anchor={{
              blockType: 2,
              blockIdentifier: shown.verse,
              location: {
                bookNumber: bookOrder,
                chapterNumber: chapter,
                ...primaryBibleMarkIdentity(),
                issueTagNumber: null,
                mepsDocumentId: null,
                track: null,
                locationType: 0,
              },
            }}
            onColorChanged={(colorIndex) =>
              setHighlights((prev) => prev.map((h) => (h.id === shown.id ? { ...h, colorIndex } : h)))
            }
            onDeleted={() => {
              // Deleting a note leaves its highlight; a note with no highlight goes entirely.
              setHighlights((prev) =>
                prev.flatMap((h) => {
                  if (h.id !== shown.id) return [h];
                  return shown.note && h.colorIndex !== null ? [{ ...h, note: null }] : [];
                })
              );
              setOpenHighlight(null);
            }}
          />
        ),
      }
    : pendingNoteLocation
      ? {
          title: "Destaque",
          onBack: () => {
            setPendingNoteLocation(null);
            setDraftNoteId(null);
          },
          content: (
            <JwlibraryHighlightDetail
              note={null}
              highlightId={null}
              highlightText={pendingNoteLocation.selectedText}
              anchor={{
                blockType: 2,
                blockIdentifier: Number(pendingNoteLocation.blockIdentifier),
                location: pendingNoteLocation.location,
              }}
              onNoteSaved={(n) => {
                setDraftNoteId(n.id);
                const note = { id: n.id, title: n.title, content: n.content };
                setHighlights((prev) =>
                  prev.some((h) => h.note?.id === n.id)
                    ? prev.map((h) => (h.note?.id === n.id ? { ...h, note } : h))
                    : [
                        ...prev,
                        {
                          id: `note:${n.id}`,
                          verse: Number(pendingNoteLocation.blockIdentifier),
                          colorIndex: null,
                          startToken: pendingNoteLocation.tokenRange?.start ?? null,
                          endToken: pendingNoteLocation.tokenRange?.end ?? null,
                          note,
                        },
                      ]
                );
              }}
              onDeleted={() => {
                const id = draftNoteId;
                if (id) setHighlights((prev) => prev.filter((h) => h.note?.id !== id));
                setPendingNoteLocation(null);
                setDraftNoteId(null);
              }}
            />
          ),
        }
      : null;

  // Cada tela monta seu próprio cabeçalho, então estas quatro props de busca
  // vão para todas elas — juntas num objeto para não repetir a mesma lista em
  // quatro lugares e deixar uma delas para trás numa mudança futura.
  const searchHeaderProps = {
    searchQuery: query,
    onSearchQueryChange: setQuery,
    onSearchSubmit: submitSearch,
    onSearchClear: exitSearch,
  };

  if (screen === "search") {
    return (
      // Row, not column: BibleSearchDetailPanel is a flex sibling that
      // animates its own width to push the results aside.
      <div className="flex min-h-dvh w-full flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <BibleTopHeader
            title="Busca"
            onBack={exitSearch}
            backLabel="Sair da busca"
            userEmail={userEmail}
            {...searchHeaderProps}
          />
          <BibleSearchResults
            query={submittedQuery}
            onSelectVerse={(refBookOrder, refChapter, refVerse) => {
              setSearchDetail(null);
              enterReading(refBookOrder, refChapter, refVerse);
            }}
            onOpenDetail={setSearchDetail}
          />
        </div>
        <BibleSearchDetailPanel
          detail={searchDetail}
          onClose={() => setSearchDetail(null)}
          onSelectVerse={(refBookOrder, refChapter, refVerse) => {
            setSearchDetail(null);
            enterReading(refBookOrder, refChapter, refVerse);
          }}
        />
      </div>
    );
  }

  // The strip of tabs above the grid and the full-page appendix/publication screens. Appendices vary with the
  // Bible being read; Perspicaz and the Guia de Pesquisa are fixed, so they always come last.
  const bibleTabs: BibleTab[] = [
    { id: "books", label: "Livros" },
    ...(appendixHeaders ?? []).map((header) => ({ id: `appendix:${header.mepsDocumentId}`, label: `Apêndice ${header.letter}` })),
    ...importedPublications.map((symbol) => ({ id: `pub:${symbol}`, label: GLOBAL_PUBLICATION_LABELS[symbol] })),
  ];
  const activeBibleTab =
    screen === "appendix" ? `appendix:${openAppendixId}` : screen === "publication" ? `pub:${publication?.symbol}` : "books";
  const selectBibleTab = (id: string) => {
    if (id === "books") {
      setScreen("books");
      window.scrollTo(0, 0);
    } else if (id.startsWith("appendix:")) openAppendix(Number(id.slice("appendix:".length)));
    else if (id.startsWith("pub:")) openPublication(id.slice("pub:".length) as GlobalPublicationSymbol);
  };
  const bibleTabStrip = <BibleTabs tabs={bibleTabs} activeId={activeBibleTab} onSelect={selectBibleTab} />;

  if (screen === "appendix" && openAppendixId !== null) {
    return (
      <BibleAppendixPage
        key={openAppendixId}
        mepsDocumentId={openAppendixId}
        renderHeader={(title, rsvpHtml) => (
          <>
            <BibleTopHeader
              title={title ?? "Apêndice"}
              rsvpHtml={rsvpHtml}
              onBack={() => setScreen(returnScreenRef.current)}
              backLabel="Voltar"
              userEmail={userEmail}
              {...searchHeaderProps}
            />
            {bibleTabStrip}
          </>
        )}
        onOpenAppendix={openAppendix}
        onOpenBibleRef={(refBookOrder, refChapter, refVerse) => enterReading(refBookOrder, refChapter, refVerse)}
      />
    );
  }

  if (screen === "publication" && publication) {
    return (
      <GlobalPublicationReader
        key={publication.symbol}
        symbol={publication.symbol}
        documentId={publication.documentId}
        onOpenDocument={(documentId) => setPublication({ symbol: publication.symbol, documentId })}
        onOpenGlobalPublication={(symbol, documentId) => setPublication({ symbol, documentId })}
        onExit={() => setScreen(returnScreenRef.current)}
        onOpenBibleVerse={(refBookOrder, refChapter, refVerse) => enterReading(refBookOrder, refChapter, refVerse)}
        renderHeader={(title, onBack) => (
          <>
            <BibleTopHeader title={title} onBack={onBack} backLabel="Voltar" userEmail={userEmail} {...searchHeaderProps} />
            {bibleTabStrip}
          </>
        )}
      />
    );
  }

  if (screen === "books" || screen === "appendix" || screen === "publication") {
    return (
      <>
        <BibleTopHeader title="Bíblia" userEmail={userEmail} {...searchHeaderProps} />
        {bibleTabStrip}
        <BibleBookGrid books={books} onSelectBook={pickBook} />
      </>
    );
  }

  if (screen === "chapters") {
    return (
      <>
        <BibleTopHeader title="Bíblia" userEmail={userEmail} {...searchHeaderProps} />
        <BibleChapterGrid
          bookName={currentBook?.book ?? ""}
          bookOrder={bookOrder}
          chapterCount={chapterCount}
          onSelectChapter={(chapterNum) => enterReading(bookOrder, chapterNum)}
          onSelectSection={(chapterNum, verse) => enterReading(bookOrder, chapterNum, verse)}
          onBack={() => setScreen("books")}
        />
      </>
    );
  }

  return (
    <div className="flex min-h-dvh w-full flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <BibleTopHeader
          title={`${currentBook?.book ?? ""} ${chapter}`}
          rsvpHtml={versesToHtml(verses)}
          onBack={() => setScreen("chapters")}
          studyOpen={studyOpen}
          onToggleStudy={() => setStudyOpen((v) => !v)}
          commentsOn={showComments}
          onToggleComments={() => setShowComments(!showComments)}
          onPrevChapter={() => void goToPrevChapter()}
          onNextChapter={goToNextChapter}
          prevDisabled={isFirstChapter}
          nextDisabled={isLastChapter}
          userEmail={userEmail}
          {...searchHeaderProps}
        />

        <div
          className="flex-1 px-4 py-6 sm:px-6"
          onClick={(event) => {
            // Clears the verse focus on a click anywhere in the reading
            // column that isn't the verse text itself (or its highlight/note
            // markers, or the highlight-color popup) — BibleChapterView's own
            // click handler only covers clicks landing inside its tightly-fit
            // verses wrapper, which leaves the surrounding padding and the
            // area below a short chapter's last verse uncovered.
            const target = event.target as HTMLElement;
            if (!target.closest("[data-verse], [data-jwlibrary-note-id], [data-jwlibrary-usermark-id], [data-verse-ui]")) {
              setSelectedVerse(null);
            }
          }}
        >
          {isLoadingChapter ? (
            <JwpubChapterSkeleton />
          ) : (
            <BibleChapterView
              verses={verses ?? []}
              onPickVerseSpan={handlePickVerseSpan}
              onCreateHighlight={handleCreateHighlight}
              onVerseSelected={handleVerseSelected}
              highlights={highlights}
              otherLanguageVerses={otherLanguageVerses}
              onHighlightNote={handleViewHighlightNote}
              onHighlightMark={openHighlightMark}
              onBackgroundClick={() => setSelectedVerse(null)}
              targetVerse={targetVerse}
              selectedVerse={selectedVerse}
              footnoteCountByVerse={footnoteCountByVerse}
              studyNoteVerses={studyNoteVerses}
              onOpenStudy={handleOpenStudy}
              onOpenMarker={handleOpenMarker}
              showComments={showComments}
              commentLabel={(verse) => `${currentBook?.book ?? ""} ${chapter}:${verse}`.trim()}
            />
          )}
        </div>
      </div>

      <BibleStudyPanel
        onOpenGlobalPublication={(symbol, documentId) => {
          setStudyOpen(false);
          openPublication(symbol, documentId);
        }}
        open={studyOpen}
        onClose={() => {
          setStudyOpen(false);
          setOpenHighlight(null);
          setOpenMarker(null);
          setPendingNoteLocation(null);
          setDraftNoteId(null);
        }}
        detail={highlightDetail ?? markerDetail}
        markerLetters={markerLetters}
        tab={studyTab}
        onTabChange={setStudyTab}
        bookName={currentBook?.book ?? ""}
        bookOrder={currentBook?.bookOrder ?? null}
        chapter={chapter}
        selectedVerse={selectedVerse}
        onClearVerse={() => setSelectedVerse(null)}
        onSelectVerse={setSelectedVerse}
        refs={visibleRefs}
        refsLoading={isLoadingRefs}
        refsTruncated={refsTruncated}
        refsSource={refsSource}
        onChangeRefsSource={setRefsSource}
        books={books ?? []}
        onSelectReference={handleSelectReference}
        footnotes={panelFootnotes}
        studyNotes={panelStudyNotes}
        studyLoading={isLoadingStudy}
        onOpenBibleRef={enterReading}
        onOpenAppendix={openAppendix}
        videos={panelVideos}
        videosLoading={isLoadingChapterVideos}
        researchGuideEntries={panelResearchGuide}
        researchGuideExtracts={researchGuideExtracts}
        researchGuideLoading={isLoadingResearchGuide}
        noteMentions={noteMentions}
        noteMentionsLoading={noteMentionsLoading}
      />

    </div>
  );
}
