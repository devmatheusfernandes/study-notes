"use client";

import { Suspense } from "react";
import { cn } from "@/lib/utils";
import { useShellMode } from "./use-shell-mode";
import { FrameBridge } from "./frame-bridge";
import { Workspace } from "./workspace";

/**
 * Decides what the (app) layout shows around the page, per screen:
 *  - phones and tablets: sidebar + the routed page (+ the side docks), as ever;
 *  - desktop: sidebar + the workspace, whose tabs are frames of the routed pages
 *    (so the layout's `children` are NOT mounted — the page lives in the tab);
 *  - inside a tab: the page alone.
 *
 * The routed page is still what the server renders and what a phone gets, so the
 * layout stays a static, fetch-free shell. Before hydration the page is hidden
 * on `lg`+ with CSS, so a desktop never flashes it before the workspace appears.
 */
export function AppFrame({
  sidebar,
  docks,
  assistant,
  children,
}: {
  sidebar: React.ReactNode;
  docks: React.ReactNode;
  assistant: React.ReactNode;
  children: React.ReactNode;
}) {
  const mode = useShellMode();

  if (mode === "framed") {
    return (
      <>
        <Suspense>
          <FrameBridge />
        </Suspense>
        <div className="flex min-w-0 flex-1 flex-col">
          <Suspense>{children}</Suspense>
        </div>
      </>
    );
  }

  if (mode === "workspace") {
    return (
      <>
        {sidebar}
        <div className="flex h-dvh min-w-0 flex-1 flex-col overflow-hidden">
          <Suspense>
            <Workspace />
          </Suspense>
        </div>
        {assistant}
      </>
    );
  }

  return (
    <>
      {sidebar}
      <div className={cn("flex min-w-0 flex-1 flex-col", mode === "ssr" && "lg:hidden")}>
        <Suspense>{children}</Suspense>
      </div>
      {docks}
      {assistant}
    </>
  );
}
