import { usePreferencesStore } from "@/lib/store/preferences-store";
import { DEFAULT_BIBLE_ID } from "@/lib/bible/translations";

/**
 * Which Bible a user reads, from what the account stores. `stored === null`
 * is an account from before translations existed: it has the Portuguese Study
 * Bible. A new account stores `[]` and has none until it adds one.
 */
export function resolveBibleLibrary(stored: string[] | null, storedPrimary: string | null) {
  const library = stored ?? [DEFAULT_BIBLE_ID];
  const primary = storedPrimary && library.includes(storedPrimary) ? storedPrimary : (library[0] ?? null);
  return { library, primary };
}

/** For code that isn't a component (the reference resolver, the offline copy). `null` = no Bible in the library. */
export function getPrimaryBibleId(): string | null {
  const { bibleLibrary, primaryBible } = usePreferencesStore.getState();
  return resolveBibleLibrary(bibleLibrary, primaryBible).primary;
}
