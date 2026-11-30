"use client";

import { ConfirmVault } from "@/components/ui/confirm-vault";
import { usePublicationConflictStore } from "@/lib/store/publication-conflict-store";

export function PublicationConflictHost() {
  const conflict = usePublicationConflictStore((s) => s.conflict);
  const open = usePublicationConflictStore((s) => s.resolver !== null);
  const answer = usePublicationConflictStore((s) => s.answer);

  const several =
    conflict && conflict.copies > 1 ? ` Há ${conflict.copies} cópias; a mais recente será atualizada.` : "";

  return (
    <ConfirmVault
      open={open}
      onOpenChange={(next) => {
        if (!next) answer("cancel");
      }}
      title="Você já tem esta publicação"
      description={
        conflict
          ? `“${conflict.title}” já está na biblioteca. Atualizar troca o arquivo e mantém a pasta, as etiquetas, os destaques e as respostas.${several}`
          : undefined
      }
      confirmLabel="Atualizar"
      destructive={false}
      onConfirm={() => answer("update")}
      secondaryLabel="Manter as duas"
      onSecondary={() => answer("keep")}
    />
  );
}
