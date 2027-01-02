"use server";

import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { deleteStorageFile } from "./files-actions";
import { deleteNoteImages } from "./note-images-actions";
import { deletePublicationMediaForNote } from "./jwpub-actions";
import { deleteDrawingAudioForNotes } from "./drawing-actions";
import { extractNoteImagePaths } from "@/lib/note-images";
import { encryptText, decryptText } from "@/lib/encryption";
import type { NoteType } from "@/lib/file-types";
import { enqueueNoteForVectorization } from "@/lib/vector/queue-actions";
import { syncNoteScriptureRefs } from "@/lib/bible/note-scripture-sync";
import { refreshNoteDerivedData } from "@/lib/notes/derived-data";
import { wouldCreateFolderCycle } from "@/lib/folders";

export interface NoteRow {
  id: string;
  type: NoteType;
  title: string;
  body: string;
  storagePath?: string;
  pinned: boolean;
  status: "active" | "archived" | "trashed";
  folderId?: string;
  /** Locked directly; a folder's own flag covers the inherited case. */
  locked: boolean;
  updatedAt: number;
  vectorStatus?: "completed" | "pending" | "processing" | "failed" | "none";
  tagIds: string[];
}

export interface FolderRow {
  id: string;
  name: string;
  parentId?: string;
  locked: boolean;
}

export interface TagRow {
  id: string;
  name: string;
  color: string;
}

interface DbNoteRow {
  id: string;
  type: string;
  title: string;
  body: string;
  storage_path: string | null;
  pinned: boolean;
  status: string;
  folder_id: string | null;
  locked: boolean | null;
  updated_at: string;
}

interface DbFolderRow {
  id: string;
  name: string;
  parent_id: string | null;
  locked: boolean | null;
}

interface DbTagRow {
  id: string;
  name: string;
  color: string;
}

function mapNote(row: DbNoteRow, vectorStatus?: NoteRow["vectorStatus"], tagIds: string[] = []): NoteRow {
  return {
    id: row.id,
    type: row.type as NoteType,
    title: decryptText(row.title) ?? "",
    body: decryptText(row.body) ?? "",
    storagePath: row.storage_path ?? undefined,
    pinned: row.pinned,
    status: row.status as NoteRow["status"],
    folderId: row.folder_id ?? undefined,
    locked: row.locked === true,
    updatedAt: new Date(row.updated_at).getTime(),
    vectorStatus,
    tagIds,
  };
}

function mapFolder(row: DbFolderRow): FolderRow {
  return { id: row.id, name: row.name, parentId: row.parent_id ?? undefined, locked: row.locked === true };
}

function mapTag(row: DbTagRow): TagRow {
  return { id: row.id, name: row.name, color: row.color };
}

// `transient` keeps the change in the offline outbox until the user signs in
// again, instead of the store treating it as rejected and undoing it. proxy.ts
// doesn't run on Server Actions, so this answer does reach the client.
const SESSION_EXPIRED = { error: "Sessão expirada. Entre novamente.", transient: true };

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

