"use client";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface BibleTab {
  id: string;
  label: string;
}

/**
 * The strip under /bible's header — "Livros", the appendices, and the shared
 * publications (Perspicaz, Guia de Pesquisa), like the tabs across the top of
 * JW Library's own Bible. Which tabs exist is decided by the caller: the
 * publications are fixed for every Bible, the rest (appendices, and later an
 * introduction or index) vary with the translation being read.
 */
export function BibleTabs({ tabs, activeId, onSelect }: { tabs: BibleTab[]; activeId: string; onSelect: (id: string) => void }) {
  if (tabs.length <= 1) return null;
  return (
    <Tabs
      value={activeId}
      onValueChange={(value) => onSelect(String(value))}
      className="sticky top-14 z-10 border-b border-border bg-background/85 px-4 backdrop-blur-md sm:px-6"
    >
      <TabsList variant="line" className="h-11 w-full justify-start gap-1 overflow-x-auto">
        {tabs.map((tab) => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            className="flex-none px-3 font-mono text-[12px] uppercase tracking-[0.08em] data-active:text-accent"
          >
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
