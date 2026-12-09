"use client";

import DOMPurify from "dompurify";
import type { BibleHtmlPreparer } from "./parse-bible-db";

/**
 * Browser twin of scripts/bible-study-html.mjs — same link rewriting and the
 * same sanitising profile, so an imported translation's study HTML is
 * indistinguishable from the seeded one. Done at import, never at read: the
 * database only holds trusted markup and the readers are plain renderers.
 *
 * Illustrations (`<img>`) are dropped: a translation's appendices would need
 * their own media upload, and a figure's caption reads fine without it.
 */

export function rewriteBibleStudyLinks(html: string, appendixMepsIds: Set<number> = new Set()) {
  if (typeof html !== "string") return "";

  return html.replace(
    /<a\b([^>]*?)href="jwpub:\/\/([^"]+)"([^>]*)>/gi,
    (_match, before: string, target: string, after: string) => {
      // b/NWTR/{livro}:{cap}:{verso}-{livro}:{cap}:{verso}
      const bible =
        /^b\/[^/]+\/(\d+):(\d+):(\d+)(?:-(\d+):(\d+):(\d+))?/.exec(target);
      if (bible) {
        const [, book, chapter, verse, endBook, endChapter, endVerse] = bible;
        // O fim só é anotado quando difere do início — a esmagadora maioria
        // das referências é de um versículo só (`40:1:1-40:1:1`), e repetir
        // a mesma tripla em todo link inflaria o HTML à toa.
        const isRange =
          endBook !== undefined &&
          (endBook !== book || endChapter !== chapter || endVerse !== verse);
        const endAttr = isRange
          ? ` data-bible-ref-end="${endBook}:${endChapter}:${endVerse}"`
          : "";
        return `<a${before}data-bible-ref="${book}:${chapter}:${verse}"${endAttr}${after}>`;
      }

      const pubRef = /^p\/T:(\d+)\/(?:(\d+)(?:-\d+)?(?::\d+)?)?$/.exec(target);
      if (pubRef) {
        const rawMepsId = Number(pubRef[1]);
        // O índice do Apêndice A ("Apêndice A" header's own TOC list) usa um
        // esquema de id "de menu" que é exatamente id_real − 9000 para seus 15
        // links (A1..A7-H) — verificado sem nenhum desvio contra os 15
        // artigos reais. Os índices de Apêndice B e C não têm esse offset;
        // usam o meps_document_id real do artigo diretamente. Sem esse
        // fallback, os 15 links do próprio índice de A ficariam mortos.
        const mepsId = appendixMepsIds.has(rawMepsId)
          ? rawMepsId
          : appendixMepsIds.has(rawMepsId + 9000)
            ? rawMepsId + 9000
            : null;

        // Um apêndice da própria Bíblia de Estudo: resolvido direto contra
        // bible_appendices, sem depender de o usuário ter importado nada.
        if (mepsId !== null) {
          return `<a${before}data-bible-appendix-ref="${mepsId}"${after}>`;
        }
        // Publicação externa de verdade (glossário, outra obra) — MESMO
        // atributo que resolveJwpubReferences em app/(app)/jwpub-actions.ts
        // já resolve, então fica clicável de graça quando o usuário tem
        // aquela publicação na biblioteca. Resolver aqui seria errado: se o
        // usuário importa a publicação depois, o link teria nascido morto.
        const pidAttr = pubRef[2] ? ` data-jwpub-pubref-pid="${pubRef[2]}"` : "";
        return `<a${before}data-jwpub-pubref="${rawMepsId}"${pidAttr}${after}>`;
      }

      // c/T:{id}/{faixa} e qualquer outro formato — preservados como texto,
      // sem clique. Resolver um documento da própria Bíblia de Estudo
      // exigiria um mapa MepsDocumentId → livro que não temos aqui.
      return `<a${before}data-bible-ref-raw="${target.replace(/"/g, "")}"${after}>`;
    }
  );
}


export function sanitizeStudyHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ALLOWED_ATTR: [
      "class", "id", "colspan", "rowspan",
      "data-pid", "data-fnid", "data-bid", "data-xtid",
      "data-bible-ref", "data-bible-ref-end", "data-bible-ref-raw",
      "data-jwpub-pubref", "data-jwpub-pubref-pid", "data-bible-appendix-ref",
    ],
    FORBID_TAGS: ["script", "style", "iframe", "form", "input", "object", "embed", "img"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "srcset", "href", "style", "src"],
  });
}

export function prepareStudyHtml(html: string, appendixMepsIds: Set<number> = new Set()): string {
  return sanitizeStudyHtml(rewriteBibleStudyLinks(html ?? "", appendixMepsIds));
}

/**
 * Title of an outline row: its HTML lists everything nested down to that node,
 * so the useful text is the DEEPEST `<li>`'s paragraph, minus the verse range
 * (`.altsize`), which the begin/end columns already carry.
 */
export function extractOutlineTitle(html: string): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  const items = doc.querySelectorAll("li");
  const deepest = items[items.length - 1];
  if (!deepest) return "";
  const paragraph = deepest.querySelector("p") ?? deepest;
  for (const altsize of paragraph.querySelectorAll(".altsize")) altsize.remove();
  return (paragraph.textContent ?? "").replace(/\s+/g, " ").trim();
}

export const bibleHtmlPreparer: BibleHtmlPreparer = {
  prepare: prepareStudyHtml,
  outlineTitle: extractOutlineTitle,
};
