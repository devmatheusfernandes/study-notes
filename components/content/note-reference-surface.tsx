"use client";

import { getSharedLinkedNote } from "@/app/(app)/shares-actions";
import { getSharedReferenceContext } from "@/lib/notes/reference-resolver";
import { useEffect, useState } from "react";
import { referenceKey, type NoteReference } from "@/lib/notes/note-reference";
import { useHiddenNoteIds } from "@/lib/lock/use-hidden-ids";
import {
  cachedNoteReference,
  resolveNoteReference,
  type ResolvedReference,
} from "@/lib/notes/reference-resolver";
import { useNotesStore } from "@/lib/store/notes-store";
import { JwpubBibleSurface } from "./jwpub-bible-surface";
import { JwpubReferenceSurface } from "./jwpub-reference-surface";
import { JwpubExtractSurface } from "./jwpub-extract-surface";
import { useOpenPublicationSource } from "@/hooks/use-open-publication-source";
import { NoteVideoSurface } from "./note-video-surface";
import { NoteLinkSurface } from "./note-link-surface";
import { StrongSurface } from "./strong-surface";

interface NoteReferenceSurfaceProps {
  /** `null` closes the panel. */
  reference: NoteReference | null;
  onClose: () => void;
  /** Navigates to a linked note's own editor — called from the "note" surface's "Abrir nota" button. */
  onOpenNote: (noteId: string) => void;
}

const EMPTY: ResolvedReference = {
  verses: null,
  target: null,
  html: null,
  video: null,
  strong: null,
  extracts: null,
  unresolvedMepsDocumentId: null,
  unresolvedPid: null,
  unresolvedSnapshot: null,
  unresolvedQuery: null,
  error: null,
};

/**
 * Opens whatever reference the user clicked inside a note body, in the same
 * two surfaces the .jwpub reader already uses — `JwpubBibleSurface` for
 * scripture, `JwpubReferenceSurface` for a publication chapter — so a
 * reference behaves identically whether it was typed into a note or found
 * inside a publication.
 *
 * Resolution itself lives in lib/notes/reference-resolver.ts (cached and
 * de-duplicated there, and warmed on hover by rich-text-editor.tsx), so this
 * component only decides *which* panel is open and hands it the result.
 */
