import "server-only";
import { bibleLanguage, type ImportableSymbol } from "./catalog-shared";

export interface BibleSourceFile {
  url: string;
  checksum: string | null;
  sizeBytes: number | null;
  modified: string | null;
  /** The publication's own title in that language. */
  name: string;
}

interface PubMediaResponse {
  pubName?: string;
  files?: Record<
    string,
    { JWPUB?: { file?: { url?: string; checksum?: string; modifiedDatetime?: string }; filesize?: number }[] }
  >;
}

/** jw.org sends names with HTML entities (`2013&nbsp;Revision`). */
function cleanName(name: string): string {
  return name.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/**
 * Asks jw.org's own download endpoint (the one its Download buttons call) for
 * a Bible's `.jwpub`. Returns null for a symbol/language it doesn't publish.
 */
export async function fetchBibleSourceFile(symbol: ImportableSymbol, languageCode: string): Promise<BibleSourceFile | null> {
  if (!bibleLanguage(languageCode)) return null;
  return fetchJwSourceFile(symbol, languageCode);
}

/** The same lookup for any publication symbol. Callers restrict the symbols they accept. */
export async function fetchJwSourceFile(symbol: string, languageCode: string): Promise<BibleSourceFile | null> {
  try {
    const params = new URLSearchParams({
      output: "json",
      pub: symbol,
      fileformat: "JWPUB",
      alllangs: "0",
      langwritten: languageCode,
      txtCMSLang: languageCode,
    });
    const res = await fetch(`https://b.jw-cdn.org/apis/pub-media/GETPUBMEDIALINKS?${params}`, { cache: "no-store" });
    if (!res.ok) return null;
    const json = (await res.json()) as PubMediaResponse | unknown[];
    if (Array.isArray(json)) return null;
    const entry = json.files?.[languageCode]?.JWPUB?.[0];
    const url = entry?.file?.url;
    if (!url) return null;
    return {
      url,
      checksum: entry.file?.checksum ?? null,
      sizeBytes: typeof entry.filesize === "number" ? entry.filesize : null,
      modified: entry.file?.modifiedDatetime ?? null,
      name: cleanName(json.pubName ?? symbol),
    };
  } catch {
    return null;
  }
}
