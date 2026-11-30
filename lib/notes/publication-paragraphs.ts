/**
 * The paragraphs of "(sfg 1:5, 6, 10, 13.5)": how the list is read, and which
 * elements of a chapter it names.
 */

export interface ParagraphRef {
  first: number;
  last: number;
  /** "13.5": item (5) inside paragraph 13. */
  item?: number;
}

const ONE = /^(\d{1,3})(?:\.(\d{1,2})|\s*[-–—]\s*(\d{1,3}))?$/;

/** "5, 6 e 8-10" → its entries, or null when any part isn't a paragraph. */
export function parseParagraphList(raw: string): ParagraphRef[] | null {
  const parts = raw.trim().replace(/\.$/, "").split(/\s*(?:,|;|\se\s)\s*/);
  const refs: ParagraphRef[] = [];
  for (const part of parts) {
    const match = ONE.exec(part);
    if (!match) return null;
    const first = Number(match[1]);
    const last = match[3] ? Number(match[3]) : first;
    if (first < 1 || last < first) return null;
    refs.push({ first, last, ...(match[2] ? { item: Number(match[2]) } : {}) });
  }
  return refs;
}

/** The canonical form stored in the note: "5,6,8-10,13.5". */
export function formatParagraphList(refs: ParagraphRef[], separator = ","): string {
  return refs
    .map((r) => (r.item !== undefined ? `${r.first}.${r.item}` : r.last > r.first ? `${r.first}-${r.last}` : `${r.first}`))
    .join(separator);
}

/** A paragraph number written as plain text: "13.&nbsp;O corpo…". */
const LEADING_NUMBER = /^\s*(\d{1,3})\.\s/;

/**
 * Each numbered paragraph of a chapter with everything that belongs to it (the
 * lists under it, up to the next paragraph or subheading), as `data-pid`s.
 * Publications number them three ways: a `data-pnum` marker, the number typed
 * into the text (Pastoreiem), or not at all — then body paragraphs are counted.
 */
function numberedBlocks(doc: Document): Map<number, Element[]> {
  const all = [...doc.body.querySelectorAll("[data-pid]")].filter((el) => !el.closest("header"));
  const marked = doc.body.querySelector("[data-pnum]") !== null;
  const typed = !marked && all.some((el) => el.matches("p.sb") && LEADING_NUMBER.test(el.textContent ?? ""));

  const blocks = new Map<number, Element[]>();
  let current: Element[] | null = null;
  let counted = 0;
  for (const el of all) {
    if (/^H[1-6]$/.test(el.tagName)) {
      current = null;
      continue;
    }
    let number: number | null = null;
    if (marked) {
      const pnum = el.querySelector("[data-pnum]")?.getAttribute("data-pnum");
      if (pnum) number = Number(pnum);
    } else if (typed) {
      const match = el.matches("p.sb") ? LEADING_NUMBER.exec(el.textContent ?? "") : null;
      if (match) number = Number(match[1]);
    } else if (el.matches("p.sb") && el.textContent?.trim()) {
      number = ++counted;
    }

    if (number !== null) {
      // The first one wins: boxes and appendices may restart the numbering.
      current = blocks.has(number) ? null : [el];
      if (current) blocks.set(number, current);
    } else if (current && el.closest("ol, ul")) {
      current.push(el);
    }
  }
  return blocks;
}

/** Item (n) of a block, plus the paragraph that introduces the list. Null when the block has no such item. */
function itemOf(block: Element[], item: number): Element[] | null {
  const bullet = new RegExp(`^\\s*\\(?${item}\\)`);
  const found = block.slice(1).find((el) => bullet.test(el.textContent ?? ""));
  return found ? [block[0], found] : null;
}

/** The `data-pid`s the references name, in document order. Empty when none is there. Browser only (DOMParser). */
export function paragraphPids(html: string, refs: ParagraphRef[]): number[] {
  const blocks = numberedBlocks(new DOMParser().parseFromString(html, "text/html"));
  const pids = new Set<number>();
  for (const ref of refs) {
    for (let n = ref.first; n <= Math.min(ref.last, ref.first + 100); n += 1) {
      const block = blocks.get(n);
      if (!block) continue;
      const picked = ref.item !== undefined ? (itemOf(block, ref.item) ?? block) : block;
      for (const el of picked) pids.add(Number(el.getAttribute("data-pid")));
    }
  }
  return [...pids].sort((a, b) => a - b);
}
