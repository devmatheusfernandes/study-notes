/**
 * Turns the SQLite database inside a Study Bible `.jwpub` (nwtsty and its
 * siblings) into the rows `bible_verses`, `bible_footnotes`, `bible_study_notes`,
 * `bible_outline`, `bible_cross_references` and `bible_appendices` hold.
 *
 * Pure on purpose — no imports, no DOM, no crypto — so the same code runs in the
 * browser (the import card) and under plain Node (to check it against a real
 * file). Everything environment-specific comes in through `BibleDbSource`.
 *
 * Where each piece comes from (all verified against the real nwtsty_T/E files):
 *  - verses: the chapter's own HTML (`BibleChapter.Content`) — it is the only
 *    place that says WHERE the footnote symbols and the marginal-reference
 *    letters sit inside a verse. Verse ids are sequential per chapter
 *    (`FirstVerseId..LastVerseId`) in the order the verses appear.
 *  - footnotes: `Footnote` rows that belong to a verse.
 *  - study notes: `VerseCommentary` through `VerseCommentaryMap`, one row per
 *    verse (several comments on a verse are concatenated).
 *  - cross references: `BibleCitation` rows inside a chapter's citation range,
 *    grouped by (verse, SortPosition) — each group is one marginal letter, and
 *    the groups line up one-to-one, in order, with the letters in the HTML.
 *  - outline: `BibleOutlineEntry`.
 *  - appendices: `Document` rows of class 125 (section headers) and 14 (articles).
 */

export interface BibleDbSource {
  /** Runs a SELECT and returns its rows (values only). */
  rows(sql: string): unknown[][];
  /** Decrypts/inflates one `Content` BLOB to its HTML. */
  decode(blob: Uint8Array): Promise<string>;
}

export interface BibleHtmlPreparer {
  /** Same as `prepare`, for an appendix — the one place that may keep illustrations. */
  prepareAppendix(html: string, appendixMepsIds: Set<number>): string;
  /** Rewrites `jwpub://` links and sanitises — see lib/bible/import/study-html.ts. */
  prepare(html: string, appendixMepsIds: Set<number>): string;
  /** Plain title of an outline row (its deepest list item). */
  outlineTitle(html: string): string;
}

/** `[offset, kind, letter, id]` — see lib/bible/verse-markers.ts. */
export type ParsedMarker = [number, "f" | "m", string, number];

export interface ParsedVerse {
  id: number;
  book: string;
  bookOrder: number;
  chapter: number;
  verse: number | null;
  text: string;
  isSuperscription: boolean;
  markers: ParsedMarker[] | null;
}

export interface ParsedFootnote {
  id: number;
  verseId: number;
  bookOrder: number;
  chapter: number;
  index: number;
  contentHtml: string;
}

export interface ParsedStudyNote {
  id: number;
  verseId: number;
  bookOrder: number;
  chapter: number;
  verse: number | null;
  labelHtml: string | null;
  contentHtml: string;
}

export interface ParsedOutlineRow {
  id: number;
  parentId: number | null;
  level: number;
  bookOrder: number;
  beginChapter: number | null;
  beginVerse: number | null;
  endChapter: number | null;
  endVerse: number | null;
  title: string;
  contentHtml: string;
}

export interface ParsedCrossReference {
  bookOrder: number;
  chapter: number;
  verse: number | null;
  rank: number;
  refBookOrder: number;
  refChapter: number;
  refStartVerse: number | null;
  refEndVerse: number | null;
  marker: number;
}

export interface ParsedAppendix {
  id: number;
  mepsDocumentId: number;
  section: "header" | "article";
  letter: string;
  title: string;
  contentHtml: string;
}

export interface ParsedBible {
  verses: ParsedVerse[];
  footnotes: ParsedFootnote[];
  studyNotes: ParsedStudyNote[];
  outline: ParsedOutlineRow[];
  crossReferences: ParsedCrossReference[];
  appendices: ParsedAppendix[];
}

export type ParseProgress = (stage: string, fraction: number) => void;

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, (m) => ENTITIES[m])
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

