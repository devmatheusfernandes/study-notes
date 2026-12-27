/** Which app routes can live in a workspace tab, and how a tab is named and de-duplicated. */

// Settings, the trash and the personal study library are ordinary pages of the whole window, not tabs.
const TAB_ROUTES = ["/notes", "/bible", "/chats", "/archived", "/docs"];

/** Pages of the whole window that a tab's page can ask the shell to open. */
export const SHELL_ROUTES = ["/settings", "/trash", "/jwlibrary"];

export function isShellRoute(pathname: string): boolean {
  return SHELL_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}

/** The address the shell parks itself at while the workspace is showing. */
export const PARKED_PATH = "/workspace";

/** Whether the workspace (rather than an ordinary page) is what the shell shows at `pathname`. */
export function showsWorkspace(pathname: string): boolean {
  return pathname === PARKED_PATH || isTabRoute(pathname);
}

/** Routes shown in a tab. Auth pages, API routes and the offline shell never are. */
export function isTabRoute(pathname: string): boolean {
  if (pathname.startsWith("/notes-offline")) return false;
  return TAB_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}

export type TabKind = "root" | "note" | "publication" | "bible" | "chat" | "other";

export function pathOf(href: string): string {
  const i = href.search(/[?#]/);
  return i === -1 ? href : href.slice(0, i);
}

export function queryOf(href: string): string {
  const i = href.indexOf("?");
  return i === -1 ? "" : href.slice(i + 1).split("#")[0];
}

/**
 * The tab that already shows what `href` points at, if any. A note or chat is one
 * tab, however it was reached; Bible chapters and the root folder may repeat, so
 * only an identical address (or a plain "open the Bible" with no chapter) matches.
 */
export function sameTarget(a: string, b: string): boolean {
  const pa = pathOf(a);
  const pb = pathOf(b);
  if (pa !== pb) return false;
  if (pa === "/notes/new") return false;
  if (pa === "/bible") return queryOf(b) === "" || queryOf(a) === queryOf(b);
  if (pa === "/notes") return queryOf(b) === "" || queryOf(a) === queryOf(b);
  return true;
}

export function kindOfHref(href: string): TabKind {
  const p = pathOf(href);
  if (p === "/notes") return "root";
  if (p.startsWith("/notes/")) return "note";
  if (p === "/bible") return "bible";
  if (p === "/chats" || p.startsWith("/chats/")) return "chat";
  return "other";
}

const STATIC_TITLES: Record<string, string> = {
  "/notes": "Notas",
  "/notes/new": "Nova nota",
  "/bible": "Bíblia",
  "/chats": "Chats",
  "/settings": "Configurações",
  "/trash": "Lixeira",
  "/archived": "Arquivadas",
  "/docs": "Docs",
  "/jwlibrary": "JW Library",
};

interface Sources {
  notes: { id: string; title: string; type: string }[];
  conversations: { id: string; title: string }[];
  history: { id: string; title: string }[];
}

/** A short name for a tab: what the store knows by now, else what the page reported. */
export function describeHref(href: string, sources: Sources, reported?: string): { title: string; kind: TabKind } {
  const p = pathOf(href);
  let kind = kindOfHref(href);
  let title: string | undefined = STATIC_TITLES[p];

  const noteId = p.startsWith("/notes/") ? p.slice("/notes/".length) : null;
  if (noteId && noteId !== "new") {
    const note = sources.notes.find((n) => n.id === noteId);
    if (note) {
      title = note.title.trim() || "Sem título";
      if (note.type === "jwpub") kind = "publication";
    }
  }
  const chatId = p.startsWith("/chats/") ? p.slice("/chats/".length) : null;
  if (chatId) title = sources.conversations.find((c) => c.id === chatId)?.title;
  if (p === "/bible") {
    const q = new URLSearchParams(queryOf(href));
    const book = q.get("book");
    const chapter = q.get("chapter");
    if (book && chapter) title = sources.history.find((h) => h.id === `bible:${book}:${chapter}`)?.title ?? reported;
  }
  if (!title && reported) title = reported;
  return { title: title ?? (kind === "note" ? "Nota" : kind === "chat" ? "Chat" : "Aba"), kind };
}

/** "Nota — Study Notes" → "Nota". */
export function cleanDocumentTitle(title: string): string {
  return title.replace(/\s+[—-]\s+Study Notes$/i, "").trim();
}
