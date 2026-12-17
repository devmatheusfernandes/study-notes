"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import { ChevronLeft, House } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { hapticTap } from "@/lib/haptics";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { notify } from "@/components/ui/toaster";
import { NoteCard } from "./note-card";
import { FolderCard } from "./folder-card";
import { useNotesStore, selectByStatus, type Note, type NoteStatus } from "@/lib/store/notes-store";
import { usePreferencesStore } from "@/lib/store/preferences-store";
import { useFolderViewStore } from "@/lib/store/folder-view-store";
import { useSelectionStore } from "@/lib/store/selection-store";
import { useSearchStore } from "@/lib/store/search-store";
import { matchesSearch } from "@/lib/search";
import { useHydrated } from "@/components/providers/store-hydration";
import { NotesCollectionSkeleton } from "@/components/content/notes-collection-skeleton";
import { FileDropZone } from "./file-drop-zone";
import { TagPickerVault } from "./tag-picker-vault";
import { FolderPickerVault } from "./folder-picker-vault";
import { useFileUpload } from "@/hooks/use-file-upload";
import { getFileUrl } from "@/app/(app)/files-actions";
import { searchJwpubContent, type JwpubSearchMatch } from "@/app/(app)/jwpub-actions";
import { extractMatchSnippet, type MatchSnippet } from "@/lib/note-preview";
import {
  NOTE_DRAG_MIME,
  hasDraggedFolderId,
  hasDraggedNoteIds,
  readDraggedFolderId,
  readDraggedNoteIds,
} from "@/lib/note-drag";
import { useHiddenFolderIds, useHiddenNoteIds } from "@/lib/lock/use-hidden-ids";
import { lockItem, unlockItem } from "@/lib/lock/toggle-lock";
import { useLockStore } from "@/lib/store/lock-store";
import { lockedFolderIds, lockedNoteIds } from "@/lib/lock/locked";
import { SegmentedPills } from "@/components/ui/segmented-pills";
import { useSharedStore } from "@/lib/store/shared-store";
import { ownSharedNoteIds } from "@/lib/collab/shared-ids";
import { ShareVault } from "./share-vault";
import { SharedWithMe } from "./shared-with-me";

interface NotesCollectionProps {
  status: NoteStatus;
  emptyIcon: ReactNode;
  emptyTitle: string;
  emptyDescription: string;
  /** Folders only make sense on the main content screen. */
  showFolders?: boolean;
}

