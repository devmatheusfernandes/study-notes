"use client";

import { useState } from "react";
import { notify } from "@/components/ui/toaster";
import { useNotesStore } from "@/lib/store/notes-store";
import {
  requestFileUploadSlots,
  finalizeFileUpload,
  createParseOnlyJwpubNote,
  replaceJwpubFile,
  type UploadedFile,
} from "@/app/(app)/files-actions";
import { createClient } from "@/lib/supabase/client";
import { ALLOWED_EXTENSIONS, FILES_BUCKET, isParseOnlyJwpub } from "@/lib/storage-config";
import { ingestJwpubWithFeedback } from "@/lib/jwpub/ingest";
import { stripYearSuffix } from "@/lib/jwpub/symbol";
import { findExistingPublications } from "@/app/(app)/jwpub-actions";
import { usePublicationConflictStore } from "@/lib/store/publication-conflict-store";
import {
  isNoteImportFile,
  parseFileToNotes,
  type DiscoveredFile,
} from "@/lib/import-notes";

interface UploadBatchResult {
  files: UploadedFile[];
  error?: string;
}

/**
 * Uploads straight from the browser to Storage instead of through a Server
 * Action — a Server Action's body goes through a Vercel serverless
 * function, which enforces its own request-size ceiling (well under the
 * 60 MB this app means to allow for a `.jwpub`) that `next.config.ts`'s
 * `bodySizeLimit` has no power over. `requestFileUploadSlots` does every
 * validation (extension, size, rate limit) up front and hands back one
 * signed upload URL per file; `uploadToSignedUrl` PUTs directly to Storage;
 * `finalizeFileUpload` re-checks the object's actual landed size and then
 * creates its note row. Best-effort, like the old single call: keeps going
 * after one file fails so the rest of the batch still lands, and reports
 * the first failure's message.
 */
async function uploadFilesDirect(allFiles: File[], folderId?: string): Promise<UploadBatchResult> {
  const uploaded: UploadedFile[] = [];
  let firstError: string | undefined;

  // A `.jwpub` past the Storage object limit is never uploaded: only its note
  // row is created, and it is parsed from the local file afterwards (see
  // isParseOnlyJwpub in storage-config.ts).
  const files = allFiles.filter((f) => !isParseOnlyJwpub(f.name, f.size));
  for (const file of allFiles.filter((f) => isParseOnlyJwpub(f.name, f.size))) {
    const { file: row, error } = await createParseOnlyJwpubNote(file.name, file.size, folderId);
    if (error || !row) firstError ??= error ?? `Falha ao registrar "${file.name}".`;
    else uploaded.push(row);
  }
  if (files.length === 0) return { files: uploaded, error: firstError };

  const { slots, error: slotError } = await requestFileUploadSlots(
    files.map((f) => ({ name: f.name, size: f.size }))
  );
  if (slotError) return { files: uploaded, error: firstError ?? slotError };

  const supabase = createClient();

  for (const file of files) {
    const slot = slots.find((s) => s.fileName === file.name);
    if (!slot) continue; // requestFileUploadSlots already rejected the whole batch above if any file was invalid

    // Force the content-type from the extension rather than trusting the
    // File object's own (browser-guessed, possibly absent) `.type` — same
    // rule the old server-side upload enforced, see storage-config.ts.
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const { error: putError } = await supabase.storage
      .from(FILES_BUCKET)
      .uploadToSignedUrl(slot.storagePath, slot.token, file, { contentType: ALLOWED_EXTENSIONS[ext] });
    if (putError) {
      firstError ??= `Falha ao enviar "${file.name}".`;
      continue;
    }

    const { file: uploadedFile, error: finalizeError } = await finalizeFileUpload(
      slot.storagePath,
      file.name,
      folderId
    );
    if (finalizeError || !uploadedFile) {
      firstError ??= finalizeError ?? `Falha ao registrar "${file.name}".`;
      continue;
    }

    uploaded.push(uploadedFile);
  }

  return { files: uploaded, error: firstError };
}

/**
 * The copies of this `.jwpub` already in the library. Best-effort: a file that
 * can't be read, or no connection, just uploads the ordinary way (and fails
 * there, with its own message, if it has to).
 */
