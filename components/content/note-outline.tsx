"use client";

import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, type Variants } from "framer-motion";
import { useEditorState, type Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Vault, VaultContent, VaultTitle } from "@/components/ui/vault";
import {
  collapsedHeadings,
  sectionEnd,
  setHeadingCollapsed,
  topLevelChildren,
  type TopLevelChild,
} from "@/lib/tiptap/collapsible-headings";
import { cn } from "@/lib/utils";

/** Where a heading counts as "being read" and where a jump lands — just under the sticky note header. */
const HEADER_OFFSET = 96;
/** The column's width (`w-56`) and the least it keeps from the text, where the collapse chevrons sit. */
const COLUMN_WIDTH = 224;
const MIN_GAP = 32;

export interface NoteOutlineOptions {
  open: boolean;
  /** No room beside the text: shown as a bottom sheet instead of a column. */
  sheet: boolean;
  onClose: () => void;
}

interface OutlineItem {
  pos: number;
  level: number;
  text: string;
  /** Has something under it, so it can be collapsed. */
  collapsible: boolean;
  collapsed: boolean;
  /** The first words under it. */
  preview: string;
}

/** Enough for about three lines of the column. */
const PREVIEW_LENGTH = 140;

/** The start of the section that opens at `children[index]`, stopping at its first sub-heading. */
function sectionPreview(children: TopLevelChild[], index: number): string {
  let text = "";
  for (let i = index + 1; i < children.length && text.length <= PREVIEW_LENGTH; i++) {
    const { node } = children[i];
    if (node.type.name === "heading") break;
    text = `${text} ${node.textBetween(0, node.content.size, " ")}`.trim();
  }
  if (text.length <= PREVIEW_LENGTH) return text;
  const cut = text.slice(0, PREVIEW_LENGTH);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 60 ? cut.lastIndexOf(" ") : cut.length)}…`;
}

function readOutline(editor: Editor): OutlineItem[] {
  const children = topLevelChildren(editor.state.doc);
  const collapsed = collapsedHeadings(editor.state, children);
  return children.flatMap((child, index) => {
    if (child.node.type.name !== "heading") return [];
    return [
      {
        pos: child.pos,
        level: child.node.attrs.level as number,
        text: child.node.textContent.trim(),
        collapsible: sectionEnd(children, index) > index + 1,
        collapsed: collapsed.has(child.pos),
        preview: sectionPreview(children, index),
      },
    ];
  });
}

function headingElement(editor: Editor, pos: number): HTMLElement | null {
  const dom = editor.view.nodeDOM(pos);
  return dom instanceof HTMLElement ? dom : null;
}

function scrollParent(from: HTMLElement): HTMLElement | null {
  for (let node = from.parentElement; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/** Opens whatever collapsed section hides the heading, then scrolls it under the header. */
function goToHeading(editor: Editor, pos: number) {
  const children = topLevelChildren(editor.state.doc);
  const target = children.findIndex((c) => c.pos === pos);
  if (target === -1) return;

  const { state } = editor;
  const collapsed = collapsedHeadings(state, children);
  const tr = state.tr;
  let changed = false;
  for (let i = 0; i < target; i++) {
    const { pos: at } = children[i];
    if (collapsed.has(at) && sectionEnd(children, i) > target) {
      setHeadingCollapsed(state, tr, at, false);
      changed = true;
    }
  }
  if (changed) editor.view.dispatch(tr);

  requestAnimationFrame(() => {
    const el = headingElement(editor, pos);
    if (!el) return;
    const top = el.getBoundingClientRect().top - HEADER_OFFSET;
    (scrollParent(el) ?? window).scrollBy({ top, behavior: "smooth" });
  });
}

function setAllCollapsed(editor: Editor, collapsed: boolean) {
  const { state } = editor;
  const children = topLevelChildren(state.doc);
  const current = collapsedHeadings(state, children);
  const { from } = state.selection;
  const tr = state.tr;
  let changed = false;
  let hidingCaret: number | null = null;

  children.forEach((child, index) => {
    if (child.node.type.name !== "heading") return;
    const end = sectionEnd(children, index);
    if (end === index + 1) return;
    if (current.has(child.pos) !== collapsed) {
      setHeadingCollapsed(state, tr, child.pos, collapsed);
      changed = true;
    }
    const last = children[end - 1];
    if (hidingCaret === null && from >= child.pos + child.node.nodeSize && from < last.pos + last.node.nodeSize) {
      hidingCaret = child.pos;
    }
  });

  // A caret left inside what just got hidden would type into nothing — park it on the heading.
  if (collapsed && hidingCaret !== null) tr.setSelection(TextSelection.near(tr.doc.resolve(hidingCaret + 1)));
  if (changed) editor.view.dispatch(tr);
}

/** The heading the reader is in: the last visible one that has reached the top of the screen. */
function useActiveHeading(editor: Editor, items: OutlineItem[], enabled: boolean) {
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    function measure() {
      frame = 0;
      let current: number | null = null;
      for (const item of items) {
        const el = headingElement(editor, item.pos);
        if (!el || el.offsetParent === null) continue; // inside a collapsed section
        if (current === null) current = item.pos;
        if (el.getBoundingClientRect().top <= HEADER_OFFSET + 8) current = item.pos;
        else break;
      }
      setActive(current);
    }
    const schedule = () => {
      frame ||= requestAnimationFrame(measure);
    };
    schedule();
    // Capture: the note may be scrolled by the page or by a container (fullscreen).
    window.addEventListener("scroll", schedule, true);
    return () => {
      window.removeEventListener("scroll", schedule, true);
      cancelAnimationFrame(frame);
    };
  }, [editor, items, enabled]);

  return active;
}

/** How far from the text the column goes to sit in the middle of the empty margin beside it. */
function useCenteredGap(aside: HTMLElement | null) {
  const [gap, setGap] = useState(MIN_GAP);

  useEffect(() => {
    const main = aside?.closest("main");
    const text = aside?.parentElement;
    if (!main || !text) return;
    const observer = new ResizeObserver(() => {
      const margin = text.getBoundingClientRect().left - main.getBoundingClientRect().left;
      setGap(Math.max(MIN_GAP, Math.round((margin - COLUMN_WIDTH) / 2)));
    });
    observer.observe(main);
    return () => observer.disconnect();
  }, [aside]);

  return gap;
}

interface OutlineRow {
  item: OutlineItem;
  /** Identity that survives edits elsewhere in the note: level + text + which repeat it is. */
  key: string;
  /** Has deeper headings right under it in the list, so the list can fold them away. */
  hasChildren: boolean;
}

function outlineRows(listed: OutlineItem[]): OutlineRow[] {
  const seen = new Map<string, number>();
  return listed.map((item, index) => {
    const base = `${item.level}|${item.text}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const next = listed[index + 1];
    return { item, key: `${base}|${n}`, hasChildren: !!next && next.level > item.level };
  });
}