/** `<span …>` that closes where it opens — returns the index just past its `</span>` and its inner HTML. */
function takeSpan(html: string, from: number): { inner: string; end: number } | null {
  const open = /<span\b[^>]*>/y;
  open.lastIndex = from;
  const first = open.exec(html);
  if (!first) return null;
  const innerStart = open.lastIndex;
  const tag = /<(\/?)span\b[^>]*>/g;
  tag.lastIndex = innerStart;
  let depth = 1;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return { inner: html.slice(innerStart, m.index), end: m.index + m[0].length };
  }
  return null;
}

/** Drops the verse/chapter numbers that open a verse (`<span data-vlid=…>`), however they nest. */
function stripVerseNumbers(html: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const found = html.indexOf("<span data-vlid=", at);
    if (found < 0) return out + html.slice(at);
    out += html.slice(at, found);
    const span = takeSpan(html, found);
    if (!span) return out + html.slice(found);
    at = span.end;
  }
}

interface Segment {
  text: string;
  markers: ParsedMarker[];
}

/**
 * One verse segment's inner HTML → text, with a `*` where a footnote symbol
 * stood and the marker list in reading order. Footnote and reference markers
 * are handled in a single pass so their order is the order of the page.
 */
function flattenSegment(rawInner: string): Segment {
  // The Hebrew-letter headings of acrostic psalms sit between verses, never in one.
  const inner = stripVerseNumbers(rawInner.replace(/<p [^>]*class="ss"[^>]*>[\s\S]*?<\/p>/g, ""));
  let out = "";
  const markers: ParsedMarker[] = [];
  const token =
    /<span data-(fn|m)id="(\d+)" class="(?:fn|m)[^"]*">(?:<span[^>]*><\/span>)*([^<]*)<span[^>]*><\/span><\/span>|<br\s*\/?>|<[^>]+>|[^<]+/g;

  const append = (chunk: string) => {
    for (const ch of chunk) {
      // Same normalisation the Portuguese text was stored with: runs of spaces collapse.
      if (ch === " " && out.endsWith(" ")) continue;
      out += ch;
    }
  };

  for (const m of inner.matchAll(token)) {
    if (m[1]) {
      if (m[1] === "fn") {
        markers.push([out.length, "f", m[3], Number(m[2])]);
        out += "*";
      } else {
        markers.push([out.length, "m", m[3], Number(m[2])]);
      }
    } else if (m[0].startsWith("<br")) {
      out += "\n";
    } else if (m[0].startsWith("<")) {
      // Any other tag, and the verse/chapter number span, add nothing.
    } else {
      append(decodeEntities(m[0]));
    }
  }
  return { text: out, markers };
}

/** Trims a segment's edges, moving its marker offsets with it. */
function trimSegment(segment: Segment): Segment {
  const lead = segment.text.length - segment.text.trimStart().length;
  const text = segment.text.trim();
  const markers = segment.markers.map(([offset, kind, letter, id]): ParsedMarker => {
    return [Math.min(Math.max(offset - lead, 0), text.length), kind, letter, id];
  });
  return { text, markers };
}

interface ChapterVerse {
  verse: number;
  segments: Segment[];
}

/** Every verse of a chapter's HTML, in order, each as its segments (poetry lines are separate segments). */
function readChapterVerses(html: string, bookNumber: number, chapterNumber: number): ChapterVerse[] {
  // The footnote bodies sit after the last verse.
  const body = html.split('<div class="groupFootnote">')[0];
  const verses: ChapterVerse[] = [];
  const start = new RegExp(`<span id="v${bookNumber}-${chapterNumber}-(\\d+)-\\d+" class="v">`, "g");
  for (let m = start.exec(body); m; m = start.exec(body)) {
    const span = takeSpan(body, m.index);
    if (!span) continue;
    const verse = Number(m[1]);
    const segment = trimSegment(flattenSegment(span.inner));
    const last = verses[verses.length - 1];
    if (last && last.verse === verse) last.segments.push(segment);
    else verses.push({ verse, segments: [segment] });
    start.lastIndex = span.end;
  }
  return verses;
}

