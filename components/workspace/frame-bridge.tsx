"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { postToShell } from "@/lib/store/frame-utils";
import { cleanDocumentTitle, isShellRoute } from "@/lib/workspace/hrefs";
import { useSearchStore } from "@/lib/store/search-store";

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
    // Settings, the trash and the study library are pages of the whole window, not of a tab.
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank") return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || !isShellRoute(url.pathname)) return;
      event.preventDefault();
      postToShell({ type: "workspace:navigate", href: url.pathname + url.search });
    };
    document.addEventListener("click", onClick, true);
    // The search box sits in the workspace's tab bar; what is typed there arrives here.
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; query?: string; selectedTagIds?: string[] } | null;
      if (event.origin !== window.location.origin || event.source !== window.parent || data?.type !== "workspace:search") return;
      useSearchStore.setState({ query: data.query ?? "", selectedTagIds: data.selectedTagIds ?? [] });
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("message", onMessage);
      document.removeEventListener("click", onClick, true);
    };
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
