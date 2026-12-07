import { Suspense } from "react";
import { SidePanelStackProvider } from "@/components/content/side-panel-stack";
import { StoreHydration } from "@/components/providers/store-hydration";
import { LockProvider } from "@/components/lock/lock-provider";

/**
 * Chrome-free shell for screens framed by the side dock (components/note/docked-note.tsx):
 * no sidebar, no docks — just the stores a note or reader needs. Same-origin framing is
 * allowed for /embed/* only (next.config.ts).
 */
export default function EmbedLayout({ children }: { children: React.ReactNode }) {
  return (
    <SidePanelStackProvider>
      <div className="flex min-h-dvh w-full">
        <StoreHydration />
        <LockProvider />
        <div className="flex min-w-0 flex-1 flex-col">
          <Suspense>{children}</Suspense>
        </div>
      </div>
    </SidePanelStackProvider>
  );
}
