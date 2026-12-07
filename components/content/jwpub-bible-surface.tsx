"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  getBibleChapterVerses,
  getBibleVerseRange,
  listBibleBooks,
  type BibleBook,
  type BibleVerseRow,
} from "@/app/(app)/bible-actions";
import { verseRangeOf, type VerseRange } from "@/lib/bible/verse-scope";
import {
  useBibleCrossReferences,
  useBibleFootnotesAndStudyNotes,
  useBibleChapterVideos,
  useBibleResearchGuide,
} from "@/hooks/use-bible-study-data";
import { useResearchGuideReference } from "@/hooks/use-research-guide-reference";
import { useOpenPublicationSource } from "@/hooks/use-open-publication-source";
import { AppWindow, ChevronLeft } from "lucide-react";
import { useIsMobile } from "@/hooks/ui/use-device";
import { useFloatingWindowsStore } from "@/lib/store/floating-windows-store";
import { FloatingWindow } from "./floating-window";
import { RsvpButton } from "@/components/content/rsvp-button";
import { versesToHtml } from "@/lib/rsvp/verses";
import { JwpubSidePanel } from "./jwpub-side-panel";
import { BibleAppendixSurface } from "./bible-appendix-surface";
import { JwpubReferenceSurface } from "./jwpub-reference-surface";
import { JwpubExtractSurface } from "./jwpub-extract-surface";
import { BibleStudyTabs, type BibleStudyTab } from "./bible-study-panel";
import { BiblePassageText, type BiblePassageSpan } from "./bible-passage-text";
import { BibleNoteDraft } from "./bible-note-draft";
import { JwlibraryHighlightDetail } from "./jwlibrary-highlight-detail";
import { Button } from "@/components/ui/button";
import { useBiblePassageHighlights, type PassageHighlight } from "@/hooks/use-bible-passage-highlights";
import { useKeepScroll } from "@/hooks/use-keep-scroll";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  JwlibraryNoteEditorVault,
  type EditableJwlibraryNote,
  type PrefilledJwlibraryLocation,
} from "./jwlibrary-note-editor-vault";
import { BibleVerseSkeleton } from "./reference-surface-skeleton";

/** The Bible's 66 books never change within a session — see the effect that fills this for why it isn't just component state. */
let BIBLE_BOOKS_CACHE: BibleBook[] | null = null;

interface JwpubBibleSurfaceProps {
  open: boolean;
  verses: BibleVerseRow[] | null;
  isLoading: boolean;
  error: string | null;
  onClose: () => void;
  raiseKey?: number;
  /** Set when this instance IS a floating window (see FloatingWindowsHost) rather than the reader's side panel. */
  floating?: { id: string };
}

/** The same content, either as the reader's side panel or as a floating window. */
function SurfaceShell({
  floatingId,
  open,
  title,
  onClose,
  raiseKey,
  overlays,
  toolbar,
  onBack,
  headerActions,
  children,
}: {
  headerActions?: React.ReactNode;
  floatingId?: string;
  open: boolean;
  title: string;
  onClose: () => void;
  raiseKey?: number;
  overlays: React.ReactNode;
  /** Tab bar for the floating window; the side panel has its own inside BibleStudyTabs. */
  toolbar?: React.ReactNode;
  /** The side panel's header back button; a floating window draws its own in the body. */
  onBack?: () => void;
  children: React.ReactNode;
}) {
  if (floatingId) {
    return (
      <FloatingWindow id={floatingId} title={title} onClose={onClose} overlays={overlays} toolbar={toolbar}>
        {children}
      </FloatingWindow>
    );
  }
  // On desktop the panels the study tabs open cover this one's body (with a back arrow) instead of stacking.
  return (
    <JwpubSidePanel
      open={open}
      title={title}
      onClose={onClose}
      onBack={onBack}
      headerActions={headerActions}
      width={380}
      raiseKey={raiseKey}
      overlays={overlays}
    >
      {children}
    </JwpubSidePanel>
  );
}

