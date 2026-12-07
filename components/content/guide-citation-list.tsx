"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BookMarked } from "lucide-react";
import type { ResearchGuideExtract } from "@/app/(app)/research-guide-actions";
import { useExtractImages } from "./use-extract-images";

export interface GuideCitation {
  key: string;
  verse: number | null;
  /** The cited article's name. */
  title: string;
  /** The publication it comes from, as the guide itself writes it ("Perspicaz, Volume 1"). */
  publication: string;
  extract: ResearchGuideExtract | null;
  pubRefId: number | null;
}

function captionPart(caption: string | null, cls: "etitle" | "eloc"): string | null {
  const match = caption?.match(new RegExp(`class="${cls}"[^>]*>([^<]*)<`));
  const text = match?.[1]?.trim();
  return text ? text : null;
}

/** "A Sentinela," + "15/2/2009, p. 14" are sibling <p>s in one <div> in the source — read them together. */
function publicationLabel(anchor: Element): string {
  const wrap = anchor.closest("div");
  const scope = wrap?.querySelector(":scope > .su, :scope > .sk") ? wrap : (anchor.closest("p") ?? anchor);
  return (scope?.textContent ?? "").replace(/\s+/g, " ").trim().replace(/[,;:\s]+$/, "");
}

/** One row per cited article, read out of the guide's own HTML: each link names one or more excerpts. */
export function parseGuideCitations(
  entries: { verse: number | null; contentHtml: string }[],
  extracts: Record<number, ResearchGuideExtract>
): GuideCitation[] {
  const items: GuideCitation[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const doc = new DOMParser().parseFromString(entry.contentHtml, "text/html");
    for (const anchor of doc.querySelectorAll("a[data-jwpub-extract], a[data-jwpub-pubref]")) {
      const publication = publicationLabel(anchor);
      const ids = (anchor.getAttribute("data-jwpub-extract") ?? "")
        .split(",")
        .map(Number)
        .filter((id) => Number.isFinite(id) && id > 0);
      if (ids.length > 0) {
        for (const id of ids) {
          const extract = extracts[id];
          const key = `${entry.verse ?? "s"}:x${id}`;
          if (!extract || seen.has(key)) continue;
          seen.add(key);
          items.push({
            key,
            verse: entry.verse,
            title: captionPart(extract.caption, "etitle") ?? extract.refTitle ?? publication,
            publication,
            extract,
            pubRefId: null,
          });
        }
        continue;
      }
      const pubRefId = Number(anchor.getAttribute("data-jwpub-pubref"));
      const key = `${entry.verse ?? "s"}:p${pubRefId}:${publication}`;
      if (!Number.isFinite(pubRefId) || seen.has(key)) continue;
      seen.add(key);
      items.push({ key, verse: entry.verse, title: publication, publication: "", extract: null, pubRefId });
    }
  }
  return items;
}

function firstImageSrc(html: string): string | null {
  return /<img[^>]+src="([^"]+)"/.exec(html)?.[1] ?? null;
}

/**
 * Illustrations come from WOL (see useExtractImages), one request per article — so a row only asks once it
 * scrolls into view, not all of a chapter's hundreds of citations at once.
 */
function CitationRow({
  item,
  onOpenExtract,
  onOpenPublicationRef,
}: {
  item: GuideCitation;
  onOpenExtract: (ids: number[]) => void;
  onOpenPublicationRef: (id: number) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const filled = useExtractImages(visible && item.extract ? item.extract.html : "", item.extract?.refMepsDocumentId ?? null);
  const thumb = item.extract ? firstImageSrc(filled) : null;
  const subtitle =
    item.publication && item.publication !== item.title
      ? item.publication
      : (captionPart(item.extract?.caption ?? null, "eloc") ?? "");

  return (
    <button
      ref={ref}
      type="button"
      onClick={() => (item.extract ? onOpenExtract([item.extract.extractId]) : onOpenPublicationRef(item.pubRefId as number))}
      className="flex w-full items-center gap-3 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-secondary"
    >
      <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-[3px] bg-secondary text-muted-foreground">
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element -- WOL CDN illustration, not a local asset
          <img src={thumb} alt="" loading="lazy" className="size-full object-cover" />
        ) : (
          <BookMarked className="size-4" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="line-clamp-2 text-[13.5px] leading-snug text-accent">{item.title}</span>
        {subtitle && <span className="line-clamp-1 text-[12px] text-muted-foreground">{subtitle}</span>}
      </span>
    </button>
  );
}

export function GuideCitationList({
  items,
  showVerse,
  onOpenExtract,
  onOpenPublicationRef,
  heading,
}: {
  items: GuideCitation[];
  showVerse: boolean;
  onOpenExtract: (ids: number[]) => void;
  onOpenPublicationRef: (id: number) => void;
  /** Renders the verse heading for a group. */
  heading: (verse: number | null) => React.ReactNode;
}) {
  const groups = useMemo(() => {
    const out: { verse: number | null; items: GuideCitation[] }[] = [];
    for (const item of items) {
      const last = out[out.length - 1];
      if (last && last.verse === item.verse) last.items.push(item);
      else out.push({ verse: item.verse, items: [item] });
    }
    return out;
  }, [items]);

  return (
    <div className="flex flex-col gap-2">
      {groups.map((group) => (
        <div key={group.verse ?? "sup"} className="flex flex-col gap-0.5">
          {showVerse && heading(group.verse)}
          {group.items.map((item) => (
            <CitationRow key={item.key} item={item} onOpenExtract={onOpenExtract} onOpenPublicationRef={onOpenPublicationRef} />
          ))}
        </div>
      ))}
    </div>
  );
}
