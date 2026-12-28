"use client";

import type { BibleBook } from "@/app/(app)/bible-actions";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { BIBLE_BOOK_ABBREVIATIONS_PT, OLD_TESTAMENT_MAX_BOOK_ORDER } from "@/lib/bible/book-abbreviations";
import {
  BIBLE_DIVISION_BG,
  BIBLE_DIVISION_LABELS,
  divisionForBook,
} from "@/lib/bible/book-divisions";
import { BIBLE_BOOK_NAMES_PT } from "@/lib/bible/parse-reference";

// JW Library's tile measurements: the same 2px gap and 50px height at every width — only the
// number of columns changes. Side by side the two testaments take 4 and 3 columns, tiles up to 200px.
const GRID = "grid grid-cols-6 gap-0.5 @md:grid-cols-[repeat(auto-fill,minmax(150px,1fr))]";
const TILE = "aspect-square @md:aspect-auto @md:h-[50px]";
const SECTIONS = "flex max-w-[1432px] flex-col gap-6 @4xl:flex-row @4xl:items-start @4xl:gap-[26px]";

interface BibleBookGridProps {
  /** Fetched once by bible-reader.tsx and shared across all three screens — null while loading. */
  books: BibleBook[] | null;
  onSelectBook: (bookOrder: number) => void;
}

function BookButton({ book, onClick }: { book: BibleBook; onClick: () => void }) {
  const division = divisionForBook(book.bookOrder);
  // The short names JW Library shows ("1 Samuel", "Mateus"), not the Bible's own long titles.
  const name = book.bookOrder === 19 ? "Salmos" : (BIBLE_BOOK_NAMES_PT[book.bookOrder] ?? book.book);

  return (
    <button
      type="button"
      onClick={onClick}
      // The section name is the only place the colour coding is spelled out,
      // so it carries the meaning for anyone who can't tell the tints apart.
      title={`${book.book} — ${BIBLE_DIVISION_LABELS[division]}`}
      className={cn(
        "flex min-w-0 items-center justify-center overflow-hidden px-1 text-center text-[12px] leading-tight font-medium text-bible-foreground transition-colors hover:bg-accent hover:text-accent-foreground @md:justify-start @md:px-2.5 @md:text-left @md:text-[13.5px]",
        TILE,
        BIBLE_DIVISION_BG[division]
      )}
    >
      {/* Short Portuguese abbreviation on narrow screens (dense grid, full name wouldn't fit); the name on wider ones. */}
      <span className="hidden @md:inline">{name}</span>
      <span className="@md:hidden">{BIBLE_BOOK_ABBREVIATIONS_PT[book.bookOrder] ?? book.book.slice(0, 3)}</span>
    </button>
  );
}

/** Landing screen of /bible — full-page book grid grouped by testament, matching the JW Library app's own Bible navigation (not a Vault/drawer). */
export function BibleBookGrid({ books, onSelectBook }: BibleBookGridProps) {
  const oldTestament = (books ?? []).filter((b) => b.bookOrder <= OLD_TESTAMENT_MAX_BOOK_ORDER);
  const newTestament = (books ?? []).filter((b) => b.bookOrder > OLD_TESTAMENT_MAX_BOOK_ORDER);

  return (
    <div className="@container flex flex-col gap-6 px-4 py-6 sm:px-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-[10px] tracking-[0.08em] text-muted-foreground">NWT</span>
          <span className="font-heading text-xl">Bíblia</span>
        </div>

      </div>

      {books === null ? (
        <div className={SECTIONS}>
          {[0, 1].map((section) => (
            <div key={section} className={cn("flex min-w-0 flex-col gap-3", section === 0 ? "@4xl:flex-[4]" : "@4xl:flex-[3]")}>
              <Skeleton className="h-3 w-40 rounded" />
              <div className={cn(GRID, section === 0 ? "@4xl:grid-cols-4" : "@4xl:grid-cols-3")}>
                {Array.from({ length: section === 0 ? 39 : 27 }, (_, i) => (
                  <Skeleton key={i} className={cn("rounded-none", TILE)} />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className={SECTIONS}>
          <section className="flex min-w-0 flex-col gap-3 @4xl:flex-[4]">
            <h2 className="font-mono text-[11px] tracking-[0.08em] text-muted-foreground">
              ESCRITURAS HEBRAICO-ARAMAICAS
            </h2>
            <div className={cn(GRID, "@4xl:grid-cols-4")}>
              {oldTestament.map((book) => (
                <BookButton key={book.bookOrder} book={book} onClick={() => onSelectBook(book.bookOrder)} />
              ))}
            </div>
          </section>

          <section className="flex min-w-0 flex-col gap-3 @4xl:flex-[3]">
            <h2 className="font-mono text-[11px] tracking-[0.08em] text-muted-foreground">
              ESCRITURAS GREGAS CRISTÃS
            </h2>
            <div className={cn(GRID, "@4xl:grid-cols-3")}>
              {newTestament.map((book) => (
                <BookButton key={book.bookOrder} book={book} onClick={() => onSelectBook(book.bookOrder)} />
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
