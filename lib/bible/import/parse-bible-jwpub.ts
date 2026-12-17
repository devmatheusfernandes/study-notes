"use client";

import { decodeJwpubContent, deriveJwpubKeys } from "@/lib/jwpub/crypto";
import { parseBibleDb, type ParsedBible, type ParseProgress } from "./parse-bible-db";
import { bibleHtmlPreparer } from "./study-html";

export interface ParsedBibleJwpub {
  /** From the archive's own `Publication` row. */
  symbol: string;
  mepsLanguage: number;
  year: number;
  title: string;
  bible: ParsedBible;
}

function looksLikeSqlite(bytes: Uint8Array): boolean {
  const magic = "SQLite format 3";
  for (let i = 0; i < magic.length; i++) if (bytes[i] !== magic.charCodeAt(i)) return false;
  return true;
}

/**
 * Reads a Study/Reference Bible `.jwpub` entirely in the browser. The heavy
 * libraries are pulled in lazily, exactly like lib/jwpub/parser.ts, so they
 * never reach a page that doesn't import a Bible.
 *
 * Peak memory is roughly the archive + the inner archive + the database (a
 * Study Bible is ~125 MB zipped, ~150 MB unpacked), which is why this is
 * offered on a computer only.
 */
export async function parseBibleJwpub(
  file: Blob,
  onProgress?: ParseProgress,
  appendixMediaBase: string | null = null
): Promise<ParsedBibleJwpub> {
  const report = onProgress ?? (() => {});
  const [{ default: JSZip }, initSqlJs, { inflate }] = await Promise.all([
    import("jszip"),
    import("sql.js").then((m) => m.default),
    import("pako"),
  ]);

  report("Abrindo o arquivo", 0);
  let dbBytes: Uint8Array | null = null;
  async function harvest(zip: import("jszip")) {
    const candidates: import("jszip").JSZipObject[] = [];
    zip.forEach((_path, entry) => {
      if (!entry.dir) candidates.push(entry);
    });
    for (const entry of candidates) {
      if (dbBytes) return;
      const name = entry.name.split("/").pop()!.toLowerCase();
      if (name.includes("manifest") || name.includes("catalog")) continue;
      if (!name.endsWith(".db") && !name.includes("contents")) continue;
      const bytes = await entry.async("uint8array");
      if (looksLikeSqlite(bytes)) {
        dbBytes = bytes;
        return;
      }
      try {
        await harvest(await JSZip.loadAsync(bytes));
      } catch {
        // Not a zip — nothing else to try for this entry.
      }
    }
  }
  await harvest(await JSZip.loadAsync(file));
  if (!dbBytes) throw new Error("Banco SQLite não encontrado dentro do .jwpub.");

  const SQL = await initSqlJs({ locateFile: () => "/sql-wasm.wasm" });
  const db = new SQL.Database(dbBytes);
  try {
    const publication = db.exec("SELECT Symbol, Title, MepsLanguageIndex, Year, IssueTagNumber FROM Publication LIMIT 1")[0]?.values[0];
    if (!publication) throw new Error("Tabela Publication vazia — arquivo .jwpub inválido.");
    const [symbol, title, meps, year, issue] = publication;
    const keys = await deriveJwpubKeys({
      symbol: String(symbol),
      title: String(title ?? ""),
      mepsLanguageIndex: Number(meps),
      year: Number(year),
      issueTagNumber: issue === null ? null : Number(issue),
    });
    if (!keys) throw new Error("Não foi possível derivar a chave do arquivo.");

    const bible = await parseBibleDb(
      {
        rows: (sql) => db.exec(sql)[0]?.values ?? [],
        decode: (blob) => decodeJwpubContent(blob, keys, inflate),
      },
      bibleHtmlPreparer(appendixMediaBase),
      report
    );
    return { symbol: String(symbol), mepsLanguage: Number(meps), year: Number(year), title: String(title ?? ""), bible };
  } finally {
    db.close();
  }
}
