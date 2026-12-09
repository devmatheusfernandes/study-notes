/**
 * Resolving an in-note reference ("(mt 7:12)", "(th 2)", a video, a linked
 * note) to the content its side panel shows — plus the session cache in front
 * of it.
 *
 * Split out of components/content/note-reference-surface.tsx so the editor can
 * warm a reference before it's clicked (see `prefetchNoteReference`, wired to
 * hover in rich-text-editor.tsx) without importing the panel.
 *
 * Why a cache at all: every resolution here is a Server Action, and Next
 * dispatches Server Actions **one at a time per client** (see
 * node_modules/next/dist/docs/01-app/02-guides/server-actions.md, "Sequential
 * dispatch on the client"), each carrying its own `supabase.auth.getUser()`
 * round trip. Re-resolving a reference the user already opened therefore isn't
 * just a wasted query, it's a wasted slot in a queue that everything else in
 * the note is waiting behind.
 */

import { citedRangeOf } from "./cited-excerpt";
import { formatParagraphList, paragraphPids, parseParagraphList } from "./publication-paragraphs";
import { getStrongEntry } from "@/app/(app)/strong-actions";
import { parseStrongSnapshot, type StrongEntry } from "@/lib/strong/types";
import {
  getBibleChapterVerses,
  getBibleVerseRange,
  getBibleVerses,
  type BibleVerseRow,
} from "@/app/(app)/bible-actions";
import {
  getExtractsByNote,
  resolveJwpubReferences,
  resolveSharedReference,
  type SharedReferenceRequest,
  resolvePublicationChapterById,
  resolvePublicationReference,
} from "@/app/(app)/jwpub-actions";
import { loadChapter, loadExtracts } from "@/lib/offline/jwpub-data";
import type { JwpubExtractItem } from "@/components/content/jwpub-extract-surface";
import { getGlobalVideoById } from "@/app/(app)/global-video-actions";
import { referenceFromElement, referenceKey as baseReferenceKey, type NoteReference } from "@/lib/notes/note-reference";
import { getPrimaryBibleId } from "@/lib/bible/primary";
import { readOfflineBibleByIds, readOfflineBibleChapter, readOfflineBibleRange } from "@/lib/offline/bible-offline";

/** A publication chapter, in the shape JwpubReferenceSurface's `target` wants. */
export interface ResolvedPublicationTarget {
  noteId: string | null;
  publicationTitle: string;
  chapterTitle: string;
  documentId: number;
  mepsDocumentId?: number | null;
  /** For a page citation: the first cited paragraph, the cited range and the citation as typed. */
  pid?: string;
  citedRange?: [number, number] | null;
  query?: string;
}

/** A video, in the shape NoteVideoSurface's `video` wants. */
export interface ResolvedVideoTarget {
  videoId: string;
  title: string;
  videoUrl?: string;
  coverImage?: string;
  durationFormatted?: string;
  subtitlesUrl?: string;
}

export interface ResolvedReference {
  verses: BibleVerseRow[] | null;
  target: ResolvedPublicationTarget | null;
  html: string | null;
  video: ResolvedVideoTarget | null;
  /** A Strong dictionary entry. */
  strong: StrongEntry | null;
  /** Excerpts embedded in a .jwpub, for a pasted "extract" citation. */
  extracts: JwpubExtractItem[] | null;
  /** A pasted citation into a publication that isn't in the library — the panel offers "Baixar" for it. */
  unresolvedMepsDocumentId: number | null;
  /** The cited paragraph of that unresolved publication, so the WOL text can scroll to it. */
  unresolvedPid: string | null;
  /** Cited paragraphs saved in the note itself — shown instead of fetching, so they work offline. */
  unresolvedSnapshot: string | null;
  /** The citation as typed ("w24.01 32"), for the panel's subtitle. */
  unresolvedQuery: string | null;
  error: string | null;
}

/** What a Bible reference answers for an account with no Bible in its library. */
const NO_BIBLE_ERROR = "Nenhuma Bíblia adicionada. Adicione uma em Configurações.";

const EMPTY: ResolvedReference = {
  verses: null,
  target: null,
  html: null,
  video: null,
  strong: null,
  extracts: null,
  unresolvedMepsDocumentId: null,
  unresolvedPid: null,
  unresolvedSnapshot: null,
  unresolvedQuery: null,
  error: null,
};

