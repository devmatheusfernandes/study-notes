import { createHash } from "node:crypto";
import JSZip from "jszip";
import { createClient } from "@/lib/supabase/server";
import { decryptText } from "@/lib/encryption";
import { htmlToPlainText } from "@/lib/jwlibrary/plain-text";
import { buildJwlibraryDatabase, type JwlibraryExportData, type JwlibraryExportTag } from "@/lib/jwlibrary/writer";
import { JWLIBRARY_SCHEMA_VERSION } from "@/lib/jwlibrary/schema";
import type { JwlibraryLocation, JwlibraryBlockRange, JwlibraryNote, JwlibraryUserMark } from "@/lib/jwlibrary/types";
import { LEGACY_MARK_LANGUAGE } from "@/lib/bible/translations";

function readLocation(row: {
  book_number: number | null;
  chapter_number: number | null;
  key_symbol: string | null;
  meps_language: number | null;
  issue_tag_number: number | null;
  meps_document_id: number | null;
  track: number | null;
  location_type: number | null;
}): JwlibraryLocation {
  return {
    bookNumber: row.book_number,
    chapterNumber: row.chapter_number,
    keySymbol: row.key_symbol,
    // A Bible mark the app wrote before translations existed has no language; JW Library files
    // every Portuguese Bible mark under its language, so the export names it instead of orphaning it.
    mepsLanguage: row.meps_language ?? (row.book_number !== null ? LEGACY_MARK_LANGUAGE : null),
    issueTagNumber: row.issue_tag_number,
    mepsDocumentId: row.meps_document_id,
    track: row.track,
    locationType: row.location_type,
  };
}

const LOCATION_SELECT =
  "book_number, chapter_number, key_symbol, meps_language, issue_tag_number, meps_document_id, track, location_type";

/**
 * Supabase/PostgREST caps an un-ranged `.select()` at 1000 rows by default —
 * silently, no error, no truncation flag. Several jwlibrary_* tables
 * comfortably exceed that for an active user (a real account backing this
 * feature has ~7000 usermarks/blockranges against ~350 notes), so every
 * select below pages through with `.range()` instead of trusting one request
 * to return everything. This was the actual cause of a report where every
 * exported note landed in the right place but its highlight was completely
 * missing in the official app: with 349 notes (under the cap, so all present)
 * but ~7000 usermarks, only the first 1000 (in whatever order Postgres
 * happened to return) made it into the export — everything past that,
 * including most highlights' UserMark and BlockRange rows, was silently
 * dropped.
 */
const PAGE_SIZE = 1000;

async function fetchAllRows<T, E>(
  query: (offset: number) => PromiseLike<{ data: T[] | null; error: E | null }>
): Promise<{ data: T[]; error: E | null }> {
  const all: T[] = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await query(offset);
    if (error) return { data: all, error };
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return { data: all, error: null };
}

/**
 * Consolidates every jwlibrary_* row this user owns (across all imported
 * backups, plus anything created directly in Study Notes) into one fresh
 * `.jwlibrary` file — see lib/jwlibrary/writer.ts for the SQLite side.
 * Mirrors the auth pattern of app/(app)/jwlibrary/ingest/route.ts.
 */
