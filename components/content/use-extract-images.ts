"use client";

import { useEffect, useMemo, useState } from "react";
import { getWolArticle } from "@/app/(app)/wol-lookup-actions";
import { fillExtractImages, hasMissingImages } from "@/lib/jwpub/extract-images";

/** Articles already fetched this session. A failure isn't kept, so reopening tries again. */
const articles = new Map<number, string>();

/** An excerpt's HTML with its missing illustrations filled in from the cited article on WOL. */
export function useExtractImages(html: string, mepsDocumentId: number | null): string {
  const missing = useMemo(() => hasMissingImages(html), [html]);
  const [loaded, setLoaded] = useState<{ id: number; html: string } | null>(null);
  const cached = mepsDocumentId === null ? undefined : articles.get(mepsDocumentId);
  const article = cached ?? (loaded?.id === mepsDocumentId ? loaded.html : null);

  useEffect(() => {
    if (!missing || mepsDocumentId === null || articles.has(mepsDocumentId)) return;
    let cancelled = false;
    getWolArticle(mepsDocumentId)
      .then((result) => {
        if (!result.html) return;
        articles.set(mepsDocumentId, result.html);
        if (!cancelled) setLoaded({ id: mepsDocumentId, html: result.html });
      })
      .catch(() => {}); // Offline: the excerpt just shows without them.
    return () => {
      cancelled = true;
    };
  }, [missing, mepsDocumentId]);

  return useMemo(() => (missing ? fillExtractImages(html, article) : html), [html, missing, article]);
}