function reference(verses: BibleVerseRow[]): string {
  const first = verses.find((v) => !v.isSuperscription) ?? verses[0];
  const last = verses[verses.length - 1];
  if (!first) return "";
  if (first.chapter === last.chapter && first.verse === last.verse) {
    return `${first.book} ${first.chapter}:${first.verse ?? ""}`;
  }
  if (first.chapter === last.chapter) {
    return `${first.book} ${first.chapter}:${first.verse ?? ""}-${last.verse ?? ""}`;
  }
  return `${first.book} ${first.chapter}:${first.verse ?? ""}–${last.chapter}:${last.verse ?? ""}`;
}

/** The single verse a range names, or `null` for a superscription-only or multi-verse range — mirrors BibleStudyPanel's "whole chapter vs one verse" scoping. */
function soleVerse(verses: BibleVerseRow[] | null): number | null {
  if (!verses) return null;
  const real = verses.filter((v) => !v.isSuperscription);
  return real.length === 1 ? real[0].verse : null;
}

function VerseText({
  verses,
  isLoading,
  error,
  highlights,
  hidden,
  onOpenHighlight,
  onCreateHighlight,
  onPickSpan,
  headerAction,
  hideHeader,
  focus,
}: {
  focus?: { chapter: number; from: number; to: number } | null;
  /** The panel header already shows the reference and its actions. */
  hideHeader?: boolean;
  /** Sits on the same row as the reference label, at its right edge. */
  headerAction?: React.ReactNode;
  verses: BibleVerseRow[] | null;
  isLoading: boolean;
  error: string | null;
  highlights: PassageHighlight[];
  hidden: boolean;
  onOpenHighlight: (highlight: PassageHighlight, text?: string) => void;
  onCreateHighlight: (spans: BiblePassageSpan[], colorIndex: number) => void;
  onPickSpan: (span: BiblePassageSpan, selectedText: string) => void;
}) {
  if (isLoading) {
    return <BibleVerseSkeleton />;
  }

  if (error || !verses || verses.length === 0) {
    return (
      <p className="text-[13.5px] text-muted-foreground">
        {error ?? "Referência bíblica não encontrada."}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {!hideHeader && (
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] tracking-[0.06em] text-accent">{reference(verses)}</span>
          <div className="flex items-center gap-1">
            <RsvpButton size="sm" title={reference(verses)} html={versesToHtml(verses)} />
            {headerAction}
          </div>
        </div>
      )}
      <BiblePassageText
        verses={verses}
        highlights={highlights}
        hidden={hidden}
        onOpenHighlight={onOpenHighlight}
        onCreateHighlight={onCreateHighlight}
        onPickSpan={onPickSpan}
        focus={focus}
      />
    </div>
  );
}

/**
 * A verse reference opened from inside a .jwpub publication (jwpub-reader.tsx)
 * or a plain note's Bible reference chip (note-reference-surface.tsx) — same
 * `JwpubSidePanel` shell as footnotes (Vault sheet on mobile, content-pushing
 * panel on desktop), showing the cited verse text (with the user's highlights
 * and a square for each note, which opens in place with a back button) PLUS the
 * study tabs `/bible`'s own "Estudo" panel has (see BibleStudyTabs in
 * bible-study-panel.tsx), so a citation can be explored without leaving the
 * publication.
 *
 * Fully self-contained: derives book/chapter/verse from the `verses` prop and
 * fetches everything else itself (highlights included), so no caller has to.
 * Clicking a cross-reference or appendix link inside the tabs re-targets this
 * same panel instead of requiring the host to know about it.
 */
