/**
 * In-note references: the "(mt 7:12)" / "(th 2)" the user types inside a note
 * body, and how that survives a round trip through `notes.body` HTML.
 *
 * Two kinds share one Tiptap mark (see lib/tiptap/note-reference-mark.ts):
 *   - `bible`       → resolved against public.bible_verses
 *   - `publication` → resolved against the caller's own ingested .jwpub files
 *
 * Parsing is synchronous and offline because it runs inside an input rule on
 * every closing parenthesis; the *resolution* (fetching the actual text) is
 * deferred to click time, so a reference to a publication uploaded later
 * starts working retroactively — the same dynamic-resolution reasoning as
 * resolveJwpubReferences in app/(app)/jwpub-actions.ts.
 */

import {
  BIBLE_BOOK_NAMES_PT,
  formatBibleReference,
  parseBibleReference,
  type ParsedBibleReference,
} from "@/lib/bible/parse-reference";
import { formatParagraphList, parseParagraphList } from "./publication-paragraphs";

export interface ParsedPublicationReference {
  kind: "publication";
  /** The .jwpub key symbol, lowercased — "th", "bt", "lff", "it-1". */
  symbol: string;
  /** Chapter/lesson number as written, or `null` for a bare "(th)" meaning the publication itself. */
  chapter: number | null;
  /** Paragraphs of that chapter, canonical form ("5,6,8-10,13.5") — see publication-paragraphs.ts. */
  paragraphs?: string;
  /**
   * Set only when the "@" menu resolved this to one exact chapter via a
   * title search (see searchNoteReferenceCandidates) — resolution then
   * fetches this id directly instead of matching `chapter` against a
   * chapter's title/position, which is what symbol+number references still
   * do. `publicationId` is required alongside it to avoid a second lookup by
   * symbol at resolve time.
   */
  documentId?: number;
  publicationId?: string;
  /** True when `documentId`/`publicationId` point into `global_publication_chapters` rather than the user's own `jwpub_chapters`. */
  isGlobal?: boolean;
}

export interface ParsedVideoReference {
  kind: "video";
  videoId: string;
  /** Chip label shown before the panel re-fetches the real title. */
  title: string;
}

export interface ParsedNoteReference {
  kind: "note";
  noteId: string;
  /** Chip label — unlike the other kinds, the panel doesn't re-fetch this from a server, so it's also what's shown if the note is later renamed. */
  title: string;
}

/**
 * A scripture pasted from a .jwpub reader. The publication only knows
 * `BibleVerseId`s (sequential, 0–31193 — not book/chapter/verse), so these are
 * kept as ids and resolved with a lookup by id at click time.
 */
export interface ParsedVerseIdsReference {
  kind: "verses";
  firstVerseId: number;
  lastVerseId: number;
}

/** A citation pasted from a .jwpub reader whose excerpt(s) live in that publication's own `jwpub_extracts`. */
export interface ParsedExtractReference {
  kind: "extract";
  publicationId: string;
  /** The note the publication was imported under — survives a reprocess, which gives the publication a new id. */
  pubNoteId?: string;
  extractIds: number[];
}

/** A citation pasted from a .jwpub reader that points at another publication by `MepsDocumentId`. */
export interface ParsedPubRefReference {
  kind: "pubref";
  mepsDocumentId: number;
  pid?: string;
  /** The cited paragraphs, saved with the chip (WOL lookups) so it opens offline without the publication. */
  snapshot?: string;
  /** The citation as typed ("w24.01 32"), shown under the panel title. */
  query?: string;
}

/** An entry of Strong's dictionary, picked from the "@" menu. */
export interface ParsedStrongReference {
  kind: "strong";
  /** "G26" / "H430". */
  strongId: string;
  /** The entry as JSON, saved with the chip so it opens offline. */
  snapshot?: string;
}

export type NoteReference =
  | ParsedStrongReference
  | ParsedBibleReference
  | ParsedVerseIdsReference
  | ParsedExtractReference
  | ParsedPubRefReference
  | ParsedPublicationReference
  | ParsedVideoReference
  | ParsedNoteReference;

/** The character that opens the reference menu — kept in one place since the editor inserts it literally when completing a "prefix" row. */
export const NOTE_REFERENCE_TRIGGER = "@";

/**
 * "th 2", "th cap. 2", "bt lição 5", "sfga-Ba 3", a bare "th", and with
 * paragraphs "sfg 1:5", "sfg 1:5, 6, 10, 13.5" or "sfg cap. 1 par. 5". A
 * publication that is one single document takes them with no chapter:
 * "s-27b §13", "s-27b par. 13".
 *
 * The connector words are optional noise people write naturally.
 */
