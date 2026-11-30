"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";

/** How much a tap on the full-screen image magnifies it. */
const ZOOM = 2.5;

interface ViewedImage {
  src: string;
  alt: string;
}

/**
 * Any `<img>` inside an element marked `data-zoomable-images` opens full screen
 * when clicked. One host for the whole app (mounted in the root layout), so a
 * surface that renders raw HTML only has to add the attribute.
 */
export function ImageViewerHost() {
  const [image, setImage] = useState<ViewedImage | null>(null);
  /** What had the focus before: an editor keeps its selected image there, so Delete still works after closing. */
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    function handleClick(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof HTMLImageElement) || !target.closest("[data-zoomable-images]")) return;
      // An image that is itself a link or a button already has something to do.
      if (target.closest("a[href], button") || !target.getAttribute("src")) return;
      // Dragging a selection that ends on the image is not a click on it.
      // trim: ProseMirror selecting the clicked image itself reads as "\n".
      if (window.getSelection()?.toString().trim()) return;

      const active = document.activeElement;
      previousFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
      // Drops the on-screen keyboard, and keeps typing from reaching the text behind.
      previousFocus.current?.blur();
      setImage({ src: target.currentSrc || target.src, alt: target.alt });
    }
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, []);

  const close = useCallback(() => {
    setImage(null);
    // Not on touch screens: focusing an editor would bring the keyboard back.
    if (window.matchMedia("(pointer: fine)").matches) previousFocus.current?.focus({ preventScroll: true });
  }, []);

  return <AnimatePresence>{image && <Viewer key={image.src} image={image} onClose={close} />}</AnimatePresence>;
}

function Viewer({ image, onClose }: { image: ViewedImage; onClose: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [screen, setScreen] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  /** The point of the image (0–1) that was tapped to zoom in; null while it fits the screen. */
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null);

  const scale = natural ? Math.min(screen.width / natural.width, screen.height / natural.height) : 0;
  const factor = zoom ? ZOOM : 1;

  useEffect(() => {
    const resize = () => setScreen({ width: window.innerWidth, height: window.innerHeight });
    function handleKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // Closes only the image, not the side panel or Vault underneath.
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("popstate", onClose);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("popstate", onClose);
    };
  }, [onClose]);

  // Opened over a Vault, whose dismiss and scroll lock listen on `document`:
  // without this a tap here would close the Vault and a swipe wouldn't pan.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const events = ["pointerdown", "touchstart", "touchmove", "wheel", "focusin"];
    const stop = (event: Event) => event.stopPropagation();
    events.forEach((name) => root.addEventListener(name, stop));
    return () => events.forEach((name) => root.removeEventListener(name, stop));
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !zoom) return;
    el.scrollLeft = zoom.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = zoom.y * el.scrollHeight - el.clientHeight / 2;
  }, [zoom]);

  return createPortal(
    <motion.div
      ref={rootRef}
      role="dialog"
      aria-label={image.alt || "Imagem em tela cheia"}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      // pointer-events-auto: an open Vault turns them off on <body>.
      className="pointer-events-auto fixed inset-0 z-[100] bg-black/90"
    >
      <div ref={scrollRef} className="h-full w-full overflow-auto overscroll-contain">
        <div className="flex h-max min-h-full w-max min-w-full items-center justify-center" onClick={onClose}>
          {/* eslint-disable-next-line @next/next/no-img-element -- shows whatever URL the content already uses */}
          <img
            src={image.src}
            alt={image.alt}
            draggable={false}
            onLoad={(event) =>
              setNatural({ width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 })
            }
            onClick={(event) => {
              event.stopPropagation();
              const box = event.currentTarget.getBoundingClientRect();
              setZoom(
                zoom
                  ? null
                  : { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
              );
            }}
            style={
              natural
                ? { width: natural.width * scale * factor, height: natural.height * scale * factor }
                : { opacity: 0 }
            }
            className={zoom ? "max-w-none cursor-zoom-out" : "max-w-none cursor-zoom-in"}
          />
        </div>
      </div>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Fechar imagem"
        title="Fechar"
        onClick={onClose}
        className="absolute right-3 top-[max(0.75rem,env(safe-area-inset-top))] rounded-full bg-black/60 text-white hover:bg-black/80 hover:text-white"
      >
        <X />
      </Button>
    </motion.div>,
    document.body
  );
}
