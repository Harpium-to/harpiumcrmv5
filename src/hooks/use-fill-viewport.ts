"use client";

import { useLayoutEffect, useRef, useState } from "react";

/**
 * Height that makes an element end exactly at the bottom of the window,
 * whatever sits above it: the top bar, the support-mode banner (which
 * wraps to two lines on a narrow screen), a WhatsApp warning.
 *
 * A fixed `calc(100vh - …)` guessed the chrome's height; when the
 * banner showed, the guess was short, the page scrolled, and the
 * screen was pulled up over the banner. Measuring where the element
 * actually starts needs no guess. Re-measured when the window or the
 * page above it changes size.
 *
 * `bottomGap` leaves room under the element (px). Before the first
 * measure, `fallback` is used (also on the server).
 */
export function useFillViewport<T extends HTMLElement>(
  bottomGap = 0,
  fallback = "calc(100dvh - 7rem)",
) {
  const ref = useRef<T>(null);
  const [height, setHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      // Distance from the top of the page, summed from offsets: unlike
      // getBoundingClientRect it ignores the page's enter animation (a
      // transform) and how far the page is scrolled.
      let top = 0;
      let node: HTMLElement | null = el;
      while (node && !node.hasAttribute("data-scroll-root")) {
        top += node.offsetTop;
        node = node.offsetParent as HTMLElement | null;
      }
      const next = Math.max(240, Math.floor(window.innerHeight - top - bottomGap));
      setHeight((prev) => (prev === next ? prev : next));
    };
    measure();
    window.addEventListener("resize", measure);
    // Whatever is above the element changing size moves its top.
    const observer = new ResizeObserver(measure);
    const above = el.parentElement;
    if (above) observer.observe(above);
    document.querySelectorAll("[data-chrome]").forEach((node) => observer.observe(node));
    return () => {
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  }, [bottomGap]);

  return { ref, style: { height: height === null ? fallback : `${height}px` } };
}
