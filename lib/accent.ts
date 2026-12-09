/**
 * The app's colour theme (Settings → Aparência → Cor do tema): which hue the
 * interactive colours take. Independent of light/dark, and stored per device in
 * localStorage like the light/dark choice — what suits a screen is a property of
 * the device. The CSS lives in app/globals.css under `[data-accent]`.
 */
export const ACCENTS = [
  { value: "amber", label: "Âmbar" },
  { value: "purple", label: "Roxo" },
  { value: "blue", label: "Azul" },
] as const;

export type Accent = (typeof ACCENTS)[number]["value"];

export const DEFAULT_ACCENT: Accent = "amber";
export const ACCENT_STORAGE_KEY = "study-notes:accent";

export function isAccent(value: unknown): value is Accent {
  return ACCENTS.some((accent) => accent.value === value);
}

/**
 * Runs in <head> before first paint, so a saved choice never flashes the
 * default hue. Kept tiny and dependency-free; the list is injected so it can't
 * drift from ACCENTS.
 */
export const ACCENT_INIT_SCRIPT = `try{var a=localStorage.getItem(${JSON.stringify(ACCENT_STORAGE_KEY)});document.documentElement.dataset.accent=${JSON.stringify(
  ACCENTS.map((x) => x.value)
)}.indexOf(a)>-1?a:${JSON.stringify(DEFAULT_ACCENT)}}catch(e){document.documentElement.dataset.accent=${JSON.stringify(DEFAULT_ACCENT)}}`;

export function readAccent(): Accent {
  try {
    const stored = localStorage.getItem(ACCENT_STORAGE_KEY);
    return isAccent(stored) ? stored : DEFAULT_ACCENT;
  } catch {
    return DEFAULT_ACCENT;
  }
}

export function applyAccent(accent: Accent) {
  document.documentElement.dataset.accent = accent;
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, accent);
  } catch {
    // Private mode: the choice just lasts until the tab closes.
  }
  window.dispatchEvent(new Event("study-notes:accent"));
}
