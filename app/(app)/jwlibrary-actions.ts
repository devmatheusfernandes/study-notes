"use server";

import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { updateNoteRow } from "@/app/(app)/notes-actions";
import { encryptText, decryptText } from "@/lib/encryption";
import { buildPublicationIndex } from "@/lib/jwlibrary/resolve";
import { DEFAULT_BIBLE_ID, LEGACY_MARK_LANGUAGE } from "@/lib/bible/translations";
import { enqueueJwlibraryNoteForVectorization } from "@/lib/vector/queue-actions";
import type { ParsedJwlibrary, JwlibraryLocation } from "@/lib/jwlibrary/types";

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A highlight rendered right after creation still carries its client-side
 * optimistic id (`optimistic:<uuid>` — see jwpub-reader.tsx's
 * handleCreateHighlight) until the create round trip resolves. Clicking it
 * fast enough used to let an id in that shape reach here as
 * attachToUserMarkId/usermarkId, which Postgres would reject as an invalid
 * uuid (or worse, silently mismatch) — the client now ignores that click
 * window too (see the chapter views' click handlers), but this is the actual
 * boundary that must never accept anything except a real row id.
 */
function isRealUserMarkId(id: string): boolean {
  return UUID_RE.test(id);
}

const BATCH_SIZE = 200;
// A real backup can carry thousands of highlights (one user's test file had
// ~7000 UserMark/BlockRange rows) — inserting batches one at a time made the
// whole ingest take long enough that it looked hung. Capped concurrency
// keeps it fast without opening dozens of simultaneous connections at once.
const CONCURRENCY = 6;

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

async function mapConcurrent<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function insertInBatches(
  supabase: Awaited<ReturnType<typeof createClient>>,
  table: string,
  rows: Record<string, unknown>[],
  onConflict?: string
) {
  await mapConcurrent(chunk(rows, BATCH_SIZE), CONCURRENCY, async (batch) => {
    const query = supabase.from(table);
    const { error } = onConflict ? await query.upsert(batch, { onConflict }) : await query.insert(batch);
    if (error) throw new Error(`Falha ao gravar em ${table}: ${error.message}`);
  });
}

/** Same as insertInBatches, but for upserts whose generated ids the caller needs back (usermarks/notes, linked by guid afterward). */
async function upsertInBatchesReturning<R>(
  supabase: Awaited<ReturnType<typeof createClient>>,
  table: string,
  rows: Record<string, unknown>[],
  onConflict: string,
  select: string
): Promise<R[]> {
  const results = await mapConcurrent(chunk(rows, BATCH_SIZE), CONCURRENCY, async (batch) => {
    const { data, error } = await supabase.from(table).upsert(batch, { onConflict }).select(select);
    if (error) throw new Error(`Falha ao gravar em ${table}: ${error.message}`);
    return (data ?? []) as R[];
  });
  return results.flat();
}

function locationColumns(location: JwlibraryLocation) {
  return {
    book_number: location.bookNumber,
    chapter_number: location.chapterNumber,
    key_symbol: location.keySymbol,
    meps_language: location.mepsLanguage,
    issue_tag_number: location.issueTagNumber,
    meps_document_id: location.mepsDocumentId,
    track: location.track,
    location_type: location.locationType,
  };
}

/**
 * Persists a fully-parsed `.jwlibrary` backup. Resolution against the user's
 * own already-imported `.jwpub` publications happens here (not in the parser,
 * which has no DB access) via a single in-memory index — see
 * lib/jwlibrary/resolve.ts for why that beats a query per row.
 */
export async function saveJwlibraryBackup(
  noteId: string,
  parsed: ParsedJwlibrary
): Promise<{ backupId?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data: note } = await supabase.from("notes").select("id").eq("id", noteId).single();
  if (!note) return { error: "Backup não encontrado." };

  // Re-ingesting replaces whatever was there — everything cascades from backup_id.
  await supabase.from("jwlibrary_backups").delete().eq("note_id", noteId);

  const { data: backup, error: backupError } = await supabase
    .from("jwlibrary_backups")
    .insert({
      user_id: user.id,
      note_id: noteId,
      device_name: parsed.deviceName,
      schema_version: parsed.schemaVersion,
    })
    .select("id")
    .single();
  if (backupError || !backup) return { error: "Não foi possível registrar o backup." };

  // The note row was created with the raw filename as its title — swap in
  // something readable now that we know the source device. Best-effort, same
  // as savePublication's title fix for .jwpub in jwpub-actions.ts.
  if (parsed.deviceName) {
    await updateNoteRow(noteId, { title: `Backup JW Library — ${parsed.deviceName}` }).catch(() => {});
  }

  try {
    const index = await buildPublicationIndex(supabase);

    // 1. UserMarks first — notes link to them by guid.
    const userMarkIdByGuid = new Map<string, string>();
    if (parsed.userMarks.length > 0) {
      const rows = parsed.userMarks.map((mark) => {
        const resolved = index.resolve(mark.location);
        return {
          user_id: user.id,
          backup_id: backup.id,
          source_guid: mark.guid,
          color_index: mark.colorIndex,
          style_index: mark.styleIndex,
          version: mark.version,
          ...locationColumns(mark.location),
          resolved_publication_id: resolved.publicationId,
          resolved_chapter_id: resolved.chapterId,
        };
      });
      const inserted = await upsertInBatchesReturning<{ id: string; source_guid: string }>(
        supabase,
        "jwlibrary_usermarks",
        rows,
        "user_id,source_guid",
        "id, source_guid"
      );
      for (const row of inserted) userMarkIdByGuid.set(row.source_guid, row.id);

      const blockRangeRows = parsed.userMarks.flatMap((mark) => {
        const userMarkId = userMarkIdByGuid.get(mark.guid);
        if (!userMarkId) return [];
        return mark.blockRanges.map((range) => ({
          user_id: user.id,
          usermark_id: userMarkId,
          block_type: range.blockType,
          identifier: range.identifier,
          start_token: range.startToken,
          end_token: range.endToken,
        }));
      });
      // Ranges aren't upserted (no natural unique key) — the backup delete above
      // already cleared any previous ones via the usermark cascade.
      if (blockRangeRows.length > 0) await insertInBatches(supabase, "jwlibrary_blockranges", blockRangeRows);
    }

    // 2. Notes — link to their UserMark (if any) by the id map built above.
    const noteIdByGuid = new Map<string, string>();
    if (parsed.notes.length > 0) {
      const rows = parsed.notes.map((n) => {
        const resolved = index.resolve(n.location);
        return {
          user_id: user.id,
          backup_id: backup.id,
          source_guid: n.guid,
          user_mark_id: n.userMarkGuid ? (userMarkIdByGuid.get(n.userMarkGuid) ?? null) : null,
          title: encryptText(n.title),
          content: encryptText(n.content),
          block_type: n.blockType,
          block_identifier: n.blockIdentifier,
          source_created_at: n.createdAt || null,
          source_last_modified: n.lastModified || null,
          ...locationColumns(n.location),
          resolved_publication_id: resolved.publicationId,
          resolved_chapter_id: resolved.chapterId,
        };
      });
      const inserted = await upsertInBatchesReturning<{ id: string; source_guid: string }>(
        supabase,
        "jwlibrary_notes",
        rows,
        "user_id,source_guid",
        "id, source_guid"
      );
      for (const row of inserted) noteIdByGuid.set(row.source_guid, row.id);
    }

    // 3. Tags — deduped per user by (tag_type, name): JW Library only allows
    // one tag per name plus a single special "Favorite" tag, and the export
    // carries no stable id for a tag to key off instead (see migration 0023).
    // Local id only used to link TagMap rows below, not persisted.
    const tagIdByLocalId = new Map<number, string>();
    if (parsed.tags.length > 0) {
      const rows = parsed.tags.map((tag) => ({
        user_id: user.id,
        backup_id: backup.id,
        tag_type: tag.tagType,
        name: tag.name ?? "",
      }));
      const inserted = await upsertInBatchesReturning<{ id: string; tag_type: number; name: string }>(
        supabase,
        "jwlibrary_tags",
        rows,
        "user_id,tag_type,name",
        "id, tag_type, name"
      );
      // Match back by the same (tag_type, name) key rather than array
      // position — upsert doesn't guarantee returned rows keep insert order.
      const idByKey = new Map(inserted.map((row) => [`${row.tag_type}|${row.name}`, row.id]));
      for (const tag of parsed.tags) {
        const id = idByKey.get(`${tag.tagType}|${tag.name ?? ""}`);
        if (id) tagIdByLocalId.set(tag.localId, id);
      }
    }

    // 4. TagMap — either a note (by guid) or a bare location. Deduped per
    // (tag_id, effective note/location) so re-importing the same tag
    // assignment from another backup updates in place instead of doubling up.
    if (parsed.tagMaps.length > 0) {
      const rows = parsed.tagMaps
        .map((tm) => {
          const tagId = tagIdByLocalId.get(tm.tagLocalId);
          if (!tagId) return null;
          const resolved = tm.location ? index.resolve(tm.location) : { publicationId: null, chapterId: null };
          return {
            user_id: user.id,
            tag_id: tagId,
            note_id: tm.noteGuid ? (noteIdByGuid.get(tm.noteGuid) ?? null) : null,
            ...(tm.location ? locationColumns(tm.location) : {}),
            resolved_publication_id: resolved.publicationId,
            resolved_chapter_id: resolved.chapterId,
            position: tm.position,
          };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);
      if (rows.length > 0) await insertInBatches(supabase, "jwlibrary_tag_map", rows, "user_id,tag_id,dedupe_key");
    }

    // 5. Bookmarks — deduped per (user, slot + location): JW Library scopes
    // a bookmark slot to one publication/location, so the same slot from a
    // later backup replaces the earlier one instead of adding a duplicate.
    if (parsed.bookmarks.length > 0) {
      const rows = parsed.bookmarks.map((b) => {
        const resolved = index.resolve(b.location);
        return {
          user_id: user.id,
          backup_id: backup.id,
          title: b.title,
          snippet: b.snippet,
          slot: b.slot,
          block_type: b.blockType,
          block_identifier: b.blockIdentifier,
          ...locationColumns(b.location),
          resolved_publication_id: resolved.publicationId,
          resolved_chapter_id: resolved.chapterId,
        };
      });
      await insertInBatches(supabase, "jwlibrary_bookmarks", rows, "user_id,dedupe_key");
    }

    // 6. Input fields — imported as-is. getAnswers (app/(app)/jwpub-actions.ts)
    // joins these live against a publication's chapters by Location every
    // time the reader loads, so they show up under "Your answer" boxes
    // regardless of whether the matching .jwpub was already ingested at
    // import time or only gets ingested later — no eager cross-write into
    // jwpub_answers here (that used to be import-order-dependent, and could
    // never be corrected by a later re-import once written).
    if (parsed.inputFields.length > 0) {
      const rows = parsed.inputFields.map((f) => {
        const resolved = index.resolve(f.location);
        return {
          user_id: user.id,
          backup_id: backup.id,
          text_tag: f.textTag,
          value: f.value,
          ...locationColumns(f.location),
          resolved_publication_id: resolved.publicationId,
          resolved_chapter_id: resolved.chapterId,
        };
      });
      await insertInBatches(supabase, "jwlibrary_input_fields", rows, "user_id,dedupe_key");
    }
  } catch (error) {
    await supabase.from("jwlibrary_backups").delete().eq("id", backup.id);
    return { error: error instanceof Error ? error.message : "Erro desconhecido ao importar o backup." };
  }

  return { backupId: backup.id };
}

export interface JwlibraryNoteView {
  id: string;
  title: string;
  content: string;
  blockType: number;
  blockIdentifier: number | null;
  /** The attached UserMark's id, if any — lets the editor vault recolor it directly. */
  userMarkId: string | null;
  colorIndex: number | null;
  location: JwlibraryLocation;
  resolvedPublicationId: string | null;
  resolvedChapterId: string | null;
  publicationTitle: string | null;
  /** The `notes.id` of the underlying imported .jwpub — needed to build `/notes/[id]?doc=&pid=`. */
  publicationNoteId: string | null;
  chapterDocumentId: number | null;
  /** Book name + verse text, only set when `location.bookNumber` resolved against public.bible_verses. */
  bibleBook: string | null;
  bibleText: string | null;
  tagIds: string[];
  createdAt: string | null;
  lastModified: string | null;
}

export interface JwlibraryTagView {
  id: string;
  tagType: number;
  name: string | null;
}

/** Everything the /jwlibrary management page needs, already decrypted/joined. */
export async function listJwlibraryContent(): Promise<{
  notes?: JwlibraryNoteView[];
  tags?: JwlibraryTagView[];
  /** True when this user has at least one highlight (UserMark) with no note attached — the "notes" list above only reflects jwlibrary_notes rows, so a highlight created via a bare color tap (no "Anotar") is otherwise invisible to any caller checking `notes.length` alone, even though it's still real, exportable data (see app/(app)/jwlibrary/export/route.ts). */
  hasHighlights?: boolean;
  error?: string;
}> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  // Resolved fresh on every read (not just read from the stored
  // resolved_publication_id/resolved_chapter_id snapshot taken at import
  // time) — so reprocessing a .jwpub that was already imported before this
  // note's backup, or importing a new one, makes previously "loose" notes
  // resolve without needing to re-import the whole backup.
  const index = await buildPublicationIndex(supabase);

  const [{ data: notes }, { data: usermarks }, { data: tags }, { data: tagMap }, { data: publications }, { data: chapters }] =
    await Promise.all([
      supabase.from("jwlibrary_notes").select("*"),
      supabase.from("jwlibrary_usermarks").select("id, color_index"),
      // tag_type = 0 is the imported "Favorito" system tag — unused, hidden
      // from the UI everywhere (see listOwnJwlibraryTags for the other spot).
      supabase.from("jwlibrary_tags").select("id, tag_type, name").eq("tag_type", 1),
      supabase.from("jwlibrary_tag_map").select("tag_id, note_id").not("note_id", "is", null),
      supabase.from("jwpub_publications").select("id, note_id, title"),
      supabase.from("jwpub_chapters").select("id, document_id"),
    ]);

  const userMarkColorById = new Map((usermarks ?? []).map((m) => [m.id, m.color_index as number]));
  const publicationTitleById = new Map((publications ?? []).map((p) => [p.id, p.title as string]));
  const publicationNoteIdById = new Map((publications ?? []).map((p) => [p.id, p.note_id as string]));
  const chapterDocIdById = new Map((chapters ?? []).map((c) => [c.id, c.document_id as number]));
  const tagIdsByNoteId = new Map<string, string[]>();
  for (const row of tagMap ?? []) {
    if (!row.note_id) continue;
    const list = tagIdsByNoteId.get(row.note_id) ?? [];
    list.push(row.tag_id);
    tagIdsByNoteId.set(row.note_id, list);
  }

  // Bible verse text for every note that carries a book/chapter — fetched by
  // book (a handful at most) rather than one query per note, then matched by
  // chapter/verse in memory.
  const bookNumbers = [...new Set((notes ?? []).map((n) => n.book_number).filter((n): n is number => n !== null))];
  const verseByRef = new Map<string, { book: string; text: string | null }>();
  if (bookNumbers.length > 0) {
    const { data: verses } = await supabase
      .from("bible_verses")
      .select("book, book_order, chapter, verse, text")
      .eq("translation_id", DEFAULT_BIBLE_ID)
      .in("book_order", bookNumbers);
    for (const v of verses ?? []) {
      verseByRef.set(`${v.book_order}:${v.chapter}:${v.verse ?? "sup"}`, { book: v.book, text: v.text });
    }
  }

  return {
    notes: (notes ?? []).map((n) => {
      const location = {
        bookNumber: n.book_number,
        chapterNumber: n.chapter_number,
        keySymbol: n.key_symbol,
        mepsLanguage: n.meps_language,
        issueTagNumber: n.issue_tag_number,
        mepsDocumentId: n.meps_document_id,
        track: n.track,
        locationType: n.location_type,
      };
      const resolved = index.resolve(location);
      return {
        id: n.id,
        title: decryptText(n.title) ?? "",
        content: decryptText(n.content) ?? "",
        blockType: n.block_type,
        blockIdentifier: n.block_identifier,
        userMarkId: n.user_mark_id,
        colorIndex: n.user_mark_id ? (userMarkColorById.get(n.user_mark_id) ?? null) : null,
        location,
        resolvedPublicationId: resolved.publicationId,
        resolvedChapterId: resolved.chapterId,
        publicationTitle: resolved.publicationId ? (publicationTitleById.get(resolved.publicationId) ?? null) : null,
        publicationNoteId: resolved.publicationId ? (publicationNoteIdById.get(resolved.publicationId) ?? null) : null,
        chapterDocumentId: resolved.chapterId ? (chapterDocIdById.get(resolved.chapterId) ?? null) : null,
        bibleBook:
          (n.book_number !== null &&
            n.chapter_number !== null &&
            verseByRef.get(`${n.book_number}:${n.chapter_number}:${n.block_type === 2 ? n.block_identifier : "sup"}`)
              ?.book) ||
          null,
        bibleText:
          (n.book_number !== null &&
            n.chapter_number !== null &&
            n.block_type === 2 &&
            verseByRef.get(`${n.book_number}:${n.chapter_number}:${n.block_identifier}`)?.text) ||
          null,
        tagIds: tagIdsByNoteId.get(n.id) ?? [],
        createdAt: n.source_created_at,
        lastModified: n.source_last_modified,
      };
    }),
    tags: (tags ?? []).map((t) => ({ id: t.id, tagType: t.tag_type, name: t.name })),
    hasHighlights: (usermarks ?? []).length > 0,
  };
}

