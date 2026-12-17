"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSessionUserId } from "@/lib/supabase/auth";
import { invalidateBibleReferenceCache } from "@/lib/bible/reference-cache";
import { fetchBibleSourceFile } from "@/lib/bible/import/catalog";
import {
  IMPORTABLE_BIBLES,
  IMPORTABLE_SYMBOLS,
  bibleLanguage,
  isImportableSymbol,
  isStagingId,
  stagingIdFor,
  textFamilyGuess,
  translationIdFor,
  type ImportableSymbol,
} from "@/lib/bible/import/catalog-shared";

/**
 * Importing a Bible from jw.org, server half. The browser downloads the file
 * through /api/bible-download and parses it (lib/bible/import/); these actions
 * only receive the already-parsed rows, in batches, and swap them in at the end:
 *
 *   begin → append × N → finish   (abort on any failure)
 *
 * Everything is written under a staging id, so readers never see a half-imported
 * translation and a failed update leaves the previous copy untouched.
 *
 * The tables hold public reference content (any signed-in user reads them), the
 * same trade-off as the Research Guide import: any signed-in user may import,
 * after the session is verified here, and only symbols from a fixed list.
 */

export interface BibleCatalogEntry {
  id: string;
  symbol: ImportableSymbol;
  languageCode: string;
  name: string;
  kind: "study" | "reference";
  sizeBytes: number | null;
  checksum: string | null;
  modified: string | null;
  /** Already imported (ready) in the shared registry. */
  installed: boolean;
  /** The file on jw.org differs from the one that was imported. */
  updateAvailable: boolean;
}

export async function listBibleCatalog(languageCode: string): Promise<{ entries?: BibleCatalogEntry[]; error?: string }> {
  const supabase = await createClient();
  const userId = await getSessionUserId(supabase);
  if (!userId) return { error: "Sessão expirada." };
  const language = bibleLanguage(languageCode);
  if (!language) return { error: "Idioma não disponível." };

  const [sources, registry] = await Promise.all([
    Promise.all(IMPORTABLE_SYMBOLS.map((symbol) => fetchBibleSourceFile(symbol, language.code))),
    supabase
      .from("bible_translations")
      .select("id, status, source_checksum, source_modified")
      .eq("language_code", language.code),
  ]);
  const installed = new Map((registry.data ?? []).map((row) => [row.id as string, row]));

  const entries: BibleCatalogEntry[] = [];
  IMPORTABLE_SYMBOLS.forEach((symbol, index) => {
    const source = sources[index];
    if (!source) return;
    const id = translationIdFor(symbol, language.code);
    const row = installed.get(id);
    const ready = row?.status === "ready";
    // The Study Bible that shipped with the app was written by the seed scripts and records no source
    // file: offer to replace it with jw.org's, which has the references the seed data lacks.
    const seeded = ready && !row.source_checksum && !row.source_modified;
    const changed =
      seeded ||
      (ready &&
      ((source.checksum && row.source_checksum && source.checksum !== row.source_checksum) ||
        (source.modified && row.source_modified && new Date(source.modified).getTime() !== new Date(row.source_modified).getTime())));
    entries.push({
      id,
      symbol,
      languageCode: language.code,
      name: source.name,
      kind: IMPORTABLE_BIBLES[symbol].kind,
      sizeBytes: source.sizeBytes,
      checksum: source.checksum,
      modified: source.modified,
      installed: ready,
      updateAvailable: Boolean(changed),
    });
  });
  return { entries };
}

export interface BeginBibleImportResult {
  translationId?: string;
  stagingId?: string;
  /** An earlier import's leftovers are still being cleared — call again. */
  cleaning?: boolean;
  error?: string;
}

/** Step 1: validates the request, registers the translation as importing and clears any earlier staging rows. */
/**
 * The API role the server uses has an 8 s statement timeout, and one statement that moves or deletes a whole
 * translation (156 000 rows across GIN/btree indexes for the "com Referências" edition) takes longer: the old
 * single-function swap failed at the very end of the import. Rows are therefore moved and deleted in slices
 * of a few seconds, a time budget per request, with the browser calling again until it reports done.
 */
