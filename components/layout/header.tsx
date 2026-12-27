import { SidebarToggleButton } from "./sidebar-toggle-button";
//import { HeaderActions } from "./header-actions";
import { HeaderSearchInput } from "./header-search-input";
import { UserMenu } from "./user-menu";
import { HistoryVaultButton } from "./history-vault-button";
//import { AssistantToggleButton } from "@/components/assistant/assistant-toggle-button";

interface HeaderProps {
  variant: "search" | "title";
  title?: string;
  searchPlaceholder?: string;
  /** Mobile-only button that opens the sidebar drawer. Sub-pages turn it off. */
  showSidebarToggle?: boolean;
  /** Content screens get the create-folder / upload actions; chat & settings don't. */
  //showActions?: boolean;
}

export function Header({
  variant,
  title,
  searchPlaceholder,
  showSidebarToggle = true,
}: HeaderProps) {
  return (
    <header data-header-search={variant === "search" ? "" : undefined} className="sticky top-0 z-20 flex min-h-14 items-center gap-2 border-b border-border bg-background/85 pt-[env(safe-area-inset-top)] backdrop-blur-md sm:gap-3 px-2">
      {showSidebarToggle && <SidebarToggleButton />}

      {variant === "search" ? (
        <HeaderSearchInput placeholder={searchPlaceholder} />
      ) : (
        <h1 className="min-w-0 flex-1 truncate font-heading text-lg tracking-tight">{title}</h1>
      )}

      <div className="ml-auto flex items-center gap-1 sm:gap-2">
        {/* {showActions && <HeaderActions />}
        < AssistantToggleButton /> */}
        <HistoryVaultButton />
        <UserMenu />
      </div>
    </header>
  );
}
