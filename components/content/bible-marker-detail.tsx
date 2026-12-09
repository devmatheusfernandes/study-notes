"use client";

import { Fragment, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ReferenceContentSkeleton } from "./reference-surface-skeleton";
import { referenceLabel } from "./bible-references-panel";
import {
  getBibleVerseByReference,
  getBibleVerseRange,
  getVerseCrossReferences,
  type BibleBook,
  type BibleFootnote,
  type BibleVerseRow,
  type CrossReference,
} from "@/app/(app)/bible-actions";
import { StudyHtml } from "./bible-study-panel";
import { BibleVerseText } from "./bible-verse-text";
import { usePrimaryBibleId } from "@/hooks/use-bible-library";

export interface OpenBibleMarker {
  verse: number;
  kind: "f" | "m";
  /** `data-fnid` (footnote) or `data-mid` (marginal reference) — see lib/bible/verse-markers.ts. */
  id: number;
  letter: string;
}

async function loadReferenceText(ref: CrossReference, translationId?: string): Promise<BibleVerseRow[]> {
  if (ref.refStartVerse === null) {
    const result = await getBibleVerseByReference(ref.refBookOrder, ref.refChapter, null, translationId);
    return result.verse ? [result.verse] : [];
  }
  const result = await getBibleVerseRange(ref.refBookOrder, ref.refChapter, ref.refStartVerse, ref.refEndVerse, translationId);
  return result.verses ?? [];
}

/**
 * What a tapped letter in the text opens, inside the Estudo panel: for a
 * marginal-reference letter, the TEXT of every reference that letter carries
 * (the printed margin only gives their addresses); for a footnote mark, that
 * footnote. Shown in place of the tabs, with the panel's own back button.
 */
export function BibleMarkerDetail({
  marker,
  bookOrder,
  chapter,
  books,
  footnote,
  onGo,
}: {
  marker: OpenBibleMarker;
  bookOrder: number;
  chapter: number;
  books: BibleBook[];
  footnote: BibleFootnote | undefined;
  onGo: (bookOrder: number, chapter: number, verse: number) => void;
}) {
  const bibleId = usePrimaryBibleId();
  const [items, setItems] = useState<{ ref: CrossReference; verses: BibleVerseRow[] }[] | "loading" | "error">("loading");

  useEffect(() => {
    if (marker.kind !== "m") return;
    let cancelled = false;
    void (async () => {
      try {
        const { refs, error } = await getVerseCrossReferences(bookOrder, chapter, marker.verse, "nwt", bibleId);
        if (error || !refs) throw new Error(error);
        const own = refs.filter((ref) => ref.marker === marker.id);
        const loaded = await Promise.all(own.map(async (ref) => ({ ref, verses: await loadReferenceText(ref, bibleId) })));
        if (!cancelled) setItems(loaded);
      } catch {
        if (!cancelled) setItems("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [marker, bookOrder, chapter, bibleId]);

  if (marker.kind === "f") {
    return footnote ? (
      <div className="rounded-2xl bg-secondary px-4 py-3">
        <StudyHtml html={footnote.contentHtml} />
      </div>
    ) : (
      <p className="text-[12px] text-muted-foreground">Nota de rodapé não encontrada.</p>
    );
  }

  if (items === "loading") return <ReferenceContentSkeleton paragraphs={2} />;
  if (items === "error") return <p className="text-[12px] text-destructive">Não foi possível carregar as referências.</p>;
  if (items.length === 0) return <p className="text-[12px] text-muted-foreground">Nenhuma referência para esta letra.</p>;

  return (
    <div className="flex flex-col gap-4">
      {items.map(({ ref, verses }, index) => (
        <Fragment key={index}>
          <div className="flex flex-col gap-1.5">
            <span className="font-heading text-[14px]">{referenceLabel(ref, books)}</span>
            <div className="flex flex-col gap-1 text-[14.5px] leading-relaxed text-foreground/90">
              {verses.length === 0 ? (
                <p className="text-[12px] text-muted-foreground">Texto não disponível.</p>
              ) : (
                verses.map((v) => (
                  <p key={v.id}>
                    {v.verse !== null && <span className="mr-1.5 font-mono text-[11px] text-muted-foreground">{v.verse}</span>}
                    <BibleVerseText text={v.text} markers={v.markers} />
                  </p>
                ))
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onGo(ref.refBookOrder, ref.refChapter, ref.refStartVerse ?? 1)}
              className="self-start"
            >
              Ir até o capítulo
            </Button>
          </div>
        </Fragment>
      ))}
    </div>
  );
}