/**
 * The rows the list shows with some of them folded away (Google Docs' outline:
 * folding a heading here hides its sub-headings in the list only, never in the
 * note), and for each hidden row the visible one it went under.
 */
function visibleRows(rows: OutlineRow[], folded: Set<string>) {
  const shown: OutlineRow[] = [];
  const shownAs = new Map<number, number>();
  let foldedAt: OutlineRow | null = null;
  for (const row of rows) {
    if (foldedAt && row.item.level > foldedAt.item.level) {
      shownAs.set(row.item.pos, foldedAt.item.pos);
      continue;
    }
    foldedAt = row.hasChildren && folded.has(row.key) ? row : null;
    shown.push(row);
  }
  return { shown, shownAs };
}

/** Gap between rows in a cascade, and the most a cascade may take before its last row starts. */
const CASCADE_STEP = 0.028;
const CASCADE_MAX = 0.32;

const ROW_VARIANTS: Variants = {
  hidden: { height: 0, opacity: 0, x: -12, filter: "blur(4px)" },
  shown: (delay: number) => ({
    height: "auto",
    opacity: 1,
    x: 0,
    filter: "blur(0px)",
    transition: {
      height: { type: "spring", stiffness: 520, damping: 42, delay },
      x: { type: "spring", stiffness: 420, damping: 28, delay },
      opacity: { duration: 0.22, delay },
      filter: { duration: 0.26, delay },
    },
  }),
  gone: {
    height: 0,
    opacity: 0,
    x: -8,
    filter: "blur(3px)",
    transition: { height: { duration: 0.2, ease: [0.4, 0, 0.2, 1] }, default: { duration: 0.14, ease: "easeIn" } },
  },
};

