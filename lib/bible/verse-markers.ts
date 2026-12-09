/**
 * Where JW Library prints a verse's footnote letters and marginal-reference
 * letters, as saved by scripts/seed-bible-markers.mjs in `bible_verses.markers`:
 * `[offset, kind, letter, id]`.
 *
 *  - offset: index into the verse's `text`.
 *  - kind "f" (footnote): the "*" at `offset` is that footnote's mark — the
 *    letter replaces it on screen. It stays a real "*" in the DOM, so the
 *    word-token count (lib/jwlibrary/paragraph-tokens.ts, which counts the
 *    "*" as one token) is exactly what it was before the letters existed.
 *  - kind "m" (marginal reference): nothing in `text` — the letter is drawn
 *    from a data attribute by CSS, so it adds no text node and no token.
 *  - id: the footnote's `data-fnid` (per book) / the marker's `data-mid`.
 */
export type BibleVerseMarker = [offset: number, kind: "f" | "m", letter: string, id: number];

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ESCAPES[c]);

/**
 * Footnotes are marked with symbols, marginal references with letters — as in the printed Study Bible and
 * JW Library. The symbol is the footnote's position within its verse (first "*", second "#", then "+"…); the source's own
 * letter on a footnote is only an index, which is what made every footnote and reference show up as "aa".
 */
const FOOTNOTE_SYMBOLS = ["*", "#", "+", "~", "§", "¶"];
export const footnoteSymbol = (indexInVerse: number) => FOOTNOTE_SYMBOLS[indexInVerse] ?? `${indexInVerse + 1}`;

/** The verse text as HTML with each marker in place, or null when there is nothing to draw (render the plain text). */
export function verseMarkersToHtml(text: string, markers: BibleVerseMarker[] | null | undefined): string | null {
  if (!markers || markers.length === 0) return null;
  const sorted = [...markers].sort((a, b) => a[0] - b[0]);
  let html = "";
  let cursor = 0;
  let footnoteIndex = 0;
  for (const [offset, kind, letter, id] of sorted) {
    if (offset < cursor || offset > text.length) return null;
    // A footnote mark must sit on the "*" it replaces; if the text moved under us, fall back to plain text.
    if (kind === "f" && text[offset] !== "*") return null;
    html += escapeHtml(text.slice(cursor, offset));
    const attrs = `data-marker="${kind}" data-l="${escapeHtml(letter)}" data-id="${id}"`;
    if (kind === "f") {
      // The symbol is one non-letter character, so it is still exactly one word token — what the "*" always was.
      html += `<span class="bible-marker" ${attrs}>${footnoteSymbol(footnoteIndex++)}</span>`;
      cursor = offset + 1;
    } else {
      html += `<span class="bible-marker" ${attrs}></span>`;
      cursor = offset;
    }
  }
  return html + escapeHtml(text.slice(cursor));
}

/**
 * Keeps a verse's marginal references only for the letters that verse actually prints.
 *
 * A reference carries the id of its marker (`data-mid`), and the verse text lists the ids it prints, so the
 * text is the authority on which references belong to it: a verse that prints only "j" shows only "j", whatever
 * verse the stored row says. References whose verse isn't loaded, or that have no marker (the extended set),
 * are left alone.
 */
export function refsOfPrintedMarkers<T extends { verse: number | null; marker: number | null }>(
  refs: T[],
  verses: { verse: number | null; markers?: BibleVerseMarker[] | null }[] | null | undefined
): T[] {
  if (!verses || verses.length === 0) return refs;
  const printed = new Map<number | null, Set<number> | null>();
  for (const v of verses) {
    const ids = (v.markers ?? []).filter((m) => m[1] === "m").map((m) => m[3]);
    printed.set(v.verse, v.markers && v.markers.length > 0 ? new Set(ids) : null);
  }
  const everyMarkerId = new Set<number>();
  for (const set of printed.values()) if (set) for (const id of set) everyMarkerId.add(id);
  return refs.filter((ref) => {
    if (ref.marker === null) return true;
    // A marker this chapter's text doesn't print at all can't be judged — keep it rather than hide data.
    if (!everyMarkerId.has(ref.marker)) return true;
    const set = printed.get(ref.verse);
    return set ? set.has(ref.marker) : true;
  });
}