const STEP_BUDGET_MS = 7_000;
type Admin = ReturnType<typeof createAdminClient>;
const IMPORT_TABLES: { key: BibleImportTable; table: string; slice: number }[] = [
  { key: "verses", table: "bible_verses", slice: 600 },
  { key: "footnotes", table: "bible_footnotes", slice: 2000 },
  { key: "studyNotes", table: "bible_study_notes", slice: 500 },
  // One statement: every row points at its parent (a deferred foreign key checked when the statement ends),
  // so a slice that leaves the next one's parents behind is refused. ~6 000 rows is well inside the time limit.
  { key: "outline", table: "bible_outline", slice: 20_000 },
  { key: "crossReferences", table: "bible_cross_references", slice: 400 },
  { key: "appendices", table: "bible_appendices", slice: 200 },
];

/** Deletes (or, with `moveTo`, re-labels) one translation's rows slice by slice. Returns false when out of time. */
async function chunkedWrite(
  admin: Admin,
  spec: { table: string; slice: number },
  translationId: string,
  deadline: number,
  moveTo?: string
): Promise<boolean> {
  const nwtOnly = spec.table === "bible_cross_references";
  for (;;) {
    if (Date.now() > deadline) return false;
    let probe = admin.from(spec.table).select("id").eq("translation_id", translationId);
    if (nwtOnly) probe = probe.eq("source", "nwt");
    const { data, error } = await probe.order("id", { ascending: true }).range(spec.slice, spec.slice);
    if (error) throw new Error(error.message);
    const bound = data?.[0]?.id as number | undefined;

    let write = moveTo
      ? admin.from(spec.table).update({ translation_id: moveTo }).eq("translation_id", translationId)
      : admin.from(spec.table).delete().eq("translation_id", translationId);
    if (nwtOnly) write = write.eq("source", "nwt");
    if (bound !== undefined) write = write.lt("id", bound);
    const { error: writeError } = await write;
    if (writeError) throw new Error(writeError.message);
    if (bound === undefined) return true;
  }
}

/** Deletes everything stored under `translationId`; false when it ran out of time before finishing. */
async function drainTranslationRows(admin: Admin, translationId: string, deadline: number): Promise<boolean> {
  for (const spec of IMPORT_TABLES) {
    if (!(await chunkedWrite(admin, spec, translationId, deadline))) return false;
  }
  return true;
}

export async function beginBibleImport(symbol: string, languageCode: string): Promise<BeginBibleImportResult> {
  const supabase = await createClient();
  const userId = await getSessionUserId(supabase);
  if (!userId) return { error: "Sessão expirada." };
  if (!isImportableSymbol(symbol)) return { error: "Bíblia não permitida." };
  const language = bibleLanguage(languageCode);
  if (!language) return { error: "Idioma não disponível." };

  const source = await fetchBibleSourceFile(symbol, language.code);
  if (!source) return { error: "Essa Bíblia não está disponível no jw.org nesse idioma." };

  const translationId = translationIdFor(symbol, language.code);
  const stagingId = stagingIdFor(translationId);
  try {
    const admin = createAdminClient();
    const { data: existing } = await admin.from("bible_translations").select("id").eq("id", translationId).maybeSingle();
    if (!existing) {
      const { error } = await admin.from("bible_translations").insert({
        id: translationId,
        symbol,
        meps_language: language.mepsLanguage,
        language_code: language.code,
        name: source.name,
        kind: IMPORTABLE_BIBLES[symbol].kind,
        text_family: textFamilyGuess(symbol, language.code),
        size_bytes: source.sizeBytes,
        status: "importing",
      });
      if (error) return { error: "Não foi possível registrar a tradução." };
    }
    // Leftovers of an earlier, interrupted import are cleared in slices (see chunkedWrite); the browser calls
    // again while `cleaning` is set.
    const clean = await drainTranslationRows(admin, stagingId, Date.now() + STEP_BUDGET_MS);
    if (!clean) return { translationId, stagingId, cleaning: true };
    return { translationId, stagingId };
  } catch (error) {
    console.error("Erro ao iniciar importação da Bíblia:", error);
    return { error: "Não foi possível iniciar a importação." };
  }
}

export type BibleImportTable = "verses" | "footnotes" | "studyNotes" | "outline" | "crossReferences" | "appendices";

const MAX_BATCH_ROWS = 600;

/** Markup that must never be stored: the readers render it as HTML. A second line behind the browser's DOMPurify. */
function isSafeHtml(html: unknown): boolean {
  if (html === null || html === undefined) return true;
  if (typeof html !== "string") return false;
  return !/<\s*(script|iframe|object|embed|form|style)\b|\son[a-z]+\s*=|javascript:/i.test(html);
}

