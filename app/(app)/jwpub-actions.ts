"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { citesAttribute, sharedNoteContext } from "@/lib/notes/shared-context";
import { findChapterByNumber } from "@/lib/jwpub/chapter-by-number";
import { updateNoteRow } from "@/app/(app)/notes-actions";
import { encryptText, decryptText } from "@/lib/encryption";
import {
  ALLOWED_IMAGE_EXTENSIONS,
  JWPUB_MEDIA_BUCKET,
  JWPUB_MEDIA_BATCH_SIZE,
  MAX_IMAGE_SIZE,
} from "@/lib/storage-config";
import type { ChapterSummary, JwpubTocItem, PublicationSummary } from "@/lib/jwpub/types";

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

/**
 * Confirms the caller owns the publication and hands back its id. Reading the
 * row through the per-request (RLS-scoped) client IS the ownership check —
 * a row belonging to someone else simply isn't visible.
 */
async function ownedPublication(
  supabase: Awaited<ReturnType<typeof createClient>>,
  publicationId: string
) {
  const { data } = await supabase
    .from("jwpub_publications")
    .select("id")
    .eq("id", publicationId)
    .single();
  return data?.id ?? null;
}

export interface SavePublicationInput {
  noteId: string;
  symbol: string;
  title: string;
  mepsLanguageIndex: number | null;
  year: number | null;
  issueTagNumber: number | null;
  chapters: { documentId: number; mepsDocumentId: number | null; position: number; title: string }[];
}

const MONTH_NAMES_PT = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/**
 * `Publication.Title` inside a .jwpub is the SERIES name ("A Sentinela
 * Anunciando o Reino de Jeová (Estudo)"), the same for every single monthly
 * issue — every Watchtower a user uploads ends up with an identical title,
 * with no way to tell November's from December's apart in the notes list.
 * `IssueTagNumber` is what actually varies per issue (it has to: it's part of
 * the .jwpub decryption key derivation, see lib/jwpub/crypto.ts, so two
 * different months' issues can't share one), formatted YYYYMM for a monthly
 * periodical or YYYYMMDD for a dated one (e.g. the midweek Meeting
 * Workbook) — either way the first 6 digits are year+month, which is enough
 * to build a real, distinguishing label without needing to know which of
 * the two shapes a given publication uses.
 */
function formatIssuePeriod(issueTagNumber: number | null): string | null {
  if (!issueTagNumber) return null;
  const str = String(issueTagNumber);
  if (str.length < 6) return null;

  const year = parseInt(str.slice(0, 4), 10);
  const month = parseInt(str.slice(4, 6), 10);
  if (!Number.isFinite(year) || month < 1 || month > 12) return null;

  return `${MONTH_NAMES_PT[month - 1]} de ${year}`;
}

/** Swaps a bare trailing "— <year>" (already baked into the raw title for annual publications) for the fuller "— <mês> de <year>" when we can tell which month, so re-processing an issue doesn't pile up "— 2026 — outubro de 2026". Appends outright if there's no such suffix to replace. */
function withIssuePeriod(rawTitle: string, issueTagNumber: number | null): string {
  const period = formatIssuePeriod(issueTagNumber);
  if (!period) return rawTitle;
  const withoutYearSuffix = rawTitle.replace(/\s*[—-]\s*\d{4}\s*$/, "").trimEnd();
  return `${withoutYearSuffix} — ${period}`;
}

export interface ExistingPublicationCopy {
  noteId: string;
  title: string;
}

/**
 * Publications already in the caller's library that are the same one as a
 * file about to be uploaded (newest first), so the upload can offer to update
 * instead of adding a twin. `year` is only given for a symbol that carried it
 * ("es26" is stored as "es"), where a different year is a different book; a
 * revised edition of an ordinary book may change its year and is still the
 * same publication.
 */
export async function findExistingPublications(input: {
  symbol: string;
  mepsLanguageIndex: number | null;
  issueTagNumber: number | null;
  year: number | null;
}): Promise<ExistingPublicationCopy[]> {
  const { supabase, user } = await requireUser();
  if (!user || !input.symbol) return [];

  const { data } = await supabase
    .from("jwpub_publications")
    .select("note_id, title, meps_language_index, issue_tag_number, year, notes!inner(status)")
    .eq("user_id", user.id)
    .eq("symbol", input.symbol)
    .eq("status", "ready")
    .neq("notes.status", "trashed")
    .order("created_at", { ascending: false });

  return (data ?? [])
    .filter(
      (row) =>
        row.meps_language_index === input.mepsLanguageIndex &&
        (row.issue_tag_number ?? 0) === (input.issueTagNumber ?? 0) &&
        (input.year === null || row.year === input.year)
    )
    .map((row) => ({ noteId: row.note_id as string, title: row.title as string }));
}

/** Creates (or replaces) the publication row plus one stub per chapter. */
export async function savePublication(
  input: SavePublicationInput
): Promise<{ publicationId?: string; title?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  // RLS makes this select the ownership check for the note itself.
  const { data: note } = await supabase
    .from("notes")
    .select("id")
    .eq("id", input.noteId)
    .single();
  if (!note) return { error: "Publicação não encontrada." };

  // "Sua resposta" is the user's OWN writing, not parsed content, and it
  // cascades away with the publication row (jwpub_answers.publication_id is
  // `on delete cascade`, migration 0007) — so it's carried across the
  // replace below by hand. Its key `(document_id, pid)` comes from the
  // archive itself and is stable across a reimport of the same publication,
  // which is what makes this a straight re-attach rather than a remap.
  // Highlights and notes need no such treatment: they live in the
  // `jwlibrary_*` tables keyed by location (key_symbol + meps_document_id +
  // …), never by publication_id, and their `resolved_publication_id`
  // snapshot is `on delete set null` and re-resolved on every read anyway
  // (see listJwlibraryContent).
  const { data: previousPublication } = await supabase
    .from("jwpub_publications")
    .select("id")
    .eq("note_id", input.noteId)
    .maybeSingle();
  const { data: previousAnswers } = previousPublication
    ? await supabase
        .from("jwpub_answers")
        .select("document_id, pid, answer")
        .eq("publication_id", previousPublication.id)
    : { data: null };

  // A newer edition can renumber `DocumentId` (it is local to each archive),
  // so an answer follows its document's MepsDocumentId, which doesn't change.
  const { data: previousChapters } =
    previousPublication && previousAnswers?.length
      ? await supabase
          .from("jwpub_chapters")
          .select("document_id, meps_document_id")
          .eq("publication_id", previousPublication.id)
      : { data: null };
  const previousMepsId = new Map((previousChapters ?? []).map((c) => [c.document_id, c.meps_document_id]));
  const newDocumentId = new Map(input.chapters.map((c) => [c.mepsDocumentId, c.documentId]));
  const carriedDocumentId = (documentId: number): number => {
    const mepsId = previousMepsId.get(documentId);
    return (mepsId != null ? newDocumentId.get(mepsId) : undefined) ?? documentId;
  };

  // Re-ingesting replaces whatever was there: chapters/footnotes/extracts cascade away.
  await supabase.from("jwpub_publications").delete().eq("note_id", input.noteId);

  const displayTitle = withIssuePeriod(input.title, input.issueTagNumber);

  const { data: publication, error } = await supabase
    .from("jwpub_publications")
    .insert({
      user_id: user.id,
      note_id: input.noteId,
      symbol: input.symbol,
      title: displayTitle,
      meps_language_index: input.mepsLanguageIndex,
      year: input.year,
      issue_tag_number: input.issueTagNumber,
      status: "ready",
    })
    .select("id")
    .single();

  if (error || !publication) return { error: "Não foi possível registrar a publicação." };

  // Best-effort: losing a re-attach would be bad, but failing the whole
  // ingest over it would leave the user with no publication at all.
  if (previousAnswers && previousAnswers.length > 0) {
    await supabase
      .from("jwpub_answers")
      .insert(
        previousAnswers.map((row) => ({
          user_id: user.id,
          publication_id: publication.id,
          document_id: carriedDocumentId(row.document_id),
          pid: row.pid,
          answer: row.answer,
        }))
      )
      .then(({ error: answersError }) => {
        if (answersError) console.error("Não foi possível preservar as respostas ao reprocessar:", answersError);
      });
  }

  // The note row was created with the raw filename as its title (before
  // parsing knew any better) — swap in the publication's real title now that
  // we have it. Best-effort: a failure here shouldn't fail the whole ingest,
  // it just leaves the filename as the title.
  if (displayTitle.trim() !== "") {
    await updateNoteRow(input.noteId, { title: displayTitle }).catch(() => {});
  }

  if (input.chapters.length > 0) {
    const { error: chaptersError } = await supabase.from("jwpub_chapters").insert(
      input.chapters.map((chapter) => ({
        user_id: user.id,
        publication_id: publication.id,
        document_id: chapter.documentId,
        meps_document_id: chapter.mepsDocumentId,
        position: chapter.position,
        title: chapter.title,
      }))
    );
    if (chaptersError) return { error: "Não foi possível registrar os capítulos." };
  }

  return { publicationId: publication.id, title: displayTitle };
}

