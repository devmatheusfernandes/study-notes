"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getBibleChapterHighlights, type BibleVerseHighlight } from "@/app/(app)/jwlibrary-actions";
import type { BibleVerseRow } from "@/app/(app)/bible-actions";
import { JW_MARKS_CHANGED_EVENT, useJwOutbox } from "@/lib/offline/jwlibrary-outbox";
import { queueCreateHighlight, queueDeleteHighlight } from "@/lib/offline/jwlibrary-mutations";
import { loadStudyData, peekStudyCache, prefetchStudyData, storeStudyData, studyCacheKey } from "@/lib/cache/study-cache";
import { primaryBibleMarkIdentity } from "@/lib/bible/mark-identity";
import { usePrimaryBibleId } from "@/hooks/use-bible-library";
import { getPrimaryBibleId } from "@/lib/bible/primary";
import { mergeHighlightRange } from "@/lib/highlight-merge";
import type { BiblePassageSpan } from "@/components/content/bible-passage-text";

export type PassageHighlight = BibleVerseHighlight & { chapter: number };

/** Where a mark or note on a Bible chapter is filed — under the Bible being read, as in the /bible reader. */
export function bibleLocation(bookOrder: number, chapter: number) {
  return {
    bookNumber: bookOrder,
    chapterNumber: chapter,
    ...primaryBibleMarkIdentity(),
    issueTagNumber: null,
    mepsDocumentId: null,
    track: null,
    locationType: 0,
  };
}

/** One chapter's marks and notes, after whatever the outbox still holds has been sent (the server only knows what it has). */
async function fetchChapterHighlights(bookOrder: number, chapter: number, translationId?: string) {
  try {
    if (useJwOutbox.getState().ops.length > 0) await useJwOutbox.getState().sync();
    const { highlights, error } = await getBibleChapterHighlights(bookOrder, chapter, translationId);
    return highlights ? { data: highlights } : { error: error ?? "Sem destaques." };
  } catch {
    return { error: "Offline" }; // Offline — whatever is on screen stays.
  }
}

const prefetched = new Set<string>();
const MAX_PREFETCHED_CHAPTERS = 30;

/**
 * Warms the marks and notes of the Bible chapters a note or publication cites, so a citation opens with
 * its highlights already painted. One quiet request at a time, spaced out and started after a pause:
 * Server Actions run one by one, so a burst would make whatever the reader taps next wait behind it.
 */
export function prefetchBibleHighlights(chapters: { bookOrder: number; chapter: number }[]) {
  const bibleId = getPrimaryBibleId() ?? undefined;
  const todo = [...new Map(chapters.map((c) => [`${c.bookOrder}:${c.chapter}`, c] as const)).entries()]
    .filter(([key]) => !prefetched.has(key))
    .slice(0, MAX_PREFETCHED_CHAPTERS);
  for (const [key] of todo) prefetched.add(key);

  let index = 0;
  const step = () => {
    const entry = todo[index++];
    if (!entry) return;
    const { bookOrder, chapter } = entry[1];
    prefetchStudyData(studyCacheKey("highlights", bookOrder, chapter, bibleId), () =>
      fetchChapterHighlights(bookOrder, chapter, bibleId)
    );
    setTimeout(step, 300);
  };
  setTimeout(step, 1500);
}

/**
 * The user's highlights and notes on every chapter a passage touches. Offline
 * it quietly keeps whatever is on screen, like useDocumentHighlights.
 */