const int = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) ? value : null);
const text = (value: unknown, max = 2_000_000): string | null => (typeof value === "string" && value.length <= max ? value : null);

function mapRows(table: BibleImportTable, stagingId: string, rows: Record<string, unknown>[]): { table: string; rows: Record<string, unknown>[] } | null {
  const out: Record<string, unknown>[] = [];
  for (const r of rows) {
    const base = { translation_id: stagingId };
    switch (table) {
      case "verses": {
        const book = text(r.book, 200);
        const body = r.text === null ? null : text(r.text, 20_000);
        const id = int(r.id), bookOrder = int(r.bookOrder), chapter = int(r.chapter);
        if (id === null || bookOrder === null || chapter === null || book === null) return null;
        const markers = r.markers === null || r.markers === undefined ? null : Array.isArray(r.markers) ? r.markers : undefined;
        if (markers === undefined) return null;
        out.push({ ...base, id, book, book_order: bookOrder, chapter, verse: r.verse === null ? null : int(r.verse), text: body, is_superscription: r.isSuperscription === true, markers });
        break;
      }
      case "footnotes": {
        const html = text(r.contentHtml);
        const id = int(r.id), verseId = int(r.verseId), bookOrder = int(r.bookOrder), chapter = int(r.chapter), index = int(r.index);
        if (id === null || verseId === null || bookOrder === null || chapter === null || index === null || html === null || !isSafeHtml(html)) return null;
        out.push({ ...base, id, verse_id: verseId, book_order: bookOrder, chapter, footnote_index: index, content_html: html });
        break;
      }
      case "studyNotes": {
        const html = text(r.contentHtml);
        const label = r.labelHtml === null ? null : text(r.labelHtml);
        const id = int(r.id), verseId = int(r.verseId), bookOrder = int(r.bookOrder), chapter = int(r.chapter);
        if (id === null || verseId === null || bookOrder === null || chapter === null || html === null || !isSafeHtml(html) || !isSafeHtml(label)) return null;
        out.push({ ...base, id, verse_id: verseId, book_order: bookOrder, chapter, verse: r.verse === null ? null : int(r.verse), label_html: label, content_html: html });
        break;
      }
      case "outline": {
        const html = r.contentHtml === null ? null : text(r.contentHtml);
        const title = text(r.title, 2000);
        const id = int(r.id), level = int(r.level), bookOrder = int(r.bookOrder);
        if (id === null || level === null || bookOrder === null || title === null || !isSafeHtml(html)) return null;
        out.push({ ...base, id, parent_id: r.parentId === null ? null : int(r.parentId), level, book_order: bookOrder, begin_chapter: int(r.beginChapter), begin_verse: int(r.beginVerse), end_chapter: int(r.endChapter), end_verse: int(r.endVerse), title, content_html: html });
        break;
      }
      case "crossReferences": {
        const bookOrder = int(r.bookOrder), chapter = int(r.chapter), rank = int(r.rank), refBook = int(r.refBookOrder), refChapter = int(r.refChapter), marker = int(r.marker);
        if (bookOrder === null || chapter === null || rank === null || refBook === null || refChapter === null) return null;
        out.push({ ...base, source: "nwt", book_order: bookOrder, chapter, verse: r.verse === null ? null : int(r.verse), rank, ref_book_order: refBook, ref_chapter: refChapter, ref_start_verse: int(r.refStartVerse), ref_end_verse: int(r.refEndVerse), marker });
        break;
      }
      case "appendices": {
        const html = text(r.contentHtml);
        const title = text(r.title, 2000);
        const id = int(r.id), mepsId = int(r.mepsDocumentId);
        const section = r.section === "header" || r.section === "article" ? r.section : null;
        const letter = r.letter === "A" || r.letter === "B" || r.letter === "C" ? r.letter : null;
        if (id === null || mepsId === null || !section || !letter || title === null || html === null || !isSafeHtml(html)) return null;
        out.push({ ...base, id, meps_document_id: mepsId, section, appendix_letter: letter, title, content_html: html });
        break;
      }
    }
  }
  const target = { verses: "bible_verses", footnotes: "bible_footnotes", studyNotes: "bible_study_notes", outline: "bible_outline", crossReferences: "bible_cross_references", appendices: "bible_appendices" }[table];
  return { table: target, rows: out };
}

