/**
 * Fills public.bible_verses.markers: WHERE, inside each verse's text, JW
 * Library prints the footnote letters and the marginal-reference letters.
 *
 * data/nwt_st.sqlite (what `seed:bible` loads) has the verse text but no word
 * positions — its footnotes are a literal "*" and the marginal references have
 * no mark at all (see data/nwt_st_structure.md, "O que ficou de fora"). The
 * positions live in the Study Bible's own `BibleChapter.Content`, so this
 * reads them from the .jwpub (nwtsty_T.jwpub for Portuguese), lines each
 * chapter's markers up with the stored text and saves them as
 * `[offset, kind, letter, id]` tuples:
 *
 *   - offset: index into bible_verses.text (after the same space
 *     normalisation `seed-bible.mjs` applies).
 *   - kind: "f" footnote — offset is the "*" it replaces; "m" marginal
 *     reference — offset is where the letter is inserted (nothing replaced).
 *   - letter: what is printed ("a", "b"… restarting per chapter/section).
 *   - id: data-fnid (Footnote.FootnoteIndex, per book) or data-mid.
 *
 * Reusable for another language's Study Bible (same verse ids) — pass its
 * .jwpub and the sqlite with that language's text.
 *
 *   npm run seed:bible-markers -- --download            # fetch nwtsty_T from jw.org
 *   npm run seed:bible-markers -- --file path/to.jwpub  # use a local copy
 *   add --dry to only check the alignment and print stats (no database write)
 *   add --lang E --sqlite data/other.sqlite for another language
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { Client } from "pg";
import initSqlJs from "sql.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const dry = flag("dry");
const lang = option("lang", "T");
const sqlitePath = path.resolve(root, option("sqlite", "data/nwt_st.sqlite"));

/** The constant every .jwpub's content key is XORed with (see CLAUDE.md, ".jwpub publications"). */
const KEY_CONSTANT = Buffer.from("11cbb5587e32846d4c26790c633da289f66fe5842a3a585ce1bc3a294af5ada7", "hex");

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

async function loadJwpub() {
  let file = option("file", null);
  if (!file) {
    if (!flag("download")) {
      console.error("Passe --file <nwtsty_X.jwpub> ou --download.");
      process.exit(1);
    }
    const api = `https://b.jw-cdn.org/apis/pub-media/GETPUBMEDIALINKS?pub=nwtsty&langwritten=${lang}&fileformat=JWPUB&output=json`;
    const meta = await (await fetch(api)).json();
    const url = meta.files?.[lang]?.JWPUB?.[0]?.file?.url;
    if (!url) {
      console.error("jw.org não devolveu o nwtsty nesse idioma.");
      process.exit(1);
    }
    console.log(`Baixando ${url} …`);
    file = path.join(root, "data", `nwtsty_${lang}.jwpub`);
    fs.writeFileSync(file, Buffer.from(await (await fetch(url)).arrayBuffer()));
  }
  const outer = await JSZip.loadAsync(fs.readFileSync(file));
  const manifest = JSON.parse(await outer.file("manifest.json").async("string")).publication;
  const inner = await JSZip.loadAsync(await outer.file("contents").async("nodebuffer"));
  const dbEntry = inner.file(/\.db$/)[0];
  return { manifest, dbBytes: await dbEntry.async("nodebuffer") };
}

function contentDecryptor(manifest) {
  const seed = [manifest.language, manifest.symbol, manifest.year, manifest.issueId || null]
    .filter((part) => part !== null)
    .join("_");
  const hash = crypto.createHash("sha256").update(seed).digest();
  const key = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) key[i] = hash[i] ^ KEY_CONSTANT[i];
  return (blob) => {
    const decipher = crypto.createDecipheriv("aes-128-cbc", key.subarray(0, 16), key.subarray(16));
    return zlib.inflateSync(Buffer.concat([decipher.update(Buffer.from(blob)), decipher.final()])).toString("utf8");
  };
}

/** Same normalisation as seed-bible.mjs, so offsets fit what is actually stored. */
const normalizeVerseText = (text) => (typeof text === "string" ? text.replace(/ {2,}/g, " ") : text);

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decodeEntities = (s) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m]);

// Private-use sentinels: they can't occur in scripture text.
const FN = "";
const MR = "";
const END = "";

/**
 * One verse's HTML (possibly several `<span class="v">` pieces — poetry
 * lines, a verse split across paragraphs) → text with sentinels where the
 * markers are, plus the marker list in reading order.
 */
function flattenVerse(html) {
  const markers = [];
  let out = html
    // The Hebrew-letter headings of acrostic psalms ("ב [bete]") sit between two verses, not in either.
    .replace(/<p [^>]*class="ss"[^>]*>[\s\S]*?<\/p>/g, "")
    // Footnote and marginal markers, in ONE pass so `markers` keeps reading order — doing the two kinds in
    // separate passes shuffled them against the sentinels and gave every verse that mixes both the wrong letters.
    // The letter sits in the span; the "tt" span inside is the popup anchor.
    .replace(
      /<span data-(fn|m)id="(\d+)" class="(?:fn|m)[^"]*">([^<]*)<span[^>]*><\/span><\/span>/g,
      (_, kind, id, letter) => {
        markers.push({ kind: kind === "fn" ? "f" : "m", letter, id: Number(id) });
        return kind === "fn" ? FN : MR;
      }
    )
    // The verse/chapter number that opens each verse.
    .replace(/<span data-vlid="[^"]*" class="(?:vl|cl)">[\s\S]*?<span class="tt[^>]*><\/span><\/span>/g, "")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/g, " ")
    .replace(/<[^>]+>/g, "");
  out = decodeEntities(out);
  return { text: out, markers };
}