/** One call per chapter — a whole publication's HTML in a single action would be a huge payload. */
export async function saveChapterContent(
  publicationId: string,
  documentId: number,
  html: string
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!(await ownedPublication(supabase, publicationId))) return { error: "Acesso negado." };

  const { error } = await supabase
    .from("jwpub_chapters")
    .update({ content_html: html })
    .eq("publication_id", publicationId)
    .eq("document_id", documentId);

  return error ? { error: "Não foi possível salvar o capítulo." } : {};
}

export async function saveFootnotes(
  publicationId: string,
  footnotes: { footnoteId: number; html: string }[]
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!(await ownedPublication(supabase, publicationId))) return { error: "Acesso negado." };
  if (footnotes.length === 0) return {};

  const { error } = await supabase.from("jwpub_footnotes").upsert(
    footnotes.map((footnote) => ({
      user_id: user.id,
      publication_id: publicationId,
      footnote_id: footnote.footnoteId,
      content_html: footnote.html,
    })),
    { onConflict: "publication_id,footnote_id" }
  );

  return error ? { error: "Não foi possível salvar as notas de rodapé." } : {};
}

/**
 * Replaces the publication's table of contents. Delete-then-insert: the whole
 * tree is written together on (re)processing, and a newer archive can drop
 * items an older one had.
 */
export async function saveToc(
  publicationId: string,
  items: JwpubTocItem[]
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!(await ownedPublication(supabase, publicationId))) return { error: "Acesso negado." };

  const { error: deleteError } = await supabase.from("jwpub_toc_items").delete().eq("publication_id", publicationId);
  if (deleteError) return { error: "Não foi possível salvar o sumário." };
  if (items.length === 0) return {};

  const { error } = await supabase.from("jwpub_toc_items").insert(
    items.map((item) => ({
      user_id: user.id,
      publication_id: publicationId,
      item_id: item.itemId,
      parent_item_id: item.parentId,
      position: item.position,
      title: item.title,
      number: item.number,
      location: item.location,
      schema_type: item.schemaType,
      document_id: item.documentId,
    }))
  );
  return error ? { error: "Não foi possível salvar o sumário." } : {};
}

/** One embedded excerpt, as the reader renders it. See JwpubExtract in lib/jwpub/types.ts. */
export interface JwpubExtractRow {
  extractId: number;
  html: string;
  /** Pre-built markup naming the source article — often the only place its name appears at all. */
  caption: string | null;
  refTitle: string | null;
  refSymbol: string | null;
  /** The document the excerpt came from, so the panel can offer the full publication (resolve or download). */
  refMepsDocumentId: number | null;
}

export async function saveExtracts(
  publicationId: string,
  extracts: JwpubExtractRow[]
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!(await ownedPublication(supabase, publicationId))) return { error: "Acesso negado." };
  if (extracts.length === 0) return {};

  const { error } = await supabase.from("jwpub_extracts").upsert(
    extracts.map((extract) => ({
      user_id: user.id,
      publication_id: publicationId,
      extract_id: extract.extractId,
      content_html: extract.html,
      caption: extract.caption,
      ref_title: extract.refTitle,
      ref_symbol: extract.refSymbol,
      ref_meps_document_id: extract.refMepsDocumentId,
    })),
    { onConflict: "publication_id,extract_id" }
  );

  return error ? { error: "Não foi possível salvar os trechos citados." } : {};
}

/**
 * The excerpts behind one citation link (`data-jwpub-extract="12,13,14"`).
 * Fetched on click rather than shipped with the chapter — a chapter's
 * excerpts together are far larger than the chapter itself, and most are
 * never opened.
 */
export async function getExtracts(
  publicationId: string,
  extractIds: number[]
): Promise<{ extracts?: JwpubExtractRow[]; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  const ids = extractIds.filter((id) => Number.isFinite(id));
  if (ids.length === 0) return { extracts: [] };

  const { data, error } = await supabase
    .from("jwpub_extracts")
    .select("extract_id, content_html, caption, ref_title, ref_symbol, ref_meps_document_id")
    .eq("publication_id", publicationId)
    .in("extract_id", ids);

  if (error) return { error: "Não foi possível carregar o trecho citado." };

  // Returned in the order the citation named them, not the database's.
  // Excerpts stored as binary noise by an older import (U+FFFD everywhere) are
  // skipped; reprocessing the publication (↻) rewrites them correctly.
  const byId = new Map(
    (data ?? []).filter((row) => !String(row.content_html).includes("�")).map((row) => [
      row.extract_id,
      {
        extractId: row.extract_id,
        html: row.content_html,
        caption: row.caption,
        refTitle: row.ref_title,
        refSymbol: row.ref_symbol,
        refMepsDocumentId: row.ref_meps_document_id,
      } satisfies JwpubExtractRow,
    ])
  );
  return { extracts: ids.map((id) => byId.get(id)).filter((row): row is JwpubExtractRow => row !== undefined) };
}

