"use server";

/**
 * Strong's dictionary: public reference content, readable by any signed-in user
 * (migration 0056), so the regular per-request client is all that's needed.
 */

import { createClient } from "@/lib/supabase/server";
import { getSessionUserId } from "@/lib/supabase/auth";
import { parseStrongQuery } from "@/lib/strong/query";
import type { StrongEntry } from "@/lib/strong/types";

const COLUMNS =
  "id, language, number, lemma, transliteration, pronunciation, part_of_speech, is_aramaic, origin, name_meaning, definition, en_kjv, related";
const MAX_HITS = 7;
/** How many definition matches are ranked before the best few are kept. */
const MAX_CANDIDATES = 200;

interface Row {
  id: string;
  language: "heb" | "grc";
  number: number;
  lemma: string;
  transliteration: string | null;
  pronunciation: string | null;
  part_of_speech: string | null;
  is_aramaic: boolean;
  origin: string | null;
  name_meaning: string | null;
  definition: string | null;
  en_kjv: string | null;
  related: string[];
}

function toEntry(row: Row): StrongEntry {
  return {
    id: row.id,
    language: row.language,
    lemma: row.lemma,
    transliteration: row.transliteration,
    pronunciation: row.pronunciation,
    partOfSpeech: row.part_of_speech,
    isAramaic: row.is_aramaic,
    origin: row.origin,
    nameMeaning: row.name_meaning,
    definition: row.definition,
    kjv: row.en_kjv,
    related: row.related,
  };
}

/** The dictionary has no frequency data: a word in the first sense, early on, is the best hint of relevance. */
function relevance(row: Row, term: string): number {
  const senses = (row.definition ?? "").split("\n");
  const word = new RegExp(`(^| )${term}( |$)`);
  const fold = (s: string) =>
    s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const first = fold((senses[0] ?? "").replace(/^\d[a-z0-9]*\)/, ""));
  if (first === term) return 0;
  if (first.startsWith(`${term} `)) return 1;
  if (word.test(first)) return 2;
  return 3;
}

export async function searchStrong(raw: string): Promise<{ hits: StrongEntry[] }> {
  const query = parseStrongQuery(raw.slice(0, 60));
  if (!query) return { hits: [] };
  const supabase = await createClient();
  if (!(await getSessionUserId(supabase))) return { hits: [] };

  const table = () => supabase.from("strong_entries").select(COLUMNS);
  let rows: Row[] = [];

  if (query.kind === "number") {
    const { data } = await table().eq("id", query.id);
    rows = (data ?? []) as Row[];
  } else if (query.key) {
    const { data } = await table().contains("search_keys", [query.key]).order("language").order("number").limit(MAX_HITS);
    rows = (data ?? []) as Row[];
  }

  if (query.kind === "meaning" && rows.length < MAX_HITS) {
    // `term` is folded to letters, digits and spaces, so it is safe inside the pattern.
    const { data } = await table()
      .filter("definition_folded", "match", `\\m${query.term}\\M`)
      .order("number")
      .limit(MAX_CANDIDATES);
    const seen = new Set(rows.map((r) => r.id));
    const ranked = ((data ?? []) as Row[])
      .filter((r) => !seen.has(r.id))
      .sort((a, b) => relevance(a, query.term) - relevance(b, query.term) || (a.definition?.length ?? 0) - (b.definition?.length ?? 0));
    rows = [...rows, ...ranked];
  }

  return { hits: rows.slice(0, MAX_HITS).map(toEntry) };
}

export async function getStrongEntry(id: string): Promise<{ entry?: StrongEntry; error?: string }> {
  if (!/^[GH]\d{1,4}$/.test(id)) return { error: "Número Strong inválido." };
  const supabase = await createClient();
  if (!(await getSessionUserId(supabase))) return { error: "Sessão expirada." };

  const { data, error } = await supabase.from("strong_entries").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) return { error: "Não foi possível carregar o verbete." };
  if (!data) return { error: `Verbete ${id} não disponível.` };
  return { entry: toEntry(data as Row) };
}
