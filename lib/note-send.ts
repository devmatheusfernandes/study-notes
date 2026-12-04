import { notify } from "@/components/ui/toaster";
import { bodyToPlainText } from "@/lib/note-preview";
import { downloadFile, shareFile, shareNote } from "@/lib/share";

/** A note's "Enviar…" actions, offered from its card's menu. */
export async function sendNoteAsPdf(title: string, body: string) {
  const name = title.trim() || "Nota";
  try {
    const { noteToPdfFile } = await import("@/lib/note-pdf");
    const result = await shareFile(await noteToPdfFile(name, body), name);
    if (result === "downloaded") notify.success("PDF gerado", "O arquivo foi baixado.");
  } catch {
    notify.error("Não foi possível gerar o PDF", "Tente novamente.");
  }
}

/** Desktop: the share sheet (Windows/macOS have one) isn't what you want for keeping a copy. */
export async function downloadNoteAsPdf(title: string, body: string) {
  const name = title.trim() || "Nota";
  try {
    const { noteToPdfFile } = await import("@/lib/note-pdf");
    downloadFile(await noteToPdfFile(name, body));
    notify.success("PDF baixado");
  } catch {
    notify.error("Não foi possível gerar o PDF", "Tente novamente.");
  }
}

export async function sendNoteAsText(title: string, body: string) {
  const result = await shareNote(title.trim() || "Nota", bodyToPlainText(body));
  if (result === "copied") notify.success("Copiado", "O conteúdo da nota foi copiado.");
}