/**
 * The note's headings as a clickable list — Google Docs' document outline.
 * Built from the text itself, so there is nothing to save. A column in the empty
 * margin beside the text when there is room, a bottom sheet when there isn't.
 */
export function NoteOutline({
  editor,
  open,
  sheet,
  onClose,
  canCollapse,
}: NoteOutlineOptions & { editor: Editor; canCollapse: boolean }) {
  const items = useEditorState({ editor, selector: ({ editor }) => readOutline(editor) });
  const active = useActiveHeading(editor, items, open && !sheet);
  const [aside, setAside] = useState<HTMLElement | null>(null);
  const gap = useCenteredGap(aside);

  const listed = items.filter((item) => item.text);
  const topLevel = Math.min(...listed.map((item) => item.level));
  // Folded in the list only — kept for as long as the note is open.
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => outlineRows(listed), [listed]);
  const { shown, shownAs } = useMemo(() => visibleRows(rows, folded), [rows, folded]);
  // Headings with nothing under them in the list open a preview of their text instead — closed to begin with.
  const [peeked, setPeeked] = useState<Set<string>>(() => new Set());
  const anyToggle = rows.some((row) => row.hasChildren || row.item.preview);
  // Reading inside a folded part: the heading it is folded under stays marked.
  const activeShown = active === null ? null : (shownAs.get(active) ?? active);

  // Rows animate only right after the list opens (the whole list cascades in)
  // or a fold flips (its sub-headings cascade): a row's key holds its text, so
  // typing in a heading would otherwise slide its row out and back in.
  const [cascade, setCascade] = useState<{ kind: "open" } | { kind: "fold"; key: string } | null>(
    open ? { kind: "open" } : null
  );
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setCascade({ kind: "open" });
  }
  useEffect(() => {
    if (!cascade) return;
    const timer = setTimeout(() => setCascade(null), 900);
    return () => clearTimeout(timer);
  }, [cascade, folded]);

  // How far into the cascade each row starts.
  const delays = useMemo(() => {
    const map = new Map<string, number>();
    if (!cascade) return map;
    if (cascade.kind === "open") {
      shown.forEach((row, i) => map.set(row.key, Math.min(i * CASCADE_STEP, CASCADE_MAX)));
      return map;
    }
    const at = shown.findIndex((row) => row.key === cascade.key);
    if (at === -1) return map;
    const level = shown[at].item.level;
    for (let i = at + 1; i < shown.length && shown[i].item.level > level; i++) {
      map.set(shown[i].key, Math.min((i - at - 1) * CASCADE_STEP, CASCADE_MAX));
    }
    return map;
  }, [cascade, shown]);

  function toggleFold(key: string) {
    setCascade({ kind: "fold", key });
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function togglePreview(key: string) {
    setPeeked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  const anyOpen = items.some((item) => item.collapsible && !item.collapsed);
  const showCollapse = canCollapse && editor.isEditable && items.some((item) => item.collapsible);

  function select(pos: number) {
    if (!sheet) return goToHeading(editor, pos);
    onClose();
    // The sheet locks the page's scroll until it has slid away.
    setTimeout(() => goToHeading(editor, pos), 350);
  }

  const content = (
    <nav aria-label="Títulos da nota" className="flex flex-col gap-0.5">
      {showCollapse && (
        <Button
          variant="ghost"
          size="sm"
          leftIcon={anyOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
          onClick={() => setAllCollapsed(editor, anyOpen)}
          className="mb-1 self-start text-[12px] text-muted-foreground"
        >
          {anyOpen ? "Recolher tudo" : "Expandir tudo"}
        </Button>
      )}
      {listed.length === 0 ? (
        <p className="px-2 text-[12.5px] leading-relaxed text-muted-foreground">
          Os títulos da nota aparecem aqui.
        </p>
      ) : (
        <AnimatePresence initial={false}>
          {shown.map(({ item, key, hasChildren }) => {
            const hasPreview = !hasChildren && !!item.preview;
            const isOpen = hasChildren ? !folded.has(key) : peeked.has(key);
            const what = hasChildren ? "subtítulos" : "um trecho";
            return (
              <motion.div
                key={key}
                variants={ROW_VARIANTS}
                custom={delays.get(key) ?? 0}
                initial={cascade ? "hidden" : false}
                animate="shown"
                exit={cascade ? "gone" : undefined}
                className="flex items-start overflow-hidden"
                style={{ paddingLeft: `${(item.level - topLevel) * 12}px` }}
              >
                {hasChildren || hasPreview ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => (hasChildren ? toggleFold(key) : togglePreview(key))}
                    aria-label={`${isOpen ? "Ocultar" : "Mostrar"} ${what} de ${item.text}`}
                    aria-expanded={isOpen}
                    className="mt-0.5 size-6 shrink-0 rounded-full text-muted-foreground"
                  >
                    <motion.span
                      initial={false}
                      animate={{ rotate: isOpen ? 90 : 0, scale: isOpen ? 1 : 0.92 }}
                      transition={{ type: "spring", stiffness: 500, damping: 22 }}
                      className="flex"
                    >
                      <ChevronRight className="size-3.5" />
                    </motion.span>
                  </Button>
                ) : (
                  anyToggle && <span aria-hidden className="size-6 shrink-0" />
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => select(item.pos)}
                    aria-current={item.pos === activeShown ? "location" : undefined}
                    title={item.text}
                    className={cn(
                      "h-auto w-full min-w-0 justify-start whitespace-normal rounded-xl px-2 py-1.5 text-left text-[12.5px] leading-snug",
                      item.pos === activeShown ? "bg-primary/15 text-accent" : "text-muted-foreground"
                    )}
                  >
                    <span className="line-clamp-2">{item.text}</span>
                  </Button>
                  <AnimatePresence initial={false}>
                    {hasPreview && isOpen && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: "easeOut" }}
                        className="overflow-hidden"
                      >
                        <p className="line-clamp-3 px-2 pb-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
                          {item.preview}
                        </p>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      )}
    </nav>
  );

  if (sheet) {
    return (
      <Vault open={open} onOpenChange={(next) => !next && onClose()}>
        <VaultContent aria-label="Títulos da nota">
          <VaultTitle className="pb-3 font-heading text-base">Títulos</VaultTitle>
          {content}
        </VaultContent>
      </Vault>
    );
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          ref={setAside}
          initial={{ opacity: 0, x: -24, filter: "blur(6px)" }}
          animate={{
            opacity: 1,
            x: 0,
            filter: "blur(0px)",
            transition: { x: { type: "spring", stiffness: 380, damping: 32 }, default: { duration: 0.25 } },
          }}
          exit={{ opacity: 0, x: -16, filter: "blur(4px)", transition: { duration: 0.18, ease: "easeIn" } }}
          className="absolute bottom-0 right-full top-0 w-56"
          style={{ marginRight: gap }}
        >
          <div className="sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto overscroll-contain pb-4 scrollbar-none">
            {content}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
