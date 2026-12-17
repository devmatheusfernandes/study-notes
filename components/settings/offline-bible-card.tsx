"use client";

import { useCallback, useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmVault } from "@/components/ui/confirm-vault";
import { Progress } from "@/components/ui/progress";
import { notify } from "@/components/ui/toaster";
import { listBibleTranslations } from "@/app/(app)/bible-translations-actions";
import { useBibleLibrary } from "@/hooks/use-bible-library";
import { formatBytes } from "@/lib/format-bytes";
import {
  downloadBible,
  listBibleOfflineCopies,
  removeOfflineBible,
  type BibleOfflineInfo,
} from "@/lib/offline/bible-offline";

/** Keeps whole Bibles on this device so citations (@), the reader and the Traduções tab resolve instantly, with no connection. */
export function OfflineBibleCard() {
  const { library, primary } = useBibleLibrary();
  const [copies, setCopies] = useState<BibleOfflineInfo[] | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  // One download at a time; the rest wait in line.
  const [queue, setQueue] = useState<string[]>([]);
  const [progress, setProgress] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const current = queue[0] ?? null;

  const load = useCallback(async () => {
    setCopies(await listBibleOfflineCopies());
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
    void listBibleTranslations()
      .then((result) => setNames(new Map((result.translations ?? []).map((t) => [t.id, t.name]))))
      .catch(() => {});
  }, [load]);

  useEffect(() => {
    if (!current) return;
    // Not cancelled on unmount: the download itself keeps going and saves the copy.
    void (async () => {
      const result = await downloadBible(current, setProgress);
      if (result.error) notify.error(result.error);
      else notify.success("Bíblia salva neste aparelho");
      await load();
      setProgress(0);
      setQueue((q) => (q[0] === current ? q.slice(1) : q));
    })();
  }, [current, load]);

  async function remove(id: string) {
    await removeOfflineBible(id);
    notify.success("Bíblia removida do aparelho");
    await load();
  }

  const enqueue = (ids: string[]) => setQueue((q) => [...q, ...ids.filter((id) => !q.includes(id))]);
  const copyOf = (id: string) => copies?.find((c) => c.translationId === id);
  // The library first, then anything still on the device that has since left it.
  const rows = [...library, ...(copies ?? []).map((c) => c.translationId).filter((id) => !library.includes(id))];
  const missing = copies === null ? [] : library.filter((id) => !copyOf(id) && !queue.includes(id));

  return (
    <>
      <section className="flex w-full flex-col gap-4 rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-6">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <BookOpen className="size-4 text-accent" />
            <h2 className="font-heading text-base">Bíblias offline</h2>
          </div>
          <p className="text-[12.5px] text-muted-foreground">
            Salve o texto completo neste aparelho. As citações com @ e a aba Traduções aparecem na hora e funcionam sem
            internet. Cada Bíblia ocupa cerca de 5 MB e some ao sair da conta.
          </p>
        </div>

        {rows.length === 0 && (
          <p className="text-[12.5px] text-muted-foreground">Adicione uma Bíblia à sua biblioteca para salvá-la aqui.</p>
        )}

        {rows.map((id) => {
          const copy = copyOf(id);
          const downloading = current === id;
          const waiting = !downloading && queue.includes(id);
          return (
            <div key={id} className="flex flex-col gap-2 rounded-2xl border border-border bg-secondary/40 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">
                    {names.get(id) ?? id}
                    {id === primary && <span className="ml-1.5 font-mono text-[10px] text-accent">principal</span>}
                  </span>
                  <span className="text-[12px] text-muted-foreground">
                    {copy
                      ? `${formatBytes(copy.bytes)} · baixada em ${new Date(copy.downloadedAt).toLocaleDateString("pt-BR")}${copy.legacy ? " · cópia antiga, sem as letras de notas e referências" : ""}`
                      : "Não está neste aparelho"}
                  </span>
                </div>
                {copies === null ? null : downloading || waiting ? (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {downloading ? `Baixando… ${Math.round(progress * 100)}%` : "Na fila"}
                  </span>
                ) : (
                  <div className="flex gap-1">
                    {(!copy || copy.legacy) && (
                      <Button size="sm" variant="outline" className="rounded-full text-[12.5px]" onClick={() => enqueue([id])}>
                        {copy ? "Atualizar" : "Baixar"}
                      </Button>
                    )}
                    {copy && (
                      <Button variant="ghost" size="sm" className="rounded-full text-[12.5px]" onClick={() => setRemoving(id)}>
                        Remover
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {downloading && <Progress value={Math.round(progress * 100)} />}
            </div>
          );
        })}

        {missing.length > 1 && (
          <Button size="sm" className="self-end rounded-full" onClick={() => enqueue(missing)}>
            Baixar todas
          </Button>
        )}
      </section>

      <ConfirmVault
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="Remover a Bíblia do aparelho?"
        description="O texto volta a ser buscado na internet. Você pode baixar de novo quando quiser."
        confirmLabel="Remover"
        onConfirm={() => {
          if (removing) void remove(removing);
        }}
      />
    </>
  );
}