/**
 * Same as getExtracts, addressed by the NOTE the publication was imported
 * under. A pasted citation carries it because reprocessing a publication
 * gives it a new id: the id stamped at copy time then points at nothing,
 * while the note, and the extract ids (the archive's own), stay the same.
 */
export async function getExtractsByNote(
  noteId: string,
  extractIds: number[]
): Promise<{ extracts?: JwpubExtractRow[]; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  const { data: publication } = await supabase
    .from("jwpub_publications")
    .select("id")
    .eq("note_id", noteId)
    .eq("status", "ready")
    .maybeSingle();
  if (!publication) return { extracts: [] };
  return getExtracts(publication.id, extractIds);
}

/**
 * The offline download reads a whole publication through these, in slices: a
 * Server Action response is capped (about 4.5 MB on Vercel), and one chapter —
 * let alone all of them — can outweigh that. Each slice stops once it has
 * roughly this many characters, always returning at least one row so a single
 * big row can't stall the download.
 */
const OFFLINE_SLICE_CHARS = 1_500_000;

function takeWithinBudget<T>(rows: T[], size: (row: T) => number): T[] {
  const taken: T[] = [];
  let used = 0;
  for (const row of rows) {
    const rowSize = size(row);
    if (taken.length > 0 && used + rowSize > OFFLINE_SLICE_CHARS) break;
    taken.push(row);
    used += rowSize;
  }
  return taken;
}

/** The HTML of the requested chapters, as many as fit one slice — the caller asks again for whichever it didn't get back. */
export async function getOfflineChapters(
  publicationId: string,
  documentIds: number[]
): Promise<{ chapters?: { documentId: number; html: string }[]; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  const ids = documentIds.filter((id) => Number.isFinite(id)).slice(0, 8);
  if (ids.length === 0) return { chapters: [] };

  const { data, error } = await supabase
    .from("jwpub_chapters")
    .select("document_id, content_html")
    .eq("publication_id", publicationId)
    .in("document_id", ids);
  if (error) return { error: "Não foi possível baixar os capítulos." };

  const byId = new Map((data ?? []).map((row) => [row.document_id as number, (row.content_html as string | null) ?? ""]));
  const ordered = ids.filter((id) => byId.has(id)).map((id) => ({ documentId: id, html: byId.get(id) ?? "" }));
  return { chapters: takeWithinBudget(ordered, (c) => c.html.length) };
}

/** Footnotes after `afterFootnoteId`, one slice at a time; `nextCursor` is null once there are no more. */
export async function getOfflineFootnotes(
  publicationId: string,
  afterFootnoteId: number
): Promise<{ footnotes?: { footnoteId: number; html: string }[]; nextCursor?: number | null; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const PAGE = 500;
  const { data, error } = await supabase
    .from("jwpub_footnotes")
    .select("footnote_id, content_html")
    .eq("publication_id", publicationId)
    .gt("footnote_id", afterFootnoteId)
    .order("footnote_id", { ascending: true })
    .limit(PAGE);
  if (error) return { error: "Não foi possível baixar as notas de rodapé." };

  const rows = (data ?? []).map((row) => ({ footnoteId: row.footnote_id as number, html: (row.content_html as string) ?? "" }));
  const taken = takeWithinBudget(rows, (r) => r.html.length);
  const exhausted = taken.length === rows.length && rows.length < PAGE;
  return { footnotes: taken, nextCursor: exhausted ? null : taken[taken.length - 1].footnoteId };
}

/** Embedded excerpts after `afterExtractId`, one slice at a time; `nextCursor` is null once there are no more. */
export async function getOfflineExtracts(
  publicationId: string,
  afterExtractId: number
): Promise<{ extracts?: JwpubExtractRow[]; nextCursor?: number | null; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const PAGE = 100;
  const { data, error } = await supabase
    .from("jwpub_extracts")
    .select("extract_id, content_html, caption, ref_title, ref_symbol, ref_meps_document_id")
    .eq("publication_id", publicationId)
    .gt("extract_id", afterExtractId)
    .order("extract_id", { ascending: true })
    .limit(PAGE);
  if (error) return { error: "Não foi possível baixar os trechos citados." };

  const rows: JwpubExtractRow[] = (data ?? []).map((row) => ({
    extractId: row.extract_id,
    html: row.content_html,
    caption: row.caption,
    refTitle: row.ref_title,
    refSymbol: row.ref_symbol,
    refMepsDocumentId: row.ref_meps_document_id,
  }));
  const taken = takeWithinBudget(rows, (r) => r.html.length + (r.caption?.length ?? 0));
  const exhausted = taken.length === rows.length && rows.length < PAGE;
  return { extracts: taken, nextCursor: exhausted ? null : taken[taken.length - 1].extractId };
}

export async function markPublicationFailed(noteId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  await supabase.from("jwpub_publications").delete().eq("note_id", noteId);
  const { error } = await supabase.from("jwpub_publications").insert({
    user_id: user.id,
    note_id: noteId,
    status: "failed",
  });

  return error ? { error: "Não foi possível registrar a falha." } : {};
}

/** Metadata + chapter list, deliberately without `content_html` so opening the reader stays cheap. */
export async function getPublication(
  noteId: string
): Promise<{
  publication?: PublicationSummary;
  chapters?: ChapterSummary[];
  /** The publication's own contents tree; empty for one imported before it was read (reprocess to get it). */
  toc?: JwpubTocItem[];
  error?: string;
}> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data: publication } = await supabase
    .from("jwpub_publications")
    .select("id, symbol, title, status, meps_language_index, issue_tag_number")
    .eq("note_id", noteId)
    .maybeSingle();

  if (!publication) return {};

  // NOT content_html here — ChapterSummary is "deliberately without the HTML"
  // (see its own doc comment in lib/jwpub/types.ts), but this used to select
  // the column anyway just to derive `hasContent`, which nothing in the app
  // actually reads. For a real publication that's every chapter's full body
  // shipped from Postgres to this Server Action and straight into the
  // garbage — on every single open of the reader, before the client's own
  // per-chapter getChapter() call (below) fetches the one chapter it's about
  // to show. `hasContent` stays in the type/response shape unchanged, just
  // hardcoded true — `chapters.length === 0` (jwpub-reader.tsx's `failed`
  // check) is what actually detects a publication with nothing parsed.
  const { data: chapters } = await supabase
    .from("jwpub_chapters")
    .select("document_id, meps_document_id, position, title")
    .eq("publication_id", publication.id)
    .order("position", { ascending: true });

  const { data: tocRows } = await supabase
    .from("jwpub_toc_items")
    .select("item_id, parent_item_id, position, title, number, location, schema_type, document_id")
    .eq("publication_id", publication.id)
    .order("position", { ascending: true });

  return {
    toc: (tocRows ?? []).map((row) => ({
      itemId: row.item_id,
      parentId: row.parent_item_id,
      position: row.position,
      title: row.title,
      number: row.number,
      location: row.location,
      schemaType: row.schema_type,
      documentId: row.document_id,
    })),
    publication: {
      id: publication.id,
      symbol: publication.symbol,
      title: publication.title,
      status: publication.status as PublicationSummary["status"],
      mepsLanguageIndex: publication.meps_language_index,
      issueTagNumber: publication.issue_tag_number,
    },
    chapters: (chapters ?? []).map((chapter) => ({
      documentId: chapter.document_id,
      mepsDocumentId: chapter.meps_document_id,
      position: chapter.position,
      title: chapter.title,
      hasContent: true,
    })),
  };
}

