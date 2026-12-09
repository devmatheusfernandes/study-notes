"use client";

import { useState } from "react";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BibleLibraryVault } from "./bible-library-vault";

/** Shown wherever a Bible text would be, for an account that hasn't added a Bible yet. */
export function NoBibleNotice({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`flex flex-col items-center gap-3 px-6 py-10 text-center ${className ?? ""}`}>
      <BookOpen className="size-8 text-muted-foreground" aria-hidden />
      <p className="font-heading text-lg">Nenhuma Bíblia adicionada</p>
      <p className="max-w-sm text-sm text-muted-foreground">
        Adicione uma Bíblia à sua biblioteca para ler os textos aqui.
      </p>
      <Button onClick={() => setOpen(true)}>Adicionar uma Bíblia</Button>
      <BibleLibraryVault open={open} onOpenChange={setOpen} />
    </div>
  );
}