/**
 * Module-level on purpose: it outlives the panel and is shared across every
 * note opened in the session.
 *
 * Only *successful* resolutions are stored. An error here is either transient
 * (offline, expired session) or something the user can fix without reloading
 * (uploading the publication the reference points at), so caching it would
 * leave the panel insisting a reference is broken after it stopped being.
 */
const cache = new Map<string, ResolvedReference>();

/** A Bible text depends on which Bible the user reads, so that is part of what a cached resolution is filed under. */
function referenceKey(reference: NoteReference): string {
  const key = baseReferenceKey(reference);
  return reference.kind === "bible" || reference.kind === "verses" ? `${key}@${getPrimaryBibleId() ?? "-"}` : key;
}

/** In-flight resolutions, so hover-prefetch and the click that follows it share one request instead of queueing two. */
const inFlight = new Map<string, Promise<ResolvedReference>>();

/** The cached resolution for a reference, or `undefined` if it hasn't been resolved yet. */
export function cachedNoteReference(reference: NoteReference | null): ResolvedReference | undefined {
  if (!reference || reference.kind === "note") return undefined;
  return cache.get(referenceKey(reference));
}

/**
 * The note shared WITH the user that's open right now (set by NoteEditor), or
 * null. Its references point at the owner's library, which the user can't
 * read — so anything their own library can't resolve is asked again through
 * that note (`resolveSharedReference`, which checks access and that the note
 * really cites it).
 */
let sharedNoteContextId: string | null = null;
export function setSharedReferenceContext(noteId: string | null) {
  sharedNoteContextId = noteId;
}
export function getSharedReferenceContext() {
  return sharedNoteContextId;
}

async function viaSharedNote(request: SharedReferenceRequest) {
  if (!sharedNoteContextId) return null;
  try {
    return await resolveSharedReference(sharedNoteContextId, request);
  } catch {
    return null; // offline — the caller reports its own miss
  }
}