export async function getChapter(
  publicationId: string,
  documentId: number
): Promise<{ html?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data } = await supabase
    .from("jwpub_chapters")
    .select("content_html")
    .eq("publication_id", publicationId)
    .eq("document_id", documentId)
    .maybeSingle();

  if (!data) return { error: "Capítulo não encontrado." };
  return { html: data.content_html ?? "" };
}

/** Escapes Postgres LIKE/ILIKE metacharacters so a literal "%" or "_" typed by the user doesn't act as a wildcard. */
function escapeLikePattern(value: string): string {
  return value.replace(/[%_\\]/g, (ch) => `\\${ch}`);
}

export interface JwpubSearchMatch {
  noteId: string;
  /** Which chapter to deep-link into (`?doc=`) — null for a footnote-only match, since jwpub_footnotes carries no back-reference to the chapter that cites it. */
  documentId: number | null;
  before: string;
  match: string;
  after: string;
}

/** Strips tags for a plain-text snippet — regex-based, not DOMParser, since this runs server-side (same reasoning as lib/note-images.ts). */
function stripHtmlForSnippet(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Plain-text context window centered on the first case-insensitive occurrence of `query` in `html` — null if it isn't actually there (a chapter/footnote can match the broader ILIKE pattern via a different word ordering than an exact substring). */
function buildSnippet(
  html: string,
  query: string,
  contextChars = 60
): { before: string; match: string; after: string } | null {
  const text = stripHtmlForSnippet(html);
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return null;

  const start = Math.max(0, idx - contextChars);
  const end = Math.min(text.length, idx + query.length + contextChars);
  return {
    before: (start > 0 ? "…" : "") + text.slice(start, idx),
    match: text.slice(idx, idx + query.length),
    after: text.slice(idx + query.length, end) + (end < text.length ? "…" : ""),
  };
}

/**
 * Notes whose `.jwpub` publication contains `query` in a chapter or
 * footnote, with a preview snippet and (for a chapter match) which chapter
 * to open — the notes-page search bar only ever sees `notes.title`/`body`
 * (see lib/search.ts), and for a jwpub-type note `body` is just an encrypted
 * file-size string, never the real publication text (that lives here,
 * unencrypted per the migration's own note). This is the one extra
 * server round-trip that closes that gap: called debounced from
 * notes-collection.tsx and merged into the client-side title/body match, and
 * its documentId/query are carried into the note's URL (the same `?doc=` +
 * `?text=` convention chat-message.tsx already uses) so opening the note
 * jumps straight to the match instead of just its first chapter.
 */
export async function searchJwpubContent(query: string): Promise<{ matches: JwpubSearchMatch[] }> {
  const { supabase, user } = await requireUser();
  const trimmed = query.trim();
  if (!user || trimmed.length < 2) return { matches: [] };

  const pattern = `%${escapeLikePattern(trimmed)}%`;
  const [{ data: chapterRows }, { data: footnoteRows }] = await Promise.all([
    supabase.from("jwpub_chapters").select("publication_id, document_id, content_html").ilike("content_html", pattern),
    supabase.from("jwpub_footnotes").select("publication_id, content_html").ilike("content_html", pattern),
  ]);

  const publicationIds = [
    ...new Set([...(chapterRows ?? []), ...(footnoteRows ?? [])].map((row) => row.publication_id)),
  ];
  if (publicationIds.length === 0) return { matches: [] };

  const { data: publications } = await supabase
    .from("jwpub_publications")
    .select("id, note_id")
    .in("id", publicationIds);
  const noteIdByPublication = new Map((publications ?? []).map((p) => [p.id, p.note_id]));

  // A chapter match wins over a footnote match for the same note — it's the
  // one that actually deep-links to a specific chapter.
  const matches = new Map<string, JwpubSearchMatch>();

  for (const row of chapterRows ?? []) {
    const noteId = noteIdByPublication.get(row.publication_id);
    if (!noteId || matches.has(noteId) || !row.content_html) continue;
    const snippet = buildSnippet(row.content_html, trimmed);
    if (!snippet) continue;
    matches.set(noteId, { noteId, documentId: row.document_id, ...snippet });
  }

  for (const row of footnoteRows ?? []) {
    const noteId = noteIdByPublication.get(row.publication_id);
    if (!noteId || matches.has(noteId)) continue;
    const snippet = buildSnippet(row.content_html, trimmed);
    if (!snippet) continue;
    matches.set(noteId, { noteId, documentId: null, ...snippet });
  }

  return { matches: [...matches.values()] };
}

export interface ResolvedJwpubReference {
  mepsDocumentId: number;
  /** `null` for a global publication (see below) — there's no per-user note behind it. */
  noteId: string | null;
  publicationId: string;
  publicationTitle: string;
  documentId: number;
  chapterTitle: string;
  /**
   * Set only for a hit against the shared `global_publication_chapters`
   * table (Perspicaz and any future single-copy reference work — see
   * supabase/migrations/0038_global_publications.sql) — the content is
   * already in hand, so a caller can skip the `getChapter` round trip that a
   * per-user hit still needs. `isGlobal` doubles as "hide the 'abrir
   * publicação completa' button": there's no per-user note/reader route
   * for this content yet.
   */
  contentHtml?: string;
  isGlobal?: boolean;
  /** `global_publications.symbol` ("it", "rsg") — set only alongside `isGlobal`, so a caller can open the publication's own page on /bible. */
  symbol?: string;
}

/**
 * Batch-resolves `jwpub://p/T:<mepsDocumentId>/…` cross-references (see
 * rewriteJwpubLinks in lib/jwpub/sanitize.ts) against the caller's own
 * already-ingested publications — deliberately dynamic, not done once at
 * ingest time, since a reference that's inert today becomes clickable the
 * moment the user uploads the publication it points to (and vice versa if
 * they later delete it).
 *
 * Falls back to the shared global_publication_chapters table (0038) for
 * whatever's still unresolved after that — a citation into Perspicaz
 * resolves here even though nobody uploaded it themselves, instead of
 * falling all the way through to the "Baixar" prompt.
 */
export async function resolveJwpubReferences(
  mepsDocumentIds: number[]
): Promise<{ resolved: ResolvedJwpubReference[] }> {
  const { supabase, user } = await requireUser();
  if (!user || mepsDocumentIds.length === 0) return { resolved: [] };

  const uniqueIds = [...new Set(mepsDocumentIds)];
  const { data } = await supabase
    .from("jwpub_chapters")
    .select("meps_document_id, document_id, title, publication_id, jwpub_publications(note_id, title, status)")
    .in("meps_document_id", uniqueIds);

  const resolved: ResolvedJwpubReference[] = [];
  const resolvedIds = new Set<number>();
  for (const row of data ?? []) {
    if (row.meps_document_id === null) continue;
    const pub = Array.isArray(row.jwpub_publications) ? row.jwpub_publications[0] : row.jwpub_publications;
    if (!pub || pub.status !== "ready") continue;
    resolved.push({
      mepsDocumentId: row.meps_document_id,
      noteId: pub.note_id,
      publicationId: row.publication_id,
      publicationTitle: pub.title,
      documentId: row.document_id,
      chapterTitle: row.title,
    });
    resolvedIds.add(row.meps_document_id);
  }

  const stillUnresolved = uniqueIds.filter((id) => !resolvedIds.has(id));
  if (stillUnresolved.length > 0) {
    const { data: globalRows } = await supabase
      .from("global_publication_chapters")
      .select("meps_document_id, document_id, title, content_html, publication_id, global_publications(title, symbol)")
      .in("meps_document_id", stillUnresolved);

    for (const row of globalRows ?? []) {
      if (row.meps_document_id === null) continue;
      const pub = Array.isArray(row.global_publications) ? row.global_publications[0] : row.global_publications;
      if (!pub) continue;
      resolved.push({
        mepsDocumentId: row.meps_document_id,
        noteId: null,
        publicationId: row.publication_id,
        publicationTitle: pub.title,
        documentId: row.document_id,
        chapterTitle: row.title,
        contentHtml: row.content_html ?? "",
        isGlobal: true,
        symbol: pub.symbol,
      });
    }
  }

  return { resolved };
}

export async function getFootnote(
  publicationId: string,
  footnoteId: number
): Promise<{ html?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data } = await supabase
    .from("jwpub_footnotes")
    .select("content_html")
    .eq("publication_id", publicationId)
    .eq("footnote_id", footnoteId)
    .maybeSingle();

  if (!data) return { error: "Nota de rodapé não encontrada." };
  return { html: data.content_html };
}