export interface OwnPublication {
  id: string;
  title: string;
  symbol: string;
  mepsLanguageIndex: number | null;
  issueTagNumber: number | null;
}

/** For the "whole publication" note-location picker and the reader's paragraph-picking mode. */
export async function listOwnPublications(): Promise<{ publications?: OwnPublication[]; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data, error } = await supabase
    .from("jwpub_publications")
    .select("id, title, symbol, meps_language_index, issue_tag_number")
    .eq("status", "ready")
    .order("title", { ascending: true });

  if (error) return { error: "Não foi possível carregar suas publicações." };
  return {
    publications: (data ?? []).map((p) => ({
      id: p.id,
      title: p.title,
      symbol: p.symbol,
      mepsLanguageIndex: p.meps_language_index,
      issueTagNumber: p.issue_tag_number,
    })),
  };
}

export interface CreateJwlibraryNoteInput {
  title: string;
  content: string;
  /** 0 = whole publication (no specific paragraph/verse), 1 = publication paragraph, 2 = Bible verse — same convention as the source .jwlibrary schema. */
  blockType: number;
  blockIdentifier: number | null;
  location: JwlibraryLocation;
  /** Set when the note is anchored to a selected text span (not just the whole paragraph) and the user picked a highlight color for it. Creates a new UserMark/BlockRange pair. Mutually exclusive with attachToUserMarkId. */
  highlight?: { colorIndex: number; startToken: number; endToken: number } | null;
  /** Set when attaching this note to a highlight that already exists (created standalone via createJwlibraryHighlight) — links to it instead of creating a new UserMark. Mutually exclusive with `highlight`. */
  attachToUserMarkId?: string | null;
  /** Row id chosen by the client (a real UUID), so an offline outbox can refer to the note before the server has seen it. A replay with an id that already exists is a no-op that returns it. */
  id?: string;
  /** Same idea for the UserMark that `highlight` creates. */
  userMarkId?: string;
}

