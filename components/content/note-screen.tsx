import { Suspense } from "react";
import { NoteEditor } from "@/components/content/note-editor";
import { JwpubReader } from "@/components/content/jwpub-reader";
import { PdfReader } from "@/components/content/pdf-reader";
import { getPublication } from "@/app/(app)/jwpub-actions";
import { getNoteLockState, getNoteRow } from "@/app/(app)/notes-actions";
import { EmbeddedNoteEditor } from "@/components/content/embedded-note-editor";
import { LockGate } from "@/components/lock/lock-gate";
import { getDrawing } from "@/app/(app)/drawing-actions";

/**
 * A note, publication or PDF by id — the body of /notes/[id], shared with the
 * side-dock's /embed/notes/[id] (the same screen without the app chrome).
 */
export async function NoteScreen({
  id,
  chapterParam,
  docParam,
  embedded = false,
}: {
  id: string;
  chapterParam?: string;
  docParam?: string;
  embedded?: boolean;
}) {

  const locked = await getNoteLockState(id);

  // An uploaded .jwpub gets the JwpubReader.
  const { publication, chapters, toc } = await getPublication(id);
  if (publication) {
    return (
      <LockGate noteId={id} initialLocked={locked}>
      <Suspense fallback={null}>
        <JwpubReader
          noteId={id}
          initialPublication={publication}
          initialChapters={chapters ?? []}
          initialToc={toc}
          initialChapterParam={chapterParam}
          initialDocParam={docParam}
        />
      </Suspense>
      </LockGate>
    );
  }

  // An uploaded PDF gets the PdfReader.
  const note = await getNoteRow(id);
  if (note && (note.type === "pdf" || note.storagePath?.toLowerCase().endsWith(".pdf"))) {
    // Handwriting over the pages lives in the same table as a note's own ink.
    const pdfInk = await getDrawing(id);
    return (
      <LockGate noteId={id} initialLocked={locked}>
        <PdfReader noteId={id} initialNote={note} initialDrawing={pdfInk} />
      </LockGate>
    );
  }

  // Any note can carry a handwriting layer and a recording over its text, so
  // this is fetched for every note rather than gated on a note "type".
  const drawing = await getDrawing(id);

  return (
    <LockGate noteId={id} initialLocked={locked}>
      {embedded ? (
        <EmbeddedNoteEditor noteId={id} initialNote={note} initialDrawing={drawing} />
      ) : (
        <NoteEditor noteId={id} initialNote={note} initialDrawing={drawing} />
      )}
    </LockGate>
  );
}

