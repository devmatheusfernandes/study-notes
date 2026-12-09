"use client";

import { Vault, VaultContent, VaultDescription, VaultHeader, VaultTitle } from "@/components/ui/vault";
import { BibleLibraryList } from "@/components/settings/bible-library-card";

/** The user's Bibles in a vault — opened from the /bible header (like JW Library's language picker) and from the "no Bible yet" notice. */
export function BibleLibraryVault({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Vault open={open} onOpenChange={onOpenChange}>
      <VaultContent aria-label="Bíblias">
        <VaultHeader>
          <VaultTitle>Bíblias</VaultTitle>
          <VaultDescription>Escolha a Bíblia principal e adicione outras à sua biblioteca.</VaultDescription>
        </VaultHeader>
        <div className="pt-3">
          <BibleLibraryList />
        </div>
      </VaultContent>
    </Vault>
  );
}
