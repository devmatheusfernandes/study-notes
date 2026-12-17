"use client";

import { useCallback, useEffect, useState } from "react";
import { BookMarked, BookOpen, Check, Download, Monitor, RefreshCw, SpellCheck } from "lucide-react";
import { create } from "zustand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { notify } from "@/components/ui/toaster";
import { listJwPublications, type JwPublicationEntry } from "@/app/(app)/jw-publications-actions";
import type { JwPublicationSymbol } from "@/lib/publications/jw-catalog";
import type { JwImportProgress } from "@/lib/publications/import-jw";
import { GLOSSARY_SYMBOL } from "@/lib/glossary/query";
import { formatFileSize } from "@/lib/file-types";
import { useIsMobile } from "@/hooks/ui/use-device";

const INFO: Record<
  JwPublicationSymbol,
  { name: string; icon: typeof BookOpen; countLabel: string; description: string; computerOnly: boolean }
> = {
  rsg: {
    name: "Guia de Pesquisa",
    icon: BookMarked,
    countLabel: "assuntos",
    description: "As citações por versículo da aba “Guia” e o índice de assuntos de A a Z da Bíblia.",
    computerOnly: true,
  },
  it: {
    name: "Estudo Perspicaz",
    icon: BookOpen,
    countLabel: "artigos",
    description: "Fica no botão “Perspicaz” da Bíblia, e as citações que apontam para ele abrem direto.",
    computerOnly: true,
  },
  [GLOSSARY_SYMBOL]: {
    name: "Glossário da Bíblia",
    icon: SpellCheck,
    countLabel: "termos",
    description: "Para citar numa nota: @gloss palavra.",
    computerOnly: false,
  },
};

/** Outside the component: an import keeps running when the user switches tabs, and only one runs at a time. */
const useImport = create<{ busy: (JwImportProgress & { symbol: JwPublicationSymbol }) | null; finished: number }>(() => ({
  busy: null,
  finished: 0,
}));

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault();
}

async function run(entry: JwPublicationEntry) {
  if (useImport.getState().busy) return;
  const { symbol } = entry;
  useImport.setState({ busy: { symbol, label: "Preparando", fraction: null } });
  window.addEventListener("beforeunload", warnBeforeLeaving);
  try {
    const { importJwPublication } = await import("@/lib/publications/import-jw");
    await importJwPublication(entry, (progress) => useImport.setState({ busy: { symbol, ...progress } }));
    notify.success(`${INFO[symbol].name} importado!`);
  } catch (error) {
    notify.error(`Não foi possível importar: ${INFO[symbol].name}`, error instanceof Error ? error.message : undefined);
  } finally {
    window.removeEventListener("beforeunload", warnBeforeLeaving);
    useImport.setState((s) => ({ busy: null, finished: s.finished + 1 }));
  }
}

/** Settings → Biblioteca: the shared publications, downloaded from jw.org. */
export function JwPublicationsCard() {
  const isMobile = useIsMobile();
  const busy = useImport((s) => s.busy);
  const finished = useImport((s) => s.finished);
  const [entries, setEntries] = useState<JwPublicationEntry[] | null | "error">(null);

  const load = useCallback(async () => {
    try {
      const result = await listJwPublications();
      setEntries(result.entries ?? "error");
    } catch {
      setEntries("error");
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load, finished]);

  return (
    <section className="flex w-full flex-col gap-4 rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-6">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Download className="size-4 text-accent" />
          <h2 className="font-heading text-base">Publicações do jw.org</h2>
        </div>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          Quando o arquivo muda no jw.org, aparece o botão “Atualizar”. Atualizar substitui a versão anterior inteira.
        </p>
      </div>

      {isMobile && (
        <p className="flex items-start gap-2 rounded-2xl border border-border bg-secondary/40 px-4 py-3 text-[12.5px] leading-relaxed text-muted-foreground">
          <Monitor className="mt-0.5 size-4 shrink-0 text-accent" />
          O Guia de Pesquisa e o Perspicaz exigem o computador: os arquivos têm mais de 100 MB e são lidos no navegador.
        </p>
      )}

      {entries === null ? (
        <>
          <Skeleton className="h-20 w-full rounded-2xl" />
          <Skeleton className="h-20 w-full rounded-2xl" />
          <Skeleton className="h-20 w-full rounded-2xl" />
        </>
      ) : entries === "error" ? (
        <p className="text-[12.5px] text-muted-foreground">Não foi possível carregar as publicações agora.</p>
      ) : (
        entries.map((entry) => {
          const info = INFO[entry.symbol];
          const Icon = info.icon;
          const { articles, verses, source } = entry;
          const imported = articles.importedAt !== null || !!verses?.importedAt;
          const current = articles.current && (verses?.current ?? true);
          const dates = [articles.importedAt, verses?.importedAt].filter((d): d is string => !!d).sort();
          const facts = [
            imported ? `${articles.count.toLocaleString("pt-BR")} ${info.countLabel}` : null,
            verses && verses.importedAt ? `${verses.count.toLocaleString("pt-BR")} citações` : null,
            dates.length ? `importado em ${new Date(dates[dates.length - 1]).toLocaleDateString("pt-BR")}` : null,
            source?.sizeBytes ? formatFileSize(source.sizeBytes) : null,
          ].filter(Boolean);
          const running = busy?.symbol === entry.symbol ? busy : null;

          return (
            <div key={entry.symbol} className="flex flex-col gap-2 rounded-2xl border border-border bg-secondary/40 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <Icon className="mt-0.5 size-4 shrink-0 text-accent" />
                  <div className="flex min-w-0 flex-col">
                    <span className="text-sm font-medium">{info.name}</span>
                    <span className="text-[12px] text-muted-foreground">{info.description}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{facts.join(" · ")}</span>
                  </div>
                </div>
                {!source ? (
                  <Badge variant="outline" className="h-auto rounded-full font-mono text-[10px]">
                    jw.org indisponível
                  </Badge>
                ) : current ? (
                  <Badge variant="outline" className="h-auto rounded-full font-mono text-[10px]">
                    <Check className="size-3" /> Importada
                  </Badge>
                ) : info.computerOnly && isMobile ? null : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    leftIcon={imported ? <RefreshCw className="size-3.5" /> : <Download className="size-3.5" />}
                    className="rounded-full text-[12.5px]"
                    onClick={() => void run(entry)}
                  >
                    {imported ? "Atualizar" : "Baixar"}
                  </Button>
                )}
              </div>
              {running && (
                <div className="flex flex-col gap-1">
                  {running.fraction !== null && <Progress value={Math.round(running.fraction * 100)} />}
                  <span className="font-mono text-[11px] text-muted-foreground">{running.label}…</span>
                </div>
              )}
            </div>
          );
        })
      )}
    </section>
  );
}