/**
 * A note created directly in Study Notes, not imported from any backup —
 * `backup_id` stays null (see migration 0011) and `source_guid` is a fresh
 * UUID, the same shape a real JW Library Guid has, so a future export
 * doesn't need to special-case these. When `input.highlight` is set, also
 * creates the UserMark/BlockRange pair backing the visible highlight and
 * links the note to it — same shape an imported note+highlight pair has.
 * When `input.attachToUserMarkId` is set instead, links to that
 * already-existing UserMark (see createJwlibraryHighlight) without creating
 * a new one.
 */
export async function createJwlibraryNote(
  input: CreateJwlibraryNoteInput
): Promise<{ id?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!input.title.trim() && !input.content.trim()) return { error: "A nota está vazia." };

  // Same resolution the import path runs (see buildPublicationIndex's own
  // doc comment) — content created directly here used to skip this
  // entirely, leaving resolved_publication_id/resolved_chapter_id null even
  // when the referenced .jwpub was already sitting in this same user's
  // library. Harmless today (every reader re-resolves live off the raw
  // location columns instead of trusting this snapshot — see
  // listJwlibraryContent), but worth keeping in parity with import so the
  // stored columns mean what their name says.
  // A replayed create (the first response was lost offline) must not duplicate.
  const clientNoteId = input.id && isRealUserMarkId(input.id) ? input.id : null;
  if (clientNoteId) {
    const { data: existing } = await supabase.from("jwlibrary_notes").select("id").eq("id", clientNoteId).maybeSingle();
    if (existing) return { id: existing.id };
  }

  const index = await buildPublicationIndex(supabase);
  const resolved = index.resolve(input.location);

  let userMarkId: string | null =
    input.attachToUserMarkId && isRealUserMarkId(input.attachToUserMarkId) ? input.attachToUserMarkId : null;
  if (!userMarkId && input.highlight) {
    const clientMarkId = input.userMarkId && isRealUserMarkId(input.userMarkId) ? input.userMarkId : null;
    const { data: existingMark } = clientMarkId
      ? await supabase.from("jwlibrary_usermarks").select("id").eq("id", clientMarkId).maybeSingle()
      : { data: null };

    if (existingMark) {
      // The mark (and its range) landed on an earlier attempt that died before the note did.
      userMarkId = existingMark.id;
    } else {
      const { data: mark, error: markError } = await supabase
        .from("jwlibrary_usermarks")
        .insert({
          ...(clientMarkId ? { id: clientMarkId } : {}),
          user_id: user.id,
          backup_id: null,
          source_guid: randomUUID(),
          color_index: input.highlight.colorIndex,
          style_index: 0,
          version: 1,
          ...locationColumns(input.location),
          resolved_publication_id: resolved.publicationId,
          resolved_chapter_id: resolved.chapterId,
        })
        .select("id")
        .single();
      if (markError || !mark) return { error: "Não foi possível criar o destaque." };
      userMarkId = mark.id;

      const { error: rangeError } = await supabase.from("jwlibrary_blockranges").insert({
        user_id: user.id,
        usermark_id: userMarkId,
        block_type: input.blockType,
        identifier: input.blockIdentifier,
        start_token: input.highlight.startToken,
        end_token: input.highlight.endToken,
      });
      if (rangeError) return { error: "Não foi possível criar o destaque." };
    }
  }

  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("jwlibrary_notes")
    .insert({
      ...(clientNoteId ? { id: clientNoteId } : {}),
      user_id: user.id,
      backup_id: null,
      source_guid: randomUUID(),
      user_mark_id: userMarkId,
      title: encryptText(input.title),
      content: encryptText(input.content),
      block_type: input.blockType,
      block_identifier: input.blockIdentifier,
      source_created_at: now,
      source_last_modified: now,
      ...locationColumns(input.location),
      resolved_publication_id: resolved.publicationId,
      resolved_chapter_id: resolved.chapterId,
    })
    .select("id")
    .single();

  if (error || !data) return { error: "Não foi possível criar a nota." };
  void enqueueJwlibraryNoteForVectorization(data.id);
  return { id: data.id };
}

