"use client";

import {
  appendGlobalPublicationChapters,
  appendGlobalPublicationExtracts,
  appendGlobalPublicationFootnotes,
  beginGlobalPublicationImport,
  finishGlobalPublicationImport,
  type GlobalPublicationChapterInput,
  type GlobalPublicationExtract,
  type GlobalPublicationFootnoteInput,
} from "@/app/(app)/global-publications-actions";
import {
  appendResearchGuideEntries,
  appendResearchGuideExtracts,
  beginResearchGuideImport,
  finishResearchGuideImport,
  type ResearchGuideEntryInput,
  type ResearchGuideExtractInput,
} from "@/app/(app)/research-guide-actions";
import type { JwPublicationEntry } from "@/app/(app)/jw-publications-actions";
import { splitResearchGuideDocument } from "@/lib/bible/research-guide-parse";
import { isResearchGuideIntroduction, isResearchGuideTopic } from "@/lib/bible/research-guide-topics";
import { sanitizeChapterHtml, rewriteJwpubLinks } from "@/lib/jwpub/sanitize";
import { uploadGlobalMedia, rewriteMediaUrls } from "@/lib/jwpub/media";
import type { JwpubChapter, ParsedJwpub } from "@/lib/jwpub/types";
import { GLOSSARY_SYMBOL } from "@/lib/glossary/query";
import { batchBySize } from "@/lib/utils";
import { GLOBAL_IMPORT_VERSIONS, RESEARCH_GUIDE_IMPORT_VERSION, type JwPublicationSymbol } from "./jw-catalog";

/**
 * A ceiling on each Server Action call's own payload, not a row count: HTML per
 * row varies from a few hundred bytes to 50 KB, and the platform refuses a
 * request body past 4.5 MB whatever `bodySizeLimit` says.
 */
const MAX_BATCH_BYTES = 1.5 * 1024 * 1024;
/** The guide's excerpts carry two search indexes that are built as each row is written. */
const GUIDE_EXTRACT_BATCH_BYTES = 400 * 1024;

export interface JwImportProgress {
  label: string;
  /** 0..1 while downloading; null once the steps have no overall measure. */
  fraction: number | null;
}

/** Document.Class of a biblical glossary term (154) and of a non-biblical one (155); the rest is the title page. */
const GLOSSARY_TERM_CLASSES = new Set([154, 155]);

/** Which documents of each archive are kept. */
const INCLUDE: Record<JwPublicationSymbol, (chapter: JwpubChapter) => boolean> = {
  // The 66 Bible-book pages become the per-verse citations instead (importVerses).
  rsg: (c) => isResearchGuideTopic(c) || isResearchGuideIntroduction(c),
  it: () => true,
  [GLOSSARY_SYMBOL]: (c) => c.docClass !== null && GLOSSARY_TERM_CLASSES.has(c.docClass),
};

/** The guide's Bible-book pages are its Class 3 documents in section 2. */
function isResearchGuideBookPage(chapter: JwpubChapter) {
  return chapter.sectionNumber === 2 && chapter.docClass === 3;
}

async function download(symbol: string, source: string, onFraction: (fraction: number) => void): Promise<Blob> {
  const slices: Blob[] = [];
  let received = 0;
  let total = Infinity;
  let failures = 0;
  while (received < total) {
    try {
      const res = await fetch(`/api/publication-download?${new URLSearchParams({ pub: symbol, source, from: String(received) })}`);
      if (!res.ok) {
        const message = await res.json().then((j: { error?: string }) => j.error).catch(() => undefined);
        throw new Error(message ?? "Não foi possível baixar do jw.org.");
      }
      const size = Number(res.headers.get("x-total-size"));
      const slice = await res.blob();
      if (!size || slice.size === 0) throw new Error("O download veio vazio.");
      total = size;
      received += slice.size;
      slices.push(slice);
      failures = 0;
      onFraction(Math.min(received / total, 1));
    } catch (error) {
      if (++failures > 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2_000 * failures));
    }
  }
  if (received !== total) throw new Error("O download veio incompleto. Tente de novo.");
  return new Blob(slices);
}

/**
 * Writes one batch, halving it when the database refuses: what usually fails is a
 * statement running past its 8 s limit, and a refused statement wrote nothing.
 * A single row that still fails is a real error, and its message is the one shown.
 */
async function send<T>(rows: T[], write: (rows: T[]) => Promise<{ ok: boolean; error?: string }>): Promise<void> {
  const result = await write(rows);
  if (result.ok) return;
  if (rows.length === 1) throw new Error(result.error ?? "A importação parou no meio.");
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  const half = Math.ceil(rows.length / 2);
  await send(rows.slice(0, half), write);
  await send(rows.slice(half), write);
}

