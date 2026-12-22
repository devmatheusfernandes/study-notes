/**
 * Finds `text` inside a verse and returns it as a DOM Range, without touching
 * the DOM — for a note that has no stored span of its own.
 *
 * A note made with "Anotar sem destaque" keeps no word range (`startToken` is
 * null), but its title is the text that was selected. That is enough to point
 * at the right words again: the hover on a note card tints just that phrase
 * (via the CSS Custom Highlight API), and its thread ends at its line.
 *
 * Matching is on whitespace-collapsed, case-folded text, and skips the verse
 * number and the footnote/reference letters, which are not part of the verse's
 * words. Returns null when the phrase isn't there (e.g. the title was edited).
 */
export function findTextRange(verseEl: HTMLElement, text: string): Range | null {
  const wanted = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (wanted.length < 2) return null;

  // Normalised text of the verse, with each character mapped back to where it came from.
  let haystack = "";
  const origin: { node: Text; offset: number }[] = [];
  const walker = document.createTreeWalker(verseEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent?.closest(".parNum, [data-marker], .verse-affordance, .jwlibrary-note-marker")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const value = node.textContent ?? "";
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      const isSpace = /\s/.test(ch);
      // Collapse runs of whitespace (poetry lines, nbsp) into one space.
      if (isSpace && (haystack === "" || haystack.endsWith(" "))) continue;
      haystack += isSpace ? " " : ch.toLowerCase();
      origin.push({ node, offset: i });
    }
  }

  const index = haystack.indexOf(wanted);
  if (index === -1) return null;
  const start = origin[index];
  const end = origin[index + wanted.length - 1];
  if (!start || !end) return null;

  const range = document.createRange();
  try {
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + 1);
  } catch {
    return null;
  }
  return range;
}