async function existingCopiesOf(file: File) {
  try {
    const { readJwpubMeta } = await import("@/lib/jwpub/parser");
    const meta = await readJwpubMeta(file);
    const symbol = stripYearSuffix(meta.symbol, meta.year);
    return await findExistingPublications({
      symbol,
      mepsLanguageIndex: meta.mepsLanguageIndex,
      issueTagNumber: meta.issueTagNumber,
      year: symbol === meta.symbol ? null : meta.year,
    });
  } catch {
    return [];
  }
}

/** Sends the new file (unless it's too big to keep) and swaps it in behind the existing card. */
async function replacePublicationFile(
  noteId: string,
  file: File
): Promise<{ storagePath?: string; body?: string; error?: string }> {
  let storagePath: string | null = null;

  if (!isParseOnlyJwpub(file.name, file.size)) {
    const { slots, error } = await requestFileUploadSlots([{ name: file.name, size: file.size }]);
    const slot = slots[0];
    if (error || !slot) return { error: error ?? `Falha ao enviar "${file.name}".` };
    const { error: putError } = await createClient()
      .storage.from(FILES_BUCKET)
      .uploadToSignedUrl(slot.storagePath, slot.token, file, { contentType: ALLOWED_EXTENSIONS.jwpub });
    if (putError) return { error: `Falha ao enviar "${file.name}".` };
    storagePath = slot.storagePath;
  }

  const { body, error } = await replaceJwpubFile(noteId, storagePath, file.size);
  if (error || body === undefined) return { error: error ?? "Não foi possível atualizar a publicação." };
  return { storagePath: storagePath ?? undefined, body };
}

/**
 * Matches each just-uploaded `.jwpub` back to its new note row (by filename,
 * which `uploadFiles` echoes back), kicks off parsing, and flips the card's
 * `processing` flag off once ingest settles — that's what makes it clickable
 * and triggers the card's "just ready" flash. Also swaps the card's title
 * from the raw filename to the publication's real title, once known —
 * ingestJwpub already wrote it server-side, this just mirrors it locally so
 * the card doesn't wait for a full reload to show it.
 */
async function ingestUploadedPublications(
  originals: File[],
  uploaded: UploadedFile[],
  setNoteProcessing: (id: string, processing: boolean) => void,
  setNoteTitle: (id: string, title: string) => void
) {
  for (const file of originals) {
    if (!file.name.toLowerCase().endsWith(".jwpub")) continue;
    const row = uploaded.find((u) => u.title === file.name);
    if (!row) continue;
    const result = await ingestJwpubWithFeedback(file, row.id, file.name);
    if (result.title) setNoteTitle(row.id, result.title);
    setNoteProcessing(row.id, false);
  }
}

/**
 * Same idea as ingestUploadedPublications, but for `.jwlibrary` backups —
 * these parse entirely server-side (see app/(app)/jwlibrary/ingest/route.ts
 * for why: unlike .jwpub, userData.db isn't encrypted, so there's no
 * crypto.subtle reason to do it in the browser), so this just fires the
 * request and waits for the JSON result.
 */