export interface CreateJwlibraryHighlightInput {
  /** 0 = whole publication, 1 = publication paragraph, 2 = Bible verse — same convention as CreateJwlibraryNoteInput. */
  blockType: number;
  blockIdentifier: number | null;
  location: JwlibraryLocation;
  colorIndex: number;
  startToken: number;
  endToken: number;
  /** Row id chosen by the client (a real UUID) — see CreateJwlibraryNoteInput.id. */
  id?: string;
}

/**
 * Creates a highlight with no attached note ("destaque puro", matching the
 * real JW Library app's own tap-a-color-to-highlight behavior) — just the
 * UserMark/BlockRange pair, no jwlibrary_notes row. A note can be attached
 * later via createJwlibraryNote's attachToUserMarkId.
 */
export async function createJwlibraryHighlight(
  input: CreateJwlibraryHighlightInput
): Promise<{ id?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const clientId = input.id && isRealUserMarkId(input.id) ? input.id : null;
  if (clientId) {
    const { data: existing } = await supabase.from("jwlibrary_usermarks").select("id").eq("id", clientId).maybeSingle();
    if (existing) return { id: existing.id };
  }

  // See the identical comment in createJwlibraryNote — same parity fix.
  const index = await buildPublicationIndex(supabase);
  const resolved = index.resolve(input.location);

  const { data: mark, error: markError } = await supabase
    .from("jwlibrary_usermarks")
    .insert({
      ...(clientId ? { id: clientId } : {}),
      user_id: user.id,
      backup_id: null,
      source_guid: randomUUID(),
      color_index: input.colorIndex,
      style_index: 0,
      version: 1,
      ...locationColumns(input.location),
      resolved_publication_id: resolved.publicationId,
      resolved_chapter_id: resolved.chapterId,
    })
    .select("id")
    .single();
  if (markError || !mark) return { error: "Não foi possível criar o destaque." };

  const { error: rangeError } = await supabase.from("jwlibrary_blockranges").insert({
    user_id: user.id,
    usermark_id: mark.id,
    block_type: input.blockType,
    identifier: input.blockIdentifier,
    start_token: input.startToken,
    end_token: input.endToken,
  });
  if (rangeError) return { error: "Não foi possível criar o destaque." };

  return { id: mark.id };
}

