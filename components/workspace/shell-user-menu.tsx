"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { UserMenuClient } from "@/components/layout/user-menu-client";

/**
 * The avatar menu for the workspace bar. The (app) layout can't read the session
 * itself (it must stay static), so the address comes from the browser client — the
 * stored session, no network — and the menu shows its initial once that is read.
 */
export function ShellUserMenu() {
  const [email, setEmail] = useState<string | undefined>();
  useEffect(() => {
    void createClient()
      .auth.getSession()
      .then(({ data }) => setEmail(data.session?.user.email ?? undefined))
      .catch(() => {});
  }, []);
  return <UserMenuClient email={email} compact />;
}
