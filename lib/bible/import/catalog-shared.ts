/**
 * What the app is willing to import, shared by the browser and the server.
 *
 * A fixed list on purpose: the download proxy and the import actions accept a
 * symbol + language from the client, and anything outside this list is refused,
 * so nobody can point the server at an arbitrary URL or table content.
 */

/** Study and Reference Bibles only — no Interlinear, no third-party translations. */
export const IMPORTABLE_BIBLES = {
  nwtsty: { kind: "study" },
  nwt: { kind: "reference" },
  Rbi8: { kind: "reference" },
} as const;

export type ImportableSymbol = keyof typeof IMPORTABLE_BIBLES;

export const IMPORTABLE_SYMBOLS = Object.keys(IMPORTABLE_BIBLES) as ImportableSymbol[];

/** JW language letter → MepsLanguageIndex (as JW Library stores it) and the name shown to the user. */
export const BIBLE_LANGUAGES = [
  { code: "T", mepsLanguage: 5, name: "Português" },
  { code: "E", mepsLanguage: 0, name: "English" },
  { code: "S", mepsLanguage: 1, name: "Español" },
  { code: "F", mepsLanguage: 3, name: "Français" },
] as const;

export type BibleLanguageCode = (typeof BIBLE_LANGUAGES)[number]["code"];

export function isImportableSymbol(value: unknown): value is ImportableSymbol {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(IMPORTABLE_BIBLES, value);
}

export function bibleLanguage(code: unknown) {
  return BIBLE_LANGUAGES.find((language) => language.code === code) ?? null;
}

/** `nwtsty-T` — the registry id of a translation. */
export function translationIdFor(symbol: ImportableSymbol, languageCode: string): string {
  return `${symbol}-${languageCode}`;
}

/** Where an import is written until it is swapped in. */
export function stagingIdFor(translationId: string): string {
  return `stg-${translationId}`;
}

export function isStagingId(value: string): boolean {
  return /^stg-(nwtsty|nwt|Rbi8)-[A-Z]$/.test(value);
}

/**
 * First guess at which editions share their wording. The Study and Reference
 * editions of the current revision read alike; the older Rbi8 is its own family. `finishBibleImport` checks the guess against a sample
 * of an edition already in the registry before trusting it.
 */
export function textFamilyGuess(symbol: ImportableSymbol, languageCode: string): string {
  if (symbol === "nwtsty" || symbol === "nwt") return languageCode === "T" ? "nwt-2015-T" : `nwt-${languageCode}`;
  return `${symbol}-${languageCode}`;
}