async function fetchReference(reference: NoteReference): Promise<ResolvedReference> {
  if (reference.kind === "note") return EMPTY; // read straight from the notes store, never fetched

  if (reference.kind === "strong") {
    // The copy saved in the note answers at once, offline included.
    const saved = parseStrongSnapshot(reference.snapshot);
    if (saved) return { ...EMPTY, strong: saved };
    const result = await getStrongEntry(reference.strongId);
    return { ...EMPTY, strong: result.entry ?? null, error: result.error ?? null };
  }

  if (reference.kind === "bible" || reference.kind === "verses") {
    // The Bible the user reads; a new account has none until it adds one.
    if (getPrimaryBibleId() === null) return { ...EMPTY, error: NO_BIBLE_ERROR };
  }
  const bibleId = getPrimaryBibleId() ?? undefined;

  if (reference.kind === "bible" && reference.verses && reference.verses.length > 1) {
    // A list ("Salmo 12:1, 2, 5"): load the chapter and keep only the named verses.
    const wanted = new Set(reference.verses);
    const chapterRows =
      (await readOfflineBibleChapter(reference.bookOrder, reference.chapter, bibleId)) ??
      (await (async () => {
        const r = await getBibleChapterVerses(reference.bookOrder, reference.chapter, bibleId);
        return r.error ? r : r.verses ?? null;
      })());
    if (chapterRows && !Array.isArray(chapterRows)) {
      return { ...EMPTY, error: (chapterRows as { error?: string }).error ?? "Não foi possível carregar o versículo." };
    }
    const picked = ((chapterRows as typeof EMPTY.verses) ?? []) ?.filter((v) => v.verse !== null && wanted.has(v.verse));
    if (!picked || picked.length === 0) return { ...EMPTY, error: "Versículo não encontrado." };
    return { ...EMPTY, verses: picked };
  }

  if (reference.kind === "bible") {
    // Downloaded Bible → answer from the device, no Server Action, no queue.
    const local =
      reference.startVerse === null
        ? await readOfflineBibleChapter(reference.bookOrder, reference.chapter, bibleId)
        : await readOfflineBibleRange(reference.bookOrder, reference.chapter, reference.startVerse, reference.endVerse, bibleId);
    if (local) return { ...EMPTY, verses: local };

    const result =
      reference.startVerse === null
        ? await getBibleChapterVerses(reference.bookOrder, reference.chapter, bibleId)
        : await getBibleVerseRange(reference.bookOrder, reference.chapter, reference.startVerse, reference.endVerse, bibleId);
    return { ...EMPTY, verses: result.verses ?? null, error: result.error ?? null };
  }

  if (reference.kind === "verses") {
    const local = await readOfflineBibleByIds(reference.firstVerseId, reference.lastVerseId, bibleId);
    if (local) return { ...EMPTY, verses: local };
    const result = await getBibleVerses(reference.firstVerseId, reference.lastVerseId, bibleId);
    return { ...EMPTY, verses: result.verses ?? null, error: result.error ?? null };
  }

  if (reference.kind === "extract") {
    let result = await loadExtracts(reference.publicationId, reference.extractIds);
    // The publication was reprocessed since the citation was pasted: its old
    // id is gone, so look it up again through the note it belongs to.
    if (!result.error && (result.extracts?.length ?? 0) === 0 && reference.pubNoteId) {
      try {
        result = await getExtractsByNote(reference.pubNoteId, reference.extractIds);
      } catch {
        return { ...EMPTY, error: "Sem conexão para carregar esta referência." };
      }
    }
    if (result.error || (result.extracts?.length ?? 0) === 0) {
      const shared = await viaSharedNote({
        kind: "extract",
        publicationId: reference.publicationId,
        pubNoteId: reference.pubNoteId,
        extractIds: reference.extractIds,
      });
      if (shared?.extracts && shared.extracts.length > 0) return { ...EMPTY, extracts: shared.extracts };
    }
    if (result.error) return { ...EMPTY, error: result.error };
    // An empty answer is a miss, not a result: reported as an error so it is
    // never cached (the publication may be re-imported a moment later).
    if ((result.extracts?.length ?? 0) === 0) {
      return { ...EMPTY, error: "Trecho não encontrado. Reimporte a publicação e copie de novo." };
    }
    return { ...EMPTY, extracts: result.extracts ?? [] };
  }

  if (reference.kind === "pubref") {
    const unresolved = {
      ...EMPTY,
      unresolvedMepsDocumentId: reference.mepsDocumentId,
      unresolvedPid: reference.pid ?? null,
      unresolvedSnapshot: reference.snapshot ?? null,
      unresolvedQuery: reference.query ?? null,
    };
    let hit;
    try {
      hit = (await resolveJwpubReferences([reference.mepsDocumentId])).resolved[0];
    } catch (error) {
      // Offline: the copy saved in the note is still readable.
      if (reference.snapshot) return unresolved;
      throw error;
    }
    // Not in the library: a note shared with the user may cite the owner's copy.
    if (!hit) {
      const shared = await viaSharedNote({ kind: "pubref", mepsDocumentId: reference.mepsDocumentId });
      if (shared?.chapter) {
        return {
          ...EMPTY,
          target: {
            noteId: null,
            publicationTitle: shared.chapter.publicationTitle,
            chapterTitle: shared.chapter.chapterTitle,
            documentId: shared.chapter.documentId,
            mepsDocumentId: reference.mepsDocumentId,
            pid: reference.pid,
            citedRange: citedRangeOf(reference.snapshot),
            query: reference.query,
          },
          html: shared.chapter.html,
        };
      }
    }
    // Still not found: not an error and not cached (see below) — the panel
    // offers a download, after which a click resolves for real.
    if (!hit) return unresolved;
    const html = hit.contentHtml ?? (await loadChapter(hit.publicationId, hit.documentId)).html ?? null;
    if (html === null) return { ...EMPTY, error: "Não foi possível carregar o trecho." };
    return {
      ...EMPTY,
      target: {
        noteId: hit.noteId,
        publicationTitle: hit.publicationTitle,
        chapterTitle: hit.chapterTitle,
        documentId: hit.documentId,
        mepsDocumentId: hit.mepsDocumentId,
        pid: reference.pid,
        citedRange: citedRangeOf(reference.snapshot),
        query: reference.query,
      },
      html,
    };
  }

  if (reference.kind === "video") {
    const row = await getGlobalVideoById(reference.videoId);
    if (!row) return { ...EMPTY, error: "Vídeo não encontrado." };
    return {
      ...EMPTY,
      video: {
        videoId: row.id,
        title: row.title,
        videoUrl: row.video_url ?? undefined,
        coverImage: row.cover_image ?? undefined,
        durationFormatted: row.duration_formatted ?? undefined,
        subtitlesUrl: row.subtitles_url ?? undefined,
      },
    };
  }

  // The cited paragraphs of whichever chapter answers, shown alone in the panel.
  const cited = (html: string) => {
    const refs = reference.paragraphs ? parseParagraphList(reference.paragraphs) : null;
    if (!refs) return {};
    const citedPids = paragraphPids(html, refs);
    return {
      citedPids,
      pid: citedPids.length > 0 ? String(citedPids[0]) : undefined,
      query: `${reference.chapter === null ? "" : `cap. ${reference.chapter}, `}par. ${formatParagraphList(refs, ", ")}`,
    };
  };

  const { reference: resolved, error } =
    reference.documentId !== undefined && reference.publicationId
      ? await resolvePublicationChapterById(reference.publicationId, reference.documentId, !!reference.isGlobal)
      : await resolvePublicationReference(reference.symbol, reference.chapter, !!reference.paragraphs);

  if (!resolved) {
    const shared =
      reference.documentId !== undefined && reference.publicationId && !reference.isGlobal
        ? await viaSharedNote({ kind: "chapter", publicationId: reference.publicationId, documentId: reference.documentId })
        : await viaSharedNote({ kind: "symbol", symbol: reference.symbol, chapter: reference.chapter });
    if (shared?.chapter) {
      return {
        ...EMPTY,
        target: {
          noteId: null,
          publicationTitle: shared.chapter.publicationTitle,
          chapterTitle: shared.chapter.chapterTitle,
          documentId: shared.chapter.documentId,
          ...cited(shared.chapter.html),
        },
        html: shared.chapter.html,
      };
    }
    return { ...EMPTY, error: error ?? "Referência não encontrada." };
  }

  return {
    ...EMPTY,
    target: {
      noteId: resolved.noteId,
      publicationTitle: resolved.publicationTitle,
      chapterTitle: resolved.chapterTitle,
      documentId: resolved.documentId,
      ...cited(resolved.html),
    },
    html: resolved.html,
  };
}