/** Step 2: one batch of parsed rows, written under the staging id. */
export async function appendBibleImportBatch(
  stagingId: string,
  table: BibleImportTable,
  rows: Record<string, unknown>[]
): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createClient();
  const userId = await getSessionUserId(supabase);
  if (!userId) return { ok: false, error: "Sessão expirada." };
  if (!isStagingId(stagingId)) return { ok: false, error: "Importação inválida." };
  if (!Array.isArray(rows) || rows.length === 0) return { ok: true };
  if (rows.length > MAX_BATCH_ROWS) return { ok: false, error: "Lote grande demais." };

  const mapped = mapRows(table, stagingId, rows);
  if (!mapped) return { ok: false, error: "O lote tem linhas inválidas." };

  try {
    const admin = createAdminClient();
    const { error } = await admin.from(mapped.table).insert(mapped.rows);
    if (error) {
      console.error("Erro ao gravar lote da Bíblia:", error.message);
      return { ok: false, error: "Não foi possível gravar este lote." };
    }
    return { ok: true };
  } catch (error) {
    console.error("Erro ao gravar lote da Bíblia:", error);
    return { ok: false, error: "Não foi possível gravar este lote." };
  }
}

/** Plain text of a verse as the family check compares it: no footnote stars, collapsed whitespace. */
const comparable = (value: string | null) => (value ?? "").replace(/\*/g, "").replace(/\s+/g, " ").trim();

/**
 * Whether two translations read the same word for word, from a sample of 400
 * verses spread across the Bible. Highlights are anchored by word index, so
 * they may only be shared between editions that pass this.
 */
async function sameWording(admin: ReturnType<typeof createAdminClient>, a: string, b: string): Promise<boolean> {
  const sample: number[] = [];
  for (let id = 1; id <= 31_194; id += 78) sample.push(id);
  const [left, right] = await Promise.all(
    [a, b].map((translationId) => admin.from("bible_verses").select("id, text").eq("translation_id", translationId).in("id", sample))
  );
  if (left.error || right.error) return false;
  const other = new Map((right.data ?? []).map((row) => [row.id as number, comparable(row.text as string | null)]));
  let compared = 0;
  let different = 0;
  for (const row of left.data ?? []) {
    const match = other.get(row.id as number);
    if (match === undefined) continue;
    compared += 1;
    if (comparable(row.text as string | null) !== match) different += 1;
  }
  return compared > 100 && different / compared <= 0.03;
}

export interface FinishBibleImportInput {
  stagingId: string;
  symbol: string;
  languageCode: string;
  /** What the browser parsed, to compare with what actually landed in the database. */
  counts: Record<BibleImportTable, number>;
}

async function countRows(admin: Admin, table: string, translationId: string): Promise<number | null> {
  let q = admin.from(table).select("*", { count: "exact", head: true }).eq("translation_id", translationId);
  if (table === "bible_cross_references") q = q.eq("source", "nwt");
  const { count, error } = await q;
  return error ? null : (count ?? 0);
}

/** The checks every step of step 3 shares: session, symbol, language and that the staging id is this import's. */
async function checkFinishInput(input: FinishBibleImportInput) {
  const supabase = await createClient();
  const userId = await getSessionUserId(supabase);
  if (!userId) return { error: "Sessão expirada." } as const;
  if (!isImportableSymbol(input.symbol)) return { error: "Bíblia não permitida." } as const;
  const language = bibleLanguage(input.languageCode);
  if (!language) return { error: "Idioma não disponível." } as const;
  const translationId = translationIdFor(input.symbol, language.code);
  if (input.stagingId !== stagingIdFor(translationId)) return { error: "Importação inválida." } as const;
  return { language, translationId, symbol: input.symbol } as const;
}

/**
 * Step 3a: swaps the staged copy in, in slices (see STEP_BUDGET_MS). Called in a loop by the browser — first
 * with phase "discard" (clears the previous copy, after checking the staged one is complete), then "move" —
 * until `done`. A translation that isn't ready yet is invisible meanwhile; re-importing a ready one shows a
 * partial copy for the duration of the swap.
 */
