import { listBibleTranslations, type BibleTranslationInfo } from "@/app/(app)/bible-translations-actions";
import { DEFAULT_BIBLE_ID, LEGACY_MARK_LANGUAGE } from "@/lib/bible/translations";
import { getPrimaryBibleId } from "@/lib/bible/primary";

/** What the registry said the last time it was read this session. */
const known = new Map<string, BibleTranslationInfo>();

/** Reads the registry once the account is known; harmless to call again (and offline, where it just keeps what it has). */
export async function loadBibleTranslations(): Promise<void> {
  try {
    const { translations } = await listBibleTranslations();
    for (const t of translations ?? []) known.set(t.id, t);
  } catch {
    // Offline: the fallback below covers the Bible every account started with.
  }
}

const LANGUAGE_BY_LETTER: Record<string, number> = { E: 0, T: 5 };

/**
 * How a mark or note on a Bible's text is filed: `KeySymbol` + `MepsLanguage`,
 * which is what ties it to that language. Falls back to what the id itself says
 * (`<symbol>-<language letter>`) until the registry has been read.
 */
export function bibleMarkIdentity(translationId: string | null | undefined): { keySymbol: string; mepsLanguage: number | null } {
  const id = translationId ?? DEFAULT_BIBLE_ID;
  const info = known.get(id);
  if (info) return { keySymbol: info.symbol, mepsLanguage: info.mepsLanguage };
  if (id === DEFAULT_BIBLE_ID) return { keySymbol: "nwtsty", mepsLanguage: LEGACY_MARK_LANGUAGE };
  const [symbol, letter] = id.split("-");
  return { keySymbol: symbol, mepsLanguage: LANGUAGE_BY_LETTER[letter] ?? null };
}

/** The identity for whatever Bible the user is reading right now. */
export function primaryBibleMarkIdentity() {
  return bibleMarkIdentity(getPrimaryBibleId());
}
