"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { UserMenuClient } from "@/components/layout/user-menu-client";

/**
 * The account menu (avatar), for the foot of the sidebar. The (app) layout can't read the session
 * itself (it must stay static), so the address comes from the browser client — the
 * stored session, no network — and the menu shows its initial once that is read.
 */
export function ShellUserMenu({
  showEmail,
  side,
  onNavigate,
}: {
  showEmail?: boolean;
  side?: "top" | "bottom" | "right";
  /** Closes the mobile drawer when the menu leads somewhere else. */
  onNavigate?: () => void;
}) {
  const [email, setEmail] = useState<string | undefined>();
  useEffect(() => {
    void createClient()
      .auth.getSession()
      .then(({ data }) => setEmail(data.session?.user.email ?? undefined))
      .catch(() => {});
  }, []);
  const menu = <UserMenuClient email={email} compact side={side} onNavigate={onNavigate} />;
  if (!showEmail) return menu;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {menu}
      <span className="truncate text-xs text-muted-foreground">{email ?? ""}</span>
    </div>
  );
}