export async function swapBibleImportStep(
  input: FinishBibleImportInput,
  phase: "discard" | "move"
): Promise<{ ok: boolean; done?: boolean; error?: string }> {
  const checked = await checkFinishInput(input);
  if ("error" in checked) return { ok: false, error: checked.error };
  const { translationId } = checked;
  const deadline = Date.now() + STEP_BUDGET_MS;

  try {
    const admin = createAdminClient();
    if (phase === "discard") {
      for (const { key, table } of IMPORT_TABLES) {
        const stored = await countRows(admin, table, input.stagingId);
        if (stored === null) return { ok: false, error: "Não foi possível conferir a importação." };
        if (stored !== input.counts[key]) {
          return { ok: false, error: `Importação incompleta (${key}: ${stored} de ${input.counts[key]}).` };
        }
      }
      if (input.counts.verses < 31_000) return { ok: false, error: "A Bíblia importada está incompleta." };
      return { ok: true, done: await drainTranslationRows(admin, translationId, deadline) };
    }
    for (const spec of IMPORT_TABLES) {
      if (!(await chunkedWrite(admin, spec, input.stagingId, deadline, translationId))) return { ok: true, done: false };
    }
    return { ok: true, done: true };
  } catch (error) {
    console.error("Erro ao trocar a Bíblia importada:", error);
    const reason = error instanceof Error ? error.message.slice(0, 160) : "";
    return { ok: false, error: `Não foi possível concluir a importação${reason ? ` (${reason})` : ""}.` };
  }
}

/** Step 3b: the copy is in place — records the translation as ready. */
export async function finishBibleImport(input: FinishBibleImportInput): Promise<{ ok: boolean; error?: string }> {
  const checked = await checkFinishInput(input);
  if ("error" in checked) return { ok: false, error: checked.error };
  const { language, translationId, symbol } = checked;

  try {
    const admin = createAdminClient();
    const stored: Record<string, number> = {};
    for (const { key, table } of IMPORT_TABLES) {
      const count = await countRows(admin, table, translationId);
      if (count === null) return { ok: false, error: "Não foi possível conferir a importação." };
      stored[key] = count;
      if (count !== input.counts[key]) {
        return { ok: false, error: `Importação incompleta (${key}: ${count} de ${input.counts[key]}).` };
      }
    }
    if (stored.verses < 31_000) return { ok: false, error: "A Bíblia importada está incompleta." };

    // Fresh copy of the source facts, so what is stored describes the file that was imported.
    const source = await fetchBibleSourceFile(symbol, language.code);

    // Highlights only carry across identical wording — keep the guessed family only when a sibling confirms it.
    let family = textFamilyGuess(symbol, language.code);
    const { data: siblings } = await admin
      .from("bible_translations")
      .select("id")
      .eq("text_family", family)
      .eq("status", "ready")
      .neq("id", translationId)
      .limit(1);
    const sibling = siblings?.[0]?.id as string | undefined;
    if (sibling && !(await sameWording(admin, translationId, sibling))) family = `${symbol}-${language.code}`;

    const { error: updateError } = await admin
      .from("bible_translations")
      .update({
        status: "ready",
        imported_at: new Date().toISOString(),
        text_family: family,
        name: source?.name ?? undefined,
        source_checksum: source?.checksum ?? null,
        source_modified: source?.modified ?? null,
        size_bytes: source?.sizeBytes ?? null,
        capabilities: {
          footnotes: stored.footnotes > 0,
          studyNotes: stored.studyNotes > 0,
          crossReferences: stored.crossReferences > 0,
          outline: stored.outline > 0,
          appendices: stored.appendices > 0,
        },
      })
      .eq("id", translationId);
    if (updateError) return { ok: false, error: "A Bíblia foi importada, mas não foi marcada como pronta." };

    invalidateBibleReferenceCache();
    return { ok: true };
  } catch (error) {
    console.error("Erro ao concluir importação da Bíblia:", error);
    return { ok: false, error: "Não foi possível concluir a importação." };
  }
}

/** Throws the staged rows away; a translation that never finished importing is dropped from the registry too. */
export async function abortBibleImport(stagingId: string): Promise<{ ok: boolean }> {
  const supabase = await createClient();
  const userId = await getSessionUserId(supabase);
  if (!userId || !isStagingId(stagingId)) return { ok: false };
  try {
    const admin = createAdminClient();
    // Best effort within one time budget; what is left is cleared by the next import's begin step.
    const clean = await drainTranslationRows(admin, stagingId, Date.now() + STEP_BUDGET_MS);
    const translationId = stagingId.replace(/^stg-/, "");
    if (clean) await admin.from("bible_translations").delete().eq("id", translationId).eq("status", "importing");
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
