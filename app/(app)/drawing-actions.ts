"use server";

import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptText, decryptText } from "@/lib/encryption";
import { transcribeAudio, MAX_TRANSCRIPTION_BYTES } from "@/lib/vector/openai";
import { MAX_AUDIO_SIZE, NOTE_AUDIO_BUCKET } from "@/lib/storage-config";
import { isOwnedStoragePath } from "@/lib/storage-path";

export interface DrawingRow {
  strokes: string;
  audioPath: string | null;
  audioDurationMs: number | null;
  audioTranscript: string | null;
}

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

export async function getDrawing(noteId: string): Promise<DrawingRow | null> {
  const { supabase, user } = await requireUser();
  if (!user) return null;

  const { data } = await supabase
    .from("note_drawings")
    .select("strokes, audio_path, audio_duration_ms, audio_transcript")
    .eq("note_id", noteId)
    .maybeSingle();

  if (!data) return null;
  return {
    strokes: decryptText(data.strokes) ?? "",
    audioPath: data.audio_path,
    audioDurationMs: data.audio_duration_ms,
    audioTranscript: data.audio_transcript ? decryptText(data.audio_transcript) : null,
  };
}

/**
 * `transient` marks a failure on the server's side (an exception), as opposed to a refusal of this
 * particular save: the caller keeps the change queued instead of discarding it, and shows `error`.
 * Production hides the text of a thrown Server Action error behind "Minified React error #441", so
 * returning the reason is the only way for it to reach the sync panel.
 */
export async function saveDrawing(noteId: string, strokes: string): Promise<{ error?: string; transient?: boolean }> {
  try {
    return await saveDrawingRow(noteId, strokes);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[saveDrawing] falhou", { noteId, bytes: typeof strokes === "string" ? strokes.length : null, message, error });
    return { error: `Falha no servidor: ${message}`.slice(0, 200), transient: true };
  }
}

async function saveDrawingRow(noteId: string, strokes: string): Promise<{ error?: string; transient?: boolean }> {
  const { supabase, user } = await requireUser();
  // Keep the ink queued until the user signs in again.
  if (!user) return { error: "Sessão expirada. Entre novamente.", transient: true };

  // `note_drawings` is keyed by note_id, so without this a caller could claim
  // the row for a note that isn't theirs (RLS would happily accept it, since
  // the row's own user_id is their own) and the real owner's saves would then
  // collide with a row RLS won't let them update.
  const { data: note } = await supabase.from("notes").select("id").eq("id", noteId).eq("user_id", user.id).maybeSingle();
  if (!note) return { error: "Nota não encontrada." };

  const { error } = await supabase
    .from("note_drawings")
    .upsert({ note_id: noteId, user_id: user.id, strokes: encryptText(strokes) }, { onConflict: "note_id" });

  return error ? { error: "Não foi possível salvar o desenho." } : {};
}

export interface AudioUploadSlot {
  storagePath?: string;
  token?: string;
  error?: string;
}

/**
 * Step 1 of the direct-to-Storage audio upload, mirroring
 * `requestFileUploadSlots` in files-actions.ts — a recording routinely
 * outgrows Vercel's ~4.5 MB Serverless request-body cap, so the bytes must
 * never travel through a Server Action. The signed URL is the browser's only
 * authorization; the admin credentials that issue it stay server-side.
 */
export async function requestAudioUploadSlot(
  noteId: string,
  extension: "webm" | "mp4"
): Promise<AudioUploadSlot> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada. Entre novamente." };
  if (extension !== "webm" && extension !== "mp4") return { error: "Formato de áudio não suportado." };

  // The note must exist and be this user's — RLS already scopes the select,
  // so a miss means "not yours" just as much as "not there".
  const { data: note } = await supabase.from("notes").select("id").eq("id", noteId).eq("user_id", user.id).maybeSingle();
  if (!note) return { error: "Nota não encontrada." };

  const admin = createAdminClient();
  const storagePath = `${user.id}/${noteId}/${randomUUID()}.${extension}`;
  const { data, error } = await admin.storage.from(NOTE_AUDIO_BUCKET).createSignedUploadUrl(storagePath);
  if (error || !data) return { error: "Não foi possível preparar o envio do áudio." };

  return { storagePath, token: data.token };
}

/**
 * Step 2, once the bytes have landed. Re-checks the object's *actual* size
 * (a signed upload URL can't cap it) and drops the drawing's previous
 * recording, so a note never accumulates orphaned audio across re-records.
 */
