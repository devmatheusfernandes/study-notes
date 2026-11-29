"use client";

import { useState } from "react";
import { getStrongEntry } from "@/app/(app)/strong-actions";
import type { StrongEntry } from "@/lib/strong/types";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/toaster";
import { JwpubSidePanel } from "./jwpub-side-panel";
import { ReferenceContentSkeleton } from "./reference-surface-skeleton";

interface StrongSurfaceProps {
  open: boolean;
  entry: StrongEntry | null;
  isLoading: boolean;
  error?: string | null;
  onClose: () => void;
}

/** "1a2) texto" lines, indented by how deep the code goes; a line without a code continues the previous sense. */
function parseSenses(definition: string) {
  const senses: { code: string | null; depth: number; text: string }[] = [];
  for (const line of definition.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    const match = /^(\d+[a-z0-9]*)\)\s*(.*)$/.exec(text);
    if (match) {
      const depth = match[1].match(/\d+|[a-z]+/g)?.length ?? 1;
      senses.push({ code: match[1], depth, text: match[2] });
    } else if (senses.length > 0) {
      senses[senses.length - 1].text += ` ${text}`;
    } else {
      senses.push({ code: null, depth: 1, text });
    }
  }
  return senses;
}

function Label({ children }: { children: React.ReactNode }) {
  return <span className="font-mono text-[10px] tracking-[0.08em] text-muted-foreground">{children}</span>;
}

function EntryBody({ entry, onOpenRelated }: { entry: StrongEntry; onOpenRelated: (id: string) => void }) {
  const hebrew = entry.language === "heb";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <span
          lang={hebrew ? (entry.isAramaic ? "arc" : "he") : "grc"}
          dir={hebrew ? "rtl" : "ltr"}
          className="self-start text-[28px] leading-snug"
        >
          {entry.lemma}
        </span>
        <span className="text-[14px] text-foreground/90">
          {entry.transliteration}
          {entry.pronunciation ? <span className="text-muted-foreground"> · {entry.pronunciation}</span> : null}
        </span>
        <Label>
          {[
            entry.id,
            hebrew ? (entry.isAramaic ? "ARAMAICO" : "HEBRAICO") : "GREGO",
            entry.partOfSpeech,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Label>
      </div>

      {entry.nameMeaning && <p className="text-[13.5px] italic text-foreground/90">{entry.nameMeaning}</p>}

      {entry.definition && (
        <ul className="flex flex-col gap-1.5 text-[13.5px] leading-relaxed text-foreground/90">
          {parseSenses(entry.definition).map((sense, index) => (
            <li key={index} className="flex gap-2" style={{ paddingLeft: (Math.min(sense.depth, 5) - 1) * 16 }}>
              {sense.code && <span className="shrink-0 font-mono text-[11px] leading-[1.9] text-accent">{sense.code}</span>}
              <span>{sense.text}</span>
            </li>
          ))}
        </ul>
      )}

      {(entry.origin || entry.related.length > 0) && (
        <div className="flex flex-col gap-1.5">
          <Label>ORIGEM</Label>
          {entry.origin && <p className="text-[13px] text-muted-foreground">{entry.origin}</p>}
          {entry.related.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {entry.related.map((id) => (
                <Button key={id} variant="ghost" size="sm" onClick={() => onOpenRelated(id)} className="text-accent">
                  {id}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}

      {entry.kjv && (
        <div className="flex flex-col gap-1.5">
          <Label>NA KING JAMES (INGLÊS)</Label>
          <p className="text-[13px] text-muted-foreground">{entry.kjv}</p>
        </div>
      )}

      <p className="border-t border-border pt-3 text-[11.5px] text-muted-foreground">
        Dicionário Bíblico Strong (Sociedade Bíblica do Brasil, 2002); lema e transliteração de OpenScriptures. Fonte
        externa: as definições podem trazer comentários teológicos do próprio dicionário.
      </p>
    </div>
  );
}

/** The panel for a Strong "@" chip. Related numbers open on top of the entry, with a back button. */
export function StrongSurface({ open, entry, isLoading, error, onClose }: StrongSurfaceProps) {
  const [stack, setStack] = useState<StrongEntry[]>([]);
  // A different chip (or a closed panel) starts over.
  const rootId = open ? (entry?.id ?? null) : null;
  const [seenRootId, setSeenRootId] = useState(rootId);
  if (seenRootId !== rootId) {
    setSeenRootId(rootId);
    setStack([]);
  }

  const shown = stack[stack.length - 1] ?? entry;

  function openRelated(id: string) {
    void getStrongEntry(id)
      .then((result) => {
        const next = result.entry;
        if (next) setStack((prev) => [...prev, next]);
        else notify.error("Não foi possível abrir o verbete", result.error);
      })
      .catch(() => notify.error("Sem conexão para abrir o verbete"));
  }

  return (
    <JwpubSidePanel
      open={open}
      title={shown ? `Strong ${shown.id}` : "Strong"}
      onClose={onClose}
      onBack={stack.length > 0 ? () => setStack((prev) => prev.slice(0, -1)) : undefined}
    >
      {isLoading ? (
        <ReferenceContentSkeleton paragraphs={3} withHeading />
      ) : shown ? (
        <EntryBody key={shown.id} entry={shown} onOpenRelated={openRelated} />
      ) : (
        <p className="text-[13.5px] text-muted-foreground">{error ?? "Verbete não encontrado."}</p>
      )}
    </JwpubSidePanel>
  );
}
