import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isTabRoute, sameTarget } from "@/lib/workspace/hrefs";

/**
 * The desktop workspace: columns ("panes"), each with its own tabs. A tab is an
 * iframe of the real app screen (components/workspace/workspace.tsx), so this
 * store only remembers WHAT is open and where — not any screen's own state.
 *
 * Persisted per device (localStorage), like the navigation history: reopening the
 * app brings the tabs back at the address each one had reached.
 */

export interface WorkspaceTab {
  id: string;
  /** Where the tab's page is now (it changes as the user navigates inside it). */
  href: string;
  /** What the iframe was loaded with. Only an explicit navigation changes it — changing `src` would reload the page. */
  src: string;
  /** Bumped by an explicit navigation, to remount the frame on the new `src`. */
  navKey: number;
  /** What the page called itself last time it reported. */
  reportedTitle?: string;
  /** When the tab was last brought forward — decides which frames stay loaded. */
  touchedAt?: number;
}

export interface WorkspacePane {
  id: string;
  tabs: WorkspaceTab[];
  activeId: string | null;
  /** Relative width among the visible panes. */
  weight: number;
}

interface WorkspaceStore {
  panes: WorkspacePane[];
  activePaneId: string | null;

  /** Opens `href`: activates the tab already showing it, else adds one (to the active pane, or beside it). */
  open: (href: string, options?: { newTab?: boolean; beside?: boolean; max: number }) => void;
  activate: (tabId: string) => void;
  focusPane: (paneId: string) => void;
  close: (tabId: string) => void;
  closeOthers: (tabId: string) => void;
  moveToPane: (tabId: string, paneId: string) => void;
  /** Puts the tab in a new column to the right of its own. No-op at `max` columns. */
  splitRight: (tabId: string, max: number) => void;
  /** The page reported where it is / what it is called. */
  report: (tabId: string, patch: { href?: string; title?: string }) => void;
  setWeights: (weights: Record<string, number>) => void;
  /** Closes everything (a fresh start). */
  reset: () => void;
}

let counter = 0;
const uid = (prefix: string) => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

function locate(panes: WorkspacePane[], tabId: string) {
  for (let pi = 0; pi < panes.length; pi++) {
    const ti = panes[pi].tabs.findIndex((t) => t.id === tabId);
    if (ti >= 0) return { pi, ti, pane: panes[pi], tab: panes[pi].tabs[ti] };
  }
  return null;
}

/** Drops empty columns (keeping at least one) and repairs each pane's active tab. */
function tidy(panes: WorkspacePane[]): WorkspacePane[] {
  const nonEmpty = panes.filter((p) => p.tabs.length > 0);
  const kept = nonEmpty.length ? nonEmpty : panes.slice(0, 1);
  return kept.map((p) => (p.tabs.some((t) => t.id === p.activeId) ? p : { ...p, activeId: p.tabs[0]?.id ?? null }));
}

function newTab(href: string): WorkspaceTab {
  return { id: uid("t"), href, src: href, navKey: 0, touchedAt: Date.now() };
}

/** `tab`, marked as just used. */
const touched = (tab: WorkspaceTab): WorkspaceTab => ({ ...tab, touchedAt: Date.now() });

/** `panes` with the one tab marked as just used. */
const touchTab = (panes: WorkspacePane[], tabId: string): WorkspacePane[] =>
  panes.map((p) => (p.tabs.some((t) => t.id === tabId) ? { ...p, tabs: p.tabs.map((t) => (t.id === tabId ? touched(t) : t)) } : p));