const PUBLICATION_PATTERN =
  /^([a-z][a-z0-9]{0,7}(?:-[a-z0-9]{1,4}){0,2})(?:\s*(?:(?:cap\.?|cap[íi]tulo|li[çc][ãa]o|estudo|parte|artigo|se[çc][ãa]o)?\s*(\d{1,3})(?:\s*(?::|,?\s*(?:par[áa]grafos?|pars?\.|§§?))\s*(\d[\d\s,;.e–—-]*))?)?|(?:\s*,\s*|\s+)(?:par[áa]grafos?|pars?\.?|§§?)\s*(\d[\d\s,;.e–—-]*))$/i;

/** Brazilian editions carry a suffix nobody types: "S-27b-Ba" is cited as "S-27b". */
const REGION_SUFFIX = /-ba$/;

/** The library symbol a typed one names, or null. An exact match wins over the suffixed edition. */
export function matchPublicationSymbol(raw: string, knownSymbols: ReadonlySet<string>): string | null {
  const symbol = raw.toLowerCase();
  if (knownSymbols.has(symbol)) return symbol;
  return knownSymbols.has(`${symbol}-ba`) ? `${symbol}-ba` : null;
}

/** The symbol as a person writes it in a note. */
export const citationSymbol = (symbol: string) => symbol.replace(REGION_SUFFIX, "");

/**
 * A publication reference is only recognised when the symbol is actually in
 * `knownSymbols` (the caller's own library — see listPublicationSymbols).
 *
 * Without that check, ordinary prose in parentheses ("(ok 2)", "(nota 3)")
 * would get marked up as a reference that can never resolve. Requiring a real
 * publication means a chip appears only where clicking it will do something.
 */
export function parsePublicationReference(
  raw: string,
  knownSymbols: ReadonlySet<string>
): ParsedPublicationReference | null {
  const match = PUBLICATION_PATTERN.exec(raw.trim());
  if (!match) return null;

  const symbol = matchPublicationSymbol(match[1], knownSymbols);
  if (!symbol) return null;

  const chapter = match[2] ? Number(match[2]) : null;
  if (chapter !== null && (!Number.isFinite(chapter) || chapter < 1)) return null;

  const list = match[3] ?? match[4];
  if (!list) return { kind: "publication", symbol, chapter };
  const paragraphs = parseParagraphList(list);
  return paragraphs ? { kind: "publication", symbol, chapter, paragraphs: formatParagraphList(paragraphs) } : null;
}

/**
 * Bible first: a Bible book name always wins over a publication symbol that
 * happens to look the same, since the canon is the more likely intent and is
 * the same for every user (a publication symbol depends on what they uploaded).
 */
export function parseNoteReference(
  raw: string,
  knownSymbols: ReadonlySet<string> = new Set()
): NoteReference | null {
  return parseBibleReference(raw) ?? parsePublicationReference(raw, knownSymbols);
}

/** What the chip shows once resolved — publications keep the raw symbol until the panel knows the real title. */
export function formatNoteReference(ref: NoteReference): string {
  if (ref.kind === "bible") return formatBibleReference(ref);
  if (ref.kind === "video" || ref.kind === "note") return ref.title;
  if (ref.kind === "strong") return ref.strongId;
  if (ref.kind === "verses" || ref.kind === "extract" || ref.kind === "pubref") return "";
  return ref.chapter === null
    ? `${ref.symbol.toUpperCase()}${ref.paragraphs ? ` §${ref.paragraphs}` : ""}`
    : `${ref.symbol.toUpperCase()} ${ref.chapter}${ref.paragraphs ? `:${ref.paragraphs}` : ""}`;
}

/* ------------------------------------------------------------------ *
 * HTML round trip
 *
 * Stored as discrete `data-*` attributes rather than a JSON blob so the
 * markup stays readable/greppable and so anything that only reads the body as
 * text (card previews, vectorization) still sees the plain "(mt 7:12)" the
 * user typed.
 * ------------------------------------------------------------------ */

export const REFERENCE_ATTRIBUTE = "data-note-ref";

export type NoteReferenceAttributes = {
  kind: "bible" | "publication" | "video" | "note" | "verses" | "extract" | "pubref" | "strong" | null;
  bookOrder: number | null;
  chapter: number | null;
  startVerse: number | null;
  endVerse: number | null;
  /** Comma-joined explicit verse list ("1,2,5"), only for a list reference. */
  verses?: string | null;
  symbol: string | null;
  documentId: number | null;
  publicationId: string | null;
  isGlobal: boolean | null;
  videoId: string | null;
  linkedNoteId: string | null;
  // Pasted from a .jwpub reader — optional so the older kinds needn't spell them out.
  verseFirst?: number | null;
  verseLast?: number | null;
  extractIds?: string | null;
  pubNoteId?: string | null;
  mepsId?: number | null;
  pubrefPid?: string | null;
  pubrefSnapshot?: string | null;
  pubrefQuery?: string | null;
  strongId?: string | null;
  strongSnapshot?: string | null;
  paragraphs?: string | null;
};

