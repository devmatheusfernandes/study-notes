import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const requestedNext = searchParams.get("next") ?? "/notes";
  // Only same-origin paths — "//evil.com" would otherwise redirect off-site.
  const next =
    requestedNext.startsWith("/") && !requestedNext.startsWith("//") ? requestedNext : "/notes";

  const supabase = await createClient();

  if (code) {
    // PKCE: needs the code-verifier cookie set in the browser that requested the
    // link, so it fails when the e-mail link opens in another browser/app.
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
    console.error("[auth/callback] exchangeCodeForSession", error.code, error.message);
  } else if (tokenHash && type) {
    // Works from any browser (used by e-mail templates linking with token_hash).
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
    console.error("[auth/callback] verifyOtp", error.code, error.message);
  }

  const reason = next.startsWith("/reset-password") ? "reset" : "auth";
  return NextResponse.redirect(`${origin}/login?error=${reason}`);
}