function extensionOf(name: string) {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

function sanitizeFileName(name: string) {
  return name.trim().slice(-120).replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * Uploads one batch of illustrations for a publication and returns
 * `originalFileName → public URL`.
 *
 * `upsert: true` on a deterministic path makes re-ingesting the same file
 * idempotent instead of piling up duplicates.
 */
export async function uploadPublicationMedia(
  formData: FormData
): Promise<{ urls?: Record<string, string>; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const publicationId = formData.get("publicationId");
  if (typeof publicationId !== "string") return { error: "Publicação inválida." };
  if (!(await ownedPublication(supabase, publicationId))) return { error: "Acesso negado." };

  const incoming = formData.getAll("files").filter((f): f is File => f instanceof File);
  if (incoming.length === 0) return { urls: {} };
  if (incoming.length > JWPUB_MEDIA_BATCH_SIZE) return { error: "Lote de imagens grande demais." };

  const admin = createAdminClient();
  const urls: Record<string, string> = {};

  for (const file of incoming) {
    const ext = extensionOf(file.name);
    const contentType = ALLOWED_IMAGE_EXTENSIONS[ext] ?? (ext === "svg" ? "image/svg+xml" : null);
    if (!contentType || file.size > MAX_IMAGE_SIZE) continue; // skip quietly — one odd asset shouldn't fail the publication

    // Re-wrap with the extension-derived type: images pulled out of a zip
    // arrive typeless (application/octet-stream), which the bucket's
    // allowedMimeTypes check rejects — and per this codebase's convention the
    // browser-supplied MIME is never trusted anyway.
    const bytes = new Blob([await file.arrayBuffer()], { type: contentType });

    const storagePath = `${user.id}/${publicationId}/${sanitizeFileName(file.name)}`;
    const { error } = await admin.storage.from(JWPUB_MEDIA_BUCKET).upload(storagePath, bytes, {
      contentType,
      upsert: true,
    });
    if (error) continue;

    const { data } = admin.storage.from(JWPUB_MEDIA_BUCKET).getPublicUrl(storagePath);
    urls[file.name] = data.publicUrl;
  }

  return { urls };
}

/**
 * Sweeps a publication's whole media prefix. Called when the note is deleted —
 * the Postgres rows go away on their own via `on delete cascade`, but Storage
 * objects need the explicit removal.
 */
export async function deletePublicationMediaForNote(noteId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data: publication } = await supabase
    .from("jwpub_publications")
    .select("id")
    .eq("note_id", noteId)
    .maybeSingle();
  if (!publication) return {};

  const admin = createAdminClient();
  const prefix = `${user.id}/${publication.id}`;
  const { data: objects } = await admin.storage.from(JWPUB_MEDIA_BUCKET).list(prefix, { limit: 1000 });
  if (!objects?.length) return {};

  const { error } = await admin.storage
    .from(JWPUB_MEDIA_BUCKET)
    .remove(objects.map((object) => `${prefix}/${object.name}`));

  return error ? { error: "Não foi possível remover as imagens da publicação." } : {};
}

/**
 * All saved "Your answer" fields for a publication, keyed `"<documentId>:<pid>"`
 * where `pid` is the field's own `<textarea id>` (e.g. "tt46") — confirmed
 * against real .jwlibrary backups to be exactly what the official app writes
 * as `InputField.TextTag`, which is why jwpub-chapter-view.tsx now saves
 * under that value instead of the wrapping `.gen-field`'s `data-pid` (a
 * paragraph-scoped id that never matched TextTag, so an answer typed in this
 * app's own reader never carried over once exported to the real app — fixed
 * by using the textarea's id, with a one-time client-side migration for rows
 * saved under the old data-pid key). Column name (`pid`) predates that fix
 * and is kept as-is to avoid a migration; it's just a generic text key.
 * Fetched once per publication (not per chapter) since it's cheap and every
 * chapter switch would otherwise re-fetch.
 *
 * Merges two sources, live, every call — so it's correct regardless of import
 * order (a .jwpub processed before or after a .jwlibrary backup that answers
 * one of its fields both end up showing the text):
 *  - `jwpub_answers`: typed directly into this app's own reader.
 *  - `jwlibrary_input_fields`: imported from a `.jwlibrary` backup, matched
 *    to this publication's chapters by Location (KeySymbol/MepsLanguage/
 *    IssueTagNumber/MepsDocumentId — see lib/jwlibrary/resolve.ts for the
 *    same matching convention used on note/highlight import).
 * `jwpub_answers` wins on a key both have — it's the value the user
 * currently sees and last touched in this app; InputField carries no
 * modification timestamp to compare against (see data/jwlibrary_schema.md),
 * so this app's own edit is treated as authoritative rather than guessing.
 */
export async function getAnswers(
  publicationId: string
): Promise<{ answers?: Record<string, string>; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const [{ data: answerRows, error }, { data: publication }, { data: chapters }] = await Promise.all([
    supabase.from("jwpub_answers").select("document_id, pid, answer").eq("publication_id", publicationId),
    supabase
      .from("jwpub_publications")
      .select("symbol, meps_language_index, issue_tag_number")
      .eq("id", publicationId)
      .single(),
    supabase
      .from("jwpub_chapters")
      .select("document_id, meps_document_id")
      .eq("publication_id", publicationId)
      .not("meps_document_id", "is", null),
  ]);
  if (error) return { error: "Não foi possível carregar as respostas." };

  const answers: Record<string, string> = {};

  if (publication && chapters && chapters.length > 0) {
    const documentIdByMepsId = new Map(chapters.map((c) => [c.meps_document_id as number, c.document_id as number]));
    let importedFieldsQuery = supabase
      .from("jwlibrary_input_fields")
      .select("text_tag, value, meps_document_id")
      .eq("key_symbol", publication.symbol)
      .in("meps_document_id", [...documentIdByMepsId.keys()]);
    importedFieldsQuery =
      publication.meps_language_index === null
        ? importedFieldsQuery.is("meps_language", null)
        : importedFieldsQuery.eq("meps_language", publication.meps_language_index);
    importedFieldsQuery =
      publication.issue_tag_number === null
        ? importedFieldsQuery.is("issue_tag_number", null)
        : importedFieldsQuery.eq("issue_tag_number", publication.issue_tag_number);

    const { data: importedFields } = await importedFieldsQuery;

    for (const row of importedFields ?? []) {
      const documentId = row.meps_document_id !== null ? documentIdByMepsId.get(row.meps_document_id) : undefined;
      if (documentId === undefined) continue;
      answers[`${documentId}:${row.text_tag}`] = row.value ?? "";
    }
  }

  // jwpub_answers last, so it overwrites any imported value on the same key.
  for (const row of answerRows ?? []) {
    answers[`${row.document_id}:${row.pid}`] = decryptText(row.answer) ?? "";
  }

  return { answers };
}

/** Upserts one "Your answer" field's text, debounced/triggered client-side — see jwpub-chapter-view.tsx. */
export async function saveAnswer(
  publicationId: string,
  documentId: number,
  pid: string,
  answer: string
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!(await ownedPublication(supabase, publicationId))) return { error: "Acesso negado." };

  const { error } = await supabase.from("jwpub_answers").upsert(
    {
      user_id: user.id,
      publication_id: publicationId,
      document_id: documentId,
      pid,
      answer: encryptText(answer),
    },
    { onConflict: "publication_id,document_id,pid" }
  );

  return error ? { error: "Não foi possível salvar a resposta." } : {};
}

