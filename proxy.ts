import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

export function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Every request the proxy runs on is counted twice in Vercel's Fast Origin
  // Transfer (proxy, then the function or CDN behind it), request body included.
  // So it only runs where it does something the destination can't do itself:
  // redirect a page navigation, and refresh the session for Server Components
  // (which can't write cookies). Left out, because each checks the session on
  // its own and can write the refreshed cookies: Server Actions (the
  // `next-action` header — note saves, drawings, imports: the large uploads) and
  // the Route Handlers listed below. /offline and /install are public and static.
  // A NEW Route Handler or Server Action must verify the session itself.
  matcher: [
    {
      source:
        "/((?!api|_next/static|_next/image|favicon.ico|serwist|manifest\\.webmanifest|offline$|install$|auth/|share-target$|assistant/stream$|chats/[^/]+/stream$|jwlibrary/ingest$|jwlibrary/export$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|wasm)$).*)",
      missing: [{ type: "header", key: "next-action" }],
    },
  ],
};