export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Sessão expirada." }, { status: 401 });

  const [
    { data: noteRows, error: notesError },
    { data: markRows, error: marksError },
    { data: rangeRows, error: rangesError },
    { data: tagRows, error: tagsError },
    { data: tagMapRows, error: tagMapError },
    { data: bookmarkRows, error: bookmarksError },
    { data: inputFieldRows, error: inputFieldsError },
    { data: answerRows, error: answersError },
    { data: publicationRows, error: publicationsError },
    { data: chapterRows, error: chaptersError },
  ] = await Promise.all([
    // .order("id") on every one of these: .range() pagination is only
    // correct with a deterministic order — without it Postgres doesn't
    // guarantee two successive requests see the same row order, which can
    // skip or duplicate rows across pages.
    fetchAllRows((offset) =>
      supabase
        .from("jwlibrary_notes")
        .select(`id, source_guid, user_mark_id, title, content, block_type, block_identifier, source_created_at, source_last_modified, ${LOCATION_SELECT}`)
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
    fetchAllRows((offset) =>
      supabase
        .from("jwlibrary_usermarks")
        .select(`id, source_guid, color_index, style_index, version, ${LOCATION_SELECT}`)
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
    fetchAllRows((offset) =>
      supabase
        .from("jwlibrary_blockranges")
        .select("usermark_id, block_type, identifier, start_token, end_token")
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
    fetchAllRows((offset) =>
      supabase.from("jwlibrary_tags").select("id, tag_type, name").order("id").range(offset, offset + PAGE_SIZE - 1)
    ),
    fetchAllRows((offset) =>
      supabase
        .from("jwlibrary_tag_map")
        .select(`tag_id, note_id, ${LOCATION_SELECT}`)
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
    fetchAllRows((offset) =>
      supabase
        .from("jwlibrary_bookmarks")
        .select(`title, snippet, slot, block_type, block_identifier, ${LOCATION_SELECT}`)
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
    fetchAllRows((offset) =>
      supabase
        .from("jwlibrary_input_fields")
        .select(`text_tag, value, ${LOCATION_SELECT}`)
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
    // "Your answer" fields typed directly in this app's own jwpub reader —
    // stored separately from jwlibrary_input_fields (see app/(app)/jwpub-actions.ts's
    // getAnswers), so they need their own Location built from the owning
    // publication/chapter before they can be written into the export.
    fetchAllRows((offset) =>
      supabase
        .from("jwpub_answers")
        .select("publication_id, document_id, pid, answer")
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
    fetchAllRows((offset) =>
      supabase
        .from("jwpub_publications")
        .select("id, symbol, meps_language_index, issue_tag_number")
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
    fetchAllRows((offset) =>
      supabase
        .from("jwpub_chapters")
        .select("publication_id, document_id, meps_document_id")
        .not("meps_document_id", "is", null)
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1)
    ),
  ]);

  const firstError =
    notesError ?? marksError ?? rangesError ?? tagsError ?? tagMapError ?? bookmarksError ?? inputFieldsError ??
    answersError ?? publicationsError ?? chaptersError;
  if (firstError) return Response.json({ error: "Não foi possível carregar seus dados." }, { status: 500 });

  const usermarkGuidById = new Map((markRows ?? []).map((m) => [m.id, m.source_guid as string]));
  const noteGuidById = new Map((noteRows ?? []).map((n) => [n.id, n.source_guid as string]));

  const rangesByMark = new Map<string, JwlibraryBlockRange[]>();
  for (const r of rangeRows ?? []) {
    const list = rangesByMark.get(r.usermark_id) ?? [];
    list.push({ blockType: r.block_type, identifier: r.identifier, startToken: r.start_token, endToken: r.end_token });
    rangesByMark.set(r.usermark_id, list);
  }

  const notes: JwlibraryNote[] = (noteRows ?? []).map((n) => ({
    guid: n.source_guid,
    userMarkGuid: n.user_mark_id ? (usermarkGuidById.get(n.user_mark_id) ?? null) : null,
    title: decryptText(n.title) ?? "",
    content: htmlToPlainText(decryptText(n.content) ?? ""),
    blockType: n.block_type,
    blockIdentifier: n.block_identifier,
    createdAt: n.source_created_at,
    lastModified: n.source_last_modified,
    location: readLocation(n),
  }));

  const userMarks: JwlibraryUserMark[] = (markRows ?? []).map((m) => ({
    guid: m.source_guid,
    colorIndex: m.color_index,
    styleIndex: m.style_index,
    version: m.version,
    location: readLocation(m),
    blockRanges: rangesByMark.get(m.id) ?? [],
  }));

  const tags: JwlibraryExportTag[] = (tagRows ?? []).map((t) => ({ id: t.id, tagType: t.tag_type, name: t.name }));

  const tagMaps: JwlibraryExportData["tagMaps"] = (tagMapRows ?? []).map((row) => ({
    tagId: row.tag_id,
    noteGuid: row.note_id ? (noteGuidById.get(row.note_id) ?? null) : null,
    location: row.note_id ? null : readLocation(row),
  }));

  const bookmarks = (bookmarkRows ?? []).map((b) => ({
    title: b.title,
    snippet: b.snippet,
    slot: b.slot,
    blockType: b.block_type,
    blockIdentifier: b.block_identifier,
    location: readLocation(b),
  }));

  // Merge both answer sources into one InputField list — imported ones first,
  // then this app's own reader answers overwriting on the same key (same
  // priority convention as getAnswers in app/(app)/jwpub-actions.ts: no
  // modification timestamp exists to compare against, so an in-app edit is
  // treated as authoritative over whatever was last imported).
  function inputFieldKey(loc: JwlibraryLocation, textTag: string): string {
    return `${loc.keySymbol ?? ""}|${loc.mepsLanguage ?? ""}|${loc.issueTagNumber ?? ""}|${loc.mepsDocumentId ?? ""}|${textTag}`;
  }

  const inputFieldsByKey = new Map<string, { textTag: string; value: string; location: JwlibraryLocation }>();
  for (const f of inputFieldRows ?? []) {
    const location = readLocation(f);
    inputFieldsByKey.set(inputFieldKey(location, f.text_tag), { textTag: f.text_tag, value: f.value, location });
  }

  const publicationById = new Map((publicationRows ?? []).map((p) => [p.id, p]));
  const mepsDocumentIdByPublicationAndDocument = new Map(
    (chapterRows ?? []).map((c) => [`${c.publication_id}:${c.document_id}`, c.meps_document_id as number])
  );
  for (const a of answerRows ?? []) {
    const publication = publicationById.get(a.publication_id);
    const mepsDocumentId = mepsDocumentIdByPublicationAndDocument.get(`${a.publication_id}:${a.document_id}`);
    if (!publication || mepsDocumentId === undefined) continue; // chapter not (re)processed since migration 0008 — can't address it without MepsDocumentId
    const location: JwlibraryLocation = {
      bookNumber: null,
      chapterNumber: null,
      keySymbol: publication.symbol,
      // NOT publication.meps_language_index: that's the jwpub archive's own
      // decryption-key index, a different thing from JW Library's Location.
      // MepsLanguage — every jw.org Location coming from a real .jwlibrary
      // backup (Note/UserMark/TagMap/Bookmark, and jwlibrary_input_fields
      // itself) carries MepsLanguage NULL for the user's own primary-language
      // content, verified against a real backup. Filling it here created a
      // second, distinct Location for the same real document, which the
      // official app can't match to what it already has locally — so an
      // answer typed in this app's own jwpub reader landed on an orphan
      // Location and reimported as a blank field.
      mepsLanguage: null,
      issueTagNumber: publication.issue_tag_number,
      mepsDocumentId,
      track: null,
      locationType: 0,
    };
    inputFieldsByKey.set(inputFieldKey(location, a.pid), {
      textTag: a.pid,
      value: decryptText(a.answer) ?? "",
      location,
    });
  }

  const inputFields = [...inputFieldsByKey.values()];

  try {
    const dbBytes = await buildJwlibraryDatabase({ notes, userMarks, tags, tagMaps, bookmarks, inputFields });

    const hash = createHash("sha256").update(dbBytes).digest("hex");
    const now = new Date();
    const isoDate = now.toISOString().slice(0, 10);
    const manifest = {
      name: `StudyNotes_Export_${isoDate}.jwlibrary`,
      creationDate: now.toISOString().replace(/\.\d+Z$/, "Z"),
      version: 2,
      type: 0,
      userDataBackup: {
        lastModifiedDate: now.toISOString().replace(/\.\d+Z$/, "Z"),
        deviceName: "Study Notes",
        databaseName: "userData.db",
        hash,
        schemaVersion: JWLIBRARY_SCHEMA_VERSION,
      },
    };

    const zip = new JSZip();
    zip.file("manifest.json", JSON.stringify(manifest));
    zip.file("userData.db", dbBytes);
    const zipBytes = await zip.generateAsync({ type: "uint8array" });

    return new Response(Buffer.from(zipBytes), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${manifest.name}"`,
      },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Falha ao gerar a exportação." },
      { status: 500 }
    );
  }
}
