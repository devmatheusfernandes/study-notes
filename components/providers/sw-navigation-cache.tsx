"use client";

import { useEffect } from "react";
import { useSerwist } from "@serwist/turbopack/react";

/**
 * Replacement for SerwistProvider's own `cacheOnNavigation`. The built-in one
 * forwards `history.pushState/replaceState`'s third argument straight to the
 * service worker via `postMessage`, and Next calls those with a `URL` object —
 * which structured clone refuses ("DataCloneError: URL object could not be
 * cloned"), surfacing as an unhandled promise rejection on navigations.
 * Same behaviour (ask the SW to cache the page being navigated to), but the URL
 * is flattened to a same-origin path string and a failure is swallowed.
 *
 * Each of these is a second full request for the page, so it only happens once
 * the address has stayed put (flipping through chapters rewrites it on every
 * turn) and once per address every few hours.
 */
const SETTLE_MS = 2000;
// Well under the 24 h the runtime caches keep an entry (app/sw.ts).
const RECACHE_AFTER_MS = 6 * 60 * 60 * 1000;
export function SwNavigationCache() {
  const { serwist } = useSerwist();

  useEffect(() => {
    if (!serwist) return;

    const cachedAt = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const send = (path: string) => {
      if (!window.navigator.onLine) return;
      if (Date.now() - (cachedAt.get(path) ?? 0) < RECACHE_AFTER_MS) return;
      cachedAt.set(path, Date.now());
      serwist
        .messageSW({ type: "CACHE_URLS", payload: { urlsToCache: [path] } })
        .catch(() => cachedAt.delete(path));
    };

    const cacheUrl = (url: unknown) => {
      if (!window.navigator.onLine || url == null || url === "") return;
      let path: string;
      try {
        const parsed = new URL(String(url), window.location.href);
        if (parsed.origin !== window.location.origin) return;
        path = parsed.pathname + parsed.search;
      } catch {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => send(path), SETTLE_MS);
    };

    const pushState = history.pushState;
    const replaceState = history.replaceState;
    history.pushState = (...args: Parameters<History["pushState"]>) => {
      pushState.apply(history, args);
      cacheUrl(args[2]);
    };
    history.replaceState = (...args: Parameters<History["replaceState"]>) => {
      replaceState.apply(history, args);
      cacheUrl(args[2]);
    };
    const cacheCurrent = () => cacheUrl(window.location.pathname);
    window.addEventListener("online", cacheCurrent);

    return () => {
      history.pushState = pushState;
      history.replaceState = replaceState;
      window.removeEventListener("online", cacheCurrent);
      clearTimeout(timer);
    };
  }, [serwist]);

  return null;
}