/** Joins a verse's segments with a newline, shifting each one's markers into the joined text. */
function joinSegments(segments: Segment[]): Segment {
  let text = "";
  const markers: ParsedMarker[] = [];
  segments.forEach((segment, index) => {
    if (index > 0) text += "\n";
    for (const [offset, kind, letter, id] of segment.markers) markers.push([text.length + offset, kind, letter, id]);
    text += segment.text;
  });
  return { text, markers };
}

function bytesOf(value: unknown): Uint8Array | null {
  return value instanceof Uint8Array ? value : null;
}

const num = (value: unknown): number => Number(value);
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

export async function parseBibleDb(
  source: BibleDbSource,
  preparer: BibleHtmlPreparer,
  onProgress?: ParseProgress
): Promise<ParsedBible> {
  const report = onProgress ?? (() => {});

  // ── Books ─────────────────────────────────────────────────────────────
  const bookNames = new Map<number, string>();
  for (const [id, name] of source.rows("SELECT BibleBookId, ChapterDisplayTitle FROM BibleBook")) {
    bookNames.set(num(id), String(name));
  }
  if (bookNames.size !== 66) throw new Error(`Esperava 66 livros, encontrei ${bookNames.size}.`);

  // ── Verses, from each chapter's HTML ──────────────────────────────────
  const chapterRows = source.rows(
    "SELECT BookNumber, ChapterNumber, Content, FirstVerseId, LastVerseId, FirstBibleCitationId, LastBibleCitationId FROM BibleChapter ORDER BY FirstVerseId"
  );
  const verses: ParsedVerse[] = [];
  const verseInfo = new Map<number, { bookOrder: number; chapter: number; verse: number | null }>();
  /** Per chapter, the marginal-letter ids in the order they appear — to name each citation group. */
  const letterIdsByChapter = new Map<string, number[]>();
  /** Per chapter, the verse id each marginal letter is printed in (same order as `letterIdsByChapter`). */
  const letterVerseByChapter = new Map<string, number[]>();
  const chapterCitationRange = new Map<string, [number, number]>();

  let done = 0;
  for (const row of chapterRows) {
    const bookOrder = num(row[0]);
    const chapter = num(row[1]);
    const blob = bytesOf(row[2]);
    const firstVerseId = num(row[3]);
    const lastVerseId = num(row[4]);
    if (!blob) throw new Error(`Capítulo ${bookOrder}:${chapter} sem conteúdo.`);

    const html = await source.decode(blob);
    const chapterVerses = readChapterVerses(html, bookOrder, chapter);
    if (chapterVerses.length !== lastVerseId - firstVerseId + 1) {
      throw new Error(
        `Capítulo ${bookOrder}:${chapter}: ${chapterVerses.length} versículos no texto, ${lastVerseId - firstVerseId + 1} esperados.`
      );
    }

    const letterIds: number[] = [];
    const letterVerses: number[] = [];
    chapterVerses.forEach((cv, index) => {
      const joined = joinSegments(cv.segments);
      const id = firstVerseId + index;
      const isSuperscription = cv.verse === 0;
      const verse = isSuperscription ? null : cv.verse;
      for (const marker of joined.markers) {
        if (marker[1] !== "m") continue;
        letterIds.push(marker[3]);
        letterVerses.push(id);
      }
      verses.push({
        id,
        book: bookNames.get(bookOrder) ?? "",
        bookOrder,
        chapter,
        verse,
        text: joined.text,
        isSuperscription,
        markers: joined.markers.length > 0 ? joined.markers : null,
      });
      verseInfo.set(id, { bookOrder, chapter, verse });
    });
    letterIdsByChapter.set(`${bookOrder}:${chapter}`, letterIds);
    letterVerseByChapter.set(`${bookOrder}:${chapter}`, letterVerses);
    const firstCitation = numOrNull(row[5]);
    const lastCitation = numOrNull(row[6]);
    if (firstCitation !== null && lastCitation !== null) chapterCitationRange.set(`${bookOrder}:${chapter}`, [firstCitation, lastCitation]);

    done += 1;
    if (done % 40 === 0) report("Lendo os capítulos", done / chapterRows.length);
  }
  report("Lendo os capítulos", 1);

  // ── Appendices (needed first: study HTML links to them) ───────────────
  const appendixDocs = source.rows(
    "SELECT DocumentId, MepsDocumentId, Class, Title, Content FROM Document WHERE Class IN ('125', '14') AND Type = 1 ORDER BY DocumentId"
  );
  const appendixMepsIds = new Set(appendixDocs.map((r) => num(r[1])));

  // ── Footnotes ─────────────────────────────────────────────────────────
  report("Lendo as notas de rodapé", 0);
  const footnotes: ParsedFootnote[] = [];
  for (const row of source.rows(
    "SELECT FootnoteId, BibleVerseId, FootnoteIndex, Content FROM Footnote WHERE BibleVerseId IS NOT NULL ORDER BY FootnoteId"
  )) {
    const blob = bytesOf(row[3]);
    const info = verseInfo.get(num(row[1]));
    if (!blob || !info) continue;
    footnotes.push({
      id: num(row[0]),
      verseId: num(row[1]),
      bookOrder: info.bookOrder,
      chapter: info.chapter,
      index: num(row[2]),
      contentHtml: preparer.prepare(await source.decode(blob), appendixMepsIds),
    });
  }

  // ── Study notes: one row per verse ────────────────────────────────────
  report("Lendo as notas de estudo", 0);
  const studyByVerse = new Map<number, ParsedStudyNote>();
  for (const row of source.rows(
    `SELECT c.VerseCommentaryId, m.BibleVerseId, c.Label, c.Content
     FROM VerseCommentary c JOIN VerseCommentaryMap m ON m.VerseCommentaryId = c.VerseCommentaryId
     ORDER BY c.VerseCommentaryId`
  )) {
    const blob = bytesOf(row[3]);
    const verseId = num(row[1]);
    const info = verseInfo.get(verseId);
    if (!blob || !info) continue;
    const content = preparer.prepare(await source.decode(blob), appendixMepsIds);
    const existing = studyByVerse.get(verseId);
    if (existing) {
      existing.contentHtml += content;
      continue;
    }
    const label = typeof row[2] === "string" && row[2] ? preparer.prepare(row[2], appendixMepsIds) : null;
    studyByVerse.set(verseId, {
      id: num(row[0]),
      verseId,
      bookOrder: info.bookOrder,
      chapter: info.chapter,
      verse: info.verse,
      labelHtml: label,
      contentHtml: content,
    });
  }
  const studyNotes = [...studyByVerse.values()].sort((a, b) => a.id - b.id);

  // ── Outline ───────────────────────────────────────────────────────────
  report("Lendo o esboço", 0);
  const outline: ParsedOutlineRow[] = [];
  for (const row of source.rows(
    "SELECT BibleOutlineEntryId, ParentBibleOutlineEntryId, Level, Book, BeginChapterNumber, BeginVerseNumber, EndChapterNumber, EndVerseNumber, Content FROM BibleOutlineEntry ORDER BY BibleOutlineEntryId"
  )) {
    const blob = bytesOf(row[8]);
    if (!blob) continue;
    const raw = await source.decode(blob);
    outline.push({
      id: num(row[0]),
      parentId: numOrNull(row[1]),
      level: num(row[2]),
      bookOrder: num(row[3]),
      beginChapter: numOrNull(row[4]),
      beginVerse: numOrNull(row[5]),
      endChapter: numOrNull(row[6]),
      endVerse: numOrNull(row[7]),
      title: preparer.outlineTitle(raw),
      contentHtml: preparer.prepare(raw, appendixMepsIds),
    });
  }

  // ── Cross references ──────────────────────────────────────────────────
  report("Lendo as referências", 0);
  const crossReferences: ParsedCrossReference[] = [];
  // The column that tells which marginal letter a citation belongs to is `SortPosition` in the NWT study
  // edition. The older "com Referências" edition (Rbi8) has no such column: its citations carry the
  // chapter-wide ordinal of the letter they belong to in `BlockNumber` (the n-th `data-mid` of the chapter),
  // with no verse id. Read the real columns instead of assuming.
  const citationColumns = source.rows("PRAGMA table_info(BibleCitation)").map((r) => String(r[1]));
  const sortColumn = ["SortPosition", "Slot", "SlotNumber", "Position", "SortOrder", "Sequence", "Ordinal"].find((c) =>
    citationColumns.includes(c)
  );
  const byBlock = !sortColumn && citationColumns.includes("BlockNumber");
  if (!sortColumn && !byBlock) {
    throw new Error(
      `Este arquivo não traz as referências marginais no formato esperado (colunas de BibleCitation: ${citationColumns.join(", ") || "tabela ausente"}).`
    );
  }
  const citationSelect = byBlock
    ? "0, FirstBibleVerseId, LastBibleVerseId, BlockNumber"
    : `BibleVerseId, FirstBibleVerseId, LastBibleVerseId, ${sortColumn}`;
  for (const [key, range] of chapterCitationRange) {
    const letterIds = letterIdsByChapter.get(key) ?? [];
    const letterVerses = letterVerseByChapter.get(key) ?? [];
    const citations = source.rows(
      `SELECT ${citationSelect}
       FROM BibleCitation WHERE BibleCitationId BETWEEN ${range[0]} AND ${range[1]}
       ORDER BY BibleCitationId`
    );
    // Each distinct (verse, SortPosition) is one marginal letter, in page order.
    const groupOrder: string[] = [];
    const groupOf = new Map<string, number>();
    for (const c of citations) {
      const groupKey = `${num(c[0])}:${num(c[3])}`;
      if (!groupOf.has(groupKey)) {
        groupOf.set(groupKey, groupOrder.length);
        groupOrder.push(groupKey);
      }
    }
    if (groupOrder.length !== letterIds.length) {
      throw new Error(`Capítulo ${key}: ${groupOrder.length} grupos de referências para ${letterIds.length} letras no texto.`);
    }

    const rankByVerse = new Map<number, number>();
    const ordered = citations
      .map((c) => ({ c, group: groupOf.get(`${num(c[0])}:${num(c[3])}`) ?? 0 }))
      .sort((a, b) => a.group - b.group);
    for (const { c, group } of ordered) {
      // The verse that prints the letter is the one the reference belongs to — the citation's own
      // BibleVerseId can point at a neighbouring verse (Êxodo 32:10's "j" came with 32:9's references).
      const anchorVerseId = letterVerses[group] ?? num(c[0]);
      const source_ = verseInfo.get(anchorVerseId);
      const first = verseInfo.get(num(c[1]));
      const last = verseInfo.get(num(c[2]));
      if (!source_ || !first) continue;
      const rank = (rankByVerse.get(anchorVerseId) ?? 0) + 1;
      rankByVerse.set(anchorVerseId, rank);
      // A range only fits in one chapter; one that crosses keeps just its start.
      const endVerse =
        last && num(c[2]) !== num(c[1]) && last.bookOrder === first.bookOrder && last.chapter === first.chapter ? last.verse : null;
      crossReferences.push({
        bookOrder: source_.bookOrder,
        chapter: source_.chapter,
        verse: source_.verse,
        rank,
        refBookOrder: first.bookOrder,
        refChapter: first.chapter,
        refStartVerse: first.verse,
        refEndVerse: endVerse,
        marker: letterIds[group],
      });
    }
  }

  // ── Appendices ────────────────────────────────────────────────────────
  report("Lendo os apêndices", 0);
  const appendices: ParsedAppendix[] = [];
  let letter = "";
  for (const row of appendixDocs) {
    const blob = bytesOf(row[4]);
    if (!blob) continue;
    const title = String(row[3] ?? "");
    const isHeader = String(row[2]) === "125";
    if (isHeader) letter = /([A-C])\s*$/.exec(title)?.[1] ?? letter;
    if (!letter) continue;
    appendices.push({
      id: num(row[0]),
      mepsDocumentId: num(row[1]),
      section: isHeader ? "header" : "article",
      letter,
      title,
      contentHtml: preparer.prepareAppendix(await source.decode(blob), appendixMepsIds),
    });
  }

  report("Pronto", 1);
  return { verses, footnotes, studyNotes, outline, crossReferences, appendices };
}
