"use client";

import { useCallback, useEffect, useState } from "react";
import { BookOpen, Check, Download, Monitor, Plus, RefreshCw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { SegmentedPills } from "@/components/ui/segmented-pills";
import { Skeleton } from "@/components/ui/skeleton";
import { listBibleCatalog, type BibleCatalogEntry } from "@/app/(app)/bible-import-actions";
import { BIBLE_LANGUAGES } from "@/lib/bible/import/catalog-shared";
import { formatFileSize } from "@/lib/file-types";
import { useIsMobile } from "@/hooks/ui/use-device";
import { listBibleTranslations, type BibleTranslationInfo } from "@/app/(app)/bible-translations-actions";
import { useBibleLibrary } from "@/hooks/use-bible-library";
import { usePreferencesStore } from "@/lib/store/preferences-store";
import { notify } from "@/components/ui/toaster";

/**
 * The user's Bibles: which ones are in the library, which one is read
 * everywhere, and the ones already imported that can be added. Shared by
 * Settings → Bíblias and the vault the /bible header opens.
 */
export function BibleLibraryList() {
  const { library, primary } = useBibleLibrary();
  const setBibleLibrary = usePreferencesStore((s) => s.setBibleLibrary);
  const [translations, setTranslations] = useState<BibleTranslationInfo[] | null | "error">(null);

  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    void listBibleTranslations()
      .then((result) => {
        if (!cancelled) setTranslations(result.translations ?? "error");
      })
      .catch(() => {
        if (!cancelled) setTranslations("error");
      });
    return () => {
      cancelled = true;
    };
  }, [revision]);

  if (translations === null) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-14 w-full rounded-2xl" />
        <Skeleton className="h-14 w-full rounded-2xl" />
      </div>
    );
  }
  if (translations === "error") {
    return <p className="text-[12.5px] text-muted-foreground">Não foi possível carregar as Bíblias agora. Verifique a conexão.</p>;
  }

  const ready = translations.filter((t) => t.status === "ready");
  const mine = library.map((id) => ready.find((t) => t.id === id)).filter((t): t is BibleTranslationInfo => !!t);
  const available = ready.filter((t) => !library.includes(t.id));

  function add(id: string) {
    // The first Bible added becomes the one that is read.
    setBibleLibrary([...library, id], library.length === 0 ? id : undefined);
    notify.success("Bíblia adicionada");
  }

  function remove(id: string) {
    const next = library.filter((x) => x !== id);
    setBibleLibrary(next, id === primary ? (next[0] ?? null) : undefined);
  }

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h4 className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Minha biblioteca</h4>
        {mine.length === 0 ? (
          <p className="text-[12.5px] text-muted-foreground">Você ainda não tem nenhuma Bíblia. Adicione uma abaixo.</p>
        ) : (
          mine.map((t) => (
            <BibleRow key={t.id} translation={t}>
              {t.id === primary ? (
                <Badge variant="outline" className="h-auto rounded-full font-mono text-[10px]">
                  <Check className="size-3" /> Principal
                </Badge>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full text-[12.5px]"
                  onClick={() => setBibleLibrary(library, t.id)}
                >
                  Usar como principal
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remover ${t.name} da biblioteca`}
                className="rounded-full"
                onClick={() => remove(t.id)}
              >
                <X className="size-4" />
              </Button>
            </BibleRow>
          ))
        )}
      </section>

      {available.length > 0 && (
        <section className="flex flex-col gap-2">
          <h4 className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Disponíveis</h4>
          {available.map((t) => (
            <BibleRow key={t.id} translation={t}>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Plus className="size-3.5" />}
                className="rounded-full text-[12.5px]"
                onClick={() => add(t.id)}
              >
                Adicionar
              </Button>
            </BibleRow>
          ))}
        </section>
      )}

      <BibleImportSection
        onImported={(id) => {
          reload();
          if (!library.includes(id)) setBibleLibrary([...library, id], library.length === 0 ? id : undefined);
        }}
      />
    </div>
  );
}

/** "Baixar do jw.org": imports a Study/Reference Bible into the shared registry. Computer only. */
function BibleImportSection({ onImported }: { onImported: (translationId: string) => void }) {
  const isMobile = useIsMobile();
  const [language, setLanguage] = useState<string>("T");
  const [entries, setEntries] = useState<BibleCatalogEntry[] | null | "error">(null);
  const [busy, setBusy] = useState<{ id: string; label: string; fraction: number } | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (isMobile) return;
    let cancelled = false;
    void listBibleCatalog(language)
      .then((result) => {
        if (!cancelled) setEntries(result.entries ?? "error");
      })
      .catch(() => {
        if (!cancelled) setEntries("error");
      });
    return () => {
      cancelled = true;
    };
  }, [language, isMobile, revision]);

  async function run(entry: BibleCatalogEntry) {
    setBusy({ id: entry.id, label: "Preparando", fraction: 0 });
    try {
      const { importBibleFromJw } = await import("@/lib/bible/import/run-import");
      const { translationId } = await importBibleFromJw(entry.symbol, entry.languageCode, (p) =>
        setBusy({ id: entry.id, label: p.label, fraction: p.fraction })
      );
      notify.success("Bíblia importada");
      setRevision((n) => n + 1);
      onImported(translationId);
    } catch (error) {
      notify.error(error instanceof Error ? error.message : "A importação falhou.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="flex flex-col gap-2">
      <h4 className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Baixar do jw.org</h4>
      {isMobile ? (
        <p className="flex items-start gap-2 rounded-2xl border border-border bg-secondary/40 px-4 py-3 text-[12.5px] leading-relaxed text-muted-foreground">
          <Monitor className="mt-0.5 size-4 shrink-0 text-accent" />
          Importar uma Bíblia nova exige o computador: o arquivo tem mais de 100 MB e é lido no navegador. Depois de importada,
          ela aparece aqui e pode ser adicionada à sua biblioteca no celular.
        </p>
      ) : (
        <>
          <SegmentedPills
            size="sm"
            aria-label="Idioma"
            value={language}
            onChange={(value) => {
              setEntries(null);
              setLanguage(value);
            }}
            options={BIBLE_LANGUAGES.map((l) => ({ value: l.code, label: l.name }))}
          />
          {entries === null ? (
            <Skeleton className="h-14 w-full rounded-2xl" />
          ) : entries === "error" ? (
            <p className="text-[12.5px] text-muted-foreground">Não foi possível consultar o jw.org agora.</p>
          ) : entries.length === 0 ? (
            <p className="text-[12.5px] text-muted-foreground">Nenhuma Bíblia encontrada nesse idioma.</p>
          ) : (
            entries.map((entry) => (
              <div key={entry.id} className="flex flex-col gap-2 rounded-2xl border border-border bg-secondary/40 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">{entry.name}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {entry.kind === "study" ? "Bíblia de estudo" : "Com referências"}
                      {entry.sizeBytes ? ` · ${formatFileSize(entry.sizeBytes)}` : ""}
                    </span>
                  </div>
                  {entry.installed && !entry.updateAvailable ? (
                    <Badge variant="outline" className="h-auto rounded-full font-mono text-[10px]">
                      <Check className="size-3" /> Importada
                    </Badge>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy !== null}
                      leftIcon={entry.updateAvailable ? <RefreshCw className="size-3.5" /> : <Download className="size-3.5" />}
                      className="rounded-full text-[12.5px]"
                      onClick={() => void run(entry)}
                    >
                      {entry.updateAvailable ? "Atualizar" : "Importar"}
                    </Button>
                  )}
                </div>
                {busy?.id === entry.id && (
                  <div className="flex flex-col gap-1">
                    <Progress value={Math.round(busy.fraction * 100)} />
                    <span className="font-mono text-[11px] text-muted-foreground">{busy.label}…</span>
                  </div>
                )}
              </div>
            ))
          )}
        </>
      )}
    </section>
  );
}

function BibleRow({ translation, children }: { translation: BibleTranslationInfo; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-secondary/40 px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <BookOpen className="size-4 shrink-0 text-accent" />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{translation.name}</span>
          <span className="font-mono text-[11px] text-muted-foreground">
            {translation.languageCode} · {translation.kind === "study" ? "Bíblia de estudo" : "Com referências"}
          </span>
        </div>
      </div>
      <div className="flex items-center gap-1">{children}</div>
    </div>
  );
}

/** Settings → Bíblias. */
export function BibleLibraryCard() {
  return (
    <section className="flex w-full flex-col gap-4 rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-6">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <BookOpen className="size-4 text-accent" />
          <h2 className="font-heading text-base">Minhas Bíblias</h2>
        </div>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          A Bíblia principal é a lida em todo o app: leitor, citações, painéis e janelas. As marcações valem para todas as
          Bíblias do mesmo idioma.
        </p>
      </div>
      <BibleLibraryList />
    </section>
  );
}
