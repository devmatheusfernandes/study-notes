"use client";

import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BIBLE_DIVISION_BG, divisionForBook } from "@/lib/bible/book-divisions";
import { BIBLE_BOOK_CHAPTER_COUNTS } from "@/lib/bible/parse-reference";
import { useDevice } from "@/hooks/ui/use-device";
import { BibleBookOutline } from "./bible-book-outline";

interface BibleChapterGridProps {
  bookName: string;
  /** Canonical 1-66 order of the book being shown — only used to tint the grid with that book's section colour. */
  bookOrder: number | null;
  onSelectChapter: (chapter: number) => void;
  /** Jumping in from the book outline lands on a specific verse, not just the chapter. */
  onSelectSection: (chapter: number, verse: number | null) => void;
  onBack: () => void;
}

type PickerTab = "capitulos" | "esboco";

/**
 * Second screen of /bible's book/chapter picker, matching the JW Library app:
 * the chapter grid with the book's contents beside it (under it in a narrow
 * column); on a phone the two are tabs, since Salmos alone has ~556 outline
 * rows and would bury the grid.
 */
export function BibleChapterGrid({
  bookName,
  bookOrder,
  onSelectChapter,
  onSelectSection,
  onBack,
}: BibleChapterGridProps) {
  const [tab, setTab] = useState<PickerTab>("capitulos");
  const { isMobile } = useDevice();
  // Fixed by the canon, so the grid is right from the first frame.
  const chapterCount = bookOrder ? (BIBLE_BOOK_CHAPTER_COUNTS[bookOrder] ?? 0) : 0;

  // Every chapter of a book belongs to that book's section, so the whole grid
  // takes one tint — the same colour the book's own tile had on the previous
  // screen, which is what makes the transition between the two read as
  // "still inside Mateus".
  const divisionBg = bookOrder ? BIBLE_DIVISION_BG[divisionForBook(bookOrder)] : "bg-secondary";
  const chapterButtons = Array.from({ length: chapterCount }, (_, i) => i + 1).map((chapter) => (
    <button
      key={chapter}
      type="button"
      onClick={() => onSelectChapter(chapter)}
      className={cn(
        "flex aspect-square items-center justify-center text-[13px] text-bible-foreground transition-colors hover:bg-accent hover:text-accent-foreground",
        divisionBg
      )}
    >
      {chapter}
    </button>
  ));

  return (
    <div className="flex flex-col gap-6 px-4 py-6 sm:px-6">
      <button
        type="button"
        onClick={onBack}
        className="flex w-fit items-center gap-1.5 rounded-full bg-secondary px-3 py-1.5 text-[13px] text-foreground/80 transition-colors hover:bg-surface"
      >
        <ChevronLeft className="size-4" />
        {bookName}
      </button>

      <h1 className="font-heading text-2xl uppercase">{bookName}</h1>

      {isMobile ? (
        <Tabs value={tab} onValueChange={(value) => setTab(value as PickerTab)}>
          <TabsList className="self-start">
            <TabsTrigger value="capitulos">Capítulos</TabsTrigger>
            <TabsTrigger value="esboco">Esboço</TabsTrigger>
          </TabsList>

          <TabsContent value="capitulos" className="pt-2">
            <div className="grid grid-cols-5 gap-2 sm:grid-cols-8">{chapterButtons}</div>
          </TabsContent>

          <TabsContent value="esboco" className="pt-2">
            <BibleBookOutline key={bookOrder} bookOrder={bookOrder} active={tab === "esboco"} onSelectSection={onSelectSection} />
          </TabsContent>
        </Tabs>
      ) : (
        <div className="@container">
          <div className="flex flex-col gap-10 @5xl:flex-row @5xl:items-start">
            <div className="grid w-full max-w-[618px] shrink-0 grid-cols-[repeat(auto-fill,minmax(52px,1fr))] content-start gap-0.5 @5xl:w-1/2 @5xl:grid-cols-10">
              {chapterButtons}
            </div>
            <section className="flex min-w-0 flex-1 flex-col gap-4">
              <h2 className="font-heading text-2xl uppercase">Conteúdo do livro</h2>
              <BibleBookOutline key={bookOrder} bookOrder={bookOrder} active layout="book" onSelectSection={onSelectSection} />
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
