import { Sidebar } from "@/components/layout/sidebar";
import { AssistantSurface } from "@/components/assistant/assistant-surface";
import { SidePanelStackProvider } from "@/components/content/side-panel-stack";
import { FloatingWindowsHost } from "@/components/content/floating-windows-host";
import { StoreHydration } from "@/components/providers/store-hydration";
import { DockedChat } from "@/components/chat/docked-chat";
import { DockedNote } from "@/components/note/docked-note";
import { ChatHydration } from "@/components/chat/chat-hydration";
import { LockProvider } from "@/components/lock/lock-provider";
import { PublicationConflictHost } from "@/components/content/publication-conflict-host";
import { AppFrame } from "@/components/workspace/app-frame";

// Deliberately synchronous and fetch-free: notes, folders, chats and
// preferences load client-side (StoreHydration / ChatHydration). Awaiting them
// here made the whole (app) subtree dynamic, so it couldn't be shown offline.
//
// <AppFrame> decides what surrounds the routed page: on desktop the workspace
// (tabs, each a frame of this same layout, page only); on a phone the usual
// sidebar + page. Inside a tab the sidebar and docks are left out.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    // SidePanelStackProvider renders no DOM of its own — it only lets every
    // JwpubSidePanel under it share one desktop sidebar slot (stacking with a
    // back button) instead of opening side by side.
    <SidePanelStackProvider>
      <div className="flex min-h-dvh w-full">
        <StoreHydration />
        <ChatHydration />
        <LockProvider />
        <PublicationConflictHost />
        <AppFrame
          sidebar={<Sidebar />}
          docks={
            <>
              <DockedNote />
              <DockedChat />
            </>
          }
          assistant={<AssistantSurface />}
        >
          {children}
        </AppFrame>
        <FloatingWindowsHost />
      </div>
    </SidePanelStackProvider>
  );
}