export function JwpubBibleSurface({ open, verses, isLoading, error, onClose, raiseKey, floating }: JwpubBibleSurfaceProps) {
  // Floating windows are for screens with room for them: desktop and tablet.
  const canOpenWindow = !useIsMobile();
  const [displayVerses, setDisplayVerses] = useState<BibleVerseRow[] | null>(verses);
  const [displayLoading, setDisplayLoading] = useState(isLoading);
  const [displayError, setDisplayError] = useState<string | null>(error);
  const [tabSelectedVerse, setTabSelectedVerse] = useState<number | null>(soleVerse(verses));
  // A passage of several verses scopes the tabs to those verses, not the whole chapter.
  const [scopeRange, setScopeRange] = useState<VerseRange | null>(verseRangeOf(verses));
  const [studyTab, setStudyTab] = useState<BibleStudyTab>("notas");
  // A floating window shows ONE of: the passage or its study notes.
  const [windowTab, setWindowTab] = useState<"texto" | "notas" | "guia">("texto");
  const selectWindowTab = (next: "texto" | "notas" | "guia") => {
    setWindowTab(next);
    // Study data loads per tab (see visitedTabs below), so the shared tab follows the window's.
    if (next !== "texto") setStudyTab(next);
  };
  // The highlight tapped in the text, shown in place of everything else until "back".
  const [openHighlight, setOpenHighlight] = useState<{ id: string; text?: string } | null>(null);
  const {
    highlights,
    patch,
    refresh: refreshHighlights,
    upsert,
    createHighlights,
  } = useBiblePassageHighlights(displayVerses);
  // A note being written on a selection, also in place of everything else.
  const [draft, setDraft] = useState<{ span: BiblePassageSpan; text: string } | null>(null);
  const { ref: contentRef, save: saveScroll, restore: restoreScroll } = useKeepScroll<HTMLDivElement>();
  const [openAppendixId, setOpenAppendixId] = useState<number | null>(null);
  const [editingNote, setEditingNote] = useState<EditableJwlibraryNote | null>(null);
  const [pendingNoteLocation, setPendingNoteLocation] = useState<PrefilledJwlibraryLocation | null>(null);

  // Mirrors the parent's own fetch (a new reference clicked in the
  // publication/note) into local state — this effect never fires from an
  // in-panel navigation below, since that only touches local state, not
  // these props.
  useEffect(() => {
    // Deferred a tick — same pattern used throughout this codebase for
    // setState-in-effect (see bible-reader.tsx's identical comments) — rather
    // than set synchronously in the effect body.
    queueMicrotask(() => {
      setDisplayVerses(verses);
      setOpenHighlight(null);
      setDraft(null);
      setDisplayLoading(isLoading);
      setDisplayError(error);
      setTabSelectedVerse(soleVerse(verses));
      setScopeRange(verseRangeOf(verses));
    });
  }, [verses, isLoading, error]);

  const viewBookOrder = displayVerses?.[0]?.bookOrder ?? null;
  const viewChapter = displayVerses?.[0]?.chapter ?? null;
  const viewBookName = displayVerses?.[0]?.book ?? "";

  // The 66 book names, only used to label a cross-reference row.
  //
  // Two things matter about *when* this runs. It's cached module-wide
  // (BIBLE_BOOKS_CACHE) because the list is immutable — a second reference
  // opened in the same session must not spend a round trip on it. And it's
  // gated on the verse text having arrived, because child effects run before
  // parent effects in React: ungated, this fired from *inside* the panel
  // before note-reference-surface.tsx's own fetch had even been dispatched,
  // and since Next dispatches Server Actions one at a time per client (see
  // node_modules/next/dist/docs/01-app/02-guides/server-actions.md), the
  // verse the user actually asked for sat waiting behind a list of book
  // names. That alone doubled the perceived open time.
  const [books, setBooks] = useState<BibleBook[]>(BIBLE_BOOKS_CACHE ?? []);
  useEffect(() => {
    // The cache is read by this state's initializer, so reaching here means
    // it was still empty when the panel mounted.
    if (!open || viewBookOrder === null || books.length > 0) return;
    void listBibleBooks().then((result) => {
      BIBLE_BOOKS_CACHE = result.books ?? [];
      setBooks(BIBLE_BOOKS_CACHE);
    });
  }, [open, viewBookOrder, books.length]);

  /*
   * Study-tab data is fetched per tab, not all four at once.
   *
   * Cross-references, study notes + footnotes, videos and the Research Guide
   * used to load together the moment the panel had a chapter — five queued
   * Server Actions (the footnotes hook issues two) for four tabs, of which
   * exactly one is on screen. Because the dispatcher is sequential, tapping a
   * verse or switching tabs then had to wait behind all of them.
   *
   * `visitedTabs` is what keeps this from becoming a *slower* experience than
   * before: a tab stays enabled once visited, so coming back to it reads the
   * state it already has instead of refetching.
   */
  const [visitedTabs, setVisitedTabs] = useState<Set<BibleStudyTab>>(() => new Set([studyTab]));
  // Recorded during render, not from an effect: a passive effect can run
  // *after* the browser paints, which would show the newly opened tab's
  // "nothing here" empty state for a frame before its skeleton appeared.
  if (!visitedTabs.has(studyTab)) setVisitedTabs(new Set(visitedTabs).add(studyTab));
  const tabEnabled = (tab: BibleStudyTab) => open && viewBookOrder !== null && visitedTabs.has(tab);

  // Set while the whole chapter is shown in place of the passage: what was read before, to go back to.
  const [context, setContext] = useState<{
    previous: BibleVerseRow[];
    focus: { chapter: number; from: number; to: number } | null;
  } | null>(null);
  useEffect(() => {
    queueMicrotask(() => setContext(null));
  }, [verses]);

  const openContext = useCallback(() => {
    if (viewBookOrder === null || viewChapter === null || !displayVerses) return;
    const previous = displayVerses;
    const real = previous.filter((v) => !v.isSuperscription && v.verse !== null);
    const focus =
      real.length > 0 && real[0].chapter === real[real.length - 1].chapter
        ? { chapter: real[0].chapter, from: real[0].verse as number, to: real[real.length - 1].verse as number }
        : null;
    setDisplayLoading(true);
    void getBibleChapterVerses(viewBookOrder, viewChapter).then((result) => {
      if (result.verses) {
        setDisplayVerses(result.verses);
        setContext({ previous, focus });
        setDisplayError(null);
      } else {
        setDisplayError(result.error ?? "Não foi possível abrir o capítulo.");
      }
      setDisplayLoading(false);
      if (focus) {
        setTimeout(() => {
          contentRef.current
            ?.querySelector(`[data-verse="${focus.from}"]`)
            ?.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 80);
      }
    });
  }, [viewBookOrder, viewChapter, displayVerses, contentRef]);

  const closeContext = useCallback(() => {
    if (!context) return;
    setDisplayVerses(context.previous);
    setContext(null);
  }, [context]);

  const navigateToVerse = useCallback((bookOrder: number, chapter: number, verse: number) => {
    setContext(null);
    setOpenAppendixId(null);
    // Jumping to another verse (a cross reference) leaves the passage this was opened on.
    setScopeRange(null);
    setDisplayLoading(true);
    setDisplayError(null);
    setOpenHighlight(null);
    setDraft(null);
    void getBibleVerseRange(bookOrder, chapter, verse, verse).then((result) => {
      setDisplayVerses(result.verses ?? null);
      setDisplayError(result.error ?? null);
      setTabSelectedVerse(verse);
      setDisplayLoading(false);
    });
  }, []);

  const studyParams = {
    bookOrder: viewBookOrder,
    chapter: viewChapter,
    selectedVerse: tabSelectedVerse,
    verseRange: scopeRange,
  };
  const { refs, refsLoading, refsTruncated, refsSource, setRefsSource } = useBibleCrossReferences({
    ...studyParams,
    enabled: tabEnabled("notas") || tabEnabled("guia"),
  });
  // Notas is one tab now (study notes, footnotes and cross references), so it alone enables both hooks.
  const { footnotes, studyNotes, studyLoading } = useBibleFootnotesAndStudyNotes({
    ...studyParams,
    enabled: tabEnabled("notas"),
  });
  const { videos, videosLoading } = useBibleChapterVideos({ ...studyParams, enabled: tabEnabled("videos") });
  const { researchGuideEntries, researchGuideExtracts, researchGuideLoading } = useBibleResearchGuide({
    ...studyParams,
    enabled: tabEnabled("guia"),
  });

  const {
    referenceOpen,
    referenceRaiseKey,
    extractRaiseKey,
    referenceTarget,
    referenceHtml,
    isLoadingReference,
    unresolvedPubRef,
    closeReference,
    openPublicationRef,
    handlePublicationRefResolved,
    openExtractIds,
    openExtract: onOpenExtract,
    closeExtract,
  } = useResearchGuideReference(researchGuideEntries);
  // The open excerpt belongs to the passage it was opened from: its ids index that passage's Guia data, which
  // is reloaded when another text is read. Left open it found nothing ("Trecho não encontrado").
  const closeExtractRef = useRef(closeExtract);
  closeExtractRef.current = closeExtract;
  useEffect(() => {
    closeExtractRef.current();
  }, [displayVerses]);
  const { openSource, surfaceProps: sourceSurfaceProps } = useOpenPublicationSource();
  const openExtracts = (openExtractIds ?? [])
    .map((id) => researchGuideExtracts[id])
    .filter((extract) => extract !== undefined);

  // Derived, so a deleted highlight closes its own detail.
  const shown = openHighlight ? highlights.find((h) => h.id === openHighlight.id) : undefined;
  const shownNote = shown?.note
    ? { ...shown.note, userMarkId: shown.colorIndex !== null ? shown.id : null, colorIndex: shown.colorIndex }
    : null;

  const showHighlight = useCallback(
    (highlight: PassageHighlight, text?: string) => {
      saveScroll();
      setOpenHighlight({ id: highlight.id, text });
    },
    [saveScroll]
  );

  function closeHighlight() {
    setOpenHighlight(null);
    restoreScroll();
  }

  const startDraft = useCallback(
    (span: BiblePassageSpan, text: string) => {
      saveScroll();
      setDraft({ span, text });
    },
    [saveScroll]
  );

  function closeDraft() {
    setDraft(null);
    restoreScroll();
  }

  const covered = shown !== undefined || draft !== null;

  // Appendix / citation / excerpt panels the study tabs open. Beside the reader they are
  // the shared sidebar; inside a floating window they cover that window's body instead.
  const nested = (
    <>
      <BibleAppendixSurface
        mepsDocumentId={openAppendixId}
        onClose={() => setOpenAppendixId(null)}
        onOpenAppendix={setOpenAppendixId}
        onOpenBibleRef={navigateToVerse}
      />

      <JwpubReferenceSurface
        open={referenceOpen}
        raiseKey={referenceRaiseKey}
        target={referenceTarget}
        html={referenceHtml}
        isLoading={isLoadingReference}
        unresolvedMepsDocumentId={unresolvedPubRef}
        onResolved={handlePublicationRefResolved}
        onClose={closeReference}
      />

      <JwpubExtractSurface
        open={openExtractIds !== null}
        raiseKey={extractRaiseKey}
        extracts={openExtracts}
        onClose={closeExtract}
        onOpenSource={(mepsDocumentId) => {
          closeExtract();
          openSource(mepsDocumentId);
        }}
      />

      <JwpubReferenceSurface {...sourceSurfaceProps} />
    </>
  );

  const windowTabPill = (value: string) =>
    cn(
      "rounded-full",
      windowTab === value ? "data-active:bg-primary/[0.18] data-active:text-accent" : "bg-secondary text-muted-foreground"
    );
  const windowToolbar =
    floating && !covered ? (
      <div>
        <Tabs value={windowTab} onValueChange={(value) => selectWindowTab(value as "texto" | "notas" | "guia")}>
          <TabsList className="w-full justify-start gap-1.5 bg-transparent p-0 [&_[data-slot=tabs-trigger]]:flex-none [&_[data-slot=tabs-trigger]]:gap-1.5 [&_[data-slot=tabs-trigger]]:px-3">
            <TabsTrigger value="texto" className={windowTabPill("texto")}>
              Texto
            </TabsTrigger>
            <TabsTrigger value="notas" className={windowTabPill("notas")}>
              Notas
              {studyNotes.length + footnotes.length > 0 && (
                <span className="ml-1 font-mono text-[10px] text-accent">{studyNotes.length + footnotes.length}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="guia" className={windowTabPill("guia")}>
              Guia
              {refs.length + researchGuideEntries.length > 0 && (
                <span className="ml-1 font-mono text-[10px] text-accent">{refs.length + researchGuideEntries.length}</span>
              )}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
    ) : null;

  const canShowContext = context !== null || tabSelectedVerse !== null || scopeRange !== null;
  const panelTitle = displayVerses && displayVerses.length > 0 ? reference(displayVerses) || "Referência bíblica" : "Referência bíblica";
  const panelActions =
    !floating && !draft && !shown && displayVerses && displayVerses.length > 0 ? (
      <div className="flex shrink-0 items-center gap-0.5">
        {canShowContext && (
          <button
            type="button"
            onClick={context ? closeContext : openContext}
            title={context ? "Voltar ao versículo" : "Ler o capítulo inteiro deste versículo"}
            className="mr-0.5 rounded-full bg-secondary px-2.5 py-1 font-mono text-[10.5px] text-muted-foreground transition-colors hover:text-foreground"
          >
            {context ? "versículo" : "contexto"}
          </button>
        )}
        <RsvpButton size="sm" title={reference(displayVerses)} html={versesToHtml(displayVerses)} />
        {canOpenWindow && (
          <button
            type="button"
            onClick={() => useFloatingWindowsStore.getState().openBibleWindow({ verses: displayVerses })}
            className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            title="Abrir numa janela flutuante, que fica no lugar enquanto você rola o texto"
            aria-label="Abrir em janela"
          >
            <AppWindow className="size-4" />
          </button>
        )}
      </div>
    ) : undefined;

  const windowTitle = displayVerses && displayVerses.length > 0 ? reference(displayVerses) || "Referência bíblica" : "Referência bíblica";

  return (
    <>
      {/* Was 520 — sized to fit six un-shrunk tabs on one line. Now that the
          tab row scrolls horizontally instead (see BibleStudyTabs), the
          panel itself can go back to the reader's normal side-panel width. */}
      <SurfaceShell
        floatingId={floating?.id}
        open={open}
        title={floating ? windowTitle : draft ? "Nota" : shown ? (shown.note ? "Nota" : "Destaque") : panelTitle}
        headerActions={panelActions}
        onBack={draft ? closeDraft : shown ? closeHighlight : undefined}
        onClose={onClose}
        raiseKey={raiseKey}
        overlays={nested}
        toolbar={windowToolbar}
      >
        {draft && viewBookOrder !== null && (
          <div className="flex flex-col gap-3">
            {floating && (
              <Button variant="ghost" size="sm" leftIcon={<ChevronLeft />} onClick={closeDraft} className="-ml-2 self-start">
                Voltar ao texto
              </Button>
            )}
            <BibleNoteDraft
              bookOrder={viewBookOrder}
              span={draft.span}
              text={draft.text}
              onSaved={(highlight) => upsert(viewBookOrder, highlight)}
            />
          </div>
        )}
        {shown && !draft && (
          <div className="flex flex-col gap-3">
            {floating && (
              <Button variant="ghost" size="sm" leftIcon={<ChevronLeft />} onClick={closeHighlight} className="-ml-2 self-start">
                Voltar ao texto
              </Button>
            )}
            <JwlibraryHighlightDetail
              key={shown.note?.id ?? shown.id}
              note={shownNote}
              highlightId={shown.colorIndex !== null ? shown.id : null}
              colorIndex={shown.colorIndex}
              highlightText={openHighlight?.text}
              onEdit={() => setEditingNote(shownNote)}
              onAddNote={() => {
                if (viewBookOrder === null) return;
                setPendingNoteLocation({
                  blockType: 2,
                  blockIdentifier: shown.verse,
                  location: {
                    bookNumber: viewBookOrder,
                    chapterNumber: shown.chapter,
                    keySymbol: "nwtsty",
                    mepsLanguage: null,
                    issueTagNumber: null,
                    mepsDocumentId: null,
                    track: null,
                    locationType: 0,
                  },
                  label: `${viewBookName} ${shown.chapter}:${shown.verse}`,
                  existingUserMarkId: shown.id,
                  initialColorIndex: shown.colorIndex,
                });
              }}
              onColorChanged={(colorIndex) => patch(shown.id, (h) => ({ ...h, colorIndex }))}
              onDeleted={() => {
                // Deleting a note leaves its highlight; a note with no highlight goes entirely.
                patch(shown.id, (h) => (shown.note && h.colorIndex !== null ? { ...h, note: null } : null));
                closeHighlight();
              }}
            />
          </div>
        )}
        {/* Stays mounted under the detail, so going back finds it as it was. */}
        <div ref={contentRef} className={covered ? "hidden" : "flex flex-col gap-4"}>
          {(!floating || windowTab === "texto") && (
            <VerseText
              verses={displayVerses}
              isLoading={displayLoading}
              error={displayError}
              highlights={highlights}
              hidden={covered}
              onOpenHighlight={showHighlight}
              onCreateHighlight={(spans, colorIndex) => {
                if (viewBookOrder !== null) createHighlights(viewBookOrder, spans, colorIndex);
              }}
              onPickSpan={startDraft}
              hideHeader={!floating}
              focus={context?.focus}
            />
          )}

          {viewBookOrder !== null && viewChapter !== null && (!floating || windowTab !== "texto") && (
            <BibleStudyTabs
              hideTabBar={!!floating}
              bookName={viewBookName}
              chapter={viewChapter}
              selectedVerse={tabSelectedVerse}
              verseRange={scopeRange}
              // From one verse of a passage back to the passage; from the passage out to the whole chapter.
              hideScopeRow={!floating}
              onClearVerse={() => {
                if (tabSelectedVerse === null) setScopeRange(null);
                setTabSelectedVerse(null);
              }}
              onSelectVerse={setTabSelectedVerse}
              refs={refs}
              refsLoading={refsLoading}
              refsTruncated={refsTruncated}
              refsSource={refsSource}
              onChangeRefsSource={setRefsSource}
              books={books}
              onSelectReference={navigateToVerse}
              footnotes={footnotes}
              studyNotes={studyNotes}
              studyLoading={studyLoading}
              onOpenBibleRef={navigateToVerse}
              onOpenAppendix={setOpenAppendixId}
              videos={videos}
              videosLoading={videosLoading}
              researchGuideEntries={researchGuideEntries}
              researchGuideLoading={researchGuideLoading}
              researchGuideExtracts={researchGuideExtracts}
              onOpenPublicationRef={openPublicationRef}
              onOpenExtract={onOpenExtract}
              tab={studyTab}
              onTabChange={setStudyTab}
            />
          )}
        </div>
      </SurfaceShell>

      <JwlibraryNoteEditorVault
        open={editingNote !== null || pendingNoteLocation !== null}
        onOpenChange={(next) => {
          if (!next) {
            setEditingNote(null);
            setPendingNoteLocation(null);
          }
        }}
        note={editingNote}
        prefilledLocation={pendingNoteLocation}
        onSaved={() => {
          refreshHighlights();
          setEditingNote(null);
          setPendingNoteLocation(null);
        }}
        onHighlightColorChanged={(userMarkId, colorIndex) => patch(userMarkId, (h) => ({ ...h, colorIndex }))}
      />
    </>
  );
}
