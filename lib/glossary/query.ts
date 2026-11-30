import { foldText } from "@/lib/strong/fold";

/** `global_publications.symbol` of the "Glossário da Bíblia". */
export const GLOSSARY_SYMBOL = "nwtstg";

const PREFIX = /^\s*gloss(?:[áa]rio)?\s+(.*)$/i;

/**
 * The folded term of an "@gloss palavra" query, or null when the query isn't
 * one. The prefix is required: glossary words ("alma", "altar") are ordinary
 * words that would otherwise flood "@" typing.
 */
export function parseGlossaryQuery(raw: string): string | null {
  const match = PREFIX.exec(raw);
  if (!match) return null;
  return foldText(match[1]) || null;
}

/**
 * How well a term's title answers the query — lower is better, null is no match.
 * A title can name several words ("Batismo; Batizar"), each matched on its own.
 */
export function glossaryRank(title: string, term: string): number | null {
  const names = title.split(";").map(foldText);
  if (names.includes(term)) return 0;
  if (names.some((name) => name.startsWith(term))) return 1;
  const folded = foldText(title);
  if (` ${folded}`.includes(` ${term}`)) return 2;
  return term.length >= 3 && folded.includes(term) ? 3 : null;
}
