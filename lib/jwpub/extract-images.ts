/**
 * An embedded excerpt usually names its illustrations without carrying them: a
 * `.jwpub` doesn't pack the images of the publications it quotes (the Research
 * Guide has 10 in total). With nothing to upload, the `jwpub-media://` src is
 * dropped at sanitize time, leaving `<img alt="…">` with no source. The cited
 * article on WOL has the same illustration under the same alt text, so that is
 * how each one is found again.
 *
 * Browser only (DOMParser).
 */

const WOL_ORIGIN = "https://wol.jw.org/";

function altKey(img: Element): string {
  return (img.getAttribute("alt") ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

export function hasMissingImages(html: string): boolean {
  if (!html.includes("<img")) return false;
  return parse(html).querySelector("img:not([src])") !== null;
}

/**
 * Gives each source-less image the `src` of the article image with the same alt
 * text. One that can't be matched (or `article` not loaded) is removed, so the
 * excerpt never shows a broken-image icon.
 */
export function fillExtractImages(html: string, article: string | null): string {
  const sources = new Map<string, string>();
  for (const img of article ? parse(article).querySelectorAll("img[src]") : []) {
    const alt = altKey(img);
    const src = img.getAttribute("src")!;
    if (alt && src.startsWith(WOL_ORIGIN) && !sources.has(alt)) sources.set(alt, src);
  }

  const doc = parse(html);
  for (const img of doc.querySelectorAll("img:not([src])")) {
    const src = sources.get(altKey(img));
    if (src) img.setAttribute("src", src);
    else img.remove();
  }
  return doc.body.innerHTML;
}
