"use client";

import { useEffect, useState } from "react";
import { Drawer } from "vaul";
import { cn } from "@/lib/utils";
import { useDevice } from "@/hooks/ui/use-device";
import { useSidebarStore } from "@/lib/store/sidebar-store";
import { SidebarContent } from "./sidebar-content";

export function Sidebar() {
  const { isMobile } = useDevice();
  const { mobileOpen, closeMobile, desktopCollapsed, toggleDesktop } = useSidebarStore();

  // The saved collapsed state is read after mount (see sidebar-store.ts); the
  // width transition only switches on afterwards, so a reload doesn't visibly
  // slide the menu shut.
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    void Promise.resolve(useSidebarStore.persist.rehydrate()).then(() =>
      requestAnimationFrame(() => setAnimate(true))
    );
  }, []);

  // The content follows the width with a delay when opening: switching to the
  // full layout while the column is still narrow made labels, cards and the
  // chat list jump and truncate for the length of the animation. Closing needs
  // no delay — the compact layout fits the shrinking column.
  const [contentCollapsed, setContentCollapsed] = useState(desktopCollapsed);
  useEffect(() => {
    const t = setTimeout(
      () => setContentCollapsed(desktopCollapsed),
      desktopCollapsed || !animate ? 0 : 200
    );
    return () => clearTimeout(t);
  }, [desktopCollapsed, animate]);

  if (isMobile) {
    return (
      <Drawer.Root direction="left" open={mobileOpen} onOpenChange={(open) => !open && closeMobile()}>
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm" />
          <Drawer.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 flex h-full w-[260px] max-w-[82vw] flex-col overflow-y-auto bg-sidebar p-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] outline-none"
          >
            <Drawer.Title className="sr-only">Menu</Drawer.Title>
            <SidebarContent onNavigate={closeMobile} />
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    );
  }

  const width = desktopCollapsed ? "w-[76px]" : "w-[232px]";
  const transition = animate ? "transition-[width] duration-200" : "";

  return (
    <>
      {/* The sidebar is `fixed` to the viewport, not `sticky`: sticky depends on
          every ancestor's overflow and on the page's own scroll, and on the
          Bible screen it scrolled away with the content. This spacer holds the
          sidebar's column in the flex row so the content keeps its offset. */}
      <div aria-hidden data-app-sidebar className={cn("hidden shrink-0 md:block", width)} />
      {/* The spacer's width snaps instead of animating: transitioning it re-flowed
          the whole page (editor, chapter text) on every frame, which was the
          lag. Only the fixed <aside> — cheap, nothing depends on its size —
          animates, so the content shifts once and the menu slides. */}
      {/* Collapsing is the header button's job only. The whole <aside> used to be
          a click target, so a stray click in the gaps between items folded the
          menu (and its title/aria-label fired on every hover). */}
      <aside
        data-app-sidebar
        className={cn(
          "fixed inset-y-0 left-0 z-30 hidden flex-col overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-r border-border bg-sidebar pb-5 pt-5 md:flex",
          transition,
          width,
          contentCollapsed ? "px-3" : "px-4"
        )}
      >
        <SidebarContent collapsed={contentCollapsed} onToggleCollapse={toggleDesktop} />
      </aside>
    </>
  );
}
