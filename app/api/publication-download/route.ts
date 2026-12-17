import { createClient } from "@/lib/supabase/server";
import { getSessionUserId } from "@/lib/supabase/auth";
import { fetchJwSourceFile } from "@/lib/bible/import/catalog";
import { isJwPublication, JW_PUBLICATION_LANGUAGE, jwSourceHash } from "@/lib/publications/jw-catalog";

/*
 * Hands the browser a slice of a publication's .jwpub from jw.org, which parses
 * it. Same reasons as /api/bible-download (no CORS on the file host, past the
 * Storage ceiling), but in slices: Perspicaz is ~354 MB, more than one request
 * can stream within the function's time limit on an ordinary connection.
 *
 * Only a symbol from the fixed list is accepted and the URL is resolved here.
 */
export const maxDuration = 120;

const SLICE_BYTES = 8 * 1024 * 1024;

export async function GET(request: Request) {
  const supabase = await createClient();
  if (!(await getSessionUserId(supabase))) return Response.json({ error: "Sessão expirada." }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const symbol = params.get("pub");
  const from = Number(params.get("from") ?? "0");
  if (!isJwPublication(symbol) || !Number.isSafeInteger(from) || from < 0) {
    return Response.json({ error: "Pedido inválido." }, { status: 400 });
  }

  const source = await fetchJwSourceFile(symbol, JW_PUBLICATION_LANGUAGE);
  if (!source) return Response.json({ error: "O jw.org não respondeu sobre essa publicação." }, { status: 502 });
  // Slices of two different editions would assemble into a corrupt archive.
  if (params.get("source") !== jwSourceHash(source)) {
    return Response.json({ error: "O arquivo mudou no jw.org. Tente de novo." }, { status: 409 });
  }

  const upstream = await fetch(source.url, {
    cache: "no-store",
    headers: { Range: `bytes=${from}-${from + SLICE_BYTES - 1}` },
  });
  const total = upstream.headers.get("content-range")?.split("/")[1];
  if (upstream.status !== 206 || !upstream.body || !total) {
    return Response.json({ error: "O jw.org não entregou o arquivo." }, { status: 502 });
  }

  return new Response(upstream.body, {
    headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Total-Size": total },
  });
}
