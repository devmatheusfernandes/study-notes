import { createClient } from "@/lib/supabase/server";
import { getSessionUserId } from "@/lib/supabase/auth";
import { fetchBibleSourceFile } from "@/lib/bible/import/catalog";
import { bibleLanguage, isImportableSymbol } from "@/lib/bible/import/catalog-shared";

/*
 * Streams a Bible's .jwpub from jw.org to the browser, which parses it.
 *
 * It has to go through the server: the file host sends no CORS headers (a
 * browser fetch there fails), and a Study Bible (~125 MB) is past Supabase
 * Storage's 50 MB ceiling, so it can't be parked there either. The body is
 * piped, never buffered, so memory stays flat whatever the size.
 *
 * Only a symbol from the fixed list and a known language are accepted, and the
 * URL is resolved here from jw.org's own catalog — the client never supplies one.
 */
export const maxDuration = 300;

export async function GET(request: Request) {
  const supabase = await createClient();
  if (!(await getSessionUserId(supabase))) return Response.json({ error: "Sessão expirada." }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const symbol = params.get("symbol");
  const language = bibleLanguage(params.get("lang"));
  if (!isImportableSymbol(symbol) || !language) return Response.json({ error: "Pedido inválido." }, { status: 400 });

  const source = await fetchBibleSourceFile(symbol, language.code);
  if (!source) return Response.json({ error: "Essa Bíblia não está disponível no jw.org." }, { status: 404 });

  const upstream = await fetch(source.url, { cache: "no-store" });
  if (!upstream.ok || !upstream.body) return Response.json({ error: "O jw.org não entregou o arquivo." }, { status: 502 });

  const headers = new Headers({ "Content-Type": "application/octet-stream", "Cache-Control": "no-store" });
  const length = upstream.headers.get("content-length");
  if (length) headers.set("Content-Length", length);
  return new Response(upstream.body, { headers });
}
