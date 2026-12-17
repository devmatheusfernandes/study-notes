"use client";

import { useEffect, useRef } from "react";
import { motion, useMotionValue, useSpring } from "framer-motion";
import { cn } from "@/lib/utils";

/** Below this much to scroll the page is as good as all on screen — no bar. */
const MIN_SCROLLABLE = 80;

function scrollParent(from: HTMLElement): HTMLElement | null {
  for (let node = from.parentElement; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/**
 * A hairline that fills as the page is read. It follows whatever scrolls the
 * place it sits in: the window, or a container around it (a docked note).
 * Position it with `className`.
 */
export function ScrollProgress({ className }: { className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const progress = useMotionValue(0);
  const visible = useMotionValue(0);
  const scaleX = useSpring(progress, { stiffness: 140, damping: 28, restDelta: 0.001 });
  const opacity = useSpring(visible, { stiffness: 120, damping: 24 });

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let frame = 0;
    function measure() {
      frame = 0;
      if (!element) return;
      const scroller = scrollParent(element);
      const top = scroller ? scroller.scrollTop : window.scrollY;
      const max = scroller
        ? scroller.scrollHeight - scroller.clientHeight
        : document.documentElement.scrollHeight - window.innerHeight;
      const ratio = max > MIN_SCROLLABLE ? Math.min(1, Math.max(0, top / max)) : 0;
      progress.set(ratio);
      visible.set(ratio > 0.002 ? 1 : 0);
    }
    const schedule = () => {
      frame ||= requestAnimationFrame(measure);
    };
    schedule();
    // Capture: a container's scroll doesn't bubble to the window.
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    // The page also grows and shrinks without scrolling (typing, a section collapsing).
    const observer = new ResizeObserver(schedule);
    observer.observe(element.closest("main") ?? document.body);
    return () => {
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [progress, visible]);

  return (
    <div ref={ref} aria-hidden className={cn("pointer-events-none h-0.5", className)}>
      <motion.div className="h-full origin-left rounded-r-full bg-accent/55" style={{ scaleX, opacity }} />
    </div>
  );
}