/* ------------------------------------------------------------------ *
 * In-note references (see lib/notes/note-reference.ts)
 * ------------------------------------------------------------------ */

export interface PublicationSymbolSummary {
  symbol: string;
  title: string;
  noteId: string;
  publicationId: string;
}

/**
 * Every publication this user has ingested, as `symbol → title`.
 *
 * The note editor loads this once on mount and uses it to decide whether a
 * typed "(th 2)" is a real reference at all — without that check, ordinary
 * parenthetical prose would be marked up as a reference that can never
 * resolve. Deliberately excludes `status = 'failed'` rows, which have no
 * chapters to open.
 */
export async function listPublicationSymbols(): Promise<{
  publications: PublicationSymbolSummary[];
}> {
  const { supabase, user } = await requireUser();
  if (!user) return { publications: [] };

  const { data } = await supabase
    .from("jwpub_publications")
    .select("id, note_id, symbol, title")
    .eq("status", "ready")
    .order("title", { ascending: true });

  const publications: PublicationSymbolSummary[] = [];
  for (const row of data ?? []) {
    if (!row.symbol) continue;
    publications.push({
      symbol: row.symbol.toLowerCase(),
      title: row.title,
      noteId: row.note_id,
      publicationId: row.id,
    });
  }
  return { publications };
}

export interface ResolvedPublicationReference {
  /** `null` for a shared global publication — there's no per-user note to open. */
  noteId: string | null;
  publicationId: string;
  publicationTitle: string;
  symbol: string;
  documentId: number;
  chapterTitle: string;
  html: string;
}

/**
 * Opens "(th 2)" in one round trip: finds the publication by symbol, picks
 * the chapter, and returns its content — first against the caller's own
 * library, then against the shared `global_publications` table (Perspicaz
 * and any future single-copy reference work) when the symbol isn't one the
 * user has personally imported.
 *
 * Resolved at click time rather than when the reference was typed, so a
 * reference written before the publication was uploaded starts working the
 * moment it lands (and stops if the file is deleted) — the same reasoning as
 * resolveJwpubReferences above.
 */
export async function resolvePublicationReference(
  symbol: string,
  chapter: number | null,
  /** Paragraphs were cited: with no chapter, that only means something in a one-document publication. */
  citesParagraphs = false
): Promise<{ reference?: ResolvedPublicationReference; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const cleanSymbol = symbol.trim().toLowerCase();
  if (!cleanSymbol) return { error: "Referência inválida." };

  const { data: publication } = await supabase
    .from("jwpub_publications")
    .select("id, note_id, title, symbol")
    .ilike("symbol", cleanSymbol)
    .eq("status", "ready")
    .limit(1)
    .maybeSingle();

  if (publication) {
    // `content_html` is deliberately NOT selected here: picking the chapter
    // only needs its title and position, and a publication's chapters can be
    // megabytes of HTML in total (a whole Perspicaz volume, a year of a
    // magazine). Selecting it meant every tapped reference downloaded the
    // entire publication to render one chapter — the single biggest reason
    // opening a "(th 2)" chip felt slow. The match's own HTML is fetched by
    // id below, one row.
    const { data: chapters } = await supabase
      .from("jwpub_chapters")
      .select("document_id, position, title")
      .eq("publication_id", publication.id)
      .order("position", { ascending: true });

    if (!chapters || chapters.length === 0) return { error: "Publicação sem capítulos." };
    if (citesParagraphs && chapter === null && chapters.length > 1) return { error: chapterNeeded(publication.title) };

    const match = chapter === null ? chapters[0] : await findChapterByNumber(supabase, { table: "jwpub_chapters", publicationId: publication.id }, chapters, chapter);
    if (!match) {
      return { error: `A publicação "${publication.title}" não tem um capítulo ${chapter}.` };
    }

    const { data: content } = await supabase
      .from("jwpub_chapters")
      .select("content_html")
      .eq("publication_id", publication.id)
      .eq("document_id", match.document_id)
      .maybeSingle();

    return {
      reference: {
        noteId: publication.note_id,
        publicationId: publication.id,
        publicationTitle: publication.title,
        symbol: publication.symbol,
        documentId: match.document_id,
        chapterTitle: match.title,
        html: content?.content_html ?? "",
      },
    };
  }

  const { data: globalPublication } = await supabase
    .from("global_publications")
    .select("id, title, symbol")
    .ilike("symbol", cleanSymbol)
    .maybeSingle();

  if (!globalPublication) {
    return { error: `Você ainda não tem a publicação "${cleanSymbol.toUpperCase()}" na sua biblioteca.` };
  }

  // Same two-step as the per-user branch above, and it matters even more
  // here: the shared publications are the big reference works (Perspicaz is
  // one 354 MB archive), so pulling every chapter's HTML to pick one is
  // hopeless.
  const { data: globalChapters } = await supabase
    .from("global_publication_chapters")
    .select("document_id, position, title")
    .eq("publication_id", globalPublication.id)
    .order("position", { ascending: true });

  if (!globalChapters || globalChapters.length === 0) return { error: "Publicação sem capítulos." };
  if (citesParagraphs && chapter === null && globalChapters.length > 1) {
    return { error: chapterNeeded(globalPublication.title) };
  }

  const globalMatch = chapter === null ? globalChapters[0] : await findChapterByNumber(
          supabase,
          { table: "global_publication_chapters", publicationId: globalPublication.id },
          globalChapters,
          chapter
        );
  if (!globalMatch) {
    return { error: `A publicação "${globalPublication.title}" não tem um capítulo ${chapter}.` };
  }

  const { data: globalContent } = await supabase
    .from("global_publication_chapters")
    .select("content_html")
    .eq("publication_id", globalPublication.id)
    .eq("document_id", globalMatch.document_id)
    .maybeSingle();

  return {
    reference: {
      noteId: null,
      publicationId: globalPublication.id,
      publicationTitle: globalPublication.title,
      symbol: globalPublication.symbol,
      documentId: globalMatch.document_id,
      chapterTitle: globalMatch.title,
      html: globalContent?.content_html ?? "",
    },
  };
}

