"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { isFramed } from "@/lib/store/frame-utils";

/**
 * A workspace tab is a frame of the app. If it ends up on a page that belongs to
 * the whole window — signing out lands on /login — take the whole window there
 * instead of drawing a login form inside a tab.
 */
export function FrameGuard() {
  const pathname = usePathname();
  useEffect(() => {
    if (!isFramed()) return;
    if (pathname === "/login" || pathname === "/" || pathname.startsWith("/auth")) {
      try {
        window.top!.location.href = pathname;
      } catch {
        // not allowed to navigate the parent: stay put
      }
    }
  }, [pathname]);
  return null;
}