async function ingestUploadedJwlibraryBackups(
  originals: File[],
  uploaded: UploadedFile[],
  setNoteProcessing: (id: string, processing: boolean) => void
) {
  for (const file of originals) {
    if (!file.name.toLowerCase().endsWith(".jwlibrary")) continue;
    const row = uploaded.find((u) => u.title === file.name);
    if (!row) continue;
    try {
      const res = await fetch("/jwlibrary/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ noteId: row.id }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? "Falha ao importar o backup.");
      notify.success(`"${file.name}" importado`);
    } catch (error) {
      notify.error(
        "Não foi possível importar o backup",
        error instanceof Error ? error.message : undefined
      );
    }
    setNoteProcessing(row.id, false);
  }
}

/**
 * Server Actions don't expose real byte-level upload progress (no XHR
 * `upload.onprogress` equivalent), so the card's rising wave is a simulated
 * estimate instead: it eases up to 90% over a duration guessed from the
 * file's size, then holds there — never claiming "done" — until the actual
 * `uploadFiles` response lands and the caller jumps it to 100%. Monotonic by
 * construction (each tick is >= the last), so the wave only ever rises.
 */
function simulateUploadProgress(
  tempId: string,
  fileSize: number,
  setUploadProgress: (id: string, progress: number) => void
) {
  const start = Date.now();
  // ~50 KB/s assumed floor purely for pacing the animation, clamped to a
  // sane range so a tiny file doesn't blip past and a huge one doesn't crawl forever.
  const estimatedMs = Math.min(12_000, Math.max(700, fileSize / 50_000));
  const interval = setInterval(() => {
    const linear = Math.min(1, (Date.now() - start) / estimatedMs);
    setUploadProgress(tempId, Math.round(linear * 90));
    if (linear >= 1) clearInterval(interval);
  }, 120);
  return () => clearInterval(interval);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Shared upload & note import flow for header button, drop zone, and folder cards. */
export function useFileUpload() {
  const [isUploading, setIsUploading] = useState(false);
  const addOptimisticFile = useNotesStore((s) => s.addOptimisticFile);
  const resolveOptimisticFile = useNotesStore((s) => s.resolveOptimisticFile);
  const failOptimisticFile = useNotesStore((s) => s.failOptimisticFile);
  const setNoteProcessing = useNotesStore((s) => s.setNoteProcessing);
  const setNoteTitle = useNotesStore((s) => s.setNoteTitle);
  const setUploadProgress = useNotesStore((s) => s.setUploadProgress);
  const setNoteFile = useNotesStore((s) => s.setNoteFile);
  const addNote = useNotesStore((s) => s.addNote);
  const createFolder = useNotesStore((s) => s.createFolder);

  /** Resolves or creates nested subfolders for OS folder structures. */
  function resolveFolderForPath(
    folderPath: string[],
    targetFolderId?: string
  ): string | undefined {
    if (folderPath.length === 0) return targetFolderId;

    let currentParentId = targetFolderId;
    const folderCache = new Map<string, string>();

    for (let i = 0; i < folderPath.length; i++) {
      const pathKey = folderPath.slice(0, i + 1).join("/");
      if (folderCache.has(pathKey)) {
        currentParentId = folderCache.get(pathKey);
        continue;
      }

      const segmentName = folderPath[i];
      const existingFolders = useNotesStore.getState().folders;
      const match = existingFolders.find(
        (f) =>
          f.name.toLowerCase() === segmentName.toLowerCase() &&
          (f.parentId ?? null) === (currentParentId ?? null)
      );

      if (match) {
        currentParentId = match.id;
      } else {
        currentParentId = createFolder(segmentName, currentParentId);
      }
      folderCache.set(pathKey, currentParentId);
    }

    return currentParentId;
  }

  async function updatePublication(noteId: string, file: File) {
    setNoteProcessing(noteId, true);
    try {
      const result = await replacePublicationFile(noteId, file);
      if (result.error || result.body === undefined) {
        notify.error("Não foi possível atualizar a publicação", result.error);
        return;
      }
      setNoteFile(noteId, { storagePath: result.storagePath, body: result.body });
      const ingest = await ingestJwpubWithFeedback(file, noteId, file.name, {
        keepPreviousOnParseFailure: true,
      });
      if (ingest.title) setNoteTitle(noteId, ingest.title);
    } catch {
      notify.error("Não foi possível atualizar a publicação", "Tente novamente.");
    } finally {
      setNoteProcessing(noteId, false);
    }
  }

  /**
   * True when the file needs no ordinary upload: the user chose to update the
   * copy they already have (started here), or to not send it at all.
   */
  async function handledAsExisting(file: File) {
    if (!file.name.toLowerCase().endsWith(".jwpub")) return false;
    const copies = await existingCopiesOf(file);
    if (copies.length === 0) return false;

    const choice = await usePublicationConflictStore.getState().ask({
      title: copies[0].title,
      copies: copies.length,
    });
    if (choice === "update") void updatePublication(copies[0].noteId, file);
    return choice !== "keep";
  }

  async function processDiscoveredItems(
    items: DiscoveredFile[],
    targetFolderId?: string
  ) {
    if (items.length === 0) return;
    setIsUploading(true);

    try {
      let createdNotesCount = 0;
      const binaryFilesByFolder = new Map<
        string,
        { folderId?: string; files: File[] }
      >();

      for (const item of items) {
        const itemFolderId = resolveFolderForPath(item.folderPath, targetFolderId);

        if (isNoteImportFile(item.file)) {
          try {
            const notes = await parseFileToNotes(item.file);
            for (const note of notes) {
              const noteFolderId =
                note.folderPath && note.folderPath.length > 0
                  ? resolveFolderForPath(note.folderPath, targetFolderId)
                  : itemFolderId;
              addNote({
                title: note.title,
                body: note.body,
                folderId: noteFolderId,
              });
              createdNotesCount++;
            }
          } catch {
            notify.error(`Falha ao ler o arquivo "${item.file.name}"`);
          }
        } else if (!(await handledAsExisting(item.file))) {
          const key = itemFolderId ?? "__root__";
          if (!binaryFilesByFolder.has(key)) {
            binaryFilesByFolder.set(key, {
              folderId: itemFolderId,
              files: [],
            });
          }
          binaryFilesByFolder.get(key)!.files.push(item.file);
        }
      }

      let totalUploadedFiles = 0;

      for (const { folderId, files } of binaryFilesByFolder.values()) {
        if (files.length === 0) continue;

        // Optimistic cards appear the instant the batch is about to be sent —
        // not clickable yet (see NoteCard's `processing` prop) — so the user
        // sees the file land immediately instead of waiting on the round trip.
        const tempIdByFile = new Map(files.map((file) => [file, addOptimisticFile(file, folderId)]));
        const stopProgress = files.map((file) =>
          simulateUploadProgress(tempIdByFile.get(file)!, file.size, setUploadProgress)
        );

        const result = await uploadFilesDirect(files, folderId);
        stopProgress.forEach((stop) => stop());

        const resolved: { tempId: string; uploaded: UploadedFile; stillProcessing: boolean }[] = [];
        for (const file of files) {
          const tempId = tempIdByFile.get(file)!;
          const uploaded = result.files.find((u) => u.title === file.name);
          if (!uploaded) {
            failOptimisticFile(tempId);
            continue;
          }
          // .jwpub/.jwlibrary need a further parse-and-persist pass before
          // they're readable; everything else is ready as soon as the upload lands.
          const lowerName = file.name.toLowerCase();
          const stillProcessing = lowerName.endsWith(".jwpub") || lowerName.endsWith(".jwlibrary");
          setUploadProgress(tempId, 100);
          resolved.push({ tempId, uploaded, stillProcessing });
        }

        // Briefly hold the fully-risen wave on screen before swapping the
        // card to its real row — otherwise the 100% frame never gets a
        // chance to paint, since both state updates would land in the same batch.
        if (resolved.length > 0) await sleep(220);
        for (const { tempId, uploaded, stillProcessing } of resolved) {
          resolveOptimisticFile(tempId, uploaded, stillProcessing);
        }

        if (result.files.length > 0) {
          totalUploadedFiles += result.files.length;
          void ingestUploadedPublications(files, result.files, setNoteProcessing, setNoteTitle);
          void ingestUploadedJwlibraryBackups(files, result.files, setNoteProcessing);
        }
        if (result.error) {
          notify.error("Não foi possível concluir o envio de alguns arquivos", result.error);
        }
      }

      // User feedback toasts
      if (createdNotesCount > 0 && totalUploadedFiles > 0) {
        notify.success(
          `${createdNotesCount} ${createdNotesCount === 1 ? "nota criada" : "notas criadas"} e ${totalUploadedFiles} ${totalUploadedFiles === 1 ? "arquivo enviado" : "arquivos enviados"}`
        );
      } else if (createdNotesCount > 0) {
        notify.success(
          createdNotesCount === 1
            ? "Nota importada com sucesso"
            : `${createdNotesCount} notas importadas com sucesso`
        );
      } else if (totalUploadedFiles > 0) {
        notify.success(
          totalUploadedFiles === 1
            ? "Arquivo enviado"
            : `${totalUploadedFiles} arquivos enviados`
        );
      }
    } catch {
      notify.error("Não foi possível processar a importação", "Tente novamente.");
    } finally {
      setIsUploading(false);
    }
  }

  async function upload(files: File[], folderId?: string) {
    const discovered: DiscoveredFile[] = files.map((file) => ({
      file,
      relativePath: file.name,
      folderPath: [],
    }));
    await processDiscoveredItems(discovered, folderId);
  }

  return { upload, processDiscoveredItems, isUploading };
}
