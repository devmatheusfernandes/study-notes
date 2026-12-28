"use client";

import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { getBookOutline, type BibleOutlineNode } from "@/app/(app)/bible-actions";
import { usePrimaryBibleId } from "@/hooks/use-bible-library";

interface BibleBookOutlineProps {
  bookOrder: number | null;
  /** Only fetches once its tab is actually shown — the chapter grid is the primary action on this screen and most visits never open this. */
  active: boolean;
  /** `book` is JW Library's "Conteúdo do livro" (wide screens); `list` the compact rows. */
  layout?: "list" | "book";
  /** Jump straight into the reading screen at that section's first verse. */
  onSelectSection: (chapter: number, verse: number | null) => void;
}

function verseRangeLabel(node: BibleOutlineNode): string {
  if (node.beginChapter === null) return "";
  const start = node.beginVerse === null ? `${node.beginChapter}` : `${node.beginChapter}:${node.beginVerse}`;
  if (node.endChapter === null) return start;
  if (node.endChapter === node.beginChapter) {
    return node.endVerse === null || node.endVerse === node.beginVerse ? start : `${start}-${node.endVerse}`;
  }
  return `${start}–${node.endChapter}:${node.endVerse ?? ""}`;
}

type Segment = { text: string; small?: boolean; target?: { chapter: number; verse: number } };

/** Splits a row's printed line into text and verse links. Read as data, never injected as markup. */
function lineSegments(html: string): Segment[] {
  const segments: Segment[] = [];
  const walk = (node: Node, small: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      segments.push({ text: node.textContent ?? "", small });
      return;
    }
    if (!(node instanceof Element)) return;
    const at = node.getAttribute("data-bible-ref-raw")?.match(/\/(\d+):(\d+)/);
    if (at) {
      segments.push({ text: node.textContent ?? "", target: { chapter: Number(at[1]), verse: Number(at[2]) } });
      return;
    }
    node.childNodes.forEach((child) => walk(child, small || node.classList.contains("altsize")));
  };
  walk(new DOMParser().parseFromString(html, "text/html").body, false);
  return segments;
}

/** Titles saved without their ranges are left with "Éfeso , a Esmirna". */
const tidyTitle = (title: string) => title.replace(/\s+([,;:])/g, "$1");

/** The whole outline, chapter by chapter, laid out like JW Library's. */
function BookContents({ sections, onSelectSection }: { sections: BibleOutlineNode[] } & Pick<BibleBookOutlineProps, "onSelectSection">) {
  const chapters = new Map<number, BibleOutlineNode[]>();
  for (const node of sections) {
    const chapter = node.beginChapter ?? 1;
    chapters.set(chapter, [...(chapters.get(chapter) ?? []), node]);
  }

  return (
    <div className="flex flex-col gap-4">
      {[...chapters].map(([chapter, nodes]) => (
        <div key={chapter} className="flex gap-4">
          <button
            type="button"
            onClick={() => onSelectSection(chapter, null)}
            aria-label={`Capítulo ${chapter}`}
            className="w-9 shrink-0 self-start text-left text-2xl leading-7 font-bold text-accent hover:underline"
          >
            {chapter}
          </button>
          <ul className="flex min-w-0 flex-1 flex-col gap-1">
            {nodes.map((node) => (
              <li
                key={node.id}
                onClick={() => onSelectSection(chapter, node.beginVerse)}
                style={{ paddingLeft: `${(node.level - 2) * 14}px` }}
                className="cursor-pointer text-[15px] leading-7 text-foreground hover:text-accent"
              >
                {node.html
                  ? lineSegments(node.html).map((segment, i) => {
                      const target = segment.target;
                      return target ? (
                        <button
                          key={i}
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelectSection(target.chapter, target.verse);
                          }}
                          className="text-[13px] text-accent hover:underline"
                        >
                          {segment.text}
                        </button>
                      ) : (
                        <span key={i} className={segment.small ? "text-[13px]" : undefined}>
                          {segment.text}
                        </span>
                      );
                    })
                  : `${tidyTitle(node.title)} (${verseRangeLabel(node)})`}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * A book's thematic outline, as the second tab of the chapter picker on a phone
 * and beside the chapter grid elsewhere — it needs no route of its own.
 *
 * Level-1 rows are dropped: in the source they are bare chapter-number
 * markers ("1", "2", …), which would just duplicate the chapter grid in the
 * other tab. What's left is the real section titles (levels 2+), each one a
 * link into the chapter at that section's first verse.
 *
 * Switching books resets this by remounting — bible-chapter-grid.tsx keys the
 * component on `bookOrder`. An effect calling setState to clear it would be
 * the cascading-render pattern react-hooks/set-state-in-effect flags, and a
 * key says the same thing declaratively.
 */
export function BibleBookOutline({ bookOrder, active, layout = "list", onSelectSection }: BibleBookOutlineProps) {
  const bibleId = usePrimaryBibleId();
  const [nodes, setNodes] = useState<BibleOutlineNode[] | null>(null);

  useEffect(() => {
    if (!active || bookOrder === null || nodes !== null) return;
    let cancelled = false;
    void getBookOutline(bookOrder, bibleId).then((result) => {
      if (!cancelled) setNodes(result.nodes ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [active, bookOrder, nodes, bibleId]);

  const sections = (nodes ?? []).filter((node) => node.level > 1 && node.title);

  if (nodes === null) {
    return (
      <div className="flex flex-col gap-1.5 py-2">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-8 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (sections.length === 0) {
    return <p className="py-6 text-[13px] text-muted-foreground">Este livro não tem esboço.</p>;
  }

  if (layout === "book") return <BookContents sections={sections} onSelectSection={onSelectSection} />;

  return (
    <ul className="flex flex-col gap-0.5 py-1">
      {sections.map((node) => (
        <li key={node.id}>
          <button
            type="button"
            onClick={() => onSelectSection(node.beginChapter ?? 1, node.beginVerse)}
            // Indent by depth so the hierarchy reads at a glance — level 2 is a
            // top-level section, 3+ are its subdivisions.
            style={{ paddingLeft: `${(node.level - 2) * 14 + 12}px` }}
            className="flex w-full items-baseline gap-3 rounded-xl py-1.5 pr-3 text-left text-[13px] text-foreground/85 transition-colors hover:bg-secondary"
          >
            <span className="min-w-0 flex-1">{tidyTitle(node.title)}</span>
            <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
              {verseRangeLabel(node)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
