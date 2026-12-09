import { useEffect, useState } from "react";
import { getBibleOfflineInfo } from "@/lib/offline/bible-offline";
import { usePrimaryBibleId } from "@/hooks/use-bible-library";

/** Shared by every caller, so a panel with a dozen excerpts asks IndexedDB once per Bible. */
const known = new Map<string, boolean>();

/**
 * Whether the Bible the user reads is on this device (Settings → Bíblia offline).
 * Starts `false` and settles after one IndexedDB read, so anything gated on it
 * simply isn't offered until it's known to work.
 */
export function useBibleDownloaded(): boolean {
  const bibleId = usePrimaryBibleId();
  const [fetched, setFetched] = useState<{ id: string | undefined; value: boolean } | null>(null);

  useEffect(() => {
    if (!bibleId) return;
    let cancelled = false;
    void getBibleOfflineInfo(bibleId).then((info) => {
      known.set(bibleId, info !== null);
      if (!cancelled) setFetched({ id: bibleId, value: info !== null });
    });
    return () => {
      cancelled = true;
    };
  }, [bibleId]);

  if (!bibleId) return false;
  return fetched?.id === bibleId ? fetched.value : (known.get(bibleId) ?? false);
}
