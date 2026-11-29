/**
 * Imports Strong's dictionary from data/dicionario_strong_pt.sqlite (not in git)
 * into public.strong_entries. Safe to re-run: the entries are replaced.
 *
 *   npm run seed:strong
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import initSqlJs from "sql.js";
import { foldText, strongSearchKeys } from "../lib/strong/fold.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readEnv() {
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(envPath, "utf8")
      .split("\n")
      .filter((line) => line.includes("=") && !line.trim().startsWith("#"))
      .map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      })
  );
}

const env = { ...readEnv(), ...process.env };
if (!env.DATABASE_URL) {
  console.error("DATABASE_URL não está definida (.env ou ambiente).");
  process.exit(1);
}

const dbPath = path.join(root, "data", "dicionario_strong_pt.sqlite");
if (!fs.existsSync(dbPath)) {
  console.error(`Arquivo não encontrado: ${dbPath}`);
  process.exit(1);
}

const SQL = await initSqlJs();
const sqlite = new SQL.Database(fs.readFileSync(dbPath));

function query(sql) {
  const [result] = sqlite.exec(sql);
  if (!result) return [];
  return result.values.map((values) => Object.fromEntries(result.columns.map((c, i) => [c, values[i]])));
}

const related = new Map();
for (const { entry_id, ref_id } of query("select entry_id, ref_id from refs")) {
  if (!related.has(entry_id)) related.set(entry_id, []);
  related.get(entry_id).push(ref_id);
}

const rows = query("select * from entries").map((e) => [
  e.id,
  e.language,
  e.number,
  e.lemma,
  e.transliteration,
  e.pronunciation,
  e.part_of_speech,
  Boolean(e.is_aramaic),
  e.origin,
  e.name_meaning,
  e.definition,
  e.en_kjv,
  related.get(e.id) ?? [],
  strongSearchKeys({
    language: e.language,
    lemma: e.lemma,
    lemmaPlain: e.lemma_plain,
    transliteration: e.transliteration,
    transliterationPt: e.transliteration_pt,
  }),
  foldText(e.definition ?? ""),
]);
sqlite.close();

const COLUMNS = [
  "id", "language", "number", "lemma", "transliteration", "pronunciation", "part_of_speech", "is_aramaic",
  "origin", "name_meaning", "definition", "en_kjv", "related", "search_keys", "definition_folded",
];
const BATCH = 500;

const client = new Client({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await client.connect();

try {
  await client.query("begin");
  await client.query("truncate public.strong_entries");
  for (let start = 0; start < rows.length; start += BATCH) {
    const batch = rows.slice(start, start + BATCH);
    const placeholders = batch
      .map((row, i) => `(${row.map((_, j) => `$${i * COLUMNS.length + j + 1}`).join(",")})`)
      .join(",");
    await client.query(`insert into public.strong_entries (${COLUMNS.join(",")}) values ${placeholders}`, batch.flat());
  }

  await client.query("commit");
  console.log(`${rows.length} verbetes importados.`);
} catch (error) {
  await client.query("rollback");
  console.error(error);
  process.exitCode = 1;
} finally {
  await client.end();
}
