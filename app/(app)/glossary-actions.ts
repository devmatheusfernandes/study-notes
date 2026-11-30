"use server";

/**
 * "@gloss palavra": terms of the "Glossário da Bíblia", imported once as a
 * global publication (readable by any signed-in user, migration 0038), so the
 * regular per-request client is all that's needed.
 */

import { createClient } from "@/lib/supabase/server";
import { getSessionUserId } from "@/lib/supabase/auth";
import { GLOSSARY_SYMBOL, glossaryRank, parseGlossaryQuery } from "@/lib/glossary/query";

export interface GlossaryHit {
  mepsDocumentId: number;
  title: string;
  /** The entry's body, saved with the chip so it opens offline. */
  html: string;
}

const MAX_HITS = 7;

/**
 * The title is the panel's header already. Paragraph ids are dropped because a
 * saved copy that has them is read as a cited excerpt of a longer article.
 */
function toSnapshot(html: string): string {
  return html
    .replace(/<header[\s\S]*?<\/header>/i, "")
    .replace(/<p\b[^>]*>\s*<\/p>/g, "")
    .replace(/\s(?:data-pid|id)="[^"]*"/g, "")
    .trim();
}

export async function searchGlossary(raw: string): Promise<{ hits: GlossaryHit[] }> {
  const term = parseGlossaryQuery(raw.slice(0, 60));
  if (!term) return { hits: [] };
  const supabase = await createClient();
  if (!(await getSessionUserId(supabase))) return { hits: [] };

  const { data: publication } = await supabase
    .from("global_publications")
    .select("id")
    .eq("symbol", GLOSSARY_SYMBOL)
    .maybeSingle();
  if (!publication) return { hits: [] };

  // A few hundred titles: matched here, accents folded, in one request.
  const { data: titles } = await supabase
    .from("global_publication_chapters")
    .select("document_id, title")
    .eq("publication_id", publication.id)
    .order("position");
  const best = (titles ?? [])
    .flatMap((row) => {
      const rank = glossaryRank(row.title, term);
      return rank === null ? [] : [{ documentId: row.document_id as number, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_HITS);
  if (best.length === 0) return { hits: [] };

  const { data: rows } = await supabase
    .from("global_publication_chapters")
    .select("document_id, meps_document_id, title, content_html")
    .eq("publication_id", publication.id)
    .in(
      "document_id",
      best.map((b) => b.documentId)
    );
  const byId = new Map((rows ?? []).map((row) => [row.document_id as number, row]));

  return {
    hits: best.flatMap(({ documentId }) => {
      const row = byId.get(documentId);
      if (!row || row.meps_document_id === null) return [];
      return [{ mepsDocumentId: row.meps_document_id, title: row.title, html: toSnapshot(row.content_html ?? "") }];
    }),
  };
}
