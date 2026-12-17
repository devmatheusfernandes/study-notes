"use server";

import { createClient } from "@/lib/supabase/server";
import { getSessionUserId } from "@/lib/supabase/auth";
import { fetchJwSourceFile } from "@/lib/bible/import/catalog";
import {
  GLOBAL_IMPORT_VERSIONS,
  JW_PUBLICATION_LANGUAGE,
  JW_PUBLICATIONS,
  jwSourceHash,
  RESEARCH_GUIDE_IMPORT_VERSION,
  type JwPublicationSymbol,
} from "@/lib/publications/jw-catalog";

/** One thing a download fills: a publication has one, the Guia de Pesquisa two. */
export interface JwImportState {
  count: number;
  importedAt: string | null;
  /** Matches the file jw.org serves today, imported by the current pipeline. */
  current: boolean;
}

export interface JwPublicationEntry {
  symbol: JwPublicationSymbol;
  /** jw.org's file today; null when it couldn't be asked. */
  source: { hash: string; sizeBytes: number | null; modified: string | null } | null;
  articles: JwImportState;
  /** Guia de Pesquisa only: the per-verse citations of the Study panel's "Guia" tab. */
  verses: JwImportState | null;
}

interface MetaRow {
  source_hash: string | null;
  import_version: number | null;
  imported_at: string | null;
}

/**
 * A copy sent by hand (before downloads existed) stored the file's own SHA-256,
 * which can't be compared with jw.org's checksum — it counts as current when it
 * was imported after jw.org's file last changed.
 */
function isCurrent(meta: MetaRow | null, version: number, source: JwPublicationEntry["source"]): boolean {
  if (!meta?.imported_at || meta.import_version !== version) return false;
  if (!source) return true;
  if (meta.source_hash?.startsWith("jw:")) return meta.source_hash === source.hash;
  return source.modified !== null && new Date(meta.imported_at) > new Date(source.modified);
}

export async function listJwPublications(): Promise<{ entries?: JwPublicationEntry[]; error?: string }> {
  const supabase = await createClient();
  if (!(await getSessionUserId(supabase))) return { error: "Sessão expirada." };

  const [{ data: metas, error }, { data: guide, error: guideError }, sources] = await Promise.all([
    supabase.from("global_publications_meta").select("symbol, source_hash, import_version, imported_at, chapter_count"),
    supabase
      .from("bible_research_guide_meta")
      .select("source_hash, import_version, imported_at, entry_count")
      .single(),
    Promise.all(JW_PUBLICATIONS.map((symbol) => fetchJwSourceFile(symbol, JW_PUBLICATION_LANGUAGE))),
  ]);
  if (error || guideError) return { error: "Não foi possível consultar o que já está importado." };

  const entries = JW_PUBLICATIONS.map((symbol, i): JwPublicationEntry => {
    const file = sources[i];
    const source = file ? { hash: jwSourceHash(file), sizeBytes: file.sizeBytes, modified: file.modified } : null;
    const meta = metas?.find((m) => m.symbol === symbol) ?? null;
    return {
      symbol,
      source,
      articles: {
        count: meta?.chapter_count ?? 0,
        importedAt: meta?.imported_at ?? null,
        current: isCurrent(meta, GLOBAL_IMPORT_VERSIONS[symbol], source),
      },
      verses:
        symbol === "rsg"
          ? {
              count: guide?.entry_count ?? 0,
              importedAt: guide?.imported_at ?? null,
              current: isCurrent(guide, RESEARCH_GUIDE_IMPORT_VERSION, source),
            }
          : null,
    };
  });
  return { entries };
}