/** Deletes a highlight's UserMark — its BlockRange cascades (migration 0009); a note pointing at it (if any) keeps existing with user_mark_id set to null (migration 0009's `on delete set null`), never deleted along with the mark. */
export async function deleteJwlibraryHighlight(usermarkId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!isRealUserMarkId(usermarkId)) return { error: "Destaque ainda sendo criado — tente de novo em instantes." };

  const { error } = await supabase.from("jwlibrary_usermarks").delete().eq("id", usermarkId);
  return error ? { error: "Não foi possível excluir o destaque." } : {};
}

export async function updateJwlibraryHighlightColor(
  usermarkId: string,
  colorIndex: number
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!isRealUserMarkId(usermarkId)) return { error: "Destaque ainda sendo criado — tente de novo em instantes." };

  const { error } = await supabase
    .from("jwlibrary_usermarks")
    .update({ color_index: colorIndex })
    .eq("id", usermarkId);
  return error ? { error: "Não foi possível trocar a cor." } : {};
}

export async function updateJwlibraryNote(
  id: string,
  patch: { title?: string; content?: string }
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const update: Record<string, unknown> = { source_last_modified: new Date().toISOString() };
  if (patch.title !== undefined) update.title = encryptText(patch.title);
  if (patch.content !== undefined) update.content = encryptText(patch.content);

  const { error } = await supabase.from("jwlibrary_notes").update(update).eq("id", id);
  if (error) return { error: "Não foi possível salvar a nota." };
  void enqueueJwlibraryNoteForVectorization(id);
  return {};
}

export async function deleteJwlibraryNote(id: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { error } = await supabase.from("jwlibrary_notes").delete().eq("id", id);
  return error ? { error: "Não foi possível excluir a nota." } : {};
}

export interface ParagraphHighlight {
  /** The backing UserMark's id when this came from one, else `note:<jwlibrary_notes.id>` for a note created via "Anotar sem destaque" (no UserMark at all) — that prefix is what tells the reader not to treat `id` as a real UserMark id (see the click handler in jwpub-chapter-view.tsx). */
  id: string;
  /** Matches a rendered chapter's `data-pid` attribute directly. */
  pid: string;
  /** `null` for a highlight-less note — nothing to color, since there's no UserMark. */
  colorIndex: number | null;
  startToken: number | null;
  endToken: number | null;
  /** The note attached to this highlight's UserMark, if any — shown in a side panel when the mark is clicked (see jwlibrary-highlight-note-surface.tsx). Always set when colorIndex is null (that's the only reason a highlight-less entry exists at all). */
  note: { id: string; title: string; content: string } | null;
}

/**
 * All paragraph-level highlights (UserMark.BlockType = 1) for one chapter,
 * filtered directly by location columns — this app's users can carry
 * thousands of jwlibrary_usermarks total, so this must never load the whole
 * set, only what this specific chapter needs (see lib/jwlibrary/resolve.ts's
 * comment for the same reasoning applied to note resolution). Includes each
 * highlight's attached note (if any), fetched up front so clicking a mark in
 * the reader doesn't need a second round trip.
 *
 * Also includes notes created via "Anotar sem destaque" (no UserMark at all,
 * see createJwlibraryNote) as colorless entries — without this, a note
 * anchored to a paragraph but never given a highlight color was completely
 * invisible while reading (no mark, no margin marker), even though it's
 * right there in the Estudo Pessoal list. The reader draws a neutral marker
 * for these instead of a colored `<mark>` (there's no span to wrap).
 */
export async function getChapterHighlights(
  symbol: string | null,
  mepsLanguage: number | null,
  issueTagNumber: number | null,
  mepsDocumentId: number | null
): Promise<{ highlights?: ParagraphHighlight[]; error?: string }> {
  void issueTagNumber;
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (mepsDocumentId === null) return { highlights: [] };

  // The MepsDocumentId names the document on its own; only the language can make
  // two marks on it mean different texts. Symbol and issue are deliberately not
  // filtered: a mark made in a side panel on a publication not yet imported can't
  // know them exactly, and still has to show here once it is.
  let markQuery = supabase
    .from("jwlibrary_usermarks")
    .select("id, color_index")
    .eq("meps_document_id", mepsDocumentId);
  let looseNoteQuery = supabase
    .from("jwlibrary_notes")
    .select("id, block_identifier, title, content")
    .eq("meps_document_id", mepsDocumentId)
    .eq("block_type", 1)
    .is("user_mark_id", null);
  if (symbol !== null && mepsLanguage !== null) {
    markQuery = markQuery.or(`meps_language.is.null,meps_language.eq.${Number(mepsLanguage)}`);
    looseNoteQuery = looseNoteQuery.or(`meps_language.is.null,meps_language.eq.${Number(mepsLanguage)}`);
  }

  const [{ data: usermarks, error }, { data: looseNotes, error: looseNotesError }] = await Promise.all([
    markQuery,
    looseNoteQuery,
  ]);
  if (error || looseNotesError) return { error: "Não foi possível carregar as marcações." };

  const looseNoteHighlights: ParagraphHighlight[] = (looseNotes ?? [])
    .filter((n) => n.block_identifier !== null)
    .map((n) => ({
      id: `note:${n.id}`,
      pid: String(n.block_identifier),
      colorIndex: null,
      startToken: null,
      endToken: null,
      note: { id: n.id, title: decryptText(n.title) ?? "", content: decryptText(n.content) ?? "" },
    }));

  if (!usermarks || usermarks.length === 0) return { highlights: looseNoteHighlights };

  const colorByMark = new Map(usermarks.map((m) => [m.id, m.color_index as number]));
  const markIds = [...colorByMark.keys()];

  const [{ data: ranges, error: rangesError }, { data: notes, error: notesError }] = await Promise.all([
    supabase
      .from("jwlibrary_blockranges")
      .select("usermark_id, identifier, start_token, end_token")
      .in("usermark_id", markIds)
      .eq("block_type", 1), // paragraph ranges only — nothing renders Bible-verse (block_type 2) highlights inline yet
    supabase.from("jwlibrary_notes").select("id, user_mark_id, title, content").in("user_mark_id", markIds),
  ]);

  if (rangesError || notesError) return { error: "Não foi possível carregar as marcações." };

  const noteByMark = new Map(
    (notes ?? []).map((n) => [
      n.user_mark_id as string,
      { id: n.id, title: decryptText(n.title) ?? "", content: decryptText(n.content) ?? "" },
    ])
  );

  return {
    highlights: [
      ...(ranges ?? [])
        .filter((r) => r.start_token !== null && r.end_token !== null)
        .map((r) => ({
          id: r.usermark_id as string,
          pid: String(r.identifier),
          colorIndex: colorByMark.get(r.usermark_id) ?? 1,
          startToken: r.start_token as number,
          endToken: r.end_token as number,
          note: noteByMark.get(r.usermark_id) ?? null,
        })),
      ...looseNoteHighlights,
    ],
  };
}

