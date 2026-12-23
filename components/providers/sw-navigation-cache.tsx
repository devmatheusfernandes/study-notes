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
 */
export function SwNavigationCache() {
  const { serwist } = useSerwist();

  useEffect(() => {
    if (!serwist) return;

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
      serwist
        .messageSW({ type: "CACHE_URLS", payload: { urlsToCache: [path] } })
        .catch(() => {});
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
    };
  }, [serwist]);

  return null;
}