/**
 * Resolves a reference, going through the cache and de-duplicating concurrent
 * callers. Rejections propagate (offline) rather than being cached as an
 * error, so the next click retries.
 */
export function resolveNoteReference(reference: NoteReference): Promise<ResolvedReference> {
  const key = referenceKey(reference);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);

  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = fetchReference(reference)
    .then((resolved) => {
      if (resolved.error === null && resolved.unresolvedMepsDocumentId === null) cache.set(key, resolved);
      return resolved;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, request);
  return request;
}

/**
 * Warms a reference without caring about the result — called on hover, so the
 * click that follows finds it in the cache and paints immediately. Swallows
 * failures: a prefetch that can't reach the server (offline) must never
 * surface anything, the click itself will report it.
 */
export function prefetchNoteReference(reference: NoteReference): void {
  if (reference.kind === "note") return;
  void resolveNoteReference(reference).catch(() => {});
}

/** Most references warmed per pass — each is a Server Action, and those queue one at a time behind the note's own saves. */
const WARM_LIMIT = 12;

/**
 * Resolves, ahead of any click, the citations pasted from a .jwpub reader that
 * a note body contains (extracts, scripture ids, publication pointers). Run
 * once the note is open and after edits settle: by the time one is clicked its
 * content is already in the cache and the panel paints in the same frame.
 *
 * One at a time, and never throws. Anything already cached or in flight is a
 * no-op, so calling this repeatedly is cheap. Typed "(mt 7:12)" references are
 * left to the hover prefetch — they're plentiful and cheap to fetch on demand.
 */
export async function warmPastedReferences(root: HTMLElement): Promise<void> {
  const elements = root.querySelectorAll("[data-note-ref=extract], [data-note-ref=verses], [data-note-ref=pubref]");
  const seen = new Set<string>();
  const pending: NoteReference[] = [];
  for (const element of elements) {
    const reference = referenceFromElement(element);
    if (!reference) continue;
    const key = referenceKey(reference);
    if (seen.has(key) || cache.has(key)) continue;
    seen.add(key);
    pending.push(reference);
    if (pending.length >= WARM_LIMIT) break;
  }
  for (const reference of pending) {
    try {
      await resolveNoteReference(reference);
    } catch {
      // offline or transient — the click itself reports it
    }
  }
}
