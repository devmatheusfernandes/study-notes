/**
 * How Strong entries and what the user types are made comparable. Shared by the
 * import script (which runs this file directly under Node's type stripping, so
 * keep it free of imports and non-erasable syntax) and the search.
 */

/** Lowercase, no diacritics (Latin, Greek breathings and Hebrew vowel points alike), single spaces. */
export function foldText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ς/g, "σ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** One word as a search key: letters only. */
export function foldKey(word: string): string {
  return foldText(word.replace(/[ʼʻ'’-]/g, "")).replace(/[^\p{L}]/gu, "");
}

/**
 * Every key an entry answers to. The source writes Hebrew in Strong's old
 * scheme (shâlôwm, rûwach, chêçêd, ʼĕlôhîym), while people type shalom,
 * ruach, chesed or hesed, elohim.
 */
export function strongSearchKeys(entry: {
  language: string;
  lemma: string;
  lemmaPlain?: string | null;
  transliteration?: string | null;
  transliterationPt?: string | null;
}): string[] {
  const keys = new Set<string>();
  const add = (value: string) => {
    const key = foldKey(value);
    if (key.length >= 2) keys.add(key);
  };

  add(entry.lemma);
  add(entry.lemmaPlain ?? "");
  for (const raw of [entry.transliteration, entry.transliterationPt]) {
    if (!raw) continue;
    add(raw);
    if (entry.language !== "heb") continue;
    // ç is an "s" sound here; decomposing it would turn it into a "c".
    const spelled = raw.normalize("NFC").replace(/[çÇ]/g, "s");
    add(spelled);
    const simple = foldKey(spelled).replace(/ow/g, "o").replace(/uw/g, "u").replace(/iy/g, "i");
    add(simple);
    add(simple.replace(/ch/g, "h"));
  }
  return [...keys];
}