const chapterNeeded = (title: string) =>
  `A publicação "${title}" tem vários capítulos: informe qual (ex.: "1:5").`;

/**
 * Opens one exact chapter by id — the resolution path for a reference the
 * "@" menu built from a title search (searchOwnChapterTitles /
 * search_global_publication_chapters in note-reference-search-actions.ts),
 * where the chapter is already known and no symbol/number matching is
 * needed.
 */
export async function resolvePublicationChapterById(
  publicationId: string,
  documentId: number,
  isGlobal: boolean
): Promise<{ reference?: ResolvedPublicationReference; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  if (!isGlobal) {
    const { data } = await supabase
      .from("jwpub_chapters")
      .select("document_id, title, content_html, jwpub_publications!inner(note_id, title, symbol, status)")
      .eq("publication_id", publicationId)
      .eq("document_id", documentId)
      .maybeSingle();

    const pub = Array.isArray(data?.jwpub_publications) ? data.jwpub_publications[0] : data?.jwpub_publications;
    if (!data || !pub || pub.status !== "ready") return { error: "Capítulo não encontrado." };

    return {
      reference: {
        noteId: pub.note_id,
        publicationId,
        publicationTitle: pub.title,
        symbol: pub.symbol,
        documentId: data.document_id,
        chapterTitle: data.title,
        html: data.content_html ?? "",
      },
    };
  }

  const { data } = await supabase
    .from("global_publication_chapters")
    .select("document_id, title, content_html, global_publications(title, symbol)")
    .eq("publication_id", publicationId)
    .eq("document_id", documentId)
    .maybeSingle();

  const pub = Array.isArray(data?.global_publications) ? data.global_publications[0] : data?.global_publications;
  if (!data || !pub) return { error: "Capítulo não encontrado." };

  return {
    reference: {
      noteId: null,
      publicationId,
      publicationTitle: pub.title,
      symbol: pub.symbol,
      documentId: data.document_id,
      chapterTitle: data.title,
      html: data.content_html ?? "",
    },
  };
}

export interface OwnChapterTitleHit {
  publicationId: string;
  publicationTitle: string;
  symbol: string;
  documentId: number;
  chapterTitle: string;
  noteId: string;
}

/**
 * Free-text title search over the caller's own chapters, for the "@" menu's
 * title-search rows (e.g. typing "Amor" finding an it-1 article by that
 * name). A plain `ilike` is enough here — unlike global_publication_chapters,
 * a single user's own chapter count is small and RLS already scopes it.
 */
export async function searchOwnChapterTitles(query: string, limit = 5): Promise<{ hits: OwnChapterTitleHit[] }> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return { hits: [] };

  const { supabase, user } = await requireUser();
  if (!user) return { hits: [] };

  const { data } = await supabase
    .from("jwpub_chapters")
    .select("document_id, title, publication_id, jwpub_publications!inner(note_id, title, symbol, status)")
    .ilike("title", `%${trimmed}%`)
    .eq("jwpub_publications.status", "ready")
    .limit(limit);

  const hits: OwnChapterTitleHit[] = [];
  for (const row of data ?? []) {
    const pub = Array.isArray(row.jwpub_publications) ? row.jwpub_publications[0] : row.jwpub_publications;
    if (!pub || !pub.symbol) continue;
    hits.push({
      publicationId: row.publication_id,
      publicationTitle: pub.title,
      symbol: pub.symbol.toLowerCase(),
      documentId: row.document_id,
      chapterTitle: row.title,
      noteId: pub.note_id,
    });
  }
  return { hits };
}

/**
 * Same shape as searchOwnChapterTitles, but scoped to one publication the
 * user has already named (the "@" menu's publication-scoped search mode —
 * see publicationScopeOf in lib/notes/reference-suggestions.ts). Unlike the
 * general search, an empty query is allowed here: with the publication
 * already picked, browsing its chapter list in order is exactly as useful as
 * filtering it by a typed title, which is why this orders by `position`
 * rather than relying on `ilike`'s ranking.
 */
export async function searchOwnChapterTitlesInPublication(
  symbol: string,
  query: string,
  limit = 8
): Promise<{ hits: OwnChapterTitleHit[] }> {
  const { supabase, user } = await requireUser();
  if (!user) return { hits: [] };

  let request = supabase
    .from("jwpub_chapters")
    .select("document_id, title, publication_id, jwpub_publications!inner(note_id, title, symbol, status)")
    .eq("jwpub_publications.status", "ready")
    .eq("jwpub_publications.symbol", symbol)
    .order("position", { ascending: true })
    .limit(limit);

  const trimmed = query.trim();
  if (trimmed) request = request.ilike("title", `%${trimmed}%`);

  const { data } = await request;

  const hits: OwnChapterTitleHit[] = [];
  for (const row of data ?? []) {
    const pub = Array.isArray(row.jwpub_publications) ? row.jwpub_publications[0] : row.jwpub_publications;
    if (!pub || !pub.symbol) continue;
    hits.push({
      publicationId: row.publication_id,
      publicationTitle: pub.title,
      symbol: pub.symbol.toLowerCase(),
      documentId: row.document_id,
      chapterTitle: row.title,
      noteId: pub.note_id,
    });
  }
  return { hits };
}