/**
 * Walks the HTML-side text (with sentinels) and the stored text together.
 * Whitespace differences are forgiven (the source has `\n` for poetry where
 * the HTML has tags). Returns the markers with offsets into the stored text,
 * or null when the two don't line up.
 */
function align(flat, markers, stored) {
  const result = [];
  let i = 0; // stored
  let j = 0; // flat
  let next = 0; // marker index
  const isWs = (c) => /^[\s  ]$/.test(c);
  while (j < flat.length) {
    const c = flat[j];
    if (c === FN) {
      if (stored[i] !== "*") return null;
      const m = markers[next++];
      result.push([i, "f", m.letter, m.id]);
      i++;
      j++;
    } else if (c === MR) {
      const m = markers[next++];
      result.push([i, "m", m.letter, m.id]);
      j++;
    } else if (isWs(c) || isWs(stored[i] ?? "x")) {
      const flatWs = isWs(c);
      const storedWs = isWs(stored[i] ?? "x");
      if (flatWs) j++;
      if (storedWs) i++;
    } else if (c === stored[i]) {
      i++;
      j++;
    } else {
      return null;
    }
  }
  // Anything left in the stored text must be whitespace.
  while (i < stored.length) {
    if (!isWs(stored[i])) return null;
    i++;
  }
  return result;
}

async function main() {
  const SQL = await initSqlJs();
  const { manifest, dbBytes } = await loadJwpub();
  const decrypt = contentDecryptor(manifest);
  const pub = new SQL.Database(dbBytes);

  const local = new SQL.Database(fs.readFileSync(sqlitePath));
  const stored = new Map(
    local
      .exec("SELECT book_order, chapter, verse, id, text FROM verses WHERE is_superscription = 0")[0]
      .values.map(([book, chapter, verse, id, text]) => [`${book}-${chapter}-${verse}`, { id, text: normalizeVerseText(text) }])
  );
  local.close();

  const perVerse = new Map(); // key -> {html}
  const chapters = pub.exec("SELECT BookNumber, ChapterNumber, Content FROM BibleChapter")[0].values;
  for (const [book, chapter, content] of chapters) {
    let html = decrypt(content);
    // The footnote bodies sit after the last verse and would otherwise be glued to it.
    html = html.split('<div class="groupFootnote">')[0];
    const parts = html.split(/<span id="v(\d+)-(\d+)-(\d+)-\d+" class="v">/);
    for (let k = 1; k < parts.length; k += 4) {
      const key = `${parts[k]}-${parts[k + 1]}-${parts[k + 2]}`;
      perVerse.set(key, (perVerse.get(key) ?? "") + parts[k + 3]);
    }
    void book;
    void chapter;
  }
  pub.close();

  const updates = [];
  const failures = [];
  let withMarkers = 0;
  let footnotes = 0;
  let marginals = 0;
  for (const [key, entry] of stored) {
    const html = perVerse.get(key);
    if (html === undefined) {
      failures.push(`${key} (sem HTML)`);
      continue;
    }
    const { text: flat, markers } = flattenVerse(html);
    if (markers.length === 0) continue;
    const aligned = align(flat, markers, entry.text ?? "");
    if (!aligned) {
      if (flag("debug") && failures.length < 3) console.log(key, JSON.stringify(flat), "|", JSON.stringify(entry.text));
      failures.push(key);
      continue;
    }
    withMarkers++;
    for (const m of aligned) m[1] === "f" ? footnotes++ : marginals++;
    updates.push({ id: entry.id, markers: aligned });
  }

  console.log(
    `${updates.length} versículos com marcadores (${footnotes} rodapés, ${marginals} referências); ${failures.length} sem alinhamento.`
  );
  if (failures.length) console.log("Exemplos sem alinhamento:", failures.slice(0, 10).join(", "));
  const sample = updates.find((u) => u.id === 28183) ?? updates[0];
  console.log("Exemplo:", JSON.stringify(sample));
  for (const id of option("show", "").split(",").filter(Boolean)) {
    console.log(`id ${id}:`, JSON.stringify(updates.find((u) => u.id === Number(id))?.markers ?? null));
  }
  void END;

  if (dry) {
    console.log("--dry: nada foi gravado.");
    return;
  }
  // A handful of verses the source markup doesn't line up on (e.g. Tito 1) just keep rendering as plain
  // text; a large share failing means the text and the .jwpub are different editions.
  if (failures.length > stored.size * 0.01) {
    console.error("Muitos versículos sem alinhamento — nada foi gravado. Rode com --dry --debug para investigar.");
    process.exit(1);
  }

  const env = { ...readEnv(), ...process.env };
  if (!env.DATABASE_URL) {
    console.error("DATABASE_URL não está definida (.env ou ambiente).");
    process.exit(1);
  }
  const client = new Client({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();
  await client.query("begin");
  try {
    await client.query("update public.bible_verses set markers = null");
    const BATCH = 500;
    for (let i = 0; i < updates.length; i += BATCH) {
      const batch = updates.slice(i, i + BATCH);
      await client.query(
        `update public.bible_verses v set markers = d.markers::jsonb
         from (select unnest($1::int[]) as id, unnest($2::text[]) as markers) d
         where v.id = d.id`,
        [batch.map((u) => u.id), batch.map((u) => JSON.stringify(u.markers))]
      );
      process.stdout.write(`\rGravando… ${Math.min(i + BATCH, updates.length)}/${updates.length}`);
    }
    // The marginal references follow the letters just written (migration 0061).
    await client.query("select public.bible_anchor_cross_references()");
    await client.query("commit");
    console.log("\nOK — public.bible_verses.markers preenchida.");
  } catch (error) {
    await client.query("rollback");
    console.error("\nFalhou:", error);
    process.exit(1);
  } finally {
    await client.end();
  }
}

await main();