/** The previous version is wiped a few seconds at a time; asks until that is done. */
async function afterWipe<T extends { cleaning?: boolean }>(onProgress: (label: string) => void, begin: () => Promise<T>) {
  let result = await begin();
  for (let attempt = 0; result.cleaning && attempt < 300; attempt++) {
    onProgress("Removendo a versão anterior");
    result = await begin();
  }
  if (result.cleaning) throw new Error("Não foi possível remover a versão anterior. Tente de novo.");
  return result;
}

/** The articles read on the Bible page (global_publications). */
async function importArticles(
  symbol: JwPublicationSymbol,
  parsed: ParsedJwpub,
  sourceHash: string,
  onProgress: (label: string) => void
) {
  const importVersion = GLOBAL_IMPORT_VERSIONS[symbol];
  const countLabel = "artigos";
  const kept = parsed.chapters.filter(INCLUDE[symbol]);

  const begin = await afterWipe(onProgress, () =>
    beginGlobalPublicationImport(symbol, parsed.title || parsed.symbol, parsed.mepsLanguageIndex, sourceHash, importVersion)
  );
  if (!begin.ok || !begin.publicationId) {
    throw new Error(begin.error ?? "Não foi possível iniciar a importação.");
  }
  const publicationId = begin.publicationId;

  onProgress("Enviando imagens…");
  const keptMediaRefs = new Set(kept.flatMap((c) => c.mediaRefs));
  const media = new Map([...parsed.media].filter(([name]) => keptMediaRefs.has(name)));
  const mediaUrls = await uploadGlobalMedia(symbol, media, (uploaded, total) => {
    onProgress(`Enviando imagens (${uploaded}/${total})`);
  });

  const citedExtractIds = new Set<number>();
  const chapters: GlobalPublicationChapterInput[] = kept.map((chapter) => {
    const rewritten = rewriteJwpubLinks(
      rewriteMediaUrls(chapter.html, mediaUrls),
      parsed.bibleCitations,
      chapter.documentId,
      parsed.extracts
    );
    // One citation link can name several excerpts, comma-joined.
    for (const match of rewritten.matchAll(/data-jwpub-extract="([\d,]+)"/g)) {
      for (const id of match[1].split(",")) citedExtractIds.add(Number(id));
    }
    return {
      documentId: chapter.documentId,
      mepsDocumentId: chapter.mepsDocumentId,
      position: chapter.position,
      title: chapter.title,
      sectionNumber: chapter.sectionNumber,
      docClass: chapter.docClass,
      contentHtml: sanitizeChapterHtml(rewritten),
    };
  });

  let sent = 0;
  for (const batch of batchBySize(chapters, (c) => c.contentHtml.length, MAX_BATCH_BYTES)) {
    onProgress(`Gravando ${countLabel} (${sent}/${chapters.length})`);
    await send(batch, (rows) => appendGlobalPublicationChapters(symbol, publicationId, rows));
    sent += batch.length;
  }

  // Built lazily per batch rather than all at once: the Guia's cited
  // excerpts alone are well over 100 MB of HTML, and holding a second,
  // sanitized copy of every one of them at the same time doubles that.
  const extractIds = [...citedExtractIds].filter((id) => parsed.extracts.byExtractId.has(id));
  let extractsSent = 0;
  let batch: GlobalPublicationExtract[] = [];
  let batchBytes = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    onProgress(`Gravando trechos citados (${extractsSent}/${extractIds.length})`);
    await send(batch, (rows) => appendGlobalPublicationExtracts(publicationId, rows));
    extractsSent += batch.length;
    batch = [];
    batchBytes = 0;
  };
  for (const id of extractIds) {
    const extract = parsed.extracts.byExtractId.get(id)!;
    const html = sanitizeChapterHtml(rewriteJwpubLinks(rewriteMediaUrls(extract.html, mediaUrls)));
    if (batchBytes + html.length > MAX_BATCH_BYTES) await flush();
    batch.push({
      extractId: id,
      html,
      caption: extract.caption === null ? null : sanitizeChapterHtml(extract.caption),
      refTitle: extract.refTitle,
      refSymbol: extract.refSymbol,
      refMepsDocumentId: extract.refMepsDocumentId,
    });
    batchBytes += html.length;
  }
  await flush();

  if (parsed.footnotes.length > 0) {
    const footnotes: GlobalPublicationFootnoteInput[] = parsed.footnotes.map((footnote) => ({
      footnoteId: footnote.footnoteId,
      contentHtml: sanitizeChapterHtml(
        rewriteJwpubLinks(rewriteMediaUrls(footnote.html, mediaUrls), parsed.bibleCitations)
      ),
    }));
    let footnotesSent = 0;
    for (const footnoteBatch of batchBySize(footnotes, (f) => f.contentHtml.length, MAX_BATCH_BYTES)) {
      onProgress(`Gravando notas de rodapé (${footnotesSent}/${footnotes.length})`);
      await send(footnoteBatch, (rows) => appendGlobalPublicationFootnotes(publicationId, rows));
      footnotesSent += footnoteBatch.length;
    }
  }

  const finished = await finishGlobalPublicationImport(symbol);
  if (!finished.ok) throw new Error(finished.error ?? "Não foi possível concluir a importação.");
}

