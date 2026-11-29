import { foldKey, foldText } from "./fold";

/**
 * What an "@" query asks of the Strong dictionary:
 *   - "G26", "h 430"  → that entry
 *   - "agape", "אב"   → entries spelled that way (one word, exact)
 *   - "strong amor"   → entries whose Portuguese definition has the word; also
 *                       takes a number or a spelling
 * Meaning search needs the prefix so ordinary "@" typing isn't flooded.
 */
export type StrongQuery =
  | { kind: "number"; id: string }
  | { kind: "word"; key: string }
  | { kind: "meaning"; term: string; key: string };

const NUMBER = /^([gh])\s?0*(\d{1,4})$/i;
const PREFIX = /^strong\s+/i;

export function parseStrongQuery(raw: string): StrongQuery | null {
  const prefixed = PREFIX.test(raw.trimStart());
  const query = raw.trim().replace(PREFIX, "").trim();

  const number = NUMBER.exec(query);
  if (number) return { kind: "number", id: `${number[1].toUpperCase()}${Number(number[2])}` };

  if (prefixed) {
    const term = foldText(query);
    return term.length >= 2 ? { kind: "meaning", term, key: foldKey(query) } : null;
  }
  // A single word of letters (apostrophes and hyphens allowed), long enough to mean something.
  if (!/^[\p{L}\p{M}ʼʻ'’-]+$/u.test(query)) return null;
  const key = foldKey(query);
  return key.length >= 3 || (key.length === 2 && /[\p{Script=Hebrew}]/u.test(key)) ? { kind: "word", key } : null;
}