export async function listUserContent(knownHash?: string): Promise<{
  notes: NoteRow[];
  folders: FolderRow[];
  tags: TagRow[];
  /** false when a query failed — the lists are then NOT the truth and must not replace the local cache. */
  ok: boolean;
  /** Fingerprint of the lists; send it back to get `unchanged` instead of the whole library again. */
  hash?: string;
  /** The lists match `knownHash`: they come back empty and must not replace anything. */
  unchanged?: boolean;
}> {
  const { supabase, user } = await requireUser();
  if (!user) return { notes: [], folders: [], tags: [], ok: false };

  const [notesRes, foldersRes, queueRes, embeddingsRes, tagsRes, noteTagsRes] = await Promise.all([
    // Explicit owner filter: the sharing policies (0055) also let a user SELECT
    // notes/folders shared with them, and those must never enter this store.
    supabase.from("notes").select("*").eq("user_id", user.id).order("updated_at", { ascending: false }),
    supabase.from("folders").select("*").eq("user_id", user.id).order("created_at", { ascending: true }),
    supabase.from("vectorization_queue").select("note_id, status"),
    supabase.from("note_embeddings").select("note_id"),
    supabase.from("tags").select("*").order("created_at", { ascending: true }),
    supabase.from("note_tags").select("note_id, tag_id"),
  ]);

  // Only the notes/folders/tags queries decide correctness; the vector/tag-link
  // queries just decorate (a failure there degrades a badge, not the list).
  const ok = !notesRes.error && !foldersRes.error && !tagsRes.error && !noteTagsRes.error;
  if (!ok) {
    console.error("listUserContent failed", notesRes.error ?? foldersRes.error ?? tagsRes.error ?? noteTagsRes.error);
  }

  const queueMap = new Map((queueRes.data ?? []).map((q) => [q.note_id, q.status]));
  const embeddedNoteIds = new Set((embeddingsRes.data ?? []).map((e) => e.note_id));

  const tagsByNote = new Map<string, string[]>();
  for (const row of noteTagsRes.data ?? []) {
    const list = tagsByNote.get(row.note_id) ?? [];
    list.push(row.tag_id);
    tagsByNote.set(row.note_id, list);
  }

  const content = {
    notes: (notesRes.data ?? []).map((row) => {
      let vectorStatus: NoteRow["vectorStatus"] = "none";
      if (embeddedNoteIds.has(row.id)) {
        vectorStatus = "completed";
      } else if (queueMap.has(row.id)) {
        const qStatus = queueMap.get(row.id);
        if (qStatus === "completed") vectorStatus = "completed";
        else if (qStatus === "failed") vectorStatus = "failed";
        else vectorStatus = "pending";
      }
      return mapNote(row, vectorStatus, tagsByNote.get(row.id) ?? []);
    }),
    folders: (foldersRes.data ?? []).map(mapFolder),
    tags: (tagsRes.data ?? []).map(mapTag),
  };

  if (!ok) return { ...content, ok };
  const hash = createHash("sha256").update(JSON.stringify(content)).digest("base64url");
  if (hash === knownHash) return { notes: [], folders: [], tags: [], ok, hash, unchanged: true };
  return { ...content, ok, hash };
}

export async function getNoteRow(id: string): Promise<NoteRow | null> {
  const { supabase, user } = await requireUser();
  if (!user) return null;

  const [{ data, error }, { data: noteTags }] = await Promise.all([
    supabase.from("notes").select("*").eq("id", id).single(),
    supabase.from("note_tags").select("tag_id").eq("note_id", id),
  ]);

  if (error || !data) return null;
  return mapNote(data, undefined, (noteTags ?? []).map((t) => t.tag_id));
}

export async function createNoteRow(input: {
  id: string;
  title: string;
  body: string;
  folderId?: string;
}): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("notes").insert({
    id: input.id,
    user_id: user.id,
    title: encryptText(input.title),
    body: encryptText(input.body),
    folder_id: input.folderId ?? null,
    type: "nota",
  });

  if (!error) {
    void enqueueNoteForVectorization(input.id);
    if (input.body) await syncNoteScriptureRefs(supabase, user.id, input.id, input.body);
  }

  return error ? { error: "Não foi possível salvar a nota." } : {};
}

export async function updateNoteRow(
  id: string,
  patch: { title?: string; body?: string }
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const encryptedPatch: { title?: string | null; body?: string | null } = {};
  if (patch.title !== undefined) encryptedPatch.title = encryptText(patch.title);
  if (patch.body !== undefined) encryptedPatch.body = encryptText(patch.body);

  // `select` returns the row only if RLS let the update through — the owner,
  // or an editor of a note shared with them (0055) — and names its owner.
  const { data, error } = await supabase.from("notes").update(encryptedPatch).eq("id", id).select("user_id").maybeSingle();
  if (error || !data) return { error: "Não foi possível salvar." };
  await refreshNoteDerivedData(supabase, user.id, id, data.user_id as string, patch.body);
  return {};
}

export async function setNotePinned(id: string, pinned: boolean): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("notes").update({ pinned }).eq("id", id);
  return error ? { error: "Não foi possível atualizar." } : {};
}

export async function setNoteLocked(id: string, locked: boolean): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("notes").update({ locked }).eq("id", id);
  return error ? { error: "Não foi possível atualizar." } : {};
}

export async function setFolderLocked(id: string, locked: boolean): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("folders").update({ locked }).eq("id", id);
  return error ? { error: "Não foi possível atualizar." } : {};
}