/** The Study panel's "Guia" tab: citations per verse (bible_research_guide). */
async function importVerses(parsed: ParsedJwpub, sourceHash: string, onProgress: (label: string) => void) {
  onProgress("Separando por versículo…");
  const entries: ResearchGuideEntryInput[] = [];
  // Deduped by extractId here (a story cited from many verses shares the
  // same excerpt) — sending it once per verse would multiply a possibly
  // sizable HTML blob for nothing.
  const extractsById = new Map<number, ResearchGuideExtractInput>();

  for (const chapter of parsed.chapters.filter(isResearchGuideBookPage)) {
    for (const block of splitResearchGuideDocument(chapter.html)) {
      // See lib/jwpub/sanitize.ts: a citation whose data-xtid resolves to
      // an embedded excerpt gets data-jwpub-extract instead of
      // data-jwpub-pubref.
      const rewritten = rewriteJwpubLinks(block.html, new Map(), chapter.documentId, parsed.extracts);
      entries.push({
        bookOrder: block.bookOrder,
        chapter: block.chapter,
        verse: block.verse,
        // Same treatment any other jwpub content gets before it's ever
        // persisted (see lib/jwpub/ingest.ts) — the database only holds
        // trusted markup, so the study panel that renders this later is a
        // plain, unsanitizing renderer.
        contentHtml: sanitizeChapterHtml(rewritten),
      });

      // One citation link can name several excerpts, comma-joined — see
      // rewriteJwpubLinks.
      const citedIds = [...rewritten.matchAll(/data-jwpub-extract="([\d,]+)"/g)].flatMap((m) =>
        m[1].split(",").map(Number)
      );
      for (const id of citedIds) {
        if (extractsById.has(id)) continue;
        const extract = parsed.extracts.byExtractId.get(id);
        if (extract) {
          extractsById.set(id, {
            extractId: id,
            contentHtml: sanitizeChapterHtml(rewriteJwpubLinks(extract.html)),
            caption: extract.caption === null ? null : sanitizeChapterHtml(extract.caption),
            refTitle: extract.refTitle,
            refSymbol: extract.refSymbol,
            refMepsDocumentId: extract.refMepsDocumentId,
          });
        }
      }
    }
  }

  // Checked before the wipe: a future change of markup must not empty the tab.
  if (entries.length === 0) throw new Error("Não encontrei os versículos no arquivo do Guia de Pesquisa.");

  const begin = await afterWipe(onProgress, () =>
    beginResearchGuideImport(parsed.title || parsed.symbol, sourceHash, RESEARCH_GUIDE_IMPORT_VERSION)
  );
  if (!begin.ok) {
    throw new Error(begin.error ?? "Não foi possível iniciar a importação.");
  }

  let sent = 0;
  for (const batch of batchBySize(entries, (e) => e.contentHtml.length, MAX_BATCH_BYTES)) {
    onProgress(`Gravando citações (${sent}/${entries.length})`);
    await send(batch, appendResearchGuideEntries);
    sent += batch.length;
  }

  const extracts = [...extractsById.values()];
  let extractsSent = 0;
  for (const batch of batchBySize(extracts, (e) => e.contentHtml.length, GUIDE_EXTRACT_BATCH_BYTES)) {
    onProgress(`Gravando trechos embutidos (${extractsSent}/${extracts.length})`);
    await send(batch, appendResearchGuideExtracts);
    extractsSent += batch.length;
  }

  const finished = await finishResearchGuideImport();
  if (!finished.ok) throw new Error(finished.error ?? "Não foi possível concluir a importação.");
}

/**
 * Downloads a publication from jw.org, parses it here and writes whatever is out
 * of date. Throws an Error with a message fit for the user; running it again
 * starts over, so a failure halfway is repaired by the next attempt.
 */
export async function importJwPublication(
  entry: JwPublicationEntry,
  onProgress: (progress: JwImportProgress) => void
): Promise<void> {
  if (!entry.source) throw new Error("Não foi possível consultar o jw.org agora.");
  const { symbol } = entry;
  const { hash } = entry.source;
  const step = (label: string) => onProgress({ label, fraction: null });

  onProgress({ label: "Baixando do jw.org", fraction: 0 });
  const file = await download(symbol, hash, (fraction) => onProgress({ label: "Baixando do jw.org", fraction }));

  step("Abrindo arquivo");
  const { parseJwpub } = await import("@/lib/jwpub/parser");
  const parsed = await parseJwpub(file, (stage, current, total) => step(total ? `${stage} (${current}/${total})` : stage));
  if (!parsed.symbol.toLowerCase().startsWith(symbol)) throw new Error("O arquivo baixado não é a publicação esperada.");

  if (entry.verses && !entry.verses.current) await importVerses(parsed, hash, step);
  if (!entry.articles.current) await importArticles(symbol, parsed, hash, step);
}
