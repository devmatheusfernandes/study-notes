/**
 * Word-level title matching for the "@" menu's video search (local index and
 * server fallback alike). Matching the whole query as one substring failed as
 * soon as the typed wording drifted from the title ("Boletim do Corpo
 * Governante 2025 número 3" vs "… de 2025, n.º 3"); requiring each word instead
 * keeps the full name working.
 */

/** Lowercase, accents stripped. */
export function foldTitle(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

/** Spelled many ways ("n.º", "nº", "número") and carry no meaning on their own — the number after them does. */
const IGNORED = new Set(["n", "no", "nr", "num", "numero"]);

/** The query's words, folded; single letters dropped (digits kept). */
export function titleSearchWords(query: string): string[] {
  return foldTitle(query)
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !IGNORED.has(word) && (word.length > 1 || /\d/.test(word)));
}

/**
 * -1 = no match. Otherwise lower is better: the whole query at the start,
 * then as a word inside, then anywhere, then every word present in any order.
 */
export function rankTitle(key: string, needle: string, words: string[]): number {
  if (key.startsWith(needle)) return 0;
  if (key.includes(` ${needle}`)) return 1;
  if (key.includes(needle)) return 2;
  if (words.length > 1 && words.every((word) => key.includes(word))) return 3;
  return -1;
}
