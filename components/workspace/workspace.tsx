"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Book, BookText, FileText, Folder, MessageSquare, Plus, Settings, X } from "lucide-react";
import { useNotesStore } from "@/lib/store/notes-store";
import { useChatStore } from "@/lib/store/chat-store";
import { useNavigationHistoryStore } from "@/lib/store/navigation-history-store";
import { useNoteDockStore } from "@/lib/store/note-dock-store";
import { useChatDockStore } from "@/lib/store/chat-dock-store";
import { useWorkspaceStore, type WorkspacePane, type WorkspaceTab } from "@/lib/store/workspace-store";
import { PARKED_PATH, cleanDocumentTitle, describeHref, isShellRoute, isTabRoute, pathOf, showsWorkspace, type TabKind } from "@/lib/workspace/hrefs";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSearchStore } from "@/lib/store/search-store";
import { SearchButton } from "./search-button";
import { cn } from "@/lib/utils";
import { useMaxColumns } from "./use-shell-mode";
import { TabLayoutPopover, type PopoverState } from "./tab-layout-popover";

/** Frames kept alive at once; the least recently used beyond this are unloaded (they reload at their saved address). */
const MAX_LIVE_FRAMES = 8;

/** Pages whose header is a search box: the workspace shows it in the tab bar instead. */
const SEARCH_PLACEHOLDERS: Record<string, string> = {
  "/notes": "Buscar em suas notas…",
  "/archived": "Buscar em arquivados…",
  "/trash": "Buscar na lixeira…",
  "/jwlibrary": "Buscar em suas notas de estudo pessoal…",
};

const KIND_ICON: Record<TabKind, typeof FileText> = {
  root: Folder,
  note: FileText,
  publication: BookText,
  bible: Book,
  chat: MessageSquare,
  other: Settings,
};

interface Group {
  /** The column that is drawn. */
  pane: WorkspacePane;
  /** Its tabs, plus those of any columns folded into it when the window is too narrow for them all. */
  tabs: WorkspaceTab[];
  activeId: string | null;
  active: boolean;
}

function buildGroups(panes: WorkspacePane[], activePaneId: string | null, max: number): Group[] {
  const shown = Math.max(1, Math.min(panes.length, max));
  return panes.slice(0, shown).map((pane, i) => {
    const folded = i === shown - 1 ? panes.slice(i + 1) : [];
    const members = [pane, ...folded];
    const activeMember = members.find((p) => p.id === activePaneId) ?? pane;
    return {
      pane,
      tabs: members.flatMap((p) => p.tabs),
      activeId: activeMember.activeId,
      active: members.some((p) => p.id === activePaneId) || (activePaneId === null && i === 0),
    };
  });
}

/**
 * The desktop workspace: tabs in up to three columns, each tab a live frame of
 * the real screen (so scroll, open panels and half-typed text survive switching
 * tabs). See lib/store/workspace-store.ts for the layout it keeps.
 */
