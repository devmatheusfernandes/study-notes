"use client";

import { SpellCheck } from "lucide-react";
import { GlobalPublicationUploadCard } from "./global-publication-upload-card";
import { GLOSSARY_SYMBOL } from "@/lib/glossary/query";

/**
 *   1 — initial import (biblical and non-biblical terms, one document each)
 */
const GLOSSARY_IMPORT_VERSION = 1;

/** Document.Class of a biblical term (154) and of a non-biblical one (155); the rest is the title page. */
const TERM_CLASSES = new Set([154, 155]);

export function GlossaryUploadCard() {
  return (
    <GlobalPublicationUploadCard
      symbol={GLOSSARY_SYMBOL}
      importVersion={GLOSSARY_IMPORT_VERSION}
      heading="Glossário da Bíblia"
      icon={<SpellCheck className="size-4 text-accent" />}
      countLabel="termos"
      description={
        <>
          Glossário do jw.org (símbolo <code>nwtstg</code>, cerca de 1 MB). Baixe o <code>.jwpub</code> em{" "}
          <a
            href="https://www.jw.org/pt/biblioteca/livros/glossario-da-biblia/"
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:text-foreground"
          >
            jw.org
          </a>{" "}
          e envie aqui. Depois, digite <code>@gloss palavra</code> numa nota.
        </>
      }
      validate={(parsed) =>
        parsed.symbol.toLowerCase().startsWith(GLOSSARY_SYMBOL)
          ? null
          : `Isso parece ser "${parsed.title || parsed.symbol}", não o Glossário da Bíblia.`
      }
      includeChapter={(chapter) => chapter.docClass !== null && TERM_CLASSES.has(chapter.docClass)}
    />
  );
}
