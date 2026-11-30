/** Which global publication a Bible-search article came from, short enough for a badge. */
export function globalSourceLabel(publicationTitle: string): string {
  if (/gloss[áa]rio/i.test(publicationTitle)) return "Glossário";
  if (/guia/i.test(publicationTitle)) return "Guia de Pesquisa";
  return "Perspicaz";
}