/**
 * Highlights and notes on one document, found by its MepsDocumentId alone.
 * That id is unique across the whole catalogue, so a reference panel that only
 * knows "this is document 1001070202" (an appendix, a Perspicaz article, a
 * chapter cited from elsewhere) can show the user's marks without having to
 * guess which publication symbol/language/issue they were saved under.
 */
export async function getDocumentHighlights(
  mepsDocumentId: number,
  /**
   * The article's title, for an excerpt: the same text can be filed under two
   * MepsDocumentIds (an excerpt cites the publication's own document, while the
   * app's appendix page is seeded from another one — "A2 Características desta
   * revisão" is both 1001061202 and 1001070202), and the user's marks sit under
   * whichever they were made on. Marks on a same-titled appendix count too.
   */
  titleHint?: string | null
): Promise<{ highlights?: ParagraphHighlight[]; error?: string }> {
  const primary = await getChapterHighlights(null, null, null, mepsDocumentId);
  const title = titleHint?.trim();
  if (!title || primary.error) return primary;

  const { supabase, user } = await requireUser();
  if (!user) return primary;
  const { data: aliases } = await supabase
    .from("bible_appendices")
    .select("meps_document_id")
    .eq("translation_id", DEFAULT_BIBLE_ID)
    .eq("title", title)
    .neq("meps_document_id", mepsDocumentId)
    .limit(3);

  const merged = [...(primary.highlights ?? [])];
  const seen = new Set(merged.map((h) => h.id));
  for (const alias of aliases ?? []) {
    const extra = await getChapterHighlights(null, null, null, Number(alias.meps_document_id));
    for (const highlight of extra.highlights ?? []) {
      if (!seen.has(highlight.id)) {
        seen.add(highlight.id);
        merged.push(highlight);
      }
    }
  }
  return { highlights: merged };
}

/**
 * Where a mark made on a document opened in a side panel should be filed — the
 * same publication symbol/language/issue the full reader (and a JW Library
 * export) would use: the user's imported copy if there is one, else wherever
 * they already marked it, else the caller's best guess.
 */
export async function resolveDocumentLocation(
  mepsDocumentId: number,
  symbolHint: string | null
): Promise<{ keySymbol: string | null; mepsLanguage: number | null; issueTagNumber: number | null }> {
  const fallback = { keySymbol: symbolHint, mepsLanguage: 5, issueTagNumber: 0 }; // 5 = Portuguese
  const { supabase, user } = await requireUser();
  if (!user || !Number.isInteger(mepsDocumentId)) return fallback;

  const { data: chapter } = await supabase
    .from("jwpub_chapters")
    .select("publication_id")
    .eq("meps_document_id", mepsDocumentId)
    .limit(1)
    .maybeSingle();
  if (chapter) {
    const { data: publication } = await supabase
      .from("jwpub_publications")
      .select("symbol, meps_language_index, issue_tag_number")
      .eq("id", chapter.publication_id)
      .maybeSingle();
    if (publication) {
      return {
        keySymbol: publication.symbol,
        mepsLanguage: publication.meps_language_index,
        issueTagNumber: publication.issue_tag_number,
      };
    }
  }

  const { data: mark } = await supabase
    .from("jwlibrary_usermarks")
    .select("key_symbol, meps_language, issue_tag_number")
    .eq("meps_document_id", mepsDocumentId)
    .limit(1)
    .maybeSingle();
  if (mark?.key_symbol) {
    return { keySymbol: mark.key_symbol, mepsLanguage: mark.meps_language, issueTagNumber: mark.issue_tag_number };
  }
  return fallback;
}

export interface PublicationHighlight extends ParagraphHighlight {
  /** The chapter this belongs to (`jwpub_chapters.meps_document_id`) — getChapterHighlights filters by it per call; here it's what lets one fetch cover the whole publication. */
  mepsDocumentId: number;
}

const PAGE_SIZE = 1000;

/** PostgREST caps a response at 1000 rows, so anything that can plausibly pass that is read in pages. */
async function selectAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>
): Promise<T[] | null> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) return null;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/**
 * Every paragraph highlight and note the user has on one publication, for ALL
 * its chapters at once — what "download for offline" snapshots. Same shape as
 * getChapterHighlights (see it for the loose-note convention), plus the chapter
 * each entry belongs to.
 */
export async function getPublicationHighlights(
  symbol: string,
  mepsLanguage: number | null,
  issueTagNumber: number | null
): Promise<{ highlights?: PublicationHighlight[]; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const fail = { error: "Não foi possível carregar as marcações." };

  const marks = await selectAllRows<{ id: string; color_index: number; meps_document_id: number | null }>((from, to) => {
    let q = supabase
      .from("jwlibrary_usermarks")
      .select("id, color_index, meps_document_id")
      .eq("key_symbol", symbol)
      .not("meps_document_id", "is", null);
    q = mepsLanguage === null ? q.is("meps_language", null) : q.eq("meps_language", mepsLanguage);
    q = issueTagNumber === null ? q.is("issue_tag_number", null) : q.eq("issue_tag_number", issueTagNumber);
    return q.order("id").range(from, to);
  });

  const looseNotes = await selectAllRows<{
    id: string;
    block_identifier: number | null;
    meps_document_id: number | null;
    title: string;
    content: string;
  }>((from, to) => {
    let q = supabase
      .from("jwlibrary_notes")
      .select("id, block_identifier, meps_document_id, title, content")
      .eq("key_symbol", symbol)
      .eq("block_type", 1)
      .is("user_mark_id", null)
      .not("meps_document_id", "is", null);
    q = mepsLanguage === null ? q.is("meps_language", null) : q.eq("meps_language", mepsLanguage);
    q = issueTagNumber === null ? q.is("issue_tag_number", null) : q.eq("issue_tag_number", issueTagNumber);
    return q.order("id").range(from, to);
  });
  if (!marks || !looseNotes) return fail;

  const result: PublicationHighlight[] = looseNotes
    .filter((n) => n.block_identifier !== null && n.meps_document_id !== null)
    .map((n) => ({
      id: `note:${n.id}`,
      pid: String(n.block_identifier),
      colorIndex: null,
      startToken: null,
      endToken: null,
      note: { id: n.id, title: decryptText(n.title) ?? "", content: decryptText(n.content) ?? "" },
      mepsDocumentId: n.meps_document_id as number,
    }));

  // Kept in chunks: a query string with hundreds of uuids overflows what PostgREST will accept.
  const CHUNK = 100;
  for (let i = 0; i < marks.length; i += CHUNK) {
    const chunk = marks.slice(i, i + CHUNK);
    const ids = chunk.map((m) => m.id);
    const [{ data: ranges, error: rangesError }, { data: notes, error: notesError }] = await Promise.all([
      supabase
        .from("jwlibrary_blockranges")
        .select("usermark_id, identifier, start_token, end_token")
        .in("usermark_id", ids)
        .eq("block_type", 1),
      supabase.from("jwlibrary_notes").select("id, user_mark_id, title, content").in("user_mark_id", ids),
    ]);
    if (rangesError || notesError) return fail;

    const markById = new Map(chunk.map((m) => [m.id, m]));
    const noteByMark = new Map(
      (notes ?? []).map((n) => [
        n.user_mark_id as string,
        { id: n.id as string, title: decryptText(n.title) ?? "", content: decryptText(n.content) ?? "" },
      ])
    );
    for (const r of ranges ?? []) {
      if (r.start_token === null || r.end_token === null) continue;
      const mark = markById.get(r.usermark_id as string);
      if (!mark || mark.meps_document_id === null) continue;
      result.push({
        id: r.usermark_id as string,
        pid: String(r.identifier),
        colorIndex: mark.color_index,
        startToken: r.start_token as number,
        endToken: r.end_token as number,
        note: noteByMark.get(r.usermark_id as string) ?? null,
        mepsDocumentId: mark.meps_document_id,
      });
    }
  }

  return { highlights: result };
}

