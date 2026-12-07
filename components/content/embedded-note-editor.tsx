"use client";

import type { ComponentProps } from "react";
import { NoteEditor } from "./note-editor";

/** A note inside the side dock: "Voltar" asks the dock (the parent window) to close instead of navigating. */
export function EmbeddedNoteEditor(props: Omit<ComponentProps<typeof NoteEditor>, "onBack">) {
  return (
    <NoteEditor
      {...props}
      onBack={() => window.parent.postMessage({ type: "note-dock:close" }, window.location.origin)}
    />
  );
}
