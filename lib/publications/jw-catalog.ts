import { RESEARCH_GUIDE_IMPORT_VERSION } from "@/lib/bible/research-guide-parse";
import { GLOSSARY_SYMBOL } from "@/lib/glossary/query";

/**
 * The shared publications Settings → Biblioteca downloads from jw.org. The
 * download route accepts these symbols and nothing else.
 */
export const JW_PUBLICATIONS = ["rsg", "it", GLOSSARY_SYMBOL] as const;
export type JwPublicationSymbol = (typeof JW_PUBLICATIONS)[number];

/** jw.org's language code: these are imported in Portuguese only. */
export const JW_PUBLICATION_LANGUAGE = "T";

export function isJwPublication(symbol: string | null): symbol is JwPublicationSymbol {
  return (JW_PUBLICATIONS as readonly string[]).includes(symbol ?? "");
}

/**
 * `global_publications_meta.import_version` — bump whenever the import
 * pipeline changes, so an unchanged file is offered again.
 *
 *   it: 3 — excerpts are persisted (migration 0047), with SectionNumber/Class.
 */
export const GLOBAL_IMPORT_VERSIONS: Record<JwPublicationSymbol, number> = {
  rsg: 1,
  it: 3,
  [GLOSSARY_SYMBOL]: 1,
};

export { RESEARCH_GUIDE_IMPORT_VERSION };

/** What is stored as `source_hash` for a file downloaded here: jw.org's own checksum. */
export function jwSourceHash(file: { checksum: string | null; modified: string | null }) {
  return `jw:${file.checksum ?? file.modified}`;
}