// ---------------------------------------------------------------------------
// References inside a note shared with the caller (see lib/notes/shared-context.ts)
// ---------------------------------------------------------------------------

export type SharedReferenceRequest =
  | { kind: "extract"; publicationId: string; pubNoteId?: string; extractIds: number[] }
  | { kind: "chapter"; publicationId: string; documentId: number }
  | { kind: "symbol"; symbol: string; chapter: number | null }
  | { kind: "pubref"; mepsDocumentId: number };

export interface SharedReferenceResult {
  extracts?: JwpubExtractRow[];
  /** A chapter of the owner's publication — `noteId` is null: the caller can't open the owner's copy. */
  chapter?: ResolvedPublicationReference & { mepsDocumentId?: number | null };
  error?: string;
}

/**
 * Opens a reference cited in a note shared with the caller, from the note
 * OWNER's library. Refused unless the caller has access to `sharedNoteId`
 * and that note's own text carries this exact reference; every read is
 * scoped to the owner's rows.
 */
export async function resolveSharedReference(
  sharedNoteId: string,
  request: SharedReferenceRequest
): Promise<SharedReferenceResult> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  const ctx = await sharedNoteContext(supabase, sharedNoteId);
  if (!ctx) return { error: "Sem acesso a esta referência." };
  const { ownerId, body } = ctx;
  const admin = createAdminClient();
  const notCited = { error: "Referência não encontrada nesta nota." };

  if (request.kind === "extract") {
    const cited =
      citesAttribute(body, "data-ref-publication-id", request.publicationId) ||
      (!!request.pubNoteId && citesAttribute(body, "data-ref-pub-note", request.pubNoteId));
    if (!cited) return notCited;
    const ids = request.extractIds.filter((id) => Number.isFinite(id)).slice(0, 50);
    if (ids.length === 0) return { extracts: [] };

    // The cited id first; the publication's note as a fallback (a reprocess gives it a new id).
    let { data: publication } = await admin
      .from("jwpub_publications")
      .select("id")
      .eq("id", request.publicationId)
      .eq("user_id", ownerId)
      .eq("status", "ready")
      .maybeSingle();
    if (!publication && request.pubNoteId) {
      ({ data: publication } = await admin
        .from("jwpub_publications")
        .select("id")
        .eq("note_id", request.pubNoteId)
        .eq("user_id", ownerId)
        .eq("status", "ready")
        .maybeSingle());
    }
    if (!publication) return { extracts: [] };

    const { data, error } = await admin
      .from("jwpub_extracts")
      .select("extract_id, content_html, caption, ref_title, ref_symbol, ref_meps_document_id")
      .eq("publication_id", publication.id)
      .in("extract_id", ids);
    if (error) return { error: "Não foi possível carregar o trecho citado." };
    const byId = new Map(
      (data ?? []).map((row) => [
        row.extract_id,
        {
          extractId: row.extract_id,
          html: row.content_html,
          caption: row.caption,
          refTitle: row.ref_title,
          refSymbol: row.ref_symbol,
          refMepsDocumentId: row.ref_meps_document_id,
        } satisfies JwpubExtractRow,
      ])
    );
    return { extracts: ids.map((id) => byId.get(id)).filter((row): row is JwpubExtractRow => row !== undefined) };
  }

  if (request.kind === "chapter") {
    if (
      !citesAttribute(body, "data-ref-publication-id", request.publicationId) ||
      !citesAttribute(body, "data-ref-document-id", request.documentId)
    ) {
      return notCited;
    }
    const { data } = await admin
      .from("jwpub_chapters")
      .select("document_id, title, content_html, jwpub_publications!inner(user_id, title, symbol, status)")
      .eq("publication_id", request.publicationId)
      .eq("document_id", request.documentId)
      .maybeSingle();
    const pub = Array.isArray(data?.jwpub_publications) ? data.jwpub_publications[0] : data?.jwpub_publications;
    if (!data || !pub || pub.user_id !== ownerId || pub.status !== "ready") return { error: "Capítulo não encontrado." };
    return {
      chapter: {
        noteId: null,
        publicationId: request.publicationId,
        publicationTitle: pub.title,
        symbol: pub.symbol,
        documentId: data.document_id,
        chapterTitle: data.title,
        html: data.content_html ?? "",
      },
    };
  }

  if (request.kind === "symbol") {
    const symbol = request.symbol.trim().toLowerCase();
    if (!symbol || !citesAttribute(body, "data-ref-symbol", symbol)) return notCited;
    const { data: publication } = await admin
      .from("jwpub_publications")
      .select("id, title, symbol")
      .eq("user_id", ownerId)
      .ilike("symbol", escapeLikePattern(symbol))
      .eq("status", "ready")
      .limit(1)
      .maybeSingle();
    if (!publication) return { error: "A publicação citada não está disponível." };
    const { data: chapters } = await admin
      .from("jwpub_chapters")
      .select("document_id, position, title")
      .eq("publication_id", publication.id)
      .order("position", { ascending: true });
    if (!chapters || chapters.length === 0) return { error: "Publicação sem capítulos." };
    const match = request.chapter === null ? chapters[0] : await findChapterByNumber(admin, { table: "jwpub_chapters", publicationId: publication.id }, chapters, request.chapter);
    if (!match) return { error: `A publicação "${publication.title}" não tem um capítulo ${request.chapter}.` };
    const { data: content } = await admin
      .from("jwpub_chapters")
      .select("content_html")
      .eq("publication_id", publication.id)
      .eq("document_id", match.document_id)
      .maybeSingle();
    return {
      chapter: {
        noteId: null,
        publicationId: publication.id,
        publicationTitle: publication.title,
        symbol: publication.symbol,
        documentId: match.document_id,
        chapterTitle: match.title,
        html: content?.content_html ?? "",
      },
    };
  }

  // pubref
  if (!citesAttribute(body, "data-ref-meps-id", request.mepsDocumentId)) return notCited;
  const { data: rows } = await admin
    .from("jwpub_chapters")
    .select("document_id, title, content_html, publication_id, jwpub_publications!inner(user_id, title, symbol, status)")
    .eq("meps_document_id", request.mepsDocumentId)
    .eq("jwpub_publications.user_id", ownerId)
    .limit(5);
  for (const row of rows ?? []) {
    const pub = Array.isArray(row.jwpub_publications) ? row.jwpub_publications[0] : row.jwpub_publications;
    if (!pub || pub.user_id !== ownerId || pub.status !== "ready") continue;
    return {
      chapter: {
        noteId: null,
        publicationId: row.publication_id,
        publicationTitle: pub.title,
        symbol: pub.symbol,
        documentId: row.document_id,
        chapterTitle: row.title,
        html: row.content_html ?? "",
        mepsDocumentId: request.mepsDocumentId,
      },
    };
  }
  return {};
}
