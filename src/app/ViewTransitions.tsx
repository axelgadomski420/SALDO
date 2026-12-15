"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * LUMEN+ light transitions between screens (docs/LUMEN_PLUS.md).
 * Where the platform supports the View Transitions API, same-origin
 * link navigation runs inside document.startViewTransition so the
 * CSS light sweep (::view-transition rules in globals.css) plays;
 * everywhere else — and under prefers-reduced-motion — navigation
 * behaves exactly as before. This is pure presentation: it never
 * blocks, rewrites or delays a navigation it cannot animate.
 */
export default function ViewTransitions() {
  const router = useRouter();

  useEffect(() => {
    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => unknown;
    };
    if (typeof doc.startViewTransition !== "function") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    function onClick(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as Element | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) {
        return;
      }
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (
        url.pathname === window.location.pathname &&
        url.search === window.location.search
      ) {
        return;
      }
      event.preventDefault();
      try {
        doc.startViewTransition!(() => {
          router.push(url.pathname + url.search + url.hash);
        });
      } catch {
        router.push(url.pathname + url.search + url.hash);
      }
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [router]);

  return null;
}
