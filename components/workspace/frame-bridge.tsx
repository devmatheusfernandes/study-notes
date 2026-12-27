"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { postToShell } from "@/lib/store/frame-utils";
import { cleanDocumentTitle } from "@/lib/workspace/hrefs";

/**
 * Lives inside a workspace tab (an iframe of the app) and keeps the shell around
 * it informed: where this page is (so the tab can be restored there), what it is
 * called, when it has painted, and when the user clicked into it (which makes its
 * column the active one — clicks inside an iframe never reach the shell).
 */
export function FrameBridge() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const href = pathname + (search ? `?${search}` : "");

  useEffect(() => {
    document.documentElement.dataset.framed = "";
    postToShell({ type: "workspace:ready" });
    const onPointerDown = () => postToShell({ type: "workspace:focus" });
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  useEffect(() => {
    const report = () => postToShell({ type: "workspace:location", href, title: cleanDocumentTitle(document.title) });
    report();
    const titleEl = document.querySelector("title");
    if (!titleEl) return;
    const observer = new MutationObserver(report);
    observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [href]);

  return null;
}
