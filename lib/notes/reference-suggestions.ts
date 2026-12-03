/**
 * Turns what the user has typed after "/" into the rows the reference menu
 * shows.
 *
 * Two row shapes, because naming a reference is two steps for anything but
 * the shortest abbreviation:
 *   - `insert` — the query already parses, so this row commits it.
 *   - `prefix` — the query names a book/publication but has no chapter yet,
 *     so this row completes the name and leaves the menu open to keep typing.
 */

import {
  BIBLE_BOOK_NAMES_PT,
  formatBibleReference,
  parseBibleReference,
} from "@/lib/bible/parse-reference";
import { BIBLE_BOOK_ABBREVIATIONS_PT } from "@/lib/bible/book-abbreviations";
import { citationSymbol, matchPublicationSymbol, parseNoteReference, type NoteReference } from "./note-reference";
import type { ChapterTitleHit, VideoTitleHit } from "@/app/(app)/note-reference-search-actions";
import type { WolHit } from "@/app/(app)/wol-lookup-actions";
import type { StrongEntry } from "@/lib/strong/types";
import type { GlossaryHit } from "@/app/(app)/glossary-actions";
import { parseGlossaryQuery } from "@/lib/glossary/query";

export interface PublicationOption {
  symbol: string;
  title: string;
}

/** One of the user's own notes, offered for "@" linking — see NoteReferenceSuggestions in note-editor.tsx. */
export interface NoteOption {
  id: string;
  title: string;
}

/** The async half of a search — chapter/article and video title hits, fetched via searchNoteReferenceCandidates. */
export interface ReferenceSearchResults {
  chapters: ChapterTitleHit[];
  videos: VideoTitleHit[];
  /** Publications not in the library, resolved through WOL (see wol-lookup-actions.ts) — filled by the editor, not by searchReferenceTitles. */
  wol?: WolHit[];
  /** Strong dictionary entries the query names — filled by the editor too. */
  strong?: StrongEntry[];
  /** Glossary terms for an "@gloss palavra" query — filled by the editor too. */
  glossary?: GlossaryHit[];
}

const EMPTY_SEARCH_RESULTS: ReferenceSearchResults = { chapters: [], videos: [] };

export type ReferenceSuggestionItem =
  | {
      type: "insert";
      label: string;
      hint: string;
      /** Literal text written into the note, parentheses included. */
      text: string;
      reference: NoteReference;
      /** Shown at the row's right in place of "inserir" — an issue's article names its issue and page ("w13 1/3 · p. 4"). */
      meta?: string;
    }
  | {
      type: "prefix";
      label: string;
      hint: string;
      /** Replaces the query and keeps the menu open, so the user types the chapter next. */
      text: string;
    };

const MAX_ITEMS = 7;

function formatVideoDate(ms: number): string {
  return new Date(ms).toLocaleDateString("pt-BR", { month: "short", year: "numeric" }).replace(" de ", " ");
}
/** An issue's whole table of contents is the answer there — the menu scrolls instead of cutting it. */
const MAX_ISSUE_ITEMS = 40;