export function Workspace() {
  const panes = useWorkspaceStore((s) => s.panes);
  const activePaneId = useWorkspaceStore((s) => s.activePaneId);
  const max = useMaxColumns();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState<Set<string>>(() => new Set());
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The layout menu opens after the pointer rests on a tab, and stays while it is on the menu.
  const openPopoverSoon = useCallback((next: PopoverState) => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (showTimer.current) clearTimeout(showTimer.current);
    showTimer.current = setTimeout(() => setPopover(next), 260);
  }, []);
  const closePopoverSoon = useCallback(() => {
    if (showTimer.current) clearTimeout(showTimer.current);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setPopover(null), 180);
  }, []);
  const keepPopover = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);
  const closePopoverNow = useCallback(() => {
    if (showTimer.current) clearTimeout(showTimer.current);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setPopover(null);
  }, []);

  useEffect(() => {
    void Promise.resolve(useWorkspaceStore.persist.rehydrate()).then(() => setReady(true));
  }, []);

  const groups = useMemo(() => buildGroups(panes, activePaneId, max), [panes, activePaneId, max]);

  // The shell's own address: the first one it lands on (a deep link, a reload) is
  // opened as a tab and then parked, and anything it navigates to later (a button that
  // calls router.push) is opened the same way.
  const landed = useRef(false);
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    if (!ready) return;
    const store = useWorkspaceStore.getState();
    const firstLanding = !landed.current;
    landed.current = true;
    if (firstLanding && pathname === "/notes" && !search && store.panes.some((p) => p.tabs.length > 0)) {
      // Opening the installed app lands on the start page: that means "pick up where I was",
      // not "add another tab" — the restored tabs (and the one that was active) stay as they are.
      window.history.replaceState(null, "", PARKED_PATH);
    } else if (pathname !== PARKED_PATH && isTabRoute(pathname)) {
      store.open(pathname + (search ? `?${search}` : ""), { max });
      window.history.replaceState(null, "", PARKED_PATH);
    } else if (useWorkspaceStore.getState().panes.length === 0) {
      store.open("/notes", { max });
    }
    // `max` only matters for "beside" opens; a re-run for it would reopen nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pathname, search]);

  // Settings, the trash and the study library replace the workspace on screen; opening a tab
  // from one of them has to bring the workspace back.
  const showWorkspace = useCallback(() => {
    if (!showsWorkspace(window.location.pathname)) router.push(PARKED_PATH);
  }, [router]);

  // Links in the shell (sidebar, menus) open tabs instead of navigating the shell;
  // Ctrl/Cmd-click opens a new one even if the page is already open.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || !isTabRoute(url.pathname)) return;
      event.preventDefault();
      event.stopPropagation();
      // "Início" from settings/trash/library is just "take me back": the tabs are still there.
      if (url.pathname === "/notes" && !url.search && !showsWorkspace(window.location.pathname) && useWorkspaceStore.getState().panes.some((p) => p.tabs.length > 0)) {
        showWorkspace();
        return;
      }
      useWorkspaceStore.getState().open(url.pathname + url.search, { newTab: event.ctrlKey || event.metaKey, max });
      showWorkspace();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [max, showWorkspace]);

  // What the tabs' pages tell us (see components/workspace/frame-bridge.tsx).
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; href?: string; title?: string; beside?: boolean } | null;
      if (!data?.type?.startsWith("workspace:")) return;
      const store = useWorkspaceStore.getState();

      if (data.type === "workspace:open" && data.href) {
        store.open(data.href, { beside: data.beside, max });
        showWorkspace();
        return;
      }
      if (data.type === "workspace:navigate" && data.href && isShellRoute(data.href.split(/[?#]/)[0])) {
        router.push(data.href);
        return;
      }
      let tabId: string | null = null;
      for (const [id, frame] of frames.current) if (frame.contentWindow === event.source) tabId = id;
      if (!tabId) return;

      if (data.type === "workspace:ready") setLoaded((s) => (s.has(tabId!) ? s : new Set(s).add(tabId!)));
      else if (data.type === "workspace:focus") store.activate(tabId);
      else if (data.type === "workspace:location" && data.href) store.report(tabId, { href: data.href, title: data.title });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [max, router, showWorkspace]);

  // "Abrir ao lado" from the docks (a note or chat pinned beside the page) opens a column instead.
  const dockedNote = useNoteDockStore((s) => s.item);
  useEffect(() => {
    if (!dockedNote) return;
    useWorkspaceStore.getState().open(dockedNote.href, { beside: true, max });
    useNoteDockStore.getState().close();
    showWorkspace();
  }, [dockedNote, max, showWorkspace]);
  const dockedChat = useChatDockStore((s) => s.conversationId);
  useEffect(() => {
    if (!dockedChat) return;
    useWorkspaceStore.getState().open(`/chats/${dockedChat}`, { beside: true, max });
    useChatDockStore.getState().close();
    showWorkspace();
  }, [dockedChat, max, showWorkspace]);

  // Which frames are loaded: the visible tabs, then the ones used most recently this session.
  const [sessionStart] = useState(() => Date.now());
  const live = useMemo(() => {
    const visible = new Set(groups.map((g) => g.activeId).filter((id): id is string => !!id));
    const recent = panes
      .flatMap((p) => p.tabs)
      .filter((t) => !visible.has(t.id) && (t.touchedAt ?? 0) >= sessionStart)
      .sort((x, y) => (y.touchedAt ?? 0) - (x.touchedAt ?? 0))
      .slice(0, Math.max(0, MAX_LIVE_FRAMES - visible.size))
      .map((t) => t.id);
    return new Set([...visible, ...recent]);
  }, [groups, panes, sessionStart]);

  const notes = useNotesStore((s) => s.notes);
  const conversations = useChatStore((s) => s.conversations);
  const history = useNavigationHistoryStore((s) => s.entries);
  const sources = useMemo(() => ({ notes, conversations, history }), [notes, conversations, history]);
  const describe = useCallback(
    (tab: WorkspaceTab) => describeHref(tab.href, sources, tab.reportedTitle && cleanDocumentTitle(tab.reportedTitle)),
    [sources]
  );

  // The search box in the bar drives the page in the focused column (lists only). Each tab
  // keeps its own query; the box shows the focused tab's and forwards what is typed to its frame.
  const focused = groups.find((g) => g.active) ?? groups[0];
  const focusedTab = focused?.tabs.find((t) => t.id === focused.activeId);
  const searchPath = focusedTab ? pathOf(focusedTab.href) : null;
  const searchTabId = focusedTab && searchPath && SEARCH_PLACEHOLDERS[searchPath] ? focusedTab.id : null;
  const searchPlaceholder = searchPath ? (SEARCH_PLACEHOLDERS[searchPath] ?? null) : null;
  const searchMemory = useRef(new Map<string, { query: string; selectedTagIds: string[] }>());
  const searchTabRef = useRef<string | null>(null);
  const restoringSearch = useRef(false);
  useEffect(() => {
    searchTabRef.current = searchTabId;
    if (!searchTabId) return;
    restoringSearch.current = true;
    useSearchStore.setState(searchMemory.current.get(searchTabId) ?? { query: "", selectedTagIds: [] });
    restoringSearch.current = false;
  }, [searchTabId]);
  useEffect(
    () =>
      useSearchStore.subscribe((state) => {
        const id = searchTabRef.current;
        if (restoringSearch.current || !id) return;
        const value = { query: state.query, selectedTagIds: state.selectedTagIds };
        searchMemory.current.set(id, value);
        frames.current.get(id)?.contentWindow?.postMessage({ type: "workspace:search", ...value }, window.location.origin);
      }),
    []
  );

  const startDrag = (index: number, event: React.PointerEvent) => {
    event.preventDefault();
    const host = (event.currentTarget as HTMLElement).parentElement!;
    const els = [...host.querySelectorAll<HTMLElement>("[data-pane]")];
    const left = els[index - 1];
    const right = els[index];
    if (!left || !right) return;
    const a = groups[index - 1].pane;
    const b = groups[index].pane;
    const widthA = left.offsetWidth;
    const widthB = right.offsetWidth;
    const total = widthA + widthB;
    // Every column's share as drawn, so what is saved stays on one scale.
    const drawn = Object.fromEntries(groups.map((g, i) => [g.pane.id, Number(els[i].style.flexGrow)]));
    const sum = drawn[a.id] + drawn[b.id];
    const startX = event.clientX;
    host.dataset.dragging = "";
    let weights = drawn;
    const move = (e: PointerEvent) => {
      const dx = Math.max(-widthA + 240, Math.min(widthB - 240, e.clientX - startX));
      const wa = ((widthA + dx) / total) * sum;
      weights = { ...drawn, [a.id]: wa, [b.id]: sum - wa };
      left.style.flexGrow = String(wa);
      right.style.flexGrow = String(sum - wa);
    };
    const up = () => {
      delete host.dataset.dragging;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      useWorkspaceStore.getState().setWeights(weights);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!ready) return <WorkspaceSkeleton />;

  // The stored weights only mean something relative to each other: they are scaled to add
  // up to the number of columns, because flex-grow totalling less than 1 leaves space empty
  // (a column left alone after a resize would keep its half of the window).
  const totalWeight = groups.reduce((sum, g) => sum + g.pane.weight, 0);

  return (
    <div className="flex min-h-0 flex-1 data-[dragging]:select-none data-[dragging]:[&_iframe]:pointer-events-none">
      {groups.map((group, index) => (
        <PaneColumn
          key={group.pane.id}
          group={group}
          index={index}
          grow={(group.pane.weight * groups.length) / totalWeight}
          live={live}
          loaded={loaded}
          describe={describe}
          frames={frames}
          onDividerDown={startDrag}
          onTabEnter={openPopoverSoon}
          onTabLeave={closePopoverSoon}
          onCloseNow={closePopoverNow}
          max={max}
          searchPlaceholder={group.active ? searchPlaceholder : null}
        />
      ))}
      <TabLayoutPopover
        state={popover}
        groups={groups.map((g) => ({ paneId: g.pane.id, tabIds: g.tabs.map((t) => t.id) }))}
        max={max}
        paneCount={panes.length}
        titleOf={(id) => {
          const tab = panes.flatMap((p) => p.tabs).find((t) => t.id === id);
          return tab ? describe(tab).title : "";
        }}
        onClose={closePopoverNow}
        onEnter={keepPopover}
        onLeave={closePopoverSoon}
      />
    </div>
  );
}

function WorkspaceSkeleton() {
  return (
    <div aria-hidden className="flex flex-1 flex-col">
      <div className="flex h-10 items-end gap-1 border-b border-border bg-surface px-2">
        <Skeleton className="h-8 w-36 rounded-t-md" />
        <Skeleton className="h-8 w-28 rounded-t-md" />
      </div>
    </div>
  );
}

function PaneColumn({
  group,
  index,
  grow,
  live,
  loaded,
  describe,
  frames,
  onDividerDown,
  onTabEnter,
  onTabLeave,
  onCloseNow,
  max,
  searchPlaceholder,
}: {
  group: Group;
  index: number;
  /** The column's share of the width. */
  grow: number;
  /** Set on the focused column when its page is a searchable list: the search box shown in the bar. */
  searchPlaceholder: string | null;
  live: Set<string>;
  loaded: Set<string>;
  describe: (tab: WorkspaceTab) => { title: string; kind: TabKind };
  frames: React.MutableRefObject<Map<string, HTMLIFrameElement>>;
  onDividerDown: (index: number, event: React.PointerEvent) => void;
  onTabEnter: (state: PopoverState) => void;
  onTabLeave: () => void;
  onCloseNow: () => void;
  max: number;
}) {
  const { pane, tabs, activeId, active } = group;
  const store = useWorkspaceStore.getState;
  const enter = (tab: WorkspaceTab, element: HTMLElement) =>
    onTabEnter({ tabId: tab.id, paneId: pane.id, rect: element.getBoundingClientRect() });

  return (
    <>
      {index > 0 && (
        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={(e) => onDividerDown(index, e)}
          className="relative z-10 w-1.5 shrink-0 cursor-col-resize bg-border transition-colors before:absolute before:inset-y-0 before:-inset-x-1 hover:bg-primary"
        />
      )}
      <section
        data-pane
        style={{ flexGrow: grow }}
        onPointerDownCapture={() => store().focusPane(pane.id)}
        className="flex min-w-0 flex-1 basis-0 flex-col bg-background"
      >
        {/* One slim row: the tabs, then the search button (focused column, list pages) and the account
            (last column) — the pages' own headers hide those in a tab (see globals.css, `data-framed`).
            The underline is the bar's own border, so a hovered tab can't paint over it. */}
        <div
          className={cn(
            "flex h-9 shrink-0 items-stretch gap-1 border-b-2 bg-surface px-1",
            active ? "border-primary" : "border-border"
          )}
        >
          <div role="tablist" className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto no-scrollbar">
            {tabs.map((tab) => {
              const { title, kind } = describe(tab);
              const Icon = KIND_ICON[kind];
              const selected = tab.id === activeId;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={selected}
                  tabIndex={0}
                  onClick={() => {
                    onCloseNow();
                    store().activate(tab.id);
                  }}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && store().activate(tab.id)}
                  onMouseDown={(e) => e.button === 1 && (e.preventDefault(), store().close(tab.id))}
                  onMouseEnter={(e) => enter(tab, e.currentTarget)}
                  onMouseLeave={onTabLeave}
                  className={cn(
                    "group flex h-[26px] max-w-[10rem] min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-t-[5px] pr-1 pl-2 text-xs transition-colors",
                    selected
                      ? cn("font-medium text-primary-foreground", active ? "bg-primary" : "bg-primary/70")
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  )}
                >
                  <Icon className="size-3 shrink-0" />
                  <span className="truncate">{title}</span>
                  <button
                    type="button"
                    aria-label={`Fechar ${title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      store().close(tab.id);
                    }}
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded transition",
                      selected ? "opacity-80 hover:bg-primary-foreground/20 hover:opacity-100" : "opacity-60 hover:bg-foreground/10 hover:opacity-100"
                    )}
                  >
                    <X className="size-2.5" />
                  </button>
                </div>
              );
            })}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Nova aba"
              title="Nova aba — abre a pasta raiz"
              className="mb-0.5 ml-0.5 size-[22px] shrink-0 rounded-[5px]"
              onClick={() => store().open("/notes", { newTab: true, max })}
            >
              <Plus className="size-3.5" />
            </Button>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {searchPlaceholder && <SearchButton placeholder={searchPlaceholder} />}
          </div>
        </div>

        <div className="relative min-h-0 flex-1">
          {tabs.map((tab) => {
            const isActive = tab.id === activeId;
            if (!(live.has(tab.id) || isActive)) return null;
            return (
              <div key={tab.id} className={cn("absolute inset-0", !isActive && "hidden")}>
                <TabFrame tab={tab} title={describe(tab).title} frames={frames} />
                {!loaded.has(tab.id) && <FrameSkeleton />}
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}

/**
 * One tab's page. The address it loads is read once, when the frame mounts (the tab's
 * current `href`, so a frame rebuilt after a move or an unload comes back where the
 * page was); the page navigating on its own never changes the `src`, which would reload it.
 */
function TabFrame({
  tab,
  title,
  frames,
}: {
  tab: WorkspaceTab;
  title: string;
  frames: React.MutableRefObject<Map<string, HTMLIFrameElement>>;
}) {
  const [src] = useState(tab.href);
  return (
    <iframe
      ref={(el) => {
        if (el) frames.current.set(tab.id, el);
        else frames.current.delete(tab.id);
      }}
      src={src}
      title={title}
      className="size-full border-0"
    />
  );
}

function FrameSkeleton() {
  return (
    <div aria-hidden className="absolute inset-0 z-10 flex flex-col bg-background">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
        <Skeleton className="h-7 w-16 rounded-md" />
        <div className="ml-auto flex gap-2">
          <Skeleton className="size-7 rounded-md" />
          <Skeleton className="size-7 rounded-md" />
        </div>
      </div>
      <div className="flex flex-col gap-3 px-6 pt-8">
        <Skeleton className="h-8 w-3/4 rounded-md" />
        {[100, 94, 88, 97, 70].map((w, i) => (
          <Skeleton key={i} className="h-3.5 rounded-md" style={{ width: `${w}%` }} />
        ))}
      </div>
    </div>
  );
}

