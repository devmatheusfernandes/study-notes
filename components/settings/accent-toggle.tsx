"use client";

import { useSyncExternalStore } from "react";
import { SegmentedPills } from "@/components/ui/segmented-pills";
import { ACCENTS, DEFAULT_ACCENT, applyAccent, isAccent, readAccent, type Accent } from "@/lib/accent";

const CHANGE_EVENT = "study-notes:accent";

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** A round swatch in the hue's own colour — `data-accent` scopes the tokens to just this dot. */
function swatch(accent: Accent) {
  return function Swatch({ className }: { className?: string }) {
    return <span data-accent={accent} aria-hidden className={`inline-block rounded-full bg-primary ring-1 ring-foreground/15 ${className ?? ""}`} />;
  };
}

const OPTIONS = ACCENTS.map((accent) => ({ value: accent.value, label: accent.label, icon: swatch(accent.value) }));

/** Same segmented-pill look as ThemeToggle, so Aparência's controls read as one set. */
export function AccentToggle() {
  // localStorage only exists on the client; the server snapshot is the default.
  const accent = useSyncExternalStore(subscribe, readAccent, () => DEFAULT_ACCENT);

  return (
    <SegmentedPills
      aria-label="Cor do tema"
      options={OPTIONS}
      value={isAccent(accent) ? accent : DEFAULT_ACCENT}
      onChange={applyAccent}
    />
  );
}
