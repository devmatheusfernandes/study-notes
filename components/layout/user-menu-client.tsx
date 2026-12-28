"use client";

import { useRouter } from "next/navigation";
import { LogOut, Settings, User } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { signOutAndWipeLocalData } from "@/lib/sign-out-client";

interface UserMenuClientProps {
  email?: string;
  /** A smaller avatar. */
  compact?: boolean;
  /** Where the menu opens relative to the avatar — "top" from the foot of the sidebar. */
  side?: "top" | "bottom" | "right";
  onNavigate?: () => void;
}

export function UserMenuClient({ email, compact, side, onNavigate }: UserMenuClientProps) {
  const router = useRouter();
  const initial = email?.[0]?.toUpperCase() ?? "?";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Menu do usuário"
          className={cn(
            "flex shrink-0 items-center justify-center rounded-full bg-primary font-heading text-primary-foreground",
            compact ? "size-7 text-xs" : "size-9 text-sm"
          )}
        >
          {initial}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={side ? "start" : "end"} side={side} className="min-w-56">
        <DropdownMenuLabel className="flex items-center gap-2 font-normal text-muted-foreground">
          <User className="size-3.5" />
          <span className="truncate">{email ?? "Minha conta"}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            onNavigate?.();
            router.push("/settings");
          }}
        >
          <Settings className="size-4" />
          Configurações
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void signOutAndWipeLocalData()}>
          <LogOut className="size-4" />
          Sair
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