/**
 * A saved snapshot rides inside an HTML attribute of the note body. Several
 * consumers of that body (search, vectorization, scripture indexing) strip tags
 * with a plain `<[^>]+>` regex, which a raw ">" inside an attribute would cut
 * short and leak the rest as text — so the markup is entity-escaped first, and
 * the attribute never contains a literal "<" or ">".
 */
const encodeSnapshot = (html: string) => html.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const decodeSnapshot = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export function referenceToAttributes(ref: NoteReference): NoteReferenceAttributes {
  const blank: NoteReferenceAttributes = {
    kind: null,
    bookOrder: null,
    chapter: null,
    startVerse: null,
    endVerse: null,
    symbol: null,
    documentId: null,
    publicationId: null,
    isGlobal: null,
    videoId: null,
    linkedNoteId: null,
  };
  if (ref.kind === "strong") {
    return {
      ...blank,
      kind: "strong",
      strongId: ref.strongId,
      strongSnapshot: ref.snapshot ? encodeSnapshot(ref.snapshot) : null,
    };
  }
  if (ref.kind === "verses") {
    return { ...blank, kind: "verses", verseFirst: ref.firstVerseId, verseLast: ref.lastVerseId };
  }
  if (ref.kind === "extract") {
    return { ...blank, kind: "extract", publicationId: ref.publicationId, extractIds: ref.extractIds.join(","), pubNoteId: ref.pubNoteId ?? null };
  }
  if (ref.kind === "pubref") {
    return {
      ...blank,
      kind: "pubref",
      mepsId: ref.mepsDocumentId,
      pubrefPid: ref.pid ?? null,
      pubrefSnapshot: ref.snapshot ? encodeSnapshot(ref.snapshot) : null,
      pubrefQuery: ref.query ?? null,
    };
  }
  if (ref.kind === "bible") {
    return {
      kind: "bible",
      bookOrder: ref.bookOrder,
      chapter: ref.chapter,
      startVerse: ref.startVerse,
      endVerse: ref.endVerse,
      verses: ref.verses && ref.verses.length > 1 ? ref.verses.join(",") : null,
      symbol: null,
      documentId: null,
      publicationId: null,
      isGlobal: null,
      videoId: null,
      linkedNoteId: null,
    };
  }
  if (ref.kind === "video") {
    return {
      kind: "video",
      bookOrder: null,
      chapter: null,
      startVerse: null,
      endVerse: null,
      symbol: null,
      documentId: null,
      publicationId: null,
      isGlobal: null,
      videoId: ref.videoId,
      linkedNoteId: null,
    };
  }
  if (ref.kind === "note") {
    return {
      kind: "note",
      bookOrder: null,
      chapter: null,
      startVerse: null,
      endVerse: null,
      symbol: null,
      documentId: null,
      publicationId: null,
      isGlobal: null,
      videoId: null,
      linkedNoteId: ref.noteId,
    };
  }
  return {
    kind: "publication",
    bookOrder: null,
    chapter: ref.chapter,
    paragraphs: ref.paragraphs ?? null,
    startVerse: null,
    endVerse: null,
    symbol: ref.symbol,
    documentId: ref.documentId ?? null,
    publicationId: ref.publicationId ?? null,
    isGlobal: ref.isGlobal ?? null,
    videoId: null,
    linkedNoteId: null,
  };
}

function listFromAttribute(raw: string | null): { verses?: number[] } {
  if (!raw) return {};
  const verses = raw.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return verses.length > 1 ? { verses } : {};
}

