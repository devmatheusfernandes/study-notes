import { cn } from "@/lib/utils";
import { verseMarkersToHtml, type BibleVerseMarker } from "@/lib/bible/verse-markers";

/**
 * A verse's text with its footnote symbols and reference letters in place
 * (lib/bible/verse-markers.ts) — for the side panels and windows that quote a
 * verse, so a reader can see which word each reference hangs off. Falls back to
 * the plain text when the verse has no markers. The markers are not tappable
 * here; tapping them opens their texts only in the chapter reader.
 *
 * `whitespace-pre-line` is what makes poetry break (bible_verses.text carries real `\n`).
 */
export function BibleVerseText({
  text,
  markers,
  className,
}: {
  text: string | null;
  markers?: BibleVerseMarker[] | null;
  className?: string;
}) {
  const html = text ? verseMarkersToHtml(text, markers) : null;
  if (html) return <span className={cn("whitespace-pre-line", className)} dangerouslySetInnerHTML={{ __html: html }} />;
  return <span className={cn("whitespace-pre-line", className)}>{text}</span>;
}
