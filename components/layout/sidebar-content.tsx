"use client";

import Link from "next/link";
import { Book, BookText, FileText, PanelLeftClose, PanelLeftOpen, PanelRight, Settings, Trash2 } from "lucide-react";
import { useNavigationHistoryStore } from "@/lib/store/navigation-history-store";
import { useNoteDockStore } from "@/lib/store/note-dock-store";
import { useHiddenNoteIds } from "@/lib/lock/use-hidden-ids";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { SIDEBAR_NAV_ITEMS } from "./sidebar-nav-items";
import { usePendingSyncCount } from "@/lib/store/notes-store";
import { useFolderViewStore } from "@/lib/store/folder-view-store";
import { useDeviceStore, useIsMobile } from "@/hooks/ui/use-device";
import { ChatList } from "@/components/chat/chat-list";
import { useCurrentPathname } from "@/components/workspace/use-shell-mode";
import { InstallNudgeCard } from "./install-nudge-card";
import { UpdateNudgeCard } from "./update-nudge-card";
import { SyncStatusCard } from "./sync-status-card";

interface SidebarContentProps {
  collapsed?: boolean;
  onNavigate?: () => void;
  /** Only passed by the desktop `<aside>` — the mobile drawer has no collapsed state of its own, so it never renders this button. */
  onToggleCollapse?: () => void;
}

