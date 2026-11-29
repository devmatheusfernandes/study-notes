export interface StrongEntry {
  /** "G26" / "H430". */
  id: string;
  language: "heb" | "grc";
  lemma: string;
  transliteration: string | null;
  pronunciation: string | null;
  partOfSpeech: string | null;
  isAramaic: boolean;
  origin: string | null;
  nameMeaning: string | null;
  /** Numbered senses, one per line ("1)", "1a)", "1a1)"). */
  definition: string | null;
  kjv: string | null;
  /** Other entries this one derives from or relates to. */
  related: string[];
}

/** The copy a note's chip carries so the entry opens offline. */
export function parseStrongSnapshot(snapshot: string | undefined): StrongEntry | null {
  if (!snapshot) return null;
  try {
    const entry = JSON.parse(snapshot) as StrongEntry;
    return typeof entry?.id === "string" && typeof entry.lemma === "string" && Array.isArray(entry.related) ? entry : null;
  } catch {
    return null;
  }
}
