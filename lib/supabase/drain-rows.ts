import "server-only";
import type { createAdminClient } from "./admin";

/** Per request: the API role cancels a statement at 8 s, so a wipe runs in slices and is called again. */
export const DRAIN_BUDGET_MS = 6_000;

/**
 * Deletes a table's rows (all, or those matching `filter`) a slice at a time,
 * ordered by `key`, which must be unique within them. Returns false when the
 * deadline passed with rows still left.
 */
export async function drainRows(
  admin: ReturnType<typeof createAdminClient>,
  { table, key, slice, filter }: { table: string; key: string; slice: number; filter?: [column: string, value: string] },
  deadline: number
): Promise<boolean> {
  for (;;) {
    if (Date.now() > deadline) return false;
    let probe = admin.from(table).select(key);
    if (filter) probe = probe.eq(...filter);
    const { data, error } = await probe.order(key, { ascending: true }).range(slice, slice);
    if (error) throw new Error(error.message);
    const bound = (data?.[0] as unknown as Record<string, string | number> | undefined)?.[key];

    // The `not null` is for the safeupdate extension, which refuses a delete with no condition.
    let remove = admin.from(table).delete().not(key, "is", null);
    if (filter) remove = remove.eq(...filter);
    if (bound !== undefined) remove = remove.lt(key, bound);
    const { error: removeError } = await remove;
    if (removeError) throw new Error(removeError.message);
    if (bound === undefined) return true;
  }
}
