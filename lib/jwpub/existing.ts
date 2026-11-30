"use client";

import { findExistingPublications } from "@/app/(app)/jwpub-actions";
import { stripYearSuffix } from "./symbol";

/**
 * The copies of this `.jwpub` already in the library. Best-effort: a file that
 * can't be read, or no connection, just proceeds the ordinary way (and fails
 * there, with its own message, if it has to).
 */
export async function existingCopiesOf(file: Blob) {
  try {
    const { readJwpubMeta } = await import("./parser");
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