/**
 * Whether a note is locked directly or by any folder above it. Computed on the
 * server so a locked note's page never renders its content for a frame before
 * the client store has hydrated and could work it out itself.
 */
export async function getNoteLockState(id: string): Promise<boolean> {
  const { supabase, user } = await requireUser();
  if (!user) return false;

  const [{ data: note }, { data: folders }] = await Promise.all([
    supabase.from("notes").select("locked, folder_id").eq("id", id).maybeSingle(),
    supabase.from("folders").select("id, parent_id, locked").eq("user_id", user.id),
  ]);
  if (!note) return false;
  if (note.locked) return true;

  const byId = new Map((folders ?? []).map((f) => [f.id as string, f]));
  const seen = new Set<string>();
  let cursor = note.folder_id as string | null;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = byId.get(cursor);
    if (!folder) break;
    if (folder.locked) return true;
    cursor = folder.parent_id as string | null;
  }
  return false;
}

type NoteStatus = "active" | "archived" | "trashed";

export async function setNoteStatus(id: string, status: NoteStatus): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const patch: { status: NoteStatus; pinned?: boolean } = { status };
  if (status !== "active") patch.pinned = false;

  const { error } = await supabase.from("notes").update(patch).eq("id", id);
  return error ? { error: "Não foi possível atualizar." } : {};
}

export async function bulkSetNoteStatus(ids: string[], status: NoteStatus): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const patch: { status: NoteStatus; pinned?: boolean } = { status };
  if (status !== "active") patch.pinned = false;

  const { error } = await supabase.from("notes").update(patch).in("id", ids);
  return error ? { error: "Não foi possível atualizar." } : {};
}

export async function setNoteFolderRow(id: string, folderId: string | null): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("notes").update({ folder_id: folderId }).eq("id", id);
  return error ? { error: "Não foi possível mover." } : {};
}

export async function bulkSetNoteFolder(ids: string[], folderId: string | null): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("notes").update({ folder_id: folderId }).in("id", ids);
  return error ? { error: "Não foi possível mover." } : {};
}

export async function deleteNotePermanently(id: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { data: note } = await supabase
    .from("notes")
    .select("storage_path, body, type")
    .eq("id", id)
    .eq("user_id", user.id)
    .single();
  if (note?.storage_path) await deleteStorageFile(note.storage_path);
  const body = decryptText(note?.body);
  if (body) await deleteNoteImages(extractNoteImagePaths(body));
  // Publication rows cascade from `notes`, but their Storage media doesn't.
  if (note?.type === "jwpub") await deletePublicationMediaForNote(id);
  // Same split for a note's voice recording — the note_drawings row cascades,
  // the audio object in Storage doesn't. Any note may have one.
  await deleteDrawingAudioForNotes([id]);

  const { error } = await supabase.from("notes").delete().eq("id", id);
  return error ? { error: "Não foi possível excluir." } : {};
}

export async function bulkDeleteNotesPermanently(ids: string[]): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { data: notes } = await supabase.from("notes").select("id, storage_path, body, type").eq("user_id", user.id).in("id", ids);
  const filePaths = (notes ?? []).map((n) => n.storage_path).filter((p): p is string => !!p);
  const imagePaths = (notes ?? []).flatMap((n) => {
    const body = decryptText(n.body);
    return body ? extractNoteImagePaths(body) : [];
  });
  const publicationIds = (notes ?? []).filter((n) => n.type === "jwpub").map((n) => n.id);
  await Promise.all([
    ...filePaths.map((p) => deleteStorageFile(p)),
    deleteNoteImages(imagePaths),
    ...publicationIds.map((noteId) => deletePublicationMediaForNote(noteId)),
    deleteDrawingAudioForNotes(ids),
  ]);

  const { error } = await supabase.from("notes").delete().in("id", ids);
  return error ? { error: "Não foi possível excluir." } : {};
}

export async function createFolderRow(input: {
  id: string;
  name: string;
  parentId?: string;
}): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("folders").insert({
    id: input.id,
    user_id: user.id,
    name: input.name,
    parent_id: input.parentId ?? null,
  });

  return error ? { error: "Não foi possível criar a pasta." } : {};
}

