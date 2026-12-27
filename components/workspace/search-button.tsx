"use client";

import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HeaderSearchInput } from "@/components/layout/header-search-input";
import { useSearchStore } from "@/lib/store/search-store";

/**
 * The page's search, folded into one icon in the workspace bar: it opens the search box
 * (with the tag filter) in a small panel under the button. A dot says something is being
 * filtered while the panel is closed.
 */
export function SearchButton({ placeholder }: { placeholder: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const filtering = useSearchStore((s) => s.query.trim() !== "" || s.selectedTagIds.length > 0);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Buscar"
        aria-expanded={open}
        title="Buscar"
        onClick={() => setOpen((o) => !o)}
        className="relative size-7 text-muted-foreground hover:text-foreground"
      >
        <Search className="size-4" />
        {filtering && <span className="absolute top-1 right-1 size-2 rounded-full bg-accent ring-2 ring-surface" />}
      </Button>
      {open && (
        <div className="absolute top-[calc(100%+6px)] right-0 z-40 flex w-72 rounded-2xl border border-border bg-popover p-2 shadow-[0_12px_36px_var(--shadow)]">
          <HeaderSearchInput placeholder={placeholder} autoFocus />
        </div>
      )}
    </div>
  );
}
