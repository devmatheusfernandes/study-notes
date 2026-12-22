import DOMPurify from "dompurify";

/**
 * What a floating note card (components/content/highlight-comments-rail.tsx)
 * shows of a highlight note: its cover image, its formatted text, and the plain
 * text for when there is nothing to format.
 *
 * `content` is Tiptap HTML for notes written here and plain text for notes that
 * came from a real .jwlibrary backup — and that backup is untrusted input. So
 * the formatted body is rebuilt through DOMPurify with a short allow-list of
 * tags and NO attributes (no links, no handlers, no styles, no images), and
 * only image URLs that point at this app's own image route (or https) are kept.
 */
export interface CommentPreview {
  /** Sanitised formatted body (bold, lists…), or null when the note is plain text. */
  html: string | null;
  /** Plain text, newline-separated — for plain notes and for measuring "is there text at all". */
  text: string;
  /** The note's images; the first one is the card's cover. */
  images: string[];
}

const ALLOWED_TAGS = ["p", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li", "h1", "h2", "h3", "blockquote"];
const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, div";

function isSafeImageSrc(src: string): boolean {
  return src.startsWith("/api/note-images/") || src.startsWith("https://");
}

export function commentPreview(content: string): CommentPreview {
  if (!content) return { html: null, text: "", images: [] };
  // Plain text: nothing to parse (and a stray "<" in it is just a character).
  if (!/<[a-z!/]/i.test(content)) return { html: null, text: content.trim(), images: [] };

  const doc = new DOMParser().parseFromString(content, "text/html");
  const images = Array.from(doc.querySelectorAll("img"))
    .map((img) => img.getAttribute("src") ?? "")
    .filter(isSafeImageSrc);

  const html = DOMPurify.sanitize(doc.body.innerHTML, { ALLOWED_TAGS, ALLOWED_ATTR: [] }).trim();

  // Plain text of the same thing, for the empty check and the fallback.
  doc.querySelectorAll("img").forEach((img) => img.remove());
  doc.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  doc.querySelectorAll(BLOCKS).forEach((el) => el.append("\n"));
  const text = (doc.body.textContent ?? "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();

  return { html: text ? html : null, text, images };
}