export async function renameFolderRow(id: string, name: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("folders").update({ name }).eq("id", id);
  return error ? { error: "Não foi possível renomear a pasta." } : {};
}

/** Moves a folder under another one (or to the root with `null`). Refuses a move that would put a folder inside itself. */
export async function setFolderParentRow(id: string, parentId: string | null): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  if (parentId) {
    // RLS scopes this to the caller's own folders, so a parent that isn't theirs simply isn't found.
    const { data: folders } = await supabase.from("folders").select("id, parent_id").eq("user_id", user.id);
    const nodes = (folders ?? []).map((f) => ({ id: f.id as string, parentId: f.parent_id as string | null }));
    if (!nodes.some((f) => f.id === parentId)) return { error: "Pasta de destino não encontrada." };
    if (wouldCreateFolderCycle(nodes, id, parentId)) return { error: "Não é possível mover uma pasta para dentro dela mesma." };
  }

  const { error } = await supabase.from("folders").update({ parent_id: parentId }).eq("id", id);
  return error ? { error: "Não foi possível mover a pasta." } : {};
}

/** Deleting a folder promotes its notes and any nested subfolders to its own parent — nothing inside is deleted. */
export async function deleteFolderRow(id: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { data: folder } = await supabase.from("folders").select("parent_id").eq("id", id).single();
  const parentId = folder?.parent_id ?? null;

  await supabase.from("folders").update({ parent_id: parentId }).eq("parent_id", id);
  await supabase.from("notes").update({ folder_id: parentId }).eq("folder_id", id);

  const { error } = await supabase.from("folders").delete().eq("id", id);
  return error ? { error: "Não foi possível excluir a pasta." } : {};
}

export async function createTagRow(input: { id: string; name: string; color: string }): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("tags").insert({
    id: input.id,
    user_id: user.id,
    name: input.name,
    color: input.color,
  });

  if (error?.code === "23505") return { error: "Já existe uma tag com esse nome." };
  return error ? { error: "Não foi possível criar a tag." } : {};
}

export async function updateTagRow(id: string, patch: { name?: string; color?: string }): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("tags").update(patch).eq("id", id);
  if (error?.code === "23505") return { error: "Já existe uma tag com esse nome." };
  return error ? { error: "Não foi possível atualizar a tag." } : {};
}

/** `note_tags` rows for this tag cascade automatically via the FK. */
export async function deleteTagRow(id: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("tags").delete().eq("id", id);
  return error ? { error: "Não foi possível excluir a tag." } : {};
}

export async function addTagToNote(noteId: string, tagId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase
    .from("note_tags")
    .upsert({ note_id: noteId, tag_id: tagId, user_id: user.id }, { onConflict: "note_id,tag_id" });
  return error ? { error: "Não foi possível aplicar a tag." } : {};
}

export async function removeTagFromNote(noteId: string, tagId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("note_tags").delete().eq("note_id", noteId).eq("tag_id", tagId);
  return error ? { error: "Não foi possível remover a tag." } : {};
}

/** Settings "danger zone" — promotes every note out of its folder, then removes every folder for this user (all statuses, RLS-scoped). */
export async function deleteAllFoldersRows(): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  await supabase.from("notes").update({ folder_id: null }).not("folder_id", "is", null);
  const { error } = await supabase.from("folders").delete().not("id", "is", null);
  return error ? { error: "Não foi possível excluir as pastas." } : {};
}

/** Settings "danger zone" — removes every tag for this user; `note_tags` rows cascade via the FK. */
export async function deleteAllTagsRows(): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const { error } = await supabase.from("tags").delete().not("id", "is", null);
  return error ? { error: "Não foi possível excluir as tags." } : {};
}

/** Additive-only bulk assignment — never removes a tag a note already has. */
export async function assignTagsToNotes(noteIds: string[], tagIds: string[]): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return SESSION_EXPIRED;

  const rows = noteIds.flatMap((noteId) =>
    tagIds.map((tagId) => ({ note_id: noteId, tag_id: tagId, user_id: user.id }))
  );
  if (rows.length === 0) return {};

  const { error } = await supabase.from("note_tags").upsert(rows, { onConflict: "note_id,tag_id" });
  return error ? { error: "Não foi possível aplicar as tags." } : {};
}
