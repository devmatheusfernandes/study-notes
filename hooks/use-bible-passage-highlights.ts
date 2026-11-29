"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getBibleChapterHighlights, type BibleVerseHighlight } from "@/app/(app)/jwlibrary-actions";
import type { BibleVerseRow } from "@/app/(app)/bible-actions";
import { JW_MARKS_CHANGED_EVENT, useJwOutbox } from "@/lib/offline/jwlibrary-outbox";

export type PassageHighlight = BibleVerseHighlight & { chapter: number };

/**
 * The user's highlights and notes on every chapter a passage touches. Offline
 * it quietly keeps whatever is on screen, like useDocumentHighlights.
 */
export function useBiblePassageHighlights(verses: BibleVerseRow[] | null) {
  // "book:chapter" for each chapter in the passage — a string, so a new array of the same passage doesn't refetch.
  const chaptersKey = [...new Set((verses ?? []).map((v) => `${v.bookOrder}:${v.chapter}`))].join(",");
  const [byChapter, setByChapter] = useState<Record<string, BibleVerseHighlight[]>>({});
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!chaptersKey) return;
    let cancelled = false;
    void (async () => {
      try {
        // The server only knows what the outbox has already sent.
        await useJwOutbox.getState().sync();
        for (const key of chaptersKey.split(",")) {
          const [bookOrder, chapter] = key.split(":").map(Number);
          const { highlights } = await getBibleChapterHighlights(bookOrder, chapter);
          if (cancelled) return;
          if (highlights) setByChapter((prev) => ({ ...prev, [key]: highlights }));
        }
      } catch {
        // Offline — see above.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chaptersKey, version]);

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

  return { highlights, patch, refresh };
}