export function NoteReferenceSurface({ reference, onClose, onOpenNote }: NoteReferenceSurfaceProps) {
  const [resolved, setResolved] = useState<ResolvedReference>(EMPTY);
  const [isLoading, setIsLoading] = useState(false);
  const { openSource, surfaceProps: sourceSurfaceProps } = useOpenPublicationSource();

  // A linked note is already sitting in the offline-first store (see
  // note-editor.tsx's own comment on noteMentionOptions) — no fetch, no
  // loading state, just a live selector so a title edited elsewhere updates
  // the panel immediately.
  const hiddenNoteIds = useHiddenNoteIds();
  const linkedNoteRaw = useNotesStore((s) =>
    reference?.kind === "note" ? s.notes.find((n) => n.id === reference.noteId) : undefined
  );
  // A locked note is treated as if it weren't in the store: the surface falls back to its
  // "not available" state instead of showing the note's title or text.
  const ownLinkedNote = linkedNoteRaw && !hiddenNoteIds.has(linkedNoteRaw.id) ? linkedNoteRaw : undefined;

  // Inside a note shared WITH the user, a mentioned note is the owner's: read
  // it (read-only) through the shared note — the server checks it's cited there.
  const linkedId = reference?.kind === "note" ? reference.noteId : null;
  const [sharedLinked, setSharedLinked] = useState<{ id: string; title: string; body: string } | null>(null);
  useEffect(() => {
    const sharedNoteId = getSharedReferenceContext();
    if (!linkedId || linkedNoteRaw || !sharedNoteId) return;
    let cancelled = false;
    getSharedLinkedNote(sharedNoteId, linkedId)
      .then((res) => {
        if (!cancelled) setSharedLinked(res.note ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [linkedId, linkedNoteRaw]);
  const linkedNote = ownLinkedNote ?? (sharedLinked && sharedLinked.id === linkedId ? sharedLinked : undefined);

  // Keyed on the reference's identity, not the object: clicking the same chip
  // twice (or a re-render handing over an equal-but-new object) must not
  // refetch, while clicking a different one must.
  const key = reference ? referenceKey(reference) : null;

  // A reference that's already cached (opened before, or warmed by hover) is
  // applied *during render* rather than from the effect below — React's
  // documented "adjust state when a prop changes" pattern. That's what makes
  // a second open paint the text in the same commit that opens the panel,
  // with no skeleton frame in between.
  const cached = cachedNoteReference(reference);
  const [appliedKey, setAppliedKey] = useState<string | null>(null);
  if (cached && key !== null && appliedKey !== key) {
    setAppliedKey(key);
    setResolved(cached);
    setIsLoading(false);
  }

  useEffect(() => {
    if (!reference || reference.kind === "note") return;
    if (cachedNoteReference(reference)) return; // applied synchronously above

    let cancelled = false;
    // Deferred a tick rather than set synchronously in the effect body —
    // the same pattern the reader uses for its own load states. The previous
    // reference's content is cleared in the same go, so a slow fetch never
    // shows the *last* reference's text under the new one's title.
    queueMicrotask(() => {
      if (cancelled) return;
      setResolved(EMPTY);
      setIsLoading(true);
    });

    resolveNoteReference(reference)
      .then((next) => {
        if (cancelled) return;
        setAppliedKey(key);
        setResolved(next);
      })
      .catch(() => {
        if (cancelled) return;
        setResolved({ ...EMPTY, error: "Sem conexão para carregar esta referência." });
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // `reference` is intentionally not a dependency — `key` is its identity,
    // and depending on the object itself would refetch on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <>
      <JwpubBibleSurface
        open={reference?.kind === "bible" || reference?.kind === "verses"}
        verses={resolved.verses}
        error={resolved.error}
        isLoading={isLoading}
        onClose={onClose}
      />
      <JwpubReferenceSurface
        open={reference?.kind === "publication" || reference?.kind === "pubref"}
        target={resolved.target}
        html={resolved.html}
        error={resolved.error}
        isLoading={isLoading}
        unresolvedMepsDocumentId={resolved.unresolvedMepsDocumentId}
        unresolvedPid={resolved.unresolvedPid}
        unresolvedSnapshot={resolved.unresolvedSnapshot}
        unresolvedQuery={resolved.unresolvedQuery}
        onResolved={() => {
          // The download just made this citation resolvable — re-resolve it in place.
          if (reference?.kind !== "pubref") return;
          setResolved(EMPTY);
          setIsLoading(true);
          resolveNoteReference(reference)
            .then((next) => setResolved(next))
            .catch(() => setResolved({ ...EMPTY, error: "Sem conexão para carregar esta referência." }))
            .finally(() => setIsLoading(false));
        }}
        onClose={onClose}
      />
      <JwpubExtractSurface
        open={reference?.kind === "extract"}
        extracts={resolved.extracts ?? []}
        isLoading={isLoading}
        onClose={onClose}
        onOpenSource={openSource}
      />
      <JwpubReferenceSurface {...sourceSurfaceProps} />
      <NoteVideoSurface
        open={reference?.kind === "video"}
        video={resolved.video}
        error={resolved.error}
        isLoading={isLoading}
        onClose={onClose}
      />
      <StrongSurface
        open={reference?.kind === "strong"}
        entry={resolved.strong}
        error={resolved.error}
        isLoading={isLoading}
        onClose={onClose}
      />
      <NoteLinkSurface
        open={reference?.kind === "note"}
        note={linkedNote ?? null}
        fallbackTitle={reference?.kind === "note" ? reference.title : ""}
        // Only the user's own notes can be opened in the editor; a shared one is read here.
        onOpen={ownLinkedNote ? () => onOpenNote(ownLinkedNote.id) : undefined}
        onClose={onClose}
      />
    </>
  );
}
