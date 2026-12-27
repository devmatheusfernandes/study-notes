"use client";

import { useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { isFramed } from "@/lib/store/frame-utils";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { pathOf, showsWorkspace } from "@/lib/workspace/hrefs";

/**
 *  - `ssr`: before hydration — the server can't know the screen.
 *  - `framed`: inside a workspace tab: just the page, no app chrome.
 *  - `workspace`: desktop (`lg`+): tabs and columns.
 *  - `mobile`: the ordinary one-page-at-a-time app.
 */
export type ShellMode = "ssr" | "framed" | "workspace" | "mobile";

const DESKTOP = "(min-width: 1024px)";

function subscribe(onChange: () => void) {
  const mq = window.matchMedia(DESKTOP);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

function snapshot(): ShellMode {
  if (isFramed()) return "framed";
  return window.matchMedia(DESKTOP).matches ? "workspace" : "mobile";
}

export function useShellMode(): ShellMode {
  return useSyncExternalStore(subscribe, snapshot, () => "ssr");
}

/** `usePathname()`, except in the workspace, where it is the active tab's (the shell's own URL is parked). */
export function useCurrentPathname(): string {
  const mode = useShellMode();
  const real = usePathname();
  const active = useWorkspaceStore((s) => {
    const pane = s.panes.find((p) => p.id === s.activePaneId) ?? s.panes[0];
    return pane?.tabs.find((t) => t.id === pane.activeId)?.href;
  });
  return mode === "workspace" && showsWorkspace(real) && active ? pathOf(active) : real;
}

/** Columns the window has room for: one below 1280px, two up to 1800px, three beyond. */
export function useMaxColumns(): number {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener("resize", onChange);
      return () => window.removeEventListener("resize", onChange);
    },
    () => (window.innerWidth >= 1800 ? 3 : window.innerWidth >= 1280 ? 2 : 1),
    () => 1
  );
}
