"use server";

import { createClient } from "@/lib/supabase/server";
import { normalizeHighlightLabel, type HighlightLabels } from "@/lib/jwlibrary/highlight-labels";

export interface UserPreferencesData {
  viewMode?: "grid" | "list";
  selectedSourceFilters?: string[];
  highlightLabels?: HighlightLabels;
  /** Ids (`bible_translations.id`) of the Bibles in the user's library. Undefined = an account from before translations existed, which has the Portuguese Study Bible; a new account starts with `[]`. */
  bibleLibrary?: string[];
  /** The library entry read everywhere a Bible text is shown. */
  primaryBible?: string;
}

const BIBLE_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** Six colours, short titles — anything else is dropped before it reaches the account metadata. */
function cleanHighlightLabels(labels: HighlightLabels): HighlightLabels {
  const clean: HighlightLabels = {};
  for (let index = 1; index <= 6; index++) {
    const value = labels?.[index];
    const label = typeof value === "string" ? normalizeHighlightLabel(value) : "";
    if (label) clean[index] = label;
  }
  return clean;
}

export async function getUserPreferences(): Promise<UserPreferencesData> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Throws rather than answering "no preferences": the client would take that as
  // the truth and overwrite this device's copy with defaults.
  if (!user) throw new Error("Sessão expirada.");

  if (!user.user_metadata?.preferences) {
    return {};
  }

  return user.user_metadata.preferences as UserPreferencesData;
}

export async function updateUserPreferences(
  patch: UserPreferencesData
): Promise<{ error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: "Usuário não autenticado." };

  const currentPreferences = (user.user_metadata?.preferences ?? {}) as UserPreferencesData;
  const updatedPreferences = { ...currentPreferences, ...patch };
  if (patch.highlightLabels) updatedPreferences.highlightLabels = cleanHighlightLabels(patch.highlightLabels);
  if (patch.bibleLibrary) {
    updatedPreferences.bibleLibrary = [...new Set(patch.bibleLibrary.filter((id) => BIBLE_ID.test(id)))].slice(0, 20);
  }
  if (patch.primaryBible !== undefined && !BIBLE_ID.test(patch.primaryBible)) delete updatedPreferences.primaryBible;

  const { error } = await supabase.auth.updateUser({
    data: {
      ...user.user_metadata,
      preferences: updatedPreferences,
    },
  });

  if (error) {
    return { error: error.message };
  }

  return {};
}
