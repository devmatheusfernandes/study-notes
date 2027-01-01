/**
 * Builds a fresh `userData.db` SQLite file from this user's Postgres-stored
 * jwlibrary data — the write-side counterpart to lib/jwlibrary/parser.ts,
 * used by app/(app)/jwlibrary/export/route.ts. The schema is JW Library's own
 * (./schema.ts), so everything it enforces has to be satisfied here: rows are
 * normalized and merged before inserting rather than left to fail.
 *
 *  - Location is unique on the whole tuple with NULL IssueTagNumber/Type equal
 *    to 0, and a Bible one needs its publication symbol.
 *  - A note about nothing in particular has no Location at all.
 *  - Merging locations can make two TagMaps, Bookmarks or InputFields collide,
 *    so each is deduped on the key the schema declares.
 */
import fs from "node:fs";
import path from "node:path";
import initSqlJs from "sql.js";
import { JWLIBRARY_SCHEMA_VERSION, SCHEMA_SQL, TRIGGERS_SQL, MIGRATION_ROW } from "./schema";
import type {
  JwlibraryLocation,
  JwlibraryBlockRange,
  JwlibraryNote,
  JwlibraryUserMark,
  JwlibraryBookmark,
  JwlibraryInputField,
} from "./types";

export interface JwlibraryExportTag {
  /** Postgres uuid — used only to link tagMaps below, never written to the db itself. */
  id: string;
  tagType: number;
  name: string | null;
}

export interface JwlibraryExportTagMap {
  tagId: string;
  noteGuid: string | null;
  /** Set only when this tag applies to a bare location (no note attached) — mutually exclusive with noteGuid. */
  location: JwlibraryLocation | null;
}

export interface JwlibraryExportData {
  notes: JwlibraryNote[];
  userMarks: JwlibraryUserMark[];
  tags: JwlibraryExportTag[];
  tagMaps: JwlibraryExportTagMap[];
  bookmarks: JwlibraryBookmark[];
  inputFields: JwlibraryInputField[];
}

async function loadSqlJs() {
  const raw = fs.readFileSync(path.join(process.cwd(), "public", "sql-wasm.wasm"));
  const wasmBinary = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  return initSqlJs({ wasmBinary });
}

/** The symbol of the Bible that marks and notes made in this app belong to when they name none. */
const BIBLE_KEY_SYMBOL = "nwtsty";

function normalizeLocation(loc: JwlibraryLocation): JwlibraryLocation | null {
  const keySymbol = loc.keySymbol || (loc.bookNumber ? BIBLE_KEY_SYMBOL : null);
  if (!keySymbol && !loc.mepsDocumentId) return null; // points nowhere
  return { ...loc, keySymbol, issueTagNumber: loc.issueTagNumber ?? 0, locationType: loc.locationType ?? 0 };
}

/** JW Library writes `2027-01-01T10:53:19.753Z`; Postgres hands back `+00:00` and microseconds. */
function toTimestamp(value: string | null | undefined, fallback: string): string {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : fallback;
}

/** BlockType 0 carries no identifier; 1 and 2 require one. */
function block(blockType: number, identifier: number | null): [number, number | null] {
  return (blockType === 1 || blockType === 2) && identifier !== null ? [blockType, identifier] : [0, null];
}