export interface BibleVerseHighlight {
  /** The backing UserMark's id when this came from one, else `note:<jwlibrary_notes.id>` for a note created via "Anotar sem destaque" (no UserMark at all) — see the identical convention in ParagraphHighlight. */
  id: string;
  verse: number;
  /** `null` for a highlight-less note — nothing to color, since there's no UserMark. */
  colorIndex: number | null;
  startToken: number | null;
  endToken: number | null;
  note: { id: string; title: string; content: string } | null;
}

/**
 * Which marks belong to a Bible: its own language, and not a Bible of the same
 * language whose wording differs (marks are anchored by word index, so they only
 * mean something on identical text). Marks the app wrote before translations
 * existed carry no language and belong to Portuguese.
 */
async function bibleMarkScope(supabase: Awaited<ReturnType<typeof requireUser>>["supabase"], translationId?: string) {
  const id = translationId && /^[A-Za-z0-9_-]{1,40}$/.test(translationId) ? translationId : DEFAULT_BIBLE_ID;
  const { data } = await supabase.from("bible_translations").select("id, symbol, meps_language, text_family");
  const rows = data ?? [];
  const current = rows.find((r) => r.id === id);
  const language = (current?.meps_language as number | undefined) ?? LEGACY_MARK_LANGUAGE;
  const family = current?.text_family;
  const own = new Set(rows.filter((r) => r.text_family === family).map((r) => String(r.symbol).toLowerCase()));
  const foreign = new Set(
    rows
      .filter((r) => r.meps_language === language && r.text_family !== family)
      .map((r) => String(r.symbol).toLowerCase())
      .filter((symbol) => !own.has(symbol))
  );
  return {
    belongs(markLanguage: number | null, keySymbol: string | null) {
      const sameLanguage = markLanguage === language || (markLanguage === null && language === LEGACY_MARK_LANGUAGE);
      return sameLanguage && !(keySymbol && foreign.has(keySymbol.toLowerCase()));
    },
  };
}

/**
 * Sibling of getChapterHighlights, for Bible chapters (UserMark.BlockType = 2)
 * instead of publication paragraphs — see components/content/bible-chapter-view.tsx.
 * Also includes highlight-less notes (see getChapterHighlights' identical
 * addition) as colorless entries.
 *
 * Marks are per language: a Portuguese Bible shows the Portuguese marks, and
 * the verses that carry marks in another language come back as
 * `otherLanguageVerses`, so the reader can show a dot there instead of text it
 * can't place.
 */
export async function getBibleChapterHighlights(
  bookNumber: number,
  chapterNumber: number,
  translationId?: string
): Promise<{ highlights?: BibleVerseHighlight[]; otherLanguageVerses?: number[]; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const [
    scope,
    { data: usermarks, error },
    { data: looseNotes, error: looseNotesError },
  ] = await Promise.all([
    bibleMarkScope(supabase, translationId),
    supabase
      .from("jwlibrary_usermarks")
      .select("id, color_index, key_symbol, meps_language")
      .eq("book_number", bookNumber)
      .eq("chapter_number", chapterNumber),
    supabase
      .from("jwlibrary_notes")
      .select("id, block_identifier, title, content, key_symbol, meps_language")
      .eq("book_number", bookNumber)
      .eq("chapter_number", chapterNumber)
      .eq("block_type", 2)
      .is("user_mark_id", null),
  ]);
  if (error || looseNotesError) return { error: "Não foi possível carregar as marcações." };

  const otherVerses = new Set<number>();
  const looseNoteHighlights: BibleVerseHighlight[] = [];
  for (const n of looseNotes ?? []) {
    if (n.block_identifier === null) continue;
    if (!scope.belongs(n.meps_language, n.key_symbol)) {
      otherVerses.add(Number(n.block_identifier));
      continue;
    }
    looseNoteHighlights.push({
      id: `note:${n.id}`,
      verse: Number(n.block_identifier),
      colorIndex: null,
      startToken: null,
      endToken: null,
      note: { id: n.id, title: decryptText(n.title) ?? "", content: decryptText(n.content) ?? "" },
    });
  }

  if (!usermarks || usermarks.length === 0) {
    return { highlights: looseNoteHighlights, otherLanguageVerses: [...otherVerses] };
  }

  const ownMarks = usermarks.filter((m) => scope.belongs(m.meps_language, m.key_symbol));
  const ownIds = new Set(ownMarks.map((m) => m.id as string));
  const colorByMark = new Map(ownMarks.map((m) => [m.id, m.color_index as number]));
  const markIds = usermarks.map((m) => m.id as string);

  const [{ data: ranges, error: rangesError }, { data: notes, error: notesError }] = await Promise.all([
    supabase
      .from("jwlibrary_blockranges")
      .select("usermark_id, identifier, start_token, end_token")
      .in("usermark_id", markIds)
      .eq("block_type", 2), // Bible verse ranges only
    supabase.from("jwlibrary_notes").select("id, user_mark_id, title, content").in("user_mark_id", [...ownIds]),
  ]);

  if (rangesError || notesError) return { error: "Não foi possível carregar as marcações." };

  const noteByMark = new Map(
    (notes ?? []).map((n) => [
      n.user_mark_id as string,
      { id: n.id, title: decryptText(n.title) ?? "", content: decryptText(n.content) ?? "" },
    ])
  );

  const own: BibleVerseHighlight[] = [];
  for (const r of ranges ?? []) {
    if (r.start_token === null || r.end_token === null) continue;
    if (!ownIds.has(r.usermark_id as string)) {
      otherVerses.add(Number(r.identifier));
      continue;
    }
    own.push({
      id: r.usermark_id as string,
      verse: Number(r.identifier),
      colorIndex: colorByMark.get(r.usermark_id) ?? 1,
      startToken: r.start_token as number,
      endToken: r.end_token as number,
      note: noteByMark.get(r.usermark_id) ?? null,
    });
  }

  return { highlights: [...own, ...looseNoteHighlights], otherLanguageVerses: [...otherVerses] };
}

