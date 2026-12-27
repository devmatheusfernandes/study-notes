import { Skeleton } from "@/components/ui/skeleton";

/**
 * The one "note is loading" drawing: the /notes/[id] route fallback and the
 * editor's wait for a shared document use it, so the two waits look like one.
 */
export function NoteBodySkeleton() {
  return (
    <div className="flex flex-col gap-4 pt-2" aria-busy>
      <Skeleton className="h-10 w-3/4 rounded-xl" />
      <Skeleton className="h-4 w-28 rounded-md" />
      <div className="flex flex-col gap-3 pt-4">
        <Skeleton className="h-4 w-full rounded-md" />
        <Skeleton className="h-4 w-[92%] rounded-md" />
        <Skeleton className="h-4 w-[85%] rounded-md" />
        <Skeleton className="h-4 w-[96%] rounded-md" />
        <Skeleton className="h-4 w-[70%] rounded-md" />
      </div>
    </div>
  );
}