export const useWorkspaceStore = create<WorkspaceStore>()(
  persist(
    (set) => ({
      panes: [],
      activePaneId: null,

      open: (href, options) =>
        set((s) => {
          if (!isTabRoute(href.split(/[?#]/)[0])) return s;
          let panes = s.panes;
          if (panes.length === 0) {
            const tab = newTab(href);
            const pane: WorkspacePane = { id: uid("p"), tabs: [tab], activeId: tab.id, weight: 1 };
            return { panes: [pane], activePaneId: pane.id };
          }
          const active = panes.find((p) => p.id === s.activePaneId) ?? panes[0];

          if (!options?.newTab) {
            for (const p of panes) {
              const existing = p.tabs.find((t) => sameTarget(t.href, href));
              if (existing) {
                panes = touchTab(panes.map((q) => (q.id === p.id ? { ...q, activeId: existing.id } : q)), existing.id);
                return { panes, activePaneId: p.id };
              }
            }
          }

          const tab = newTab(href);
          if (options?.beside) {
            const index = panes.findIndex((p) => p.id === active.id);
            if (panes.length < options.max) {
              const pane: WorkspacePane = { id: uid("p"), tabs: [tab], activeId: tab.id, weight: 1 };
              const next = [...panes];
              next.splice(index + 1, 0, pane);
              return { panes: next, activePaneId: pane.id };
            }
            // No room for another column: use the neighbour of the active one.
            const target = panes[Math.min(index + 1, Math.min(panes.length, options.max) - 1)];
            return {
              panes: panes.map((p) => (p.id === target.id ? { ...p, tabs: [...p.tabs, tab], activeId: tab.id } : p)),
              activePaneId: target.id,
            };
          }
          return {
            panes: panes.map((p) => (p.id === active.id ? { ...p, tabs: [...p.tabs, tab], activeId: tab.id } : p)),
            activePaneId: active.id,
          };
        }),

      activate: (tabId) =>
        set((s) => {
          const at = locate(s.panes, tabId);
          if (!at) return s;
          return {
            panes: touchTab(s.panes.map((p) => (p.id === at.pane.id ? { ...p, activeId: tabId } : p)), tabId),
            activePaneId: at.pane.id,
          };
        }),

      focusPane: (paneId) => set((s) => (s.activePaneId === paneId ? s : { activePaneId: paneId })),

      close: (tabId) =>
        set((s) => {
          const at = locate(s.panes, tabId);
          if (!at) return s;
          const tabs = at.pane.tabs.filter((t) => t.id !== tabId);
          const activeId = at.pane.activeId === tabId ? (tabs[at.ti] ?? tabs[at.ti - 1])?.id ?? null : at.pane.activeId;
          let panes = tidy(s.panes.map((p) => (p.id === at.pane.id ? { ...p, tabs, activeId } : p)));
          if (activeId) panes = touchTab(panes, activeId);
          return { panes, activePaneId: panes.some((p) => p.id === s.activePaneId) ? s.activePaneId : panes[0]?.id ?? null };
        }),

      closeOthers: (tabId) =>
        set((s) => {
          const at = locate(s.panes, tabId);
          if (!at) return s;
          return { panes: s.panes.map((p) => (p.id === at.pane.id ? { ...p, tabs: [at.tab], activeId: tabId } : p)) };
        }),

      moveToPane: (tabId, paneId) =>
        set((s) => {
          const at = locate(s.panes, tabId);
          if (!at || at.pane.id === paneId) return s;
          const panes = tidy(
            s.panes.map((p) => {
              if (p.id === at.pane.id) return { ...p, tabs: p.tabs.filter((t) => t.id !== tabId) };
              if (p.id === paneId) return { ...p, tabs: [...p.tabs, touched(at.tab)], activeId: tabId };
              return p;
            })
          );
          return { panes, activePaneId: paneId };
        }),

      splitRight: (tabId, max) =>
        set((s) => {
          const at = locate(s.panes, tabId);
          if (!at || s.panes.length >= max) return s;
          const pane: WorkspacePane = { id: uid("p"), tabs: [at.tab], activeId: tabId, weight: 1 };
          const without = s.panes.map((p) => (p.id === at.pane.id ? { ...p, tabs: p.tabs.filter((t) => t.id !== tabId) } : p));
          const index = without.findIndex((p) => p.id === at.pane.id);
          without.splice(index + 1, 0, pane);
          return { panes: tidy(without), activePaneId: pane.id };
        }),

      report: (tabId, patch) =>
        set((s) => {
          const at = locate(s.panes, tabId);
          if (!at) return s;
          const href = patch.href && isTabRoute(patch.href.split(/[?#]/)[0]) ? patch.href : at.tab.href;
          if (href === at.tab.href && (patch.title === undefined || patch.title === at.tab.reportedTitle)) return s;
          const tab = { ...at.tab, href, reportedTitle: patch.title ?? at.tab.reportedTitle };
          return { panes: s.panes.map((p) => (p.id === at.pane.id ? { ...p, tabs: p.tabs.map((t) => (t.id === tabId ? tab : t)) } : p)) };
        }),

      setWeights: (weights) =>
        set((s) => ({ panes: s.panes.map((p) => (weights[p.id] !== undefined ? { ...p, weight: weights[p.id] } : p)) })),

      reset: () => set({ panes: [], activePaneId: null }),
    }),
    {
      name: "study-notes:workspace",
      partialize: (s) => ({ panes: s.panes, activePaneId: s.activePaneId }),
      skipHydration: true,
    }
  )
);

/** Every tab, in column order. */
export function allTabs(panes: WorkspacePane[]) {
  return panes.flatMap((p) => p.tabs);
}