export function useBiblePassageHighlights(verses: BibleVerseRow[] | null) {
  const bibleId = usePrimaryBibleId();
  // "book:chapter" for each chapter in the passage — a string, so a new array of the same passage doesn't refetch.
  const chaptersKey = [...new Set((verses ?? []).map((v) => `${v.bookOrder}:${v.chapter}`))].join(",");
  // Seeded from memory so a chapter already seen this session shows its marks on the first frame.
  const [byChapter, setByChapter] = useState<Record<string, BibleVerseHighlight[]>>(() => {
    const seeded: Record<string, BibleVerseHighlight[]> = {};
    for (const key of chaptersKey.split(",").filter(Boolean)) {
      const [bookOrder, chapter] = key.split(":").map(Number);
      const cached = peekStudyCache<BibleVerseHighlight[]>(studyCacheKey("highlights", bookOrder, chapter, bibleId));
      if (cached) seeded[key] = cached;
    }
    return seeded;
  });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!chaptersKey) return;
    let cancelled = false;
    for (const key of chaptersKey.split(",")) {
      const [bookOrder, chapter] = key.split(":").map(Number);
      // Stale-while-revalidate (memory → IndexedDB → server): what was seen before paints at once, and the
      // server's copy replaces it only if it differs. The request itself is dispatched right away — Server
      // Actions run one at a time, so anything awaited first lets the study tabs' requests queue ahead of it.
      const fetcher = () => fetchChapterHighlights(bookOrder, chapter, bibleId);
      const apply = (next: BibleVerseHighlight[] | undefined) => {
        if (!cancelled && next) setByChapter((prev) => ({ ...prev, [key]: next }));
      };
      // A refresh means the marks just changed: read the server, not the cache.
      if (version > 0) void fetcher().then((result) => apply(result.data));
      else loadStudyData<BibleVerseHighlight[]>(studyCacheKey("highlights", bookOrder, chapter, bibleId), fetcher, apply);
    }
    return () => {
      cancelled = true;
    };
  }, [chaptersKey, version, bibleId]);

  // Local edits (a new mark, a saved note) are what the next open should paint first.
  useEffect(() => {
    for (const [key, list] of Object.entries(byChapter)) {
      const [bookOrder, chapter] = key.split(":").map(Number);
      storeStudyData(studyCacheKey("highlights", bookOrder, chapter, bibleId), list);
    }
  }, [byChapter, bibleId]);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    window.addEventListener(JW_MARKS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(JW_MARKS_CHANGED_EVENT, refresh);
  }, [refresh]);

  const highlights = useMemo<PassageHighlight[]>(
    () =>
      chaptersKey
        .split(",")
        .flatMap((key) => (byChapter[key] ?? []).map((h) => ({ ...h, chapter: Number(key.split(":")[1]) }))),
    [chaptersKey, byChapter]
  );

  /** Applies a local change to one highlight right away; returning null drops it. */
  const patch = useCallback((id: string, change: (h: BibleVerseHighlight) => BibleVerseHighlight | null) => {
    setByChapter((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([key, list]) => [
          key,
          list.flatMap((h) => {
            if (h.id !== id) return [h];
            const next = change(h);
            return next ? [next] : [];
          }),
        ])
      )
    );
  }, []);

  /** Adds a highlight/note to its chapter's list, replacing the one with the same id. */
  const upsert = useCallback((bookOrder: number, { chapter, ...highlight }: PassageHighlight) => {
    const key = `${bookOrder}:${chapter}`;
    setByChapter((prev) => ({ ...prev, [key]: [...(prev[key] ?? []).filter((h) => h.id !== highlight.id), highlight] }));
  }, []);

  /** One mark per verse; marks it overlaps are merged into it, not stacked. */
  const createHighlights = useCallback(
    (bookOrder: number, spans: BiblePassageSpan[], colorIndex: number) => {
      for (const { chapter, verse, start, end } of spans) {
        const merged = mergeHighlightRange(
          highlights.filter((h) => h.chapter === chapter && h.verse === verse),
          start,
          end
        );
        for (const absorbedId of merged.absorbedIds) {
          queueDeleteHighlight(absorbedId);
          patch(absorbedId, () => null);
        }
        const { startToken, endToken } = merged;
        const id = queueCreateHighlight({
          blockType: 2,
          blockIdentifier: verse,
          location: bibleLocation(bookOrder, chapter),
          colorIndex,
          startToken,
          endToken,
        });
        upsert(bookOrder, { id, chapter, verse, colorIndex, startToken, endToken, note: null });
      }
    },
    [highlights, patch, upsert]
  );

  return { highlights, patch, refresh, upsert, createHighlights };
}