export async function listOwnJwlibraryTags(): Promise<{ tags?: JwlibraryTagView[]; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data, error } = await supabase
    .from("jwlibrary_tags")
    // tag_type = 0 is the imported "Favorito" system tag — unused, hidden
    // from the UI everywhere (see listJwlibraryContent for the other spot).
    .select("id, tag_type, name")
    .eq("tag_type", 1)
    .order("name", { ascending: true });
  if (error) return { error: "Não foi possível carregar as tags." };

  return { tags: (data ?? []).map((t) => ({ id: t.id, tagType: t.tag_type, name: t.name })) };
}

export async function createJwlibraryTag(name: string): Promise<{ id?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  const trimmed = name.trim();
  if (!trimmed) return { error: "Dê um nome para a tag." };

  const { data, error } = await supabase
    .from("jwlibrary_tags")
    .insert({ user_id: user.id, backup_id: null, tag_type: 1, name: trimmed })
    .select("id")
    .single();
  if (error || !data) return { error: "Não foi possível criar a tag." };
  return { id: data.id };
}

/** `tag_type = 1` guard keeps the imported "Favorito" tag (type 0) from being renamed through this UI. */
export async function renameJwlibraryTag(id: string, name: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  const trimmed = name.trim();
  if (!trimmed) return { error: "Dê um nome para a tag." };

  const { error } = await supabase.from("jwlibrary_tags").update({ name: trimmed }).eq("id", id).eq("tag_type", 1);
  return error ? { error: "Não foi possível renomear a tag." } : {};
}

/** Same `tag_type = 1` guard as renameJwlibraryTag — tag_map rows cascade via FK. */
export async function deleteJwlibraryTag(id: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { error } = await supabase.from("jwlibrary_tags").delete().eq("id", id).eq("tag_type", 1);
  return error ? { error: "Não foi possível excluir a tag." } : {};
}

/**
 * Folds `sourceId` into `targetId`: every note tagged with the source ends up
 * tagged with the target instead, then the source tag is deleted. Notes
 * already carrying both tags would otherwise trip the (tag_id, note_id)
 * unique index (migration 0014) when re-pointing source rows at the target
 * — those source rows are dropped instead of moved, since the note already
 * has the target tag anyway. `tag_type = 1` guard as the other tag actions.
 */
export async function mergeJwlibraryTags(sourceId: string, targetId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (sourceId === targetId) return { error: "Selecione duas tags diferentes." };

  const [{ data: source }, { data: target }] = await Promise.all([
    supabase.from("jwlibrary_tags").select("id").eq("id", sourceId).eq("tag_type", 1).single(),
    supabase.from("jwlibrary_tags").select("id").eq("id", targetId).eq("tag_type", 1).single(),
  ]);
  if (!source || !target) return { error: "Tag não encontrada." };

  const { data: targetNoteRows } = await supabase
    .from("jwlibrary_tag_map")
    .select("note_id")
    .eq("tag_id", targetId)
    .not("note_id", "is", null);
  const targetNoteIds = new Set((targetNoteRows ?? []).map((row) => row.note_id as string));

  const { data: sourceRows } = await supabase.from("jwlibrary_tag_map").select("id, note_id").eq("tag_id", sourceId);
  const alreadyOnTarget = (sourceRows ?? []).filter((row) => row.note_id && targetNoteIds.has(row.note_id));
  const movable = (sourceRows ?? []).filter((row) => !row.note_id || !targetNoteIds.has(row.note_id));

  if (alreadyOnTarget.length > 0) {
    await supabase.from("jwlibrary_tag_map").delete().in("id", alreadyOnTarget.map((row) => row.id));
  }
  if (movable.length > 0) {
    const { error: moveError } = await supabase
      .from("jwlibrary_tag_map")
      .update({ tag_id: targetId })
      .in("id", movable.map((row) => row.id));
    if (moveError) return { error: "Não foi possível mesclar as tags." };
  }

  const { error } = await supabase.from("jwlibrary_tags").delete().eq("id", sourceId).eq("tag_type", 1);
  return error ? { error: "Não foi possível excluir a tag de origem após mesclar." } : {};
}

export async function getJwlibraryNoteTagIds(noteId: string): Promise<{ tagIds?: string[]; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data, error } = await supabase.from("jwlibrary_tag_map").select("tag_id").eq("note_id", noteId);
  if (error) return { error: "Não foi possível carregar as tags da nota." };
  return { tagIds: (data ?? []).map((row) => row.tag_id) };
}

/** Upsert relies on the partial unique index (tag_id, note_id) where note_id is not null — see migration 0013. */
export async function addTagToJwlibraryNote(noteId: string, tagId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { error } = await supabase
    .from("jwlibrary_tag_map")
    .upsert({ user_id: user.id, tag_id: tagId, note_id: noteId, position: 0 }, { onConflict: "tag_id,note_id" });
  return error ? { error: "Não foi possível adicionar a tag." } : {};
}

export async function removeTagFromJwlibraryNote(noteId: string, tagId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { error } = await supabase.from("jwlibrary_tag_map").delete().eq("note_id", noteId).eq("tag_id", tagId);
  return error ? { error: "Não foi possível remover a tag." } : {};
}

/** Mirrors deleteJwlibraryNote — does not delete the associated usermark/highlight, same as the single-delete path. */
export async function bulkDeleteJwlibraryNotes(ids: string[]): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (ids.length === 0) return {};

  const { error } = await supabase.from("jwlibrary_notes").delete().in("id", ids);
  return error ? { error: "Não foi possível excluir as notas." } : {};
}