export function NotesCollection({
  status,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  showFolders = false,
}: NotesCollectionProps) {
  const router = useRouter();
  const hydrated = useHydrated();
  const activeFolder = useFolderViewStore((s) => s.activeFolderId);
  const setActiveFolder = useFolderViewStore((s) => s.setActiveFolder);
  const searchParams = useSearchParams();

  const selectedIds = useSelectionStore((s) => s.selectedIds);
  const isSelected = useSelectionStore((s) => s.isSelected);
  const toggleSelect = useSelectionStore((s) => s.toggle);
  const clearSelection = useSelectionStore((s) => s.clear);
  const setVisibleIds = useSelectionStore((s) => s.setVisibleIds);
  const selectionMode = selectedIds.length > 0;

  // Folder scoping only applies to the main content screen — landing on
  // archived/trash drops back to the root. (Deliberately no unmount cleanup
  // here anymore: the folder now lives in the URL, so leaving /notes and
  // coming back to the same `?folder=` should reopen it, not reset it — and
  // an unconditional reset-on-unmount also fired spuriously under React
  // Strict Mode's dev-only mount→cleanup→remount cycle, wiping out a
  // just-adopted deep link before it ever rendered.)
  useEffect(() => {
    if (!showFolders) setActiveFolder(null);
  }, [showFolders, setActiveFolder]);

  // Mirrors the open folder into `?folder=<id>` so it's deep-linkable and the
  // browser's back/forward buttons step through folder navigation — using
  // plain History APIs (not next/navigation's router) so drilling into a
  // folder never triggers a real Next.js navigation/remount of this screen.
  const suppressNextUrlPush = useRef(false);
  const didAdoptFromUrl = useRef(false);

  useEffect(() => {
    if (!showFolders || didAdoptFromUrl.current) return;
    didAdoptFromUrl.current = true;
    const folderParam = searchParams.get("folder");
    if (folderParam) {
      suppressNextUrlPush.current = true;
      setActiveFolder(folderParam);
    }
  }, [showFolders, searchParams, setActiveFolder]);

  useEffect(() => {
    if (!showFolders) return;
    if (suppressNextUrlPush.current) {
      suppressNextUrlPush.current = false;
      return;
    }
    const url = new URL(window.location.href);
    if (activeFolder) url.searchParams.set("folder", activeFolder);
    else url.searchParams.delete("folder");
    if (url.href === window.location.href) return;
    window.history.pushState(null, "", url);
  }, [activeFolder, showFolders]);

  useEffect(() => {
    if (!showFolders) return;
    function onPopState() {
      suppressNextUrlPush.current = true;
      setActiveFolder(new URLSearchParams(window.location.search).get("folder"));
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [showFolders, setActiveFolder]);

  // A selection shouldn't survive switching screens or drilling into a folder —
  // it'd otherwise silently apply to a completely different list of items.
  useEffect(() => {
    clearSelection();
    return () => clearSelection();
  }, [status, activeFolder, clearSelection]);

  // .jwlibrary backups aren't notes/files a user browses here — they're a
  // collection of many notes/highlights managed on their own /jwlibrary
  // screen (see components/settings/backups-card.tsx for where they live
  // instead). Excluded at the source so pinned/others, folder item counts,
  // and "select all" never see them.
  const allNotesIncludingBackups = useNotesStore((s) => s.notes);
  const notes = useMemo(
    () => allNotesIncludingBackups.filter((n) => n.type !== "jwlibrary"),
    [allNotesIncludingBackups]
  );
  const folders = useNotesStore((s) => s.folders);
  const tags = useNotesStore((s) => s.tags);
  // Locked notes/folders stay visible as masked cards (so the user can find and unlock
  // them) but never show a title, preview, or name until the session is unlocked.
  const hiddenNoteIds = useHiddenNoteIds();
  const hiddenFolderIds = useHiddenFolderIds();
  const requestUnlock = useLockStore((s) => s.requestUnlock);
  const setNoteLocked = useNotesStore((s) => s.setNoteLocked);
  const setFolderLocked = useNotesStore((s) => s.setFolderLocked);
  const [manageTagsNoteId, setManageTagsNoteId] = useState<string | null>(null);
  const [moveFolderNoteId, setMoveFolderNoteId] = useState<string | null>(null);
  const [isBackDragOver, setIsBackDragOver] = useState(false);
  const [isHomeDragOver, setIsHomeDragOver] = useState(false);
  const renameFolder = useNotesStore((s) => s.renameFolder);
  const moveFolder = useNotesStore((s) => s.moveFolder);
  const [moveFolderId, setMoveFolderId] = useState<string | null>(null);
  const deleteFolder = useNotesStore((s) => s.deleteFolder);
  const bulkMoveNotes = useNotesStore((s) => s.bulkMoveNotes);
  const togglePin = useNotesStore((s) => s.togglePin);
  const archive = useNotesStore((s) => s.archive);
  const trash = useNotesStore((s) => s.trash);
  const restore = useNotesStore((s) => s.restore);
  const deletePermanently = useNotesStore((s) => s.deletePermanently);
  const toggleChecklistItem = useNotesStore((s) => s.toggleChecklistItem);
  const viewMode = usePreferencesStore((s) => s.viewMode);
  const { processDiscoveredItems } = useFileUpload();

  // "Pastas" (the user's own) vs "Compartilhado comigo" (other people's, see SharedWithMe).
  const [scope, setScope] = useState<"mine" | "shared">("mine");
  const pendingInvites = useSharedStore((s) => s.invites.length);
  const outgoingNoteIds = useSharedStore((s) => s.outgoingNoteIds);
  const outgoingFolderIds = useSharedStore((s) => s.outgoingFolderIds);
  const lockedNotes = useMemo(() => lockedNoteIds(notes, folders), [notes, folders]);
  const lockedFolders = useMemo(() => lockedFolderIds(folders), [folders]);
  const sharedNoteIds = useMemo(
    () => ownSharedNoteIds(notes, folders, outgoingNoteIds, outgoingFolderIds, lockedNotes),
    [notes, folders, outgoingNoteIds, outgoingFolderIds, lockedNotes]
  );
  const [shareTarget, setShareTarget] = useState<
    { kind: "note" | "folder"; id: string; name: string; locked: boolean } | null
  >(null);

  const isTrashed = status === "trashed";
  const query = useSearchStore((s) => s.query);
  const selectedTagIds = useSearchStore((s) => s.selectedTagIds);
  const isSearching = query.trim().length > 0;

  // The notes-page search bar otherwise only ever sees `note.title`/`body`
  // (matchesSearch below) — for a .jwpub note `body` is just an encrypted
  // file-size string, never the real publication text, so a word that only
  // appears inside a publication's chapters/footnotes would silently never
  // match. This debounced, best-effort lookup (see searchJwpubContent) fills
  // that gap; a stale/failed/offline response just leaves it empty rather
  // than surfacing an error, since the title/body match above still works.
  const [jwpubMatches, setJwpubMatches] = useState<Map<string, JwpubSearchMatch>>(new Map());
  const jwpubSearchSeq = useRef(0);
  useEffect(() => {
    const trimmed = query.trim();
    const seq = ++jwpubSearchSeq.current;
    // Short queries resolve on the next tick rather than synchronously in the
    // effect body (React flags setState-during-effect as a footgun even when
    // the value can't actually cascade here) — the delay is imperceptible.
    const timeout = setTimeout(() => {
      if (jwpubSearchSeq.current !== seq) return;
      if (trimmed.length < 2) {
        setJwpubMatches(new Map());
        return;
      }
      searchJwpubContent(trimmed)
        .then(({ matches }) => {
          if (jwpubSearchSeq.current === seq) setJwpubMatches(new Map(matches.map((m) => [m.noteId, m])));
        })
        .catch(() => {});
    }, trimmed.length < 2 ? 0 : 300);
    return () => clearTimeout(timeout);
  }, [query]);

  // A search should find a note no matter which folder it's tucked into —
  // scoping to `activeFolder` only makes sense while just browsing.
  const { pinned: allPinned, others: allOthers } = selectByStatus(
    notes,
    status,
    showFolders && !isSearching ? { folderId: activeFolder } : undefined
  );
  const matchesNote = (note: Note) =>
    // A locked note can be found by its title (which stays visible so it can be told apart),
    // but never by what's inside it.
    (hiddenNoteIds.has(note.id)
      ? matchesSearch(query, note.title)
      : matchesSearch(query, note.title, note.body) || jwpubMatches.has(note.id)) &&
    (selectedTagIds.length === 0 || selectedTagIds.some((id) => note.tagIds.includes(id)));
  const pinned = allPinned.filter(matchesNote);
  const others = allOthers.filter(matchesNote);
  const hasNoNotes = pinned.length === 0 && others.length === 0;

  // What to show on a card in place of its normal excerpt while searching —
  // the context around where the term actually is, not just whatever the
  // note happens to open with. A jwpub match already carries its own
  // (server-computed, since the real text lives in jwpub_chapters/footnotes)
  // snippet; a regular note's is computed here from its already-loaded body.
  function getSearchSnippet(note: Note): MatchSnippet | undefined {
    if (!isSearching) return undefined;
    const jwpubMatch = jwpubMatches.get(note.id);
    if (jwpubMatch) return jwpubMatch;
    return extractMatchSnippet(note.body ?? "", query) ?? undefined;
  }

  // Keeps the selection store's notion of "all" matched to what's actually on
  // screen, so "Selecionar todas" is correct after filtering/folder changes.
  useEffect(() => {
    setVisibleIds([...pinned, ...others].map((n) => n.id));
  }, [pinned, others, setVisibleIds]);

  const openFolder = folders.find((f) => f.id === activeFolder);
  // Reaching a locked folder any way other than clicking its card (a `?folder=` link, back/forward) still asks first.
  const openFolderHidden = !!activeFolder && hiddenFolderIds.has(activeFolder);
  const openFolderParent = openFolder?.parentId ?? null;
  useEffect(() => {
    if (!openFolderHidden) return;
    void requestUnlock().then((ok) => {
      if (!ok) setActiveFolder(openFolderParent);
    });
  }, [openFolderHidden, openFolderParent, requestUnlock, setActiveFolder]);
  // Subfolders of whatever level we're currently browsing (root, or the open folder).
  const childFolders = (
    showFolders ? folders.filter((f) => (f.parentId ?? null) === (activeFolder ?? null)) : []
  ).filter((f) => matchesSearch(query, f.name));
  const foldersVisible = childFolders.length > 0;
  // A screen showing folders isn't empty, even with no notes beside them —
  // the "vazio" notice is only for when there's truly nothing to show.
  const isEmpty = hasNoNotes && !foldersVisible;

  // While searching, carries the term (and, for a jwpub chapter match, which
  // chapter) into the note's URL — the same `?doc=` + `?text=` convention
  // chat-message.tsx already uses to jump a source citation straight to its
  // spot, reused here so opening a search result does the same instead of
  // just landing on the note's first line/chapter.
  function searchParamsFor(note: Note): string {
    if (!isSearching) return "";
    const params = new URLSearchParams();
    const jwpubMatch = jwpubMatches.get(note.id);
    if (jwpubMatch?.documentId != null) params.set("doc", String(jwpubMatch.documentId));
    params.set("text", query.trim());
    return `?${params.toString()}`;
  }

  async function openNote(note: Note) {
    if (note.processing) return;
    if (hiddenNoteIds.has(note.id) && !(await requestUnlock())) return; // still uploading/ingesting — NoteCard already blocks the click, this is belt-and-suspenders.
    if (!note.storagePath) {
      // Text notes (and legacy seed/demo file cards with no real upload) use the editor.
      router.push(`/notes/${note.id}${searchParamsFor(note)}`);
      return;
    }

    // Publications and PDFs are read in-app rather than downloaded — the route itself
    // decides between the respective reader and the editor.
    if (note.type === "jwpub" || note.type === "pdf") {
      router.push(`/notes/${note.id}${searchParamsFor(note)}`);
      return;
    }

    // A backup isn't "one document to open" — it's a collection of many
    // notes/highlights, browsed on the dedicated management page instead.
    if (note.type === "jwlibrary") {
      router.push("/jwlibrary");
      return;
    }

    // Open the tab synchronously, on the click itself, so browsers don't treat
    // the later redirect as an unrequested popup once the signed URL resolves.
    const tab = window.open("", "_blank");
    const { url, error } = await getFileUrl(note.storagePath);
    if (error || !url) {
      tab?.close();
      notify.error("Não foi possível abrir o arquivo", error);
      return;
    }
    if (tab) tab.location.href = url;
    else window.open(url, "_blank", "noopener,noreferrer");
  }

  // Drags either just this card, or — if it's part of the active selection —
  // every selected card at once, so multi-select drag-to-move works for free.
  function handleNoteDragStart(event: React.DragEvent, note: Note) {
    const ids = selectionMode && isSelected(note.id) ? selectedIds : [note.id];
    event.dataTransfer.setData(NOTE_DRAG_MIME, JSON.stringify(ids));
    event.dataTransfer.effectAllowed = "move";
  }

  const renderCard = (note: Note) => {
    // A temp id (no server row yet) can't be pinned/archived/tagged/deleted —
    // see addOptimisticFile in the store. Once resolved to a real id the row
    // exists even if still `processing` (e.g. a .jwpub still being ingested),
    // so only the open-to-read action stays gated at that point.
    const isOptimistic = note.id.startsWith("optimistic:");

    const masked = hiddenNoteIds.has(note.id);

    return (
      <NoteCard
        key={note.clientKey ?? note.id}
        id={note.id}
        type={note.type}
        title={note.title}
        body={masked ? "" : note.body}
        masked={masked}
        lockedDirectly={note.locked === true}
        onToggleLock={
          isOptimistic
            ? undefined
            : () =>
                void (note.locked
                  ? unlockItem(() => setNoteLocked(note.id, false))
                  : lockItem(() => setNoteLocked(note.id, true)))
        }
        meta={note.meta}
        syncStatus={note.syncStatus}
        vectorStatus={note.vectorStatus}
        processing={note.processing}
        uploadProgress={note.uploadProgress}
        pinned={note.pinned}
        variant={viewMode}
        permanentDelete={isTrashed}
        selectionMode={selectionMode}
        selected={isSelected(note.id)}
        tags={!masked && note.tagIds.length > 0 ? tags.filter((t) => note.tagIds.includes(t.id)) : undefined}
        searchSnippet={masked ? undefined : getSearchSnippet(note)}
        onToggleSelect={isOptimistic ? undefined : (id) => { hapticTap(); toggleSelect(id); }}
        onOpen={() => void openNote(note)}
        onTogglePin={!isOptimistic && status === "active" ? () => togglePin(note.id) : undefined}
        onArchive={!isOptimistic && status === "active" ? () => archive(note.id) : undefined}
        onRestore={!isOptimistic && status !== "active" ? () => restore(note.id) : undefined}
        onDelete={isOptimistic ? undefined : isTrashed ? () => deletePermanently(note.id) : () => trash(note.id)}
        onManageTags={isOptimistic ? undefined : () => setManageTagsNoteId(note.id)}
        onMoveToFolder={isOptimistic || !showFolders ? undefined : () => setMoveFolderNoteId(note.id)}
        // A shared note's text lives in its collaborative document; ticking a box
        // here would overwrite it from a stale copy — open the note instead.
        onToggleChecklistItem={masked || sharedNoteIds.has(note.id) ? undefined : (index) => { hapticTap(); toggleChecklistItem(note.id, index); }}
        onDragStart={isOptimistic || !showFolders ? undefined : (e) => handleNoteDragStart(e, note)}
        shared={!masked && sharedNoteIds.has(note.id)}
        onShare={
          isOptimistic || note.type !== "nota" || status !== "active"
            ? undefined
            : () =>
                setShareTarget({ kind: "note", id: note.id, name: note.title, locked: lockedNotes.has(note.id) })
        }
      />
    );
  };

  const itemsSection = (label: string, items: Note[]) => {
    if (items.length === 0) return null;

    if (viewMode === "list") {
      return (
        <section className="flex flex-col gap-3">
          <span className="font-mono text-[10.5px] font-medium tracking-[0.1em] text-muted-foreground">
            {label}
          </span>
          <div className="flex flex-col gap-2">
            {items.map((note) => (
              <motion.div
                key={note.id}
                layout
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
              >
                {renderCard(note)}
              </motion.div>
            ))}
          </div>
        </section>
      );
    }

    // Single item in grid mode: expand to full width (100%) so single pinned/other notes fill the space nicely
    if (items.length === 1) {
      return (
        <section className="flex flex-col gap-3">
          <span className="font-mono text-[10.5px] font-medium tracking-[0.1em] text-muted-foreground">
            {label}
          </span>
          <div className="w-full">
            <motion.div
              key={items[0].id}
              layout
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: "easeOut" }}
            >
              {renderCard(items[0])}
            </motion.div>
          </div>
        </section>
      );
    }

    // Multi-item balanced grid: alternate items into 2 columns for mobile/tablet to balance height perfectly
    const col1 = items.filter((_, i) => i % 2 === 0);
    const col2 = items.filter((_, i) => i % 2 === 1);

    return (
      <section className="flex flex-col gap-3">
        <span className="font-mono text-[10.5px] font-medium tracking-[0.1em] text-muted-foreground">
          {label}
        </span>
        <div className="grid grid-cols-2 gap-3 md:hidden">
          <div className="flex flex-col gap-3">
            {col1.map((note) => (
              <motion.div
                key={note.id}
                layout
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
              >
                {renderCard(note)}
              </motion.div>
            ))}
          </div>
          <div className="flex flex-col gap-3">
            {col2.map((note) => (
              <motion.div
                key={note.id}
                layout
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
              >
                {renderCard(note)}
              </motion.div>
            ))}
          </div>
        </div>

        {/* Desktop grid (3 columns on md, 4 on xl) */}
        <div className="hidden md:columns-3 xl:columns-4 [&>*]:mb-3 [&>*]:break-inside-avoid md:block">
          {items.map((note) => (
            <motion.div
              key={note.id}
              layout
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: "easeOut" }}
            >
              {renderCard(note)}
            </motion.div>
          ))}
        </div>
      </section>
    );
  };

  if (!hydrated) {
    // Matches the server render, avoiding a flash of seed data being reordered
    // once localStorage rehydrates — and shows that something is loading on a
    // first visit, when there is nothing cached to paint.
    return <NotesCollectionSkeleton dock={false} folders={showFolders} />;
  }

  return (
    <>
    <FileDropZone blockJwlibrary>
      <div className="flex flex-1 flex-col gap-7 px-4 py-6 sm:px-6">
        {/* Sits where the "PASTAS" label used to be, and stays even when there are no folders. */}
        {showFolders && !openFolder && (
          <SegmentedPills
            size="sm"
            aria-label="O que mostrar"
            className="w-fit"
            value={scope}
            onChange={setScope}
            options={[
              { value: "mine", label: "PASTAS" },
              { value: "shared", label: "COMPARTILHADO COMIGO", badge: pendingInvites },
            ]}
          />
        )}

        {showFolders && scope === "shared" && !openFolder ? (
          <SharedWithMe />
        ) : (
        <>
        {openFolder && (
          <div className="flex w-fit items-center gap-2">
          {/* Deep inside subfolders, "back" only climbs one level — this jumps straight to the root.
              With a single level open it would duplicate "back", so it only appears below that. */}
          {openFolder.parentId && (
            <button
              type="button"
              onClick={() => setActiveFolder(null)}
              aria-label="Ir para a pasta raiz"
              title="Ir para a pasta raiz"
              onDragOver={(e) => {
                if (!hasDraggedNoteIds(e) && !hasDraggedFolderId(e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setIsHomeDragOver(true);
              }}
              onDragLeave={() => setIsHomeDragOver(false)}
              onDrop={(e) => {
                if (!hasDraggedNoteIds(e) && !hasDraggedFolderId(e)) return;
                e.preventDefault();
                setIsHomeDragOver(false);
                if (hasDraggedFolderId(e)) {
                  const draggedFolderId = readDraggedFolderId(e.dataTransfer);
                  if (draggedFolderId) moveFolder(draggedFolderId, undefined);
                  return;
                }
                const ids = readDraggedNoteIds(e.dataTransfer);
                if (ids.length > 0) bulkMoveNotes(ids, undefined);
              }}
              className={cn(
                "flex size-8 items-center justify-center rounded-full transition-all",
                isHomeDragOver
                  ? "bg-accent/20 text-accent ring-2 ring-accent scale-[1.02]"
                  : "bg-secondary text-foreground/80 hover:bg-surface"
              )}
            >
              <House className="size-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveFolder(openFolder.parentId ?? null)}
            onDragOver={(e) => {
              if (!hasDraggedNoteIds(e) && !hasDraggedFolderId(e)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setIsBackDragOver(true);
            }}
            onDragLeave={() => setIsBackDragOver(false)}
            onDrop={(e) => {
              if (!hasDraggedNoteIds(e) && !hasDraggedFolderId(e)) return;
              e.preventDefault();
              setIsBackDragOver(false);
              if (hasDraggedFolderId(e)) {
                const draggedFolderId = readDraggedFolderId(e.dataTransfer);
                if (draggedFolderId) moveFolder(draggedFolderId, openFolder.parentId);
                return;
              }
              const ids = readDraggedNoteIds(e.dataTransfer);
              if (ids.length > 0) bulkMoveNotes(ids, openFolder.parentId);
            }}
            className={cn(
              "flex w-fit items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] transition-all",
              isBackDragOver
                ? "bg-accent/20 text-accent ring-2 ring-accent scale-[1.02]"
                : "bg-secondary text-foreground/80 hover:bg-surface"
            )}
          >
            <ChevronLeft className="size-4" />
            {openFolder.name}
          </button>
          </div>
        )}

        {foldersVisible && (
          <section className="flex flex-col gap-3">
            {openFolder && (
              <span className="font-mono text-[10.5px] font-medium tracking-[0.1em] text-muted-foreground">
                PASTAS
              </span>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {childFolders.map((folder) => (
                <FolderCard
                  key={folder.id}
                  folderId={folder.id}
                  name={folder.name}
                  masked={hiddenFolderIds.has(folder.id)}
                  lockedDirectly={folder.locked === true}
                  onToggleLock={() =>
                    void (folder.locked
                      ? unlockItem(() => setFolderLocked(folder.id, false))
                      : lockItem(() => setFolderLocked(folder.id, true)))
                  }
                  // Subfolders count too: a folder holding nothing but other
                  // folders was reporting "0 itens" while visibly not empty.
                  itemCount={
                    notes.filter((n) => n.folderId === folder.id && n.status === "active").length +
                    folders.filter((f) => f.parentId === folder.id).length
                  }
                  onOpen={() =>
                    void (async () => {
                      if (hiddenFolderIds.has(folder.id) && !(await requestUnlock())) return;
                      setActiveFolder(folder.id);
                    })()
                  }
                  onRename={(name) => renameFolder(folder.id, name)}
                  onDelete={() => deleteFolder(folder.id)}
                  onDropItems={(items) => void processDiscoveredItems(items, folder.id)}
                  onDropNoteIds={(ids) => bulkMoveNotes(ids, folder.id)}
                  onMove={() => setMoveFolderId(folder.id)}
                  onDropFolderId={(id) => moveFolder(id, folder.id)}
                  shared={outgoingFolderIds.includes(folder.id)}
                  onShare={() =>
                    setShareTarget({
                      kind: "folder",
                      id: folder.id,
                      name: folder.name,
                      locked: lockedFolders.has(folder.id),
                    })
                  }
                />
              ))}
            </div>
          </section>
        )}

        {isEmpty ? (
          <div className="flex flex-1 items-center justify-center">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">{emptyIcon}</EmptyMedia>
                <EmptyTitle>
                  {isSearching ? "Nenhum resultado" : openFolder ? "Pasta vazia" : emptyTitle}
                </EmptyTitle>
                <EmptyDescription>
                  {isSearching
                    ? `Nada encontrado para "${query.trim()}".`
                    : openFolder
                      ? "Nada aqui ainda. Arraste arquivos ou crie uma nota dentro dela."
                      : emptyDescription}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <>
            {itemsSection("FIXADAS", pinned)}
            {itemsSection(pinned.length > 0 ? "OUTRAS" : "NOTAS E ARQUIVOS", others)}
          </>
        )}
        </>
        )}
      </div>
    </FileDropZone>
    {shareTarget && (
      <ShareVault
        open
        onOpenChange={(open) => {
          if (!open) setShareTarget(null);
        }}
        target={shareTarget.kind === "note" ? { noteId: shareTarget.id } : { folderId: shareTarget.id }}
        name={shareTarget.name}
        locked={shareTarget.locked}
      />
    )}
    <TagPickerVault
      open={manageTagsNoteId !== null}
      onOpenChange={(open) => {
        if (!open) setManageTagsNoteId(null);
      }}
      noteIds={manageTagsNoteId ? [manageTagsNoteId] : []}
    />
    {showFolders && (
      <FolderPickerVault
        open={moveFolderNoteId !== null}
        onOpenChange={(open) => {
          if (!open) setMoveFolderNoteId(null);
        }}
        noteIds={moveFolderNoteId ? [moveFolderNoteId] : []}
        currentFolderId={notes.find((n) => n.id === moveFolderNoteId)?.folderId}
      />
    )}
    {showFolders && (
      <FolderPickerVault
        open={moveFolderId !== null}
        onOpenChange={(open) => {
          if (!open) setMoveFolderId(null);
        }}
        folderId={moveFolderId ?? undefined}
      />
    )}
    </>
  );
}
