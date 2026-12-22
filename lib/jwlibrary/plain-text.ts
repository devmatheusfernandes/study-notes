/**
 * Notes created in Study Notes store Tiptap HTML in the same `content`
 * column as notes imported from a real .jwlibrary backup, which are already
 * plain text (see jwlibrary-note-editor-vault.tsx's RichTextEditor, and the
 * "plain text or Tiptap HTML" comment repeated across jwlibrary-actions.ts).
 * The real JW Library app's own Note.Content column is plain text — writing
 * raw HTML there (`<p>123</p>`) makes the official app show the literal tags
 * instead of rendering them, confirmed by exporting and reimporting.
 *
 * So an export is ALWAYS plain text: formatting is flattened (lists get a
 * bullet/number, tasks a ☐/☑), images are dropped without a trace, and the
 * "@" references the note cites (`<span data-note-ref>`) are listed once at
 * the end as "Referências: …". Their text stays in the sentence too — taking
 * it out would leave the sentence broken.
 *
 * Regex-based, not DOMParser (this runs server-side in the export route,
 * where DOMParser doesn't exist — same reasoning as lib/note-images.ts).
 * Applied unconditionally on export: already-plain text passes through
 * untouched, since it essentially never contains a literal `<tag>`.
 */

const REFERENCE_SPAN = /<span\b[^>]*\bdata-note-ref="[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/gi, "&"); // last, so "&amp;lt;" stays "&lt;"
}

function safeCodePoint(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

/** Visible text of every "@" reference in the body, in order, without repeats. */
function collectReferences(html: string): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const match of html.matchAll(REFERENCE_SPAN)) {
    const text = decodeEntities(match[1].replace(/<[^>]+>/g, ""))
      .replace(/\s+/g, " ")
      .trim()
      // The chip's own text is "(Salmo 37:11)"; the list reads better without them.
      .replace(/^\((.*)\)$/, "$1");
    if (!text || seen.has(text)) continue;
    seen.add(text);
    list.push(text);
  }
  return list;
}

/** `<li>` → "• text" / "1. text"; task items → "☐ / ☑ text". */
function flattenLists(html: string): string {
  // Ordered lists first, numbering each direct item.
  let out = html.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner: string) => {
    let n = 0;
    return inner.replace(/<li\b[^>]*>/gi, () => `<li data-marker="${++n}.">`);
  });
  out = out.replace(/<li\b([^>]*)>/gi, (_, attrs: string) => {
    const marker = /data-marker="([^"]+)"/.exec(attrs)?.[1];
    if (marker) return `${marker} `;
    if (/data-type="taskItem"/i.test(attrs)) {
      return /data-checked="true"/i.test(attrs) ? "☑ " : "☐ ";
    }
    return "• ";
  });
  return out;
}

export function htmlToPlainText(html: string): string {
  if (!html) return html;
  // Plain text (a note imported from a real backup) has nothing to flatten.
  if (!/<[a-z!/]/i.test(html)) return html;

  const references = collectReferences(html);

  const body = flattenLists(html)
    .replace(/<img\b[^>]*>/gi, "")
    // Paragraph text inside a list item must not add a second newline.
    .replace(/<\/p>\s*<\/li>/gi, "</li>")
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  const text = decodeEntities(body)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/(\S)[ \t]{2,}(?=\S)/g, "$1 ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (references.length === 0) return text;
  const list = `Referências: ${references.join("; ")}`;
  return text ? `${text}\n\n${list}` : list;
}