function normalizeForSearch(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

/** The name part of a half-typed reference — "mt 7:1" is still the user naming Matthew. */
export function namePartOf(query: string): string {
  return query.replace(/[\d\s:.\-–—]+$/u, "").trim();
}

/**
 * True once the query names a known publication symbol followed by
 * whitespace — "it esdras", "it 202", or just "it " with nothing after it
 * yet. From that point on the menu should search only inside that one
 * publication (by title or number) instead of listing books/publications in
 * general: knowing whether "it 1:1" or "it 1" is the right shape for a given
 * publication isn't something users can be expected to remember, so once
 * they've named the publication the rest of what they type should just find
 * it.
 *
 * Deliberately checked against the raw query (not `.trim()`ed) — the
 * trailing space is what marks the symbol as committed rather than still
 * being typed; a bare "it" with no space yet still falls through to the
 * ordinary name-completion rows below, letting the user finish typing "it-1"
 * etc. first.
 */
export function publicationScopeOf(
  query: string,
  symbols: ReadonlySet<string>
): { symbol: string; rest: string } | null {
  const match = /^\s*([a-z][a-z0-9]{0,7}(?:-[a-z0-9]{1,4}){0,2})(\s+)([\s\S]*)$/i.exec(query);
  if (!match) return null;
  const symbol = matchPublicationSymbol(match[1], symbols);
  if (!symbol) return null;
  return { symbol, rest: match[3] };
}

export function buildReferenceSuggestions(
  query: string,
  publications: PublicationOption[],
  notes: NoteOption[] = [],
  search: ReferenceSearchResults = EMPTY_SEARCH_RESULTS
): ReferenceSuggestionItem[] {
  const items: ReferenceSuggestionItem[] = [];
  const trimmed = query.trim();
  const symbols = new Set(publications.map((p) => p.symbol));

  // A fully-formed query gets a commit row at the top, but the name rows stay
  // below it: "sal 23" parses, yet the user may still have meant to keep
  // typing "sal 23:1".
  const parsed = trimmed ? parseNoteReference(trimmed, symbols) : null;
  if (parsed) {
    if (parsed.kind === "bible") {
      items.push({
        type: "insert",
        label: formatBibleReference(parsed),
        hint: "Bíblia",
        text: `(${formatBibleReference(parsed)})`,
        reference: parsed,
      });
    } else if (parsed.kind === "publication" && (parsed.chapter !== null || parsed.paragraphs)) {
      // A bare symbol ("it", chapter null) deliberately gets no insert row
      // here — see the scope block below, which turns naming the publication
      // into "search inside it" instead of jumping straight to its first
      // chapter.
      const publication = publications.find((p) => p.symbol === parsed.symbol);
      const name = publication?.title ?? parsed.symbol.toUpperCase();
      const list = parsed.paragraphs?.replace(/,/g, ", ");
      const short = citationSymbol(parsed.symbol);
      items.push({
        type: "insert",
        label:
          parsed.chapter === null
            ? `${name} — par. ${list}`
            : `${name} — ${parsed.chapter}${list ? `, par. ${list}` : ""}`,
        hint: "Publicação",
        text:
          parsed.chapter === null
            ? `(${short} §${list})`
            : `(${short} ${parsed.chapter}${list ? `:${list}` : ""})`,
        reference: parsed,
      });
    }
  }

  // "@gloss palavra" asks for the glossary alone. A `pubref` reference: the
  // term opens in the ordinary reference panel, from the saved copy when offline.
  if (parseGlossaryQuery(query)) {
    return (search.glossary ?? []).slice(0, MAX_ITEMS).map((hit) => ({
      type: "insert",
      label: hit.title,
      hint: "Glossário",
      text: `(Glossário: ${hit.title.replace(/[()]/g, "")})`,
      reference: { kind: "pubref", mepsDocumentId: hit.mepsDocumentId, snapshot: hit.html, query: "Glossário" },
    }));
  }

  // Strong entries only come back for a number, an exact spelling or "strong …",
  // so they are precise enough to sit at the top.
  const strongOnly = /^\s*strong\s/i.test(query);
  for (const entry of search.strong ?? []) {
    if (items.length >= MAX_ITEMS) break;
    const name = entry.transliteration || entry.lemma;
    const gloss = (entry.definition ?? "").split("\n")[0].replace(/^\d[a-z0-9]*\)\s*/, "");
    items.push({
      type: "insert",
      label: `${name} — ${gloss || entry.lemma}`,
      hint: "Strong",
      text: `(${name.replace(/[()]/g, "")}, ${entry.id})`,
      reference: { kind: "strong", strongId: entry.id, snapshot: JSON.stringify(entry) },
      meta: entry.id,
    });
  }
  if (strongOnly) return items;

  // Publications the user hasn't downloaded, found through WOL ("w05 1/6 16",
  // "bh cap. 3", "Perspicaz Criação"). Reuses the `pubref` reference the .jwpub
  // citations already produce, so the chip/panel/"Baixar" flow is unchanged.
  // An issue named with no page ("w13 março") answers with its articles, each with the
  // page it starts on — those ARE the suggestions, so they aren't capped at 7 and the
  // generic name rows below (Bible books, publications) would only be noise.
  const wolHits = search.wol ?? [];
  const issueMode = wolHits.some((hit) => hit.issue !== undefined);
  for (const hit of wolHits) {
    if (items.length >= (issueMode ? MAX_ISSUE_ITEMS : MAX_ITEMS)) break;
    items.push({
      type: "insert",
      label: hit.title && hit.issue !== undefined ? hit.title : hit.label,
      hint: "WOL",
      text: `(${hit.label.replace(/[()]/g, "")})`,
      reference: { kind: "pubref", mepsDocumentId: hit.mepsDocumentId, pid: hit.pid, snapshot: hit.snapshot, query: hit.query },
      meta:
        hit.issue !== undefined ? [hit.issue, hit.page !== undefined ? `p. ${hit.page}` : null].filter(Boolean).join(" · ") : undefined,
    });
  }
  if (issueMode) return items.slice(0, MAX_ISSUE_ITEMS);

  // Once the query names a known publication followed by whitespace, every
  // remaining suggestion searches only inside that one publication by title —
  // the generic Bible-book/publication-name rows below would just be noise
  // once the user has already committed to which publication they mean.
  const scope = publicationScopeOf(query, symbols);
  if (scope) {
    const publicationTitle = publications.find((p) => p.symbol === scope.symbol)?.title;
    for (const chapter of search.chapters) {
      if (items.length >= MAX_ITEMS) break;
      items.push({
        type: "insert",
        label: chapter.chapterTitle,
        hint: "Publicação",
        text: `(${publicationTitle ?? chapter.publicationTitle} — ${chapter.chapterTitle})`,
        reference: {
          kind: "publication",
          symbol: chapter.symbol || scope.symbol,
          chapter: null,
          documentId: chapter.documentId,
          publicationId: chapter.publicationId,
          isGlobal: chapter.source === "global",
        },
      });
    }
    return items.slice(0, MAX_ITEMS);
  }

  const needle = normalizeForSearch(namePartOf(trimmed) || trimmed);

  // With nothing typed yet, the useful list is the user's own publications —
  // those are the names nobody remembers. All 66 Bible books would just be noise.
  if (!needle) {
    for (const publication of publications.slice(0, MAX_ITEMS)) {
      items.push({
        type: "prefix",
        label: publication.title || publication.symbol.toUpperCase(),
        hint: publication.symbol.toUpperCase(),
        text: `${publication.symbol} `,
      });
    }
    return items.slice(0, MAX_ITEMS);
  }

  for (let bookOrder = 1; bookOrder <= 66 && items.length < MAX_ITEMS; bookOrder += 1) {
    const name = BIBLE_BOOK_NAMES_PT[bookOrder];
    const abbreviation = BIBLE_BOOK_ABBREVIATIONS_PT[bookOrder] ?? "";
    const haystacks = [normalizeForSearch(name), normalizeForSearch(abbreviation)];
    if (!haystacks.some((h) => h.startsWith(needle) || h.replace(/\s+/g, "").startsWith(needle))) {
      continue;
    }
    // Skip the book the commit row above already covers.
    if (parsed?.kind === "bible" && parsed.bookOrder === bookOrder && parseBibleReference(trimmed)) {
      continue;
    }
    items.push({
      type: "prefix",
      label: name,
      hint: "Bíblia",
      text: `${name} `,
    });
  }

  for (const publication of publications) {
    if (items.length >= MAX_ITEMS) break;
    const haystacks = [normalizeForSearch(publication.symbol), normalizeForSearch(publication.title)];
    if (!haystacks.some((h) => h.startsWith(needle) || h.includes(needle))) continue;
    // The insert row above already covers a fully-numbered match ("it 202");
    // a bare symbol match ("it") still needs its prefix row so selecting it
    // enters the scoped search above instead of being silently dropped.
    if (parsed?.kind === "publication" && parsed.symbol === publication.symbol && (parsed.chapter !== null || parsed.paragraphs)) {
      continue;
    }
    items.push({
      type: "prefix",
      label: publication.title || publication.symbol.toUpperCase(),
      hint: publication.symbol.toUpperCase(),
      text: `${publication.symbol} `,
    });
  }

  // Own notes, matched by title — a ready-to-insert row (not "prefix"): a
  // note doesn't have a chapter/verse to keep typing after choosing it.
  for (const note of notes) {
    if (items.length >= MAX_ITEMS) break;
    const title = note.title.trim();
    if (!title) continue;
    const haystack = normalizeForSearch(title);
    if (!haystack.includes(needle)) continue;
    items.push({
      type: "insert",
      label: title,
      hint: "Nota",
      text: `(${title})`,
      reference: { kind: "note", noteId: note.id, title },
    });
  }

  // Title-search hits (chapters/articles by name, videos by name) — these
  // already name one exact document, so each is a ready-to-insert row rather
  // than a "keep typing" prefix, same as a fully-parsed "insert" row above.
  for (const chapter of search.chapters) {
    if (items.length >= MAX_ITEMS) break;
    items.push({
      type: "insert",
      label: `${chapter.chapterTitle} — ${chapter.publicationTitle}`,
      hint: "Publicação",
      text: `(${chapter.publicationTitle} — ${chapter.chapterTitle})`,
      reference: {
        kind: "publication",
        symbol: chapter.symbol || chapter.publicationTitle.toLowerCase(),
        chapter: null,
        documentId: chapter.documentId,
        publicationId: chapter.publicationId,
        isGlobal: chapter.source === "global",
      },
    });
  }

  for (const video of search.videos) {
    if (items.length >= MAX_ITEMS) break;
    items.push({
      type: "insert",
      label: video.title,
      hint: "Vídeo",
      text: `(${video.title})`,
      reference: { kind: "video", videoId: video.videoId, title: video.title },
      // Series share long titles — the date is what tells "Boletim … n.º 3" of 2024 from 2025's.
      meta: video.publishedAt ? formatVideoDate(video.publishedAt) : undefined,
    });
  }

  return items.slice(0, MAX_ITEMS);
}