function toNumber(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * Rebuilds a reference from a rendered `<span data-note-ref="…">`. Returns
 * `null` for a malformed one (hand-edited HTML, a body written by an older
 * version) — the caller then just ignores the click instead of opening an
 * empty panel.
 */
export function referenceFromElement(element: Element): NoteReference | null {
  const kind = element.getAttribute(REFERENCE_ATTRIBUTE);

  if (kind === "bible") {
    const bookOrder = toNumber(element.getAttribute("data-ref-book"));
    const chapter = toNumber(element.getAttribute("data-ref-chapter"));
    if (bookOrder === null || chapter === null) return null;
    return {
      kind: "bible",
      bookOrder,
      // The panel re-labels itself from the rows it fetches, so the name
      // baked into the markup is only a fallback for the header.
      book: element.getAttribute("data-ref-book-name") ?? "",
      chapter,
      startVerse: toNumber(element.getAttribute("data-ref-verse")),
      endVerse: toNumber(element.getAttribute("data-ref-verse-end")),
      ...listFromAttribute(element.getAttribute("data-ref-verses")),
    };
  }

  if (kind === "publication") {
    const symbol = element.getAttribute("data-ref-symbol");
    if (!symbol) return null;
    const documentId = toNumber(element.getAttribute("data-ref-document-id"));
    const publicationId = element.getAttribute("data-ref-publication-id");
    return {
      kind: "publication",
      symbol: symbol.toLowerCase(),
      chapter: toNumber(element.getAttribute("data-ref-chapter")),
      documentId: documentId ?? undefined,
      publicationId: publicationId ?? undefined,
      paragraphs: element.getAttribute("data-ref-paragraphs") ?? undefined,
      isGlobal: element.getAttribute("data-ref-global") === "1",
    };
  }

  if (kind === "verses") {
    const verseFirst = toNumber(element.getAttribute("data-ref-verse-first"));
    const verseLast = toNumber(element.getAttribute("data-ref-verse-last"));
    if (verseFirst === null || verseLast === null) return null;
    return { kind: "verses", firstVerseId: verseFirst, lastVerseId: verseLast };
  }

  if (kind === "extract") {
    const publicationId = element.getAttribute("data-ref-publication-id");
    const extractIds = (element.getAttribute("data-ref-extract-ids") ?? "")
      .split(",")
      .map(Number)
      .filter((id) => Number.isFinite(id));
    if (!publicationId || extractIds.length === 0) return null;
    return {
      kind: "extract",
      publicationId,
      extractIds,
      pubNoteId: element.getAttribute("data-ref-pub-note") ?? undefined,
    };
  }

  if (kind === "pubref") {
    const mepsDocumentId = toNumber(element.getAttribute("data-ref-meps-id"));
    if (mepsDocumentId === null) return null;
    return {
      kind: "pubref",
      mepsDocumentId,
      pid: element.getAttribute("data-ref-pubref-pid") ?? undefined,
      query: element.getAttribute("data-ref-pubref-query") ?? undefined,
      snapshot: (() => {
        const raw = element.getAttribute("data-ref-pubref-snapshot");
        return raw ? decodeSnapshot(raw) : undefined;
      })(),
    };
  }

  if (kind === "strong") {
    const strongId = element.getAttribute("data-ref-strong");
    if (!strongId) return null;
    const raw = element.getAttribute("data-ref-strong-snapshot");
    return { kind: "strong", strongId, snapshot: raw ? decodeSnapshot(raw) : undefined };
  }

  if (kind === "video") {
    const videoId = element.getAttribute("data-ref-video-id");
    if (!videoId) return null;
    return { kind: "video", videoId, title: element.textContent?.trim() ?? "Vídeo" };
  }

  if (kind === "note") {
    const noteId = element.getAttribute("data-ref-note-id");
    if (!noteId) return null;
    return { kind: "note", noteId, title: element.textContent?.trim() ?? "Nota" };
  }

  return null;
}

/** Stable identity for a reference — lets the panel skip a refetch when the same chip is clicked twice. */
export function referenceKey(ref: NoteReference): string {
  if (ref.kind === "bible") {
    return `bible:${ref.bookOrder}:${ref.chapter}:${ref.startVerse ?? ""}:${ref.endVerse ?? ""}:${ref.verses?.join(",") ?? ""}`;
  }
  if (ref.kind === "video") return `video:${ref.videoId}`;
  if (ref.kind === "strong") return `strong:${ref.strongId}`;
  if (ref.kind === "note") return `note:${ref.noteId}`;
  if (ref.kind === "verses") return `verses:${ref.firstVerseId}-${ref.lastVerseId}`;
  if (ref.kind === "extract") return `extract:${ref.publicationId}:${ref.extractIds.join(",")}`;
  // The query tells "p. 631" from "p. 631-633", which start on the same paragraph.
  if (ref.kind === "pubref") return `pubref:${ref.mepsDocumentId}:${ref.pid ?? ""}:${ref.query ?? ""}`;
  return `pub:${ref.symbol}:${ref.chapter ?? ""}:${ref.documentId ?? ""}:${ref.paragraphs ?? ""}`;
}

/**
 * The exact attribute set the Tiptap mark stores. Shared by the two places a
 * reference can be created — the "(…)" input rule and the "/" menu — so both
 * produce identical markup.
 */
export function referenceToMarkAttributes(ref: NoteReference): Record<string, unknown> {
  return {
    ...referenceToAttributes(ref),
    bookName: ref.kind === "bible" ? BIBLE_BOOK_NAMES_PT[ref.bookOrder] ?? null : null,
  };
}
