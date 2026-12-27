"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useShellMode } from "./use-shell-mode";

/** Only phones ever render this (the desktop shows the workspace instead): send them to the notes. */
export function WorkspaceParked() {
  const mode = useShellMode();
  const router = useRouter();
  useEffect(() => {
    if (mode === "mobile") router.replace("/notes");
  }, [mode, router]);
  return null;
}