export async function buildJwlibraryDatabase(data: JwlibraryExportData): Promise<Uint8Array> {
  const SQL = await loadSqlJs();
  const db = new SQL.Database();
  db.run(SCHEMA_SQL);
  db.run(`PRAGMA user_version = ${JWLIBRARY_SCHEMA_VERSION}`);
  db.run(`INSERT INTO PlaylistItemAccuracy VALUES (1, 'Accurate'), (2, 'NeedsUserVerification')`);
  db.run(
    `INSERT INTO _sqlx_migrations (version, description, installed_on, success, checksum, execution_time) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      MIGRATION_ROW.version,
      MIGRATION_ROW.description,
      MIGRATION_ROW.installedOn,
      MIGRATION_ROW.success,
      Uint8Array.from(Buffer.from(MIGRATION_ROW.checksumHex, "hex")),
      MIGRATION_ROW.executionTime,
    ]
  );

  let nextLocationId = 1;
  const locationIdByKey = new Map<string, number>();

  function getOrCreateLocationId(raw: JwlibraryLocation): number | null {
    const loc = normalizeLocation(raw);
    if (!loc) return null;
    // The same equivalences as the IX_Location_Key index.
    const key = JSON.stringify([
      (loc.keySymbol ?? "").toLowerCase(),
      loc.mepsLanguage,
      loc.mepsDocumentId,
      loc.track,
      loc.bookNumber,
      loc.chapterNumber,
      loc.issueTagNumber,
      loc.locationType,
    ]);
    const existing = locationIdByKey.get(key);
    if (existing !== undefined) return existing;

    const id = nextLocationId++;
    db.run(
      `INSERT INTO Location (LocationId, BookNumber, ChapterNumber, DocumentId, Track, IssueTagNumber, KeySymbol, MepsLanguage, Type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, loc.bookNumber, loc.chapterNumber, loc.mepsDocumentId, loc.track, loc.issueTagNumber, loc.keySymbol, loc.mepsLanguage, loc.locationType]
    );
    locationIdByKey.set(key, id);
    return id;
  }

  let nextUserMarkId = 1;
  const userMarkIdByGuid = new Map<string, number>();
  let nextBlockRangeId = 1;

  for (const mark of data.userMarks) {
    const locationId = getOrCreateLocationId(mark.location);
    if (locationId === null) continue; // a highlight can't exist without a place
    const id = nextUserMarkId++;
    userMarkIdByGuid.set(mark.guid, id);
    db.run(`INSERT INTO UserMark (UserMarkId, ColorIndex, LocationId, StyleIndex, UserMarkGuid, Version) VALUES (?, ?, ?, ?, ?, ?)`, [
      id,
      mark.colorIndex,
      locationId,
      mark.styleIndex,
      mark.guid,
      mark.version,
    ]);

    for (const range of mark.blockRanges as JwlibraryBlockRange[]) {
      if (range.blockType !== 1 && range.blockType !== 2) continue;
      db.run(
        `INSERT INTO BlockRange (BlockRangeId, BlockType, Identifier, StartToken, EndToken, UserMarkId) VALUES (?, ?, ?, ?, ?, ?)`,
        [nextBlockRangeId++, range.blockType, range.identifier, range.startToken, range.endToken, id]
      );
    }
  }

  let nextNoteId = 1;
  const noteIdByGuid = new Map<string, number>();

  const now = new Date().toISOString();
  for (const note of data.notes) {
    const id = nextNoteId++;
    noteIdByGuid.set(note.guid, id);
    const locationId = getOrCreateLocationId(note.location);
    const userMarkId = note.userMarkGuid ? (userMarkIdByGuid.get(note.userMarkGuid) ?? null) : null;
    const createdAt = toTimestamp(note.createdAt, now);
    const [blockType, blockIdentifier] = block(note.blockType, locationId === null ? null : note.blockIdentifier);
    db.run(
      `INSERT INTO Note (NoteId, Guid, UserMarkId, LocationId, Title, Content, LastModified, Created, BlockType, BlockIdentifier)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, note.guid, userMarkId, locationId, note.title, note.content, toTimestamp(note.lastModified, createdAt), createdAt, blockType, blockIdentifier]
    );
  }

  let nextTagId = 1;
  const tagIdByPgId = new Map<string, number>();
  const tagIdByKey = new Map<string, number>();
  for (const tag of data.tags) {
    if (!tag.name || ![0, 1, 2].includes(tag.tagType)) continue;
    const key = JSON.stringify([tag.tagType, tag.name]);
    let id = tagIdByKey.get(key);
    if (id === undefined) {
      id = nextTagId++;
      tagIdByKey.set(key, id);
      db.run(`INSERT INTO Tag (TagId, Type, Name) VALUES (?, ?, ?)`, [id, tag.tagType, tag.name]);
    }
    tagIdByPgId.set(tag.id, id);
  }

  // Position renumbered sequentially per tag — see the module doc comment.
  let nextTagMapId = 1;
  const positionByTagId = new Map<number, number>();
  const taggedKeys = new Set<string>();
  for (const tagMap of data.tagMaps) {
    const tagId = tagIdByPgId.get(tagMap.tagId);
    if (tagId === undefined) continue;
    const noteId = tagMap.noteGuid ? (noteIdByGuid.get(tagMap.noteGuid) ?? null) : null;
    const locationId = !noteId && tagMap.location ? getOrCreateLocationId(tagMap.location) : null;
    if (!noteId && !locationId) continue; // neither side resolved — skip rather than violate the CHECK
    const taggedKey = `${tagId}|${noteId ?? ""}|${locationId ?? ""}`;
    if (taggedKeys.has(taggedKey)) continue;
    taggedKeys.add(taggedKey);

    const position = positionByTagId.get(tagId) ?? 0;
    positionByTagId.set(tagId, position + 1);

    db.run(`INSERT INTO TagMap (TagMapId, LocationId, NoteId, TagId, Position) VALUES (?, ?, ?, ?, ?)`, [
      nextTagMapId++,
      locationId,
      noteId,
      tagId,
      position,
    ]);
  }

  // PublicationLocationId reuses the same resolved LocationId as LocationId —
  // lib/jwlibrary/parser.ts's readBookmarks never captured the original
  // "parent chapter" location separately from the bookmark's own location at
  // import time, so that distinction is already lost by the time data gets
  // here. Harmless for a passthrough re-export (no bookmark UI exists in
  // this app to create new ones), just not a byte-for-byte round trip.
  let nextBookmarkId = 1;
  const bookmarkSlots = new Set<string>();
  for (const bookmark of data.bookmarks) {
    const locationId = getOrCreateLocationId(bookmark.location);
    if (locationId === null) continue;
    const slotKey = `${locationId}|${bookmark.slot}`;
    if (bookmarkSlots.has(slotKey)) continue;
    bookmarkSlots.add(slotKey);
    const [blockType, blockIdentifier] = block(bookmark.blockType, bookmark.blockIdentifier);
    db.run(
      `INSERT INTO Bookmark (BookmarkId, LocationId, PublicationLocationId, Slot, Title, Snippet, BlockType, BlockIdentifier)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [nextBookmarkId++, locationId, locationId, bookmark.slot, bookmark.title, bookmark.snippet, blockType, blockIdentifier]
    );
  }

  for (const field of data.inputFields) {
    const locationId = getOrCreateLocationId(field.location);
    if (locationId === null) continue;
    // Later entries win: the route appends this app's own answers after the imported ones.
    db.run(`INSERT OR REPLACE INTO InputField (LocationId, TextTag, Value) VALUES (?, ?, ?)`, [locationId, field.textTag, field.value]);
  }

  db.run(`INSERT INTO LastModified (LastModified) VALUES (?)`, [new Date().toISOString().replace(/\.\d+Z$/, "Z")]);
  db.run(TRIGGERS_SQL);

  const bytes = db.export();
  db.close();
  return bytes;
}
