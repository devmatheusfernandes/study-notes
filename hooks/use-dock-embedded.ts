"use client";

import { usePathname } from "next/navigation";

/**
 * Whether this screen is the one framed by the side dock (/embed/…). There its "Voltar" has nowhere
 * to go back to, so it reads "Fechar" and closes the dock instead.
 */
export function useDockEmbedded() {
  const embedded = usePathname().startsWith("/embed/");
  const closeDock = () => window.parent.postMessage({ type: "note-dock:close" }, window.location.origin);
  return { embedded, closeDock };
}
