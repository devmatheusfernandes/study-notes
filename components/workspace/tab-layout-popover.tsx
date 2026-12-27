"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { cn } from "@/lib/utils";

export interface PopoverState {
  tabId: string;
  paneId: string;
  rect: DOMRect;
}

/** A little row of columns, one of them filled: where the tab would go. */
function Glyph({ columns, filled, current }: { columns: number; filled: number; current?: number }) {
  return (
    <span aria-hidden className="flex h-[26px] w-11 gap-0.5">
      {Array.from({ length: columns }, (_, i) => (
        <i
          key={i}
          className={cn(
            "flex-1 rounded-[3px] bg-foreground/15",
            i === filled && "bg-primary",
            i === current && "bg-transparent outline-[1.5px] -outline-offset-[1.5px] outline-dashed outline-muted-foreground"
          )}
        />
      ))}
    </span>
  );
}

/**
 * What appears when the pointer rests on a tab: move it to another column, put it
 * in a new one, or close it. Not a dialog — it never blocks the page, and leaves
 * when the pointer does.
 */
export function TabLayoutPopover({
  state,
  groups,
  max,
  paneCount,
  titleOf,
  onClose,
  onEnter,
  onLeave,
}: {
  state: PopoverState | null;
  /** The ids of the columns on screen, left to right. */
  groups: { paneId: string; tabIds: string[] }[];
  max: number;
  paneCount: number;
  titleOf: (tabId: string) => string;
  onClose: () => void;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(0);

  useLayoutEffect(() => {
    if (!state || !ref.current) return;
    const width = ref.current.offsetWidth;
    setLeft(Math.max(8, Math.min(window.innerWidth - width - 8, state.rect.left)));
  }, [state]);

  if (!state) return null;
  const store = useWorkspaceStore.getState;
  const columns = groups.length;
  const here = Math.max(0, groups.findIndex((g) => g.tabIds.includes(state.tabId)));
  const canSplit = paneCount < max;

  return (
    <div
      ref={ref}
      role="menu"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{ left, top: state.rect.bottom + 6 }}
      className="fixed z-40 min-w-60 rounded-2xl border border-border bg-popover p-3 shadow-[0_12px_36px_var(--shadow)]"
    >
      <p className="mb-2 truncate font-mono text-[10.5px] tracking-wider text-muted-foreground uppercase">
        Layout · {titleOf(state.tabId)}
      </p>
      <div className="flex flex-wrap gap-2">
        {groups.map((g, i) =>
          i === here ? null : (
            <Button
              key={g.paneId}
              type="button"
              variant="ghost"
              animation="none"
              onClick={() => {
                store().moveToPane(state.tabId, g.paneId);
                onClose();
              }}
              className="h-auto min-w-16 flex-col gap-1.5 rounded-xl border-border px-2 pt-2 pb-1.5 font-mono text-[10.5px] font-normal text-muted-foreground hover:text-foreground"
            >
              <Glyph columns={columns} filled={i} current={here} />
              Coluna {i + 1}
            </Button>
          )
        )}
        <Button
          type="button"
          variant="ghost"
          animation="none"
          disabled={!canSplit}
          onClick={() => {
            store().splitRight(state.tabId, max);
            onClose();
          }}
          className="h-auto min-w-16 flex-col gap-1.5 rounded-xl border-border px-2 pt-2 pb-1.5 font-mono text-[10.5px] font-normal text-muted-foreground hover:text-foreground"
        >
          <Glyph columns={columns + 1} filled={here + 1} />
          Dividir →
        </Button>
      </div>
      {!canSplit && (
        <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
          Esta largura comporta no máximo {max} {max === 1 ? "coluna" : "colunas"}.
          {max < 3 && " Alargue a janela para dividir mais."}
        </p>
      )}
      <div className="-mx-3 my-2.5 border-t border-border" />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        animation="none"
        onClick={() => {
          store().closeOthers(state.tabId);
          onClose();
        }}
        className="w-full justify-start rounded-lg font-normal text-muted-foreground hover:text-foreground"
      >
        Fechar outras abas da coluna
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        animation="none"
        onClick={() => {
          store().close(state.tabId);
          onClose();
        }}
        className="w-full justify-start rounded-lg font-normal text-muted-foreground hover:text-foreground"
      >
        Fechar aba
      </Button>
    </div>
  );
}
