"use client";

import { useCallback, useRef } from "react";

/** The element that actually scrolls behind `from` — a side panel's body, or null when it's the page. */
function scrollParent(from: HTMLElement | null): HTMLElement | null {
  let node = from?.parentElement ?? null;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}

/**
 * For content that is hidden while something takes its place: `save` before
 * swapping, `restore` after swapping back.
 */
export function useKeepScroll<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const saved = useRef(0);

  const save = useCallback(() => {
    const scroller = scrollParent(ref.current);
    saved.current = scroller ? scroller.scrollTop : window.scrollY;
  }, []);

  const restore = useCallback(() => {
    // Once the hidden content is visible again.
    requestAnimationFrame(() => {
      // Closed along with its panel: nothing to put back, and the page behind must not move.
      if (!ref.current?.isConnected) return;
      const scroller = scrollParent(ref.current);
      if (scroller) scroller.scrollTop = saved.current;
      else window.scrollTo(0, saved.current);
    });
  }, []);

  return { ref, save, restore };
}
