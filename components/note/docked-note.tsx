"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { Maximize2, X } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useNoteDockStore } from "@/lib/store/note-dock-store";

const DOCK_WIDTH = 520;

/** Stands in for the framed screen until it has loaded: a header strip, a title and a few paragraphs. */
function DockSkeleton() {
  return (
    <div aria-hidden className="absolute inset-0 z-10 flex flex-col bg-background">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
        <Skeleton className="h-7 w-16 rounded-md" />
        <div className="ml-auto flex gap-2">
          <Skeleton className="size-7 rounded-md" />
          <Skeleton className="size-7 rounded-md" />
          <Skeleton className="size-7 rounded-md" />
        </div>
      </div>
      <div className="flex flex-col gap-3 px-6 pt-8">
        <Skeleton className="h-8 w-3/4 rounded-md" />
        <Skeleton className="mb-3 h-3.5 w-28 rounded-md" />
        {[100, 94, 88, 97, 70, 100, 90, 62].map((w, i) => (
          <Skeleton key={i} className="h-3.5 rounded-md" style={{ width: `${w}%` }} />
        ))}
      </div>
    </div>
  );
}

/**
 * A second note or publication pinned to the right edge, beside the page being read —
 * like the docked chat, but the content is the real screen, framed from /embed/notes/<id>
 * (same-origin, no app chrome) so it behaves exactly as it does full-size.
 *
 * Leaving the framed screen (its own "Voltar", a link that navigates away) closes the dock.
 * Desktop only (`lg`).
 */
export function DockedNote() {
  const router = useRouter();
  const item = useNoteDockStore((s) => s.item);
  const close = useNoteDockStore((s) => s.close);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const seenEmbedded = useRef(false);
  const [loadedHref, setLoadedHref] = useState<string | null>(null);

  useEffect(() => {
    seenEmbedded.current = false;
    if (!item) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin === window.location.origin && event.data?.type === "note-dock:close") close();
    };
    window.addEventListener("message", onMessage);
    // A client-side navigation inside the frame fires no load event, so its path is watched.
    const timer = setInterval(() => {
      try {
        const path = frameRef.current?.contentWindow?.location.pathname;
        if (!path) return;
        if (path.startsWith("/embed/")) seenEmbedded.current = true;
        else if (seenEmbedded.current && path !== "blank") close();
      } catch {
        /* not readable yet */
      }
    }, 300);
    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
    };
  }, [item, close]);

  return (
    <AnimatePresence initial={false}>
      {item && (
        <motion.aside
          key="docked-note"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: DOCK_WIDTH, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{ type: "spring", stiffness: 320, damping: 34 }}
          className="sticky top-0 hidden h-dvh shrink-0 overflow-hidden border-l border-border bg-background lg:block"
        >
          <div className="flex h-full flex-col" style={{ width: DOCK_WIDTH }}>
            <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-4">
              <h2 className="mr-auto min-w-0 truncate font-heading text-base">{item.title}</h2>
              <button
                type="button"
                onClick={() => {
                  const href = item.href;
                  close();
                  router.push(href);
                }}
                aria-label="Abrir em tela cheia"
                title="Abrir em tela cheia"
                className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
              >
                <Maximize2 className="size-4" />
              </button>
              <button
                type="button"
                onClick={close}
                aria-label="Fechar"
                title="Fechar"
                className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </header>
            <div className="relative min-h-0 flex-1">
              <iframe
                key={item.href}
                ref={frameRef}
                src={`/embed${item.href}`}
                title={item.title}
                onLoad={() => setLoadedHref(item.href)}
                className="size-full border-0"
              />
              {loadedHref !== item.href && <DockSkeleton />}
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
