"use client";

import { useState } from "react";
import { ExternalLink, Maximize2, Minimize2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { parseNotePreview } from "@/lib/note-preview";
import type { Note } from "@/lib/store/notes-store";
import { JwpubSidePanel } from "./jwpub-side-panel";
import { RsvpButton } from "@/components/content/rsvp-button";

interface NoteLinkSurfaceProps {
  open: boolean;
  /** `null` when the note was deleted (or hasn't synced to this device) after the reference was made. */
  note: Pick<Note, "title" | "body"> | null;
  /** The title baked into the chip itself — shown as the panel title even before/instead of `note` resolving, since a note reference never re-fetches a fresh title from a server. */
  fallbackTitle: string;
  /** Omitted for a note the user can only read here (the owner's, mentioned in a shared note). */
  onOpen?: () => void;
  onClose: () => void;
}

/**
 * Same side-panel-on-desktop/Vault-on-mobile shell as the other "@" reference
 * surfaces — opened by clicking a note-to-note reference chip. Reuses
 * parseNotePreview (the same excerpt logic note cards on /notes already use)
 * rather than rendering the full body, since the point is a quick peek before
 * deciding to jump over.
 */
export function NoteLinkSurface({ open, note, fallbackTitle, onOpen, onClose }: NoteLinkSurfaceProps) {
  const preview = note ? parseNotePreview(note.body) : null;
  const [expanded, setExpanded] = useState(false);
  // Back to the short preview whenever the panel closes (adjust-state-during-render).
  if (!open && expanded) setExpanded(false);

  const iconButton = "shrink-0 rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground";

  return (
    <JwpubSidePanel
      open={open}
      title={note?.title || fallbackTitle || "Nota"}
      onClose={onClose}
      headerActions={
        <>
          {note && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? "Mostrar prévia" : "Mostrar nota completa aqui"}
              title={expanded ? "Mostrar prévia" : "Mostrar nota completa aqui"}
              aria-pressed={expanded}
              className={cn(iconButton, expanded && "bg-secondary text-foreground")}
            >
              {expanded ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </button>
          )}
          {note && onOpen && (
            <button
              type="button"
              onClick={onOpen}
              aria-label="Abrir nota"
              title="Abrir nota"
              className={iconButton}
            >
              <ExternalLink className="size-4" />
            </button>
          )}
          <RsvpButton size="sm" title={note?.title || fallbackTitle || "Nota"} html={note?.body} />
        </>
      }
    >
      {!note ? (
        <p className="text-[13.5px] text-muted-foreground">
          Essa nota não foi encontrada — pode ter sido excluída.
        </p>
      ) : (
        <div className="flex flex-col gap-3" data-zoomable-images>
          {!onOpen && (
            <p className="text-[12px] text-muted-foreground">Nota de quem compartilhou com você · só leitura</p>
          )}
          {expanded ? (
            // Tiptap-schema HTML, same trust level the editor and card previews already render it at.
            <div
              className="text-[13.5px] leading-relaxed text-foreground/90 [&_img]:max-w-full [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5"
              dangerouslySetInnerHTML={{ __html: note.body }}
            />
          ) : (
            <>
          {preview?.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- a preview thumbnail, same treatment note-card.tsx already gives it
            <img src={preview.imageUrl} alt="" className="max-w-full" />
          )}
          {preview?.checklist ? (
            <ul className="flex flex-col gap-1.5 text-[13.5px]">
              {preview.checklist.map((item, index) => (
                <li
                  key={index}
                  className={item.checked ? "text-muted-foreground line-through" : "text-foreground/90"}
                >
                  {item.text}
                </li>
              ))}
              {preview.checklistRemaining ? (
                <li className="text-muted-foreground">+{preview.checklistRemaining} mais</li>
              ) : null}
            </ul>
          ) : preview?.html ? (
            <div
              className="text-[13.5px] leading-relaxed text-foreground/90"
              dangerouslySetInnerHTML={{ __html: preview.html }}
            />
          ) : (
            <p className="text-[13.5px] text-muted-foreground">Nota vazia.</p>
          )}
            </>
          )}
        </div>
      )}
    </JwpubSidePanel>
  );
}
