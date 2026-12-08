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

/** Entities as they sit in the stored caption ("em&nbsp;uníssono") turned into the characters they stand for. */
function decodeEntities(text: string): string {
  const decoded = new DOMParser().parseFromString(text, "text/html").documentElement.textContent ?? text;
  return decoded.replace(/ /g, " ").replace(/\s+/g, " ").trim();
}

function captionPart(caption: string | null, cls: "etitle" | "eloc"): string | null {
  const match = caption?.match(new RegExp(`class="${cls}"[^>]*>([^<]*)<`));
  const text = match?.[1] ? decodeEntities(match[1]) : "";
  return text ? text : null;
}

const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/**
 * "A Sentinela," (`.su`) and each of its issues ("1/3/2012, p. 19", `.sk`) are sibling <p>s in one <div> in the
 * source — so a link's publication is the heading before it plus ITS OWN issue, never the whole div (which
 * would run every issue of that heading together).
 */
function publicationLabel(anchor: Element): string {
  const own = anchor.closest("p");
  let text = clean(own?.textContent ?? anchor.textContent);
  if (own?.classList.contains("sk")) {
    let heading = own.previousElementSibling;
    while (heading && !heading.classList.contains("su")) heading = heading.previousElementSibling;
    if (heading) text = `${clean(heading.textContent)} ${text}`;
  }
  return text.replace(/[,;:\s]+$/, "");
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
            title: captionPart(extract.caption, "etitle") ?? (extract.refTitle ? decodeEntities(extract.refTitle) : publication),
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

/** The excerpt's own opening words — what tells apart several citations of the same article. */
function excerptSnippet(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("img, sup, .fn, .pageNum").forEach((el) => el.remove());
  const text = clean(doc.body.textContent);
  return text.length > 120 ? `${text.slice(0, 120).replace(/\s+\S*$/, "")}…` : text;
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
  // Where in the article it is ("par. 4", "pp. 5-6"), joined to the publication unless it already says so.
  const location = captionPart(item.extract?.caption ?? null, "eloc");
  const publication = item.publication && item.publication !== item.title ? item.publication : "";
  const subtitle = [publication, location && !publication.includes(location) ? location : ""].filter(Boolean).join(" · ");
  const snippet = useMemo(() => (item.extract ? excerptSnippet(item.extract.html) : ""), [item.extract]);

  return (
    <button
      ref={ref}
      type="button"
      onClick={() => (item.extract ? onOpenExtract([item.extract.extractId]) : onOpenPublicationRef(item.pubRefId as number))}
      className="group flex w-full items-center gap-3 rounded-[4px] p-1.5 text-left ring-1 ring-transparent transition-all hover:bg-foreground/[0.07] hover:ring-border active:bg-foreground/[0.11]"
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
        <span className="line-clamp-2 text-[13.5px] leading-snug text-accent group-hover:underline">{item.title}</span>
        {subtitle && <span className="line-clamp-1 text-[12px] text-muted-foreground">{subtitle}</span>}
        {snippet && <span className="line-clamp-2 text-[11.5px] leading-snug text-muted-foreground/80">{snippet}</span>}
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
    // Without verse headings (a verse or passage), the same article cited under two verses is one row.
    const seen = new Set<string>();
    for (const item of items) {
      if (!showVerse) {
        // The same caption names the same place in the same article, even when the guide stored it as two excerpts.
        const identity = item.extract
          ? `x:${item.extract.caption ?? item.extract.extractId}|${item.publication}`
          : `p:${item.pubRefId}|${item.publication}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
      }
      const last = out[out.length - 1];
      if (last && last.verse === item.verse) last.items.push(item);
      else out.push({ verse: item.verse, items: [item] });
    }
    return out;
  }, [items, showVerse]);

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
