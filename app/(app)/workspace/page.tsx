import type { Metadata } from "next";
import { WorkspaceParked } from "@/components/workspace/workspace-parked";

export const metadata: Metadata = {
  title: "Study Notes",
};

/**
 * Where the desktop shell parks its own address once it has handed it to a tab
 * (components/workspace/workspace.tsx), so a reload doesn't reopen a tab that was
 * closed. The workspace draws everything; on a phone this just goes to the notes.
 */
export default function WorkspacePage() {
  return <WorkspaceParked />;
}
