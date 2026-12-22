// Deletes images from the `note-images` bucket that no note refers to any more.
//
//   node scripts/clean-orphan-images.mjs                  # dry run — lists what it WOULD delete
//   node scripts/clean-orphan-images.mjs --apply          # actually deletes
//   --min-age-days=14   only objects older than this are candidates (default 14)
//   --force             skip the "too much would be deleted" brake
//
// Run weekly by .github/workflows/clean-orphan-images.yml (dry run until the
// repository variable CLEAN_IMAGES_APPLY is "true").
//
// Why a sweep and not just cleanup-on-edit: the immediate cleanup (note body
// diffs in notes-store.ts, deleteNotePermanently) is best-effort and only
// exists for `notes`. Highlight notes (`jwlibrary_notes`), a failed request,
// or a backup deleted in cascade all leave objects behind. This is the net.
//
// Referenced = appears in ANY of: notes.body (trash and archive included —
// they still show the image), jwlibrary_notes.content, note_collab_state.
// Everything is AES-GCM encrypted by the app, so it is decrypted here with
// ENCRYPTION_KEY. The safety rules, since a wrong "orphan" is lost data:
//   - nothing is deleted if ANY row fails to decrypt (it might hold an image);
//   - a value that isn't ciphertext is scanned as plain text, never skipped;
//   - objects younger than --min-age-days are kept (an offline draft can hold
//     an uploaded image for days before the note itself syncs);
//   - it refuses to delete more than half the bucket, or anything when no
//     reference was found at all (unless --force).

import { readFileSync, existsSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { createClient } from "@supabase/supabase-js";

const BUCKET = "note-images";

const envFile = new URL("../.env", import.meta.url);
const env = {
  ...(existsSync(envFile)
    ? Object.fromEntries(
        readFileSync(envFile, "utf8")
          .split("\n")
          .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
          .map((l) => {
            const i = l.indexOf("=");
            return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
          })
      )
    : {}),
  ...process.env,
};

const apply = process.argv.includes("--apply");
const force = process.argv.includes("--force");
const minAgeDays = Number(process.argv.find((a) => a.startsWith("--min-age-days="))?.split("=")[1] ?? 14);
if (!Number.isFinite(minAgeDays) || minAgeDays < 0) throw new Error("--min-age-days inválido.");

for (const name of ["DATABASE_URL", "ENCRYPTION_KEY", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
  if (!env[name]) throw new Error(`${name} não está definida.`);
}
const key = Buffer.from(env.ENCRYPTION_KEY, "hex");
if (key.length !== 32) throw new Error("ENCRYPTION_KEY inválida.");

/** Plain text of a stored column; throws on ciphertext that doesn't decrypt. */
function reveal(value) {
  if (!value) return "";
  const parts = value.split(":");
  const isCipher = parts.length === 3 && parts.every((p) => /^[0-9a-f]+$/i.test(p)) && parts[0].length === 32;
  if (!isCipher) return value;
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(parts[0], "hex"));
  d.setAuthTag(Buffer.from(parts[1], "hex"));
  return d.update(parts[2], "hex", "utf8") + d.final("utf8");
}

// Both URL shapes lib/note-images.ts recognises (the old public one too).
const PATH_PATTERN = /(?:\/api\/note-images\/|\/storage\/v1\/object\/public\/note-images\/)([^"'\s<>)\\?#]+)/g;

function collect(text, into) {
  for (const match of text.matchAll(PATH_PATTERN)) {
    let path = match[1];
    try {
      path = decodeURIComponent(path);
    } catch {
      /* keep it raw */
    }
    into.add(path);
    into.add(match[1]); // and the raw form, in case the object's name is stored encoded
  }
}

const db = new pg.Client({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const referenced = new Set();
let failures = 0;

async function scan(label, sql, read) {
  const { rows } = await db.query(sql);
  let count = 0;
  for (const row of rows) {
    try {
      collect(read(row), referenced);
      count++;
    } catch (error) {
      failures++;
      console.error(`  ! ${label} ${row.id ?? ""}: ${error.message}`);
    }
  }
  console.log(`${label}: ${count} lidas`);
}

await scan("notes", "select id, body from public.notes where body <> ''", (r) => reveal(r.body));
await scan("jwlibrary_notes", "select id, content from public.jwlibrary_notes where content <> ''", (r) => reveal(r.content));
// A Yjs update is binary: image URLs sit in it as UTF-8 strings, so a byte scan
// finds them without a Yjs dependency (and over-keeps — never under-keeps).
await scan("note_collab_state", "select note_id as id, state from public.note_collab_state", (r) =>
  Buffer.from(reveal(r.state), "base64").toString("utf8")
);

if (failures > 0) {
  console.error(`\nAbortado: ${failures} linha(s) não puderam ser lidas — nada foi apagado.`);
  await db.end();
  process.exit(1);
}

const { rows: objects } = await db.query(
  `select name, created_at from storage.objects where bucket_id = $1`,
  [BUCKET]
);
await db.end();

const cutoff = Date.now() - minAgeDays * 24 * 60 * 60 * 1000;
const orphans = objects.filter((o) => !referenced.has(o.name) && new Date(o.created_at).getTime() < cutoff);
const young = objects.filter((o) => !referenced.has(o.name) && new Date(o.created_at).getTime() >= cutoff);

console.log(
  `\nObjetos no bucket: ${objects.length} · referenciados: ${objects.length - orphans.length - young.length} · ` +
    `órfãos recentes (mantidos): ${young.length} · órfãos a apagar: ${orphans.length}`
);
for (const o of orphans.slice(0, 50)) console.log(`  - ${o.name}  (${new Date(o.created_at).toISOString().slice(0, 10)})`);
if (orphans.length > 50) console.log(`  … e mais ${orphans.length - 50}`);

if (orphans.length === 0) process.exit(0);

if (!force) {
  if (referenced.size === 0 && objects.length > 0) {
    console.error("\nAbortado: nenhuma referência encontrada em lugar nenhum — parece um erro, não uma limpeza.");
    process.exit(1);
  }
  if (orphans.length > objects.length / 2) {
    console.error("\nAbortado: apagaria mais da metade do bucket. Confira a lista acima e use --force se estiver certo.");
    process.exit(1);
  }
}

if (!apply) {
  console.log("\nDry run — nada apagado. Use --apply para apagar.");
  process.exit(0);
}

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
let removed = 0;
for (let i = 0; i < orphans.length; i += 100) {
  const batch = orphans.slice(i, i + 100).map((o) => o.name);
  const { error } = await supabase.storage.from(BUCKET).remove(batch);
  if (error) {
    console.error(`Falha ao apagar um lote: ${error.message}`);
    process.exit(1);
  }
  removed += batch.length;
}
console.log(`\nApagados ${removed} objeto(s).`);
