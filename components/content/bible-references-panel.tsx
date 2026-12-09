"use client";

import { Fragment, useEffect, useState } from "react";
import { ArrowUpRight, ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BIBLE_BOOK_ABBREVIATIONS_PT } from "@/lib/bible/book-abbreviations";
import {
  getBibleVerseRange,
  getBibleVerseByReference,
  type BibleBook,
  type BibleVerseRow,
  type CrossReference,
  type CrossReferenceSource,
} from "@/app/(app)/bible-actions";
import { ReferenceContentSkeleton } from "./reference-surface-skeleton";
import { BibleVerseText } from "./bible-verse-text";
import { usePrimaryBibleId } from "@/hooks/use-bible-library";

function versesLabel(ref: CrossReference): string {
  if (ref.refStartVerse === null) return `${ref.refChapter} (sobrescrito)`;
  return `${ref.refChapter}:${ref.refEndVerse ? `${ref.refStartVerse}-${ref.refEndVerse}` : ref.refStartVerse}`;
}

/** "Gênesis 7:11" — the full name, for a title. */
export function referenceLabel(ref: CrossReference, books: BibleBook[]): string {
  const bookName = books.find((b) => b.bookOrder === ref.refBookOrder)?.book ?? "";
  return `${bookName} ${versesLabel(ref)}`;
}

/** "Gên 7:11" — the abbreviated form the marginal list is written in. */
function shortLabel(ref: CrossReference, books: BibleBook[]): string {
  const name =
    BIBLE_BOOK_ABBREVIATIONS_PT[ref.refBookOrder] ?? books.find((b) => b.bookOrder === ref.refBookOrder)?.book ?? "";
  return `${name} ${versesLabel(ref)}`;
}

interface BibleReferencesListProps {
  refs: CrossReference[];
  books: BibleBook[];
  /** A reference was tapped: the host swaps its body for that text, with a way back. */
  onOpenReference: (ref: CrossReference) => void;
  /** Marker id → the letter printed in the verse text (from the chapter's own markup). Without it the letters are counted from "a". */
  letters?: Map<number, string>;
}

/**
 * Groups references by their marginal letter.
 *
 * `marker` is a chapter-wide position counter in the source, not a per-verse
 * index — Genesis 1:1's single marker is 1 while 1:2's are 2, 3 and 4. So the
 * displayed letter is the *rank* of the distinct markers within this verse,
 * which is what actually reads as "a, b, c" next to the text. `extended`
 * references have no marker at all and fall into one unlabeled group.
 */
function groupByMarker(
  refs: CrossReference[],
  letters?: Map<number, string>
): { letter: string | null; refs: CrossReference[] }[] {
  const groups = new Map<number | null, CrossReference[]>();
  for (const ref of refs) {
    const existing = groups.get(ref.marker);
    if (existing) existing.push(ref);
    else groups.set(ref.marker, [ref]);
  }

  const entries = [...groups.entries()];
  const lettered = entries.length > 1 && entries.every(([marker]) => marker !== null);

  return entries.map(([marker, groupRefs], index) => ({
    // The letter the verse actually prints, when known — it runs on through the chapter ("b, c, d" in Gênesis
    // 1:2), so counting from "a" here contradicted the text. Even a lone group gets it ("a" at Gênesis 1:1).
    letter:
      marker !== null && letters?.has(marker)
        ? (letters.get(marker) ?? null)
        : lettered
          ? String.fromCharCode(97 + index)
          : null,
    refs: groupRefs,
  }));
}

export const CROSS_REFERENCE_SOURCE_LABELS: Record<CrossReferenceSource, string> = {
  nwt: "Marginais",
  extended: "Estendidas",
};

/**
 * A verse's cross references the way the margin of the printed Bible reads: the
 * letter, then its references run together ("g  De 7:10; 2Te 1:7-9"). Each one
 * is a link that opens its text in place (see BibleReferencePreview).
 */
export function BibleReferencesList({ refs, books, onOpenReference, letters }: BibleReferencesListProps) {
  const groups = groupByMarker(refs, letters);
  return (
    <ul className="flex flex-col gap-1.5">
      {groups.map((group, groupIndex) => (
        <li key={groupIndex} className="flex gap-2 text-[13.5px] leading-relaxed">
          {group.letter && <span className="w-3 shrink-0 font-bold italic text-foreground">{group.letter}</span>}
          <span className="min-w-0 flex-1">
            {group.refs.map((ref, index) => (
              <Fragment key={index}>
                {index > 0 && <span className="text-muted-foreground">; </span>}
                <button
                  type="button"
                  onClick={() => onOpenReference(ref)}
                  className="text-accent underline-offset-2 hover:underline"
                >
                  {shortLabel(ref, books)}
                </button>
              </Fragment>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A tapped cross reference, read in the panel itself: back button on top, the text, then a jump to the chapter. */
export function BibleReferencePreview({
  reference,
  books,
  onBack,
  onGo,
}: {
  reference: CrossReference;
  books: BibleBook[];
  onBack: () => void;
  onGo: (bookOrder: number, chapter: number, verse: number) => void;
}) {
  const bibleId = usePrimaryBibleId();
  const [verses, setVerses] = useState<BibleVerseRow[] | "loading" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    const load =
      reference.refStartVerse === null
        ? getBibleVerseByReference(reference.refBookOrder, reference.refChapter, null, bibleId).then((r) => ({
            verses: r.verse ? [r.verse] : undefined,
          }))
        : getBibleVerseRange(reference.refBookOrder, reference.refChapter, reference.refStartVerse, reference.refEndVerse, bibleId);
    void load.then((result) => {
      if (!cancelled) setVerses(result.verses ?? "error");
    });
    return () => {
      cancelled = true;
    };
  }, [reference, bibleId]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="sm" leftIcon={<ChevronLeft />} onClick={onBack} className="-ml-2">
          Voltar
        </Button>
        <span className="font-heading text-[14px]">{referenceLabel(reference, books)}</span>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Ir até o capítulo"
          title="Ir até o capítulo"
          className="ml-auto"
          onClick={() => onGo(reference.refBookOrder, reference.refChapter, reference.refStartVerse ?? 1)}
        >
          <ArrowUpRight />
        </Button>
      </div>
      {verses === "loading" ? (
        <ReferenceContentSkeleton paragraphs={1} />
      ) : verses === "error" ? (
        <p className="text-[12px] text-destructive">Não foi possível carregar o versículo.</p>
      ) : (
        <div className="flex flex-col gap-1 text-[14.5px] leading-relaxed text-foreground/90">
          {verses.map((v) => (
            <p key={v.id}>
              {v.verse !== null && <span className="mr-1.5 font-mono text-[11px] text-muted-foreground">{v.verse}</span>}
              <BibleVerseText text={v.text ?? "texto não disponível nesta tradução"} markers={v.text ? v.markers : null} />
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
