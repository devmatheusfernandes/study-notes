"use client";

import { usePreferencesStore } from "@/lib/store/preferences-store";
import { resolveBibleLibrary } from "@/lib/bible/primary";

export interface BibleLibraryState {
  /** Translation ids the user has added. */
  library: string[];
  /** The translation every Bible text is read from; null when the library is empty. */
  primary: string | null;
  /** False for a new account that hasn't added a Bible yet. */
  hasBible: boolean;
}

/**
 * The user's Bibles. An account from before translations existed has no stored
 * answer (`null`) and reads the Portuguese Study Bible, exactly as before; a new
 * account stores `[]` and has none until it adds one. Until the account's own
 * answer arrives, a device that has never heard it assumes the legacy default
 * rather than flashing an empty state.
 */
export function useBibleLibrary(): BibleLibraryState {
  const stored = usePreferencesStore((s) => s.bibleLibrary);
  const storedPrimary = usePreferencesStore((s) => s.primaryBible);
  const { library, primary } = resolveBibleLibrary(stored, storedPrimary);
  return { library, primary, hasBible: primary !== null };
}

/** The translation to read, as the optional `translationId` the Bible actions take (undefined when the library is empty). */
export function usePrimaryBibleId(): string | undefined {
  return useBibleLibrary().primary ?? undefined;
}
