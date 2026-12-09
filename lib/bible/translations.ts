/**
 * The Bible translation every pre-existing row belongs to (migration 0058) and
 * the one anything that is deliberately Portuguese-only keeps reading: the
 * assistant's retrieval, full-text search, the research guide's book names.
 * Readers that follow the user's own choice pass their primary translation
 * instead.
 */
export const DEFAULT_BIBLE_ID = "nwtsty-T";

/**
 * MepsLanguageIndex of the Portuguese translations (English is 0), as JW Library
 * stores it. Marks the app wrote before translations existed carry no language
 * (`null`) and belong to Portuguese.
 */
export const LEGACY_MARK_LANGUAGE = 5;
