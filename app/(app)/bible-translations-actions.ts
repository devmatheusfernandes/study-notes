"use server";

import { createClient } from "@/lib/supabase/server";
import { getSessionUserId } from "@/lib/supabase/auth";

export interface BibleTranslationInfo {
  id: string;
  symbol: string;
  /** MepsLanguageIndex as JW Library stores it (English 0, Portuguese 5). */
  mepsLanguage: number;
  languageCode: string;
  name: string;
  kind: "study" | "reference";
  /** Editions with the same family have identical wording, so marks carry across them. */
  textFamily: string;
  status: "importing" | "ready" | "failed";
}

/** Every translation in the registry — public reference data, the same for everyone. */
export async function listBibleTranslations(): Promise<{ translations?: BibleTranslationInfo[]; error?: string }> {
  const supabase = await createClient();
  const userId = await getSessionUserId(supabase);
  if (!userId) return { error: "Sessão expirada." };

  const { data, error } = await supabase
    .from("bible_translations")
    .select("id, symbol, meps_language, language_code, name, kind, text_family, status")
    .order("name", { ascending: true });
  if (error) return { error: "Não foi possível carregar as traduções." };

  return {
    translations: (data ?? []).map((row) => ({
      id: row.id,
      symbol: row.symbol,
      mepsLanguage: row.meps_language,
      languageCode: row.language_code,
      name: row.name,
      kind: row.kind as "study" | "reference",
      textFamily: row.text_family,
      status: row.status as "importing" | "ready" | "failed",
    })),
  };
}
