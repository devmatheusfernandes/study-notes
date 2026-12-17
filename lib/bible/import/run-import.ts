"use client";

import {
  abortBibleImport,
  appendBibleImportBatch,
  beginBibleImport,
  finishBibleImport,
  swapBibleImportStep,
  type BibleImportTable,
} from "@/app/(app)/bible-import-actions";
import { parseBibleJwpub } from "./parse-bible-jwpub";

export interface BibleImportProgress {
  label: string;
  /** 0..1 across the whole import. */
  fraction: number;
}

const MAX_BATCH_ROWS = 500;
/** Characters per request — well under the platform's request-body ceiling. */
const MAX_BATCH_CHARS = 1_500_000;

/** Phases of the bar: download, reading the archive, writing rows. */
const DOWNLOAD_SHARE = 0.3;
const PARSE_SHARE = 0.15;

async function download(symbol: string, languageCode: string, onFraction: (fraction: number) => void): Promise<Blob> {
  const res = await fetch(`/api/bible-download?symbol=${encodeURIComponent(symbol)}&lang=${encodeURIComponent(languageCode)}`);
  if (!res.ok || !res.body) {
    const message = await res.json().then((j: { error?: string }) => j.error).catch(() => undefined);
    throw new Error(message ?? "Não foi possível baixar a Bíblia do jw.org.");
  }
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (total) onFraction(Math.min(received / total, 1));
  }
  onFraction(1);
  return new Blob(chunks as BlobPart[]);
}

/** Splits rows into requests bounded by both count and serialized size. */
function* batches<T>(rows: T[]): Generator<T[]> {
  let batch: T[] = [];
  let chars = 0;
  for (const row of rows) {
    const size = JSON.stringify(row).length;
    if (batch.length > 0 && (batch.length >= MAX_BATCH_ROWS || chars + size > MAX_BATCH_CHARS)) {
      yield batch;
      batch = [];
      chars = 0;
    }
    batch.push(row);
    chars += size;
  }
  if (batch.length > 0) yield batch;
}

/**
 * Downloads a Bible from jw.org, parses it here and hands the rows to the
 * server in batches. Throws an Error with a message fit for the user. A failure
 * before the swap discards what was staged; once the swap has started the staged
 * rows are kept — the previous copy is being deleted, so they are the only whole
 * one — and importing again finishes the job.
 */
export async function importBibleFromJw(
  symbol: string,
  languageCode: string,
  onProgress: (progress: BibleImportProgress) => void
): Promise<{ translationId: string }> {
  let begun = await beginBibleImport(symbol, languageCode);
  // An interrupted import's rows are cleared in slices; keep asking until that is done.
  for (let attempt = 0; begun.cleaning && attempt < 200; attempt++) {
    onProgress({ label: "Limpando uma importação anterior", fraction: 0 });
    begun = await beginBibleImport(symbol, languageCode);
  }
  if (begun.cleaning) throw new Error("Não foi possível limpar a importação anterior. Tente de novo.");
  if (begun.error || !begun.stagingId || !begun.translationId) throw new Error(begun.error ?? "Não foi possível iniciar a importação.");
  const { stagingId, translationId } = begun;
  let swapping = false;

  try {
    onProgress({ label: "Baixando do jw.org", fraction: 0 });
    const file = await download(symbol, languageCode, (f) => onProgress({ label: "Baixando do jw.org", fraction: f * DOWNLOAD_SHARE }));

    // The Portuguese Study Bible's illustrations are already stored (scripts/upload-nwtsty-media.mjs).
    const mediaBase =
      translationId === "nwtsty-T"
        ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/jwpub-media/global/nwtsty/`
        : null;
    const parsed = await parseBibleJwpub(
      file,
      (label, f) => onProgress({ label, fraction: DOWNLOAD_SHARE + f * PARSE_SHARE }),
      mediaBase
    );
    if (parsed.symbol.toLowerCase() !== symbol.toLowerCase()) throw new Error("O arquivo baixado não é a Bíblia esperada.");

    const { bible } = parsed;
    // A child can only be inserted after its parent (the key is checked per request).
    const outline = [...bible.outline].sort((a, b) => a.level - b.level || a.id - b.id);
    const plan: [BibleImportTable, Record<string, unknown>[]][] = [
      ["verses", bible.verses as unknown as Record<string, unknown>[]],
      ["footnotes", bible.footnotes as unknown as Record<string, unknown>[]],
      ["studyNotes", bible.studyNotes as unknown as Record<string, unknown>[]],
      ["outline", outline as unknown as Record<string, unknown>[]],
      ["crossReferences", bible.crossReferences as unknown as Record<string, unknown>[]],
      ["appendices", bible.appendices as unknown as Record<string, unknown>[]],
    ];
    const totalRows = plan.reduce((sum, [, rows]) => sum + rows.length, 0);
    let written = 0;
    const base = DOWNLOAD_SHARE + PARSE_SHARE;
    for (const [table, rows] of plan) {
      for (const batch of batches(rows)) {
        const result = await appendBibleImportBatch(stagingId, table, batch);
        if (!result.ok) throw new Error(result.error ?? "Não foi possível gravar a Bíblia.");
        written += batch.length;
        onProgress({ label: "Gravando a Bíblia", fraction: base + (written / totalRows) * (1 - base - 0.02) });
      }
    }

    const finishInput = {
      stagingId,
      symbol,
      languageCode,
      counts: {
        verses: bible.verses.length,
        footnotes: bible.footnotes.length,
        studyNotes: bible.studyNotes.length,
        outline: bible.outline.length,
        crossReferences: bible.crossReferences.length,
        appendices: bible.appendices.length,
      },
    };
    // The swap is done in slices — the database refuses a statement that runs past a few seconds.
    swapping = true;
    for (const phase of ["discard", "move"] as const) {
      const label = phase === "discard" ? "Conferindo" : "Concluindo";
      let failures = 0;
      for (let step = 0; ; step++) {
        onProgress({ label, fraction: 0.98 });
        // A slice can fail on its own (statement timeout, dropped request) and is safe to repeat.
        const result = await swapBibleImportStep(finishInput, phase).catch(() => ({ ok: false as const, done: false, error: undefined }));
        if (!result.ok) {
          if (++failures > 4) throw new Error(result.error ?? "Não foi possível concluir a importação.");
          await new Promise((resolve) => setTimeout(resolve, 2_000 * failures));
          continue;
        }
        failures = 0;
        if (result.done) break;
        if (step > 2_000) throw new Error("A importação demorou demais para concluir.");
      }
    }
    const finished = await finishBibleImport(finishInput);
    if (!finished.ok) throw new Error(finished.error ?? "Não foi possível concluir a importação.");
    onProgress({ label: "Pronto", fraction: 1 });
    return { translationId };
  } catch (error) {
    if (swapping) {
      const reason = error instanceof Error ? error.message : "A importação falhou.";
      throw new Error(`${reason} Importe de novo para concluir: a Bíblia ficou incompleta.`);
    }
    await abortBibleImport(stagingId).catch(() => undefined);
    throw error instanceof Error ? error : new Error("A importação falhou.");
  }
}
