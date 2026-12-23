import { create } from "zustand";
import { persist } from "zustand/middleware";

interface SidebarStore {
  mobileOpen: boolean;
  desktopCollapsed: boolean;
  openMobile: () => void;
  closeMobile: () => void;
  toggleDesktop: () => void;
}

/**
 * `desktopCollapsed` is remembered per device (localStorage) — otherwise the
 * menu reopened expanded on every reload. `skipHydration` keeps the first client
 * render identical to the server's (expanded); `<Sidebar>` rehydrates in an
 * effect. `mobileOpen` is never persisted.
 */
export const useSidebarStore = create<SidebarStore>()(
  persist(
    (set) => ({
      mobileOpen: false,
      desktopCollapsed: false,
      openMobile: () => set({ mobileOpen: true }),
      closeMobile: () => set({ mobileOpen: false }),
      toggleDesktop: () => set((s) => ({ desktopCollapsed: !s.desktopCollapsed })),
    }),
    {
      name: "study-notes:sidebar",
      partialize: (s) => ({ desktopCollapsed: s.desktopCollapsed }),
      skipHydration: true,
    }
  )
);