export async function finalizeAudioUpload(
  noteId: string,
  storagePath: string,
  durationMs: number
): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada. Entre novamente." };
  if (!isOwnedStoragePath(storagePath, user.id) || !storagePath.startsWith(`${user.id}/${noteId}/`)) {
    return { error: "Acesso negado." };
  }

  const admin = createAdminClient();
  const slashIndex = storagePath.lastIndexOf("/");
  const dir = storagePath.slice(0, slashIndex);
  const base = storagePath.slice(slashIndex + 1);

  const { data: listing } = await admin.storage.from(NOTE_AUDIO_BUCKET).list(dir, { search: base });
  const actualSize = listing?.find((o) => o.name === base)?.metadata?.size as number | undefined;

  if (actualSize === undefined) {
    return { error: "O envio do áudio não chegou ao armazenamento." };
  }
  if (actualSize > MAX_AUDIO_SIZE) {
    await admin.storage.from(NOTE_AUDIO_BUCKET).remove([storagePath]);
    return { error: `A gravação excede o limite de ${MAX_AUDIO_SIZE / 1024 / 1024} MB.` };
  }

  const { data: previous } = await supabase
    .from("note_drawings")
    .select("audio_path")
    .eq("note_id", noteId)
    .maybeSingle();

  const { error } = await supabase.from("note_drawings").upsert(
    {
      note_id: noteId,
      user_id: user.id,
      audio_path: storagePath,
      audio_duration_ms: Math.round(durationMs),
      // A new recording makes any earlier transcript stale.
      audio_transcript: null,
    },
    { onConflict: "note_id" }
  );
  if (error) return { error: "Não foi possível salvar a gravação." };

  if (previous?.audio_path && previous.audio_path !== storagePath) {
    await admin.storage.from(NOTE_AUDIO_BUCKET).remove([previous.audio_path]);
  }

  return {};
}

/**
 * Playback URL. Far longer-lived than `getFileUrl`'s 60s: a media element
 * keeps issuing range requests for the whole length of a recording, so a
 * short-lived URL would break playback partway through an hour-long one.
 */
export async function getAudioUrl(storagePath: string): Promise<{ url?: string; error?: string }> {
  const { user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };
  if (!isOwnedStoragePath(storagePath, user.id)) return { error: "Acesso negado." };

  const admin = createAdminClient();
  const { data, error } = await admin.storage
    .from(NOTE_AUDIO_BUCKET)
    .createSignedUrl(storagePath, 60 * 60 * 4);

  return error || !data ? { error: "Não foi possível carregar o áudio." } : { url: data.signedUrl };
}

/**
 * Transcribes the note's recording with OpenAI. The audio is read from
 * Storage server-side (the object path comes from the caller's own RLS-scoped
 * `note_drawings` row, never from client input), so nothing large travels
 * through the action.
 */
export async function transcribeNoteAudio(noteId: string): Promise<{ text?: string; error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada. Entre novamente." };

  const { data: row } = await supabase
    .from("note_drawings")
    .select("audio_path, audio_duration_ms")
    .eq("note_id", noteId)
    .maybeSingle();
  if (!row?.audio_path || !isOwnedStoragePath(row.audio_path, user.id)) {
    return { error: "Esta nota não tem gravação." };
  }

  const admin = createAdminClient();
  const { data: blob, error: downloadError } = await admin.storage
    .from(NOTE_AUDIO_BUCKET)
    .download(row.audio_path);
  if (downloadError || !blob) return { error: "Não foi possível carregar o áudio." };
  if (blob.size > MAX_TRANSCRIPTION_BYTES) {
    return { error: "A gravação é grande demais para transcrever (limite de 25 MB)." };
  }

  const extension = row.audio_path.endsWith(".mp4") ? "mp4" : "webm";
  const file = new File([blob], `gravacao.${extension}`, { type: `audio/${extension}` });

  try {
    const { text, estimatedCostUsd } = await transcribeAudio(file, row.audio_duration_ms ?? 0);
    if (!text) return { error: "Não foi detectada fala na gravação." };

    const { error: saveError } = await supabase
      .from("note_drawings")
      .update({ audio_transcript: encryptText(text) })
      .eq("note_id", noteId);
    if (saveError) return { error: "Não foi possível salvar a transcrição." };

    await supabase.from("ai_usage_logs").insert({
      user_id: user.id,
      note_id: noteId,
      operation_type: "transcription",
      model: "whisper-1",
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
      estimated_cost_usd: estimatedCostUsd,
    });
    return { text };
  } catch {
    return { error: "Não foi possível transcrever o áudio." };
  }
}

export async function deleteDrawingAudio(noteId: string): Promise<{ error?: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada." };

  const { data } = await supabase
    .from("note_drawings")
    .select("audio_path")
    .eq("note_id", noteId)
    .maybeSingle();

  if (isOwnedStoragePath(data?.audio_path, user.id)) {
    const admin = createAdminClient();
    await admin.storage.from(NOTE_AUDIO_BUCKET).remove([data.audio_path]);
  }

  const { error } = await supabase
    .from("note_drawings")
    .update({ audio_path: null, audio_duration_ms: null, audio_transcript: null })
    .eq("note_id", noteId);

  return error ? { error: "Não foi possível remover a gravação." } : {};
}

/**
 * Storage sweep for a note being deleted for good. The `note_drawings` row
 * itself cascades from `notes`, but its audio object doesn't — same split as
 * `deletePublicationMediaForNote` for jwpub media. Best-effort: a failure
 * here leaves reclaimable bytes, never lost note content.
 */
export async function deleteDrawingAudioForNotes(noteIds: string[]): Promise<void> {
  if (noteIds.length === 0) return;

  const { supabase, user } = await requireUser();
  if (!user) return;

  const { data } = await supabase
    .from("note_drawings")
    .select("audio_path")
    .in("note_id", noteIds)
    .not("audio_path", "is", null);

  const paths = (data ?? [])
    .map((row) => row.audio_path as string)
    .filter((path) => isOwnedStoragePath(path, user.id));
  if (paths.length === 0) return;

  const admin = createAdminClient();
  await admin.storage.from(NOTE_AUDIO_BUCKET).remove(paths);
}
