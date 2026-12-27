import { NoteBodySkeleton } from "@/components/content/note-body-skeleton";
import { Skeleton } from "@/components/ui/skeleton";

export default function NoteLoading() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="flex items-center gap-2 px-4 py-2 sm:px-6">
        <Skeleton className="h-9 w-20 rounded-full" />
        <div className="ml-auto flex items-center gap-2">
          <Skeleton className="size-9 rounded-full" />
          <Skeleton className="size-9 rounded-full" />
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 pb-16 sm:px-6">
        <NoteBodySkeleton />
      </div>
    </div>
  );
}
