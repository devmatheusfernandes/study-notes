"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { Maximize2, X } from "lucide-react";
import { useNoteDockStore } from "@/lib/store/note-dock-store";

const DOCK_WIDTH = 520;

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
            <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-4">
              <h2 className="mr-auto min-w-0 truncate font-heading text-[14px]">{item.title}</h2>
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
            <iframe
              key={item.href}
              ref={frameRef}
              src={`/embed${item.href}`}
              title={item.title}
              className="min-h-0 w-full flex-1 border-0"
            />
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