function NavLink({
  href,
  label,
  icon: Icon,
  badge,
  collapsed,
  active,
  onNavigate,
}: {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
  collapsed: boolean;
  active: boolean;
  onNavigate?: () => void;
}) {
  const link = (
    <Link
      href={href}
      onClick={() => {
        // "Início" means the root. The open folder lives in a store that outlives
        // the /notes screen, so coming back from a note or publication inside a
        // folder would otherwise reopen that folder.
        if (href === "/notes") useFolderViewStore.getState().setActiveFolder(null);
        onNavigate?.();
      }}
      className={cn(
        "flex items-center gap-2.5 rounded-md px-3 py-2 text-[13.5px] transition-colors",
        collapsed && "mx-auto size-10 justify-center rounded-md p-0",
        active
          ? "bg-primary/[0.18] font-semibold text-accent"
          : "text-foreground/70 hover:bg-secondary hover:text-foreground"
      )}
    >
      <Icon className="size-[18px] shrink-0" />
      {!collapsed && (
        <span className="flex flex-1 items-center justify-between gap-2 truncate">
          {label}
          {badge !== undefined && (
            <span className="font-mono text-[10.5px] text-muted-foreground">{badge}</span>
          )}
        </span>
      )}
    </Link>
  );

  if (!collapsed) return link;

  return (
    <Tooltip>
      <TooltipTrigger render={link} />
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

const RECENT_ICON = { note: FileText, publication: BookText, bible: Book } as const;

/** The last three notes, publications or Bible chapters opened — the history list, always at hand. */
function RecentOpened({ onNavigate }: { onNavigate?: () => void }) {
  const entries = useNavigationHistoryStore((s) => s.entries);
  const hidden = useHiddenNoteIds();
  const dock = useNoteDockStore((s) => s.dock);
  const dockedId = useNoteDockStore((s) => s.item?.id);
  const pathname = useCurrentPathname();
  const isMobile = useIsMobile();
  // One entry on phones — three pushed the trash and settings links off screen.
  const recent = entries.filter((e) => !hidden.has(e.id)).slice(0, isMobile ? 1 : 3);
  if (recent.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="px-1 font-mono text-[9.5px] font-medium tracking-[0.09em] text-muted-foreground">
        ABERTOS RECENTEMENTE
      </span>
      <div className="flex flex-col gap-0.5">
        {recent.map((entry) => {
          const Icon = RECENT_ICON[entry.type];
          const current = pathname === entry.href.split("?")[0];
          return (
            <div
              key={entry.id}
              className={cn(
                "group flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-foreground/[0.07]",
                dockedId === entry.id && "bg-primary/[0.12]"
              )}
            >
              <Link href={entry.href} onClick={onNavigate} className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground transition-colors group-hover:text-accent">
                  <Icon className="size-3.5" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span
                    className={cn(
                      "truncate text-[13px] font-medium text-foreground transition-colors group-hover:text-accent",
                      current && "text-accent"
                    )}
                  >
                    {entry.title}
                  </span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {entry.subtitle ?? (entry.type === "note" ? "Nota" : entry.type === "publication" ? "Publicação" : "Bíblia")}
                  </span>
                </span>
              </Link>
              {entry.type !== "bible" && (
                <button
                  type="button"
                  aria-label="Abrir na lateral"
                  title="Abrir na lateral"
                  onClick={() => dock({ id: entry.id, title: entry.title, href: entry.href })}
                  className="hidden shrink-0 rounded-md p-1 text-muted-foreground opacity-0 transition-all hover:text-accent group-hover:opacity-100 focus-visible:opacity-100 lg:inline-flex"
                >
                  <PanelRight className="size-4" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SidebarContent({ collapsed = false, onNavigate, onToggleCollapse }: SidebarContentProps) {
  const pathname = useCurrentPathname();
  const pendingCount = usePendingSyncCount();
  const isOnline = useDeviceStore((s) => s.isOnline);
  const isMobile = useIsMobile();

  const toggleButton = onToggleCollapse && (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expandir menu" : "Recolher menu"}
            className={cn(
              "shrink-0 rounded-md text-foreground/70 transition-colors hover:bg-secondary hover:text-foreground",
              // Matches NavLink's collapsed pill exactly (full-width, same
              // padding/icon size) so it reads as one more icon in the same
              // column instead of a smaller, oddly-spaced control of its own.
              collapsed ? "mx-auto flex size-10 items-center justify-center rounded-md" : "p-1.5"
            )}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-[18px]" />
            ) : (
              <PanelLeftClose className="size-4" />
            )}
          </button>
        }
      />
      <TooltipContent side={collapsed ? "right" : "bottom"}>
        {collapsed ? "Expandir menu" : "Recolher menu"}
      </TooltipContent>
    </Tooltip>
  );

  return (
    <TooltipProvider delay={200}>
      <div className="flex min-h-full flex-col gap-6">
        <div
          className={cn(
            "flex shrink-0 items-center gap-2.5 px-1",
            collapsed && "flex-col justify-center gap-1.5 px-0"
          )}
        >
          <div className="size-[22px] shrink-0 rounded-full bg-primary" />
          {!collapsed && (
            <span className="flex-1 truncate font-heading text-base tracking-tight">Study Notes</span>
          )}
          {toggleButton}
        </div>

        <nav className="flex flex-col gap-1">
          {SIDEBAR_NAV_ITEMS.map((item) => (
            <NavLink
              key={item.href}
              href={item.href}
              label={item.label}
              icon={item.icon}
              badge={item.badge}
              collapsed={collapsed}
              active={pathname === item.href || pathname.startsWith(`${item.href}/`)}
              onNavigate={onNavigate}
            />
          ))}
        </nav>

        {!collapsed && (
          <div className="flex flex-col gap-1.5">
            <span className="px-1 font-mono text-[9.5px] font-medium tracking-[0.09em] text-muted-foreground">
              CONVERSAS RECENTES
            </span>
            <ChatList compact maxItems={isMobile ? 1 : 3} onNavigate={onNavigate} />
          </div>
        )}

        {!collapsed && <RecentOpened onNavigate={onNavigate} />}

        <div className="mt-auto flex flex-col gap-3">
          {!collapsed && <SyncStatusCard isOnline={isOnline} pendingCount={pendingCount} />}
          {!collapsed && <UpdateNudgeCard />}
          {!collapsed && <InstallNudgeCard />}
          <NavLink
            href="/trash"
            label="Lixeira"
            icon={Trash2}
            collapsed={collapsed}
            active={pathname === "/trash" || pathname.startsWith("/trash/")}
            onNavigate={onNavigate}
          />
          <NavLink
            href="/settings"
            label="Configurações"
            icon={Settings}
            collapsed={collapsed}
            active={pathname === "/settings" || pathname.startsWith("/settings/")}
            onNavigate={onNavigate}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}
