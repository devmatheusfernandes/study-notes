import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Which document "(sfg 10)" means. Titles rarely carry the number ("Assuntos
 * médicos" is chapter 10 and the 14th document), so in order: the archive's own
 * table of contents, the heading printed in the chapter ("CAPÍTULO 10",
 * "LIÇÃO 3"), then the title and the position.
 */

type ChapterLike = { document_id: number; position: number; title: string };

function titleMatchesNumber(title: string, wanted: number): boolean {
  const normalized = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  const labelled = new RegExp(`(?:licao|capitulo|cap\\.?|estudo|secao|parte|artigo)\\s*0*${wanted}(?!\\d)`);
  if (labelled.test(normalized)) return true;
  const leading = /^\s*0*(\d{1,3})(?!\d)/.exec(normalized);
  return leading !== null && Number(leading[1]) === wanted;
}

const LABEL = "(cap[íi]tulo|li[çc][ãa]o|livro b[íi]blico n[úu]mero)";

/** The text a chapter opens with: its `<header>`, or the first two paragraphs. */
function openingText(html: string): string {
  const header = /<header>[\s\S]*?<\/header>/i.exec(html)?.[0];
  const opening = header ?? (html.match(/<p\b[\s\S]*?<\/p>/gi) ?? []).slice(0, 2).join(" ");
  return opening.replace(/<[^>]+>/g, " ").replace(/&nbsp;| /g, " ").replace(/\s+/g, " ");
}

export async function findChapterByNumber<T extends ChapterLike>(
  supabase: SupabaseClient,
  source: { table: "jwpub_chapters" | "global_publication_chapters"; publicationId: string },
  chapters: T[],
  wanted: number
): Promise<T | undefined> {
  const byDocument = (id: number) => chapters.find((c) => c.document_id === id);

  if (source.table === "jwpub_chapters") {
    const { data } = await supabase
      .from("jwpub_toc_items")
      .select("document_id")
      .eq("publication_id", source.publicationId)
      .eq("number", String(wanted))
      .not("document_id", "is", null)
      .order("position")
      .limit(1);
    const hit = data?.[0] ? byDocument(data[0].document_id) : undefined;
    if (hit) return hit;
  }

  // The database narrows to documents that mention "capítulo N" at the start of
  // an element; only those are read to see whether it is their own heading.
  const { data: candidates } = await supabase
    .from(source.table)
    .select("document_id, content_html")
    .eq("publication_id", source.publicationId)
    .filter("content_html", "imatch", `>\\s*${LABEL}(\\s|&nbsp;)*0*${wanted}[^0-9]`)
    .order("position")
    .limit(15);
  const heading = new RegExp(`${LABEL} *0*${wanted}(?![0-9])`, "i");
  for (const row of candidates ?? []) {
    const hit = heading.test(openingText(row.content_html ?? "")) ? byDocument(row.document_id) : undefined;
    if (hit) return hit;
  }

  return (
    chapters.find((c) => titleMatchesNumber(c.title, wanted)) ??
    // Position is 0-based, so "chapter 2" is index 2 only with a cover at 0.
    chapters.find((c) => c.position === wanted) ??
    chapters.find((c) => c.position === wanted - 1)
  );
}
