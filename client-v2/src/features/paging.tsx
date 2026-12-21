"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Infinite paging like the legacy feeds: when the end of the list scrolls into view, load the
 * next page. The observer's first report is ignored, so a short list that already fits on
 * screen waits for "Show more" or a scroll instead of chaining every page at once.
 */
export function AutoPage({
  enabled,
  onVisible,
}: {
  enabled: boolean;
  onVisible: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onVisible);
  useEffect(() => {
    latest.current = onVisible;
  });
  useEffect(() => {
    const node = ref.current;
    if (!node || !enabled || typeof IntersectionObserver === "undefined")
      return;
    let first = true;
    const observer = new IntersectionObserver(
      (entries) => {
        const seen = entries.some((e) => e.isIntersecting);
        if (first) {
          first = false;
          return;
        }
        if (seen) latest.current();
      },
      { rootMargin: "0px 0px 200px 0px" },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [enabled]);
  return <div ref={ref} aria-hidden="true" className="eb-page-end" />;
}

/**
 * Remember the window position for a warm list and restore it once on return. The position is
 * recorded while the list is on screen, because by the time the list unmounts the router may
 * already have moved the window for the next page.
 */
export function useWarmScroll(
  restore: number | null,
  save: (y: number) => void,
  // False while restored rows are withheld (features/visibility): restore once they show.
  ready = true,
) {
  const initial = useRef(restore);
  const [settled, setSettled] = useState(ready);
  if (ready && !settled) setSettled(true);
  const saver = useRef(save);
  useEffect(() => {
    saver.current = save;
  });
  useEffect(() => {
    if (!settled) return;
    const target = initial.current;
    let restored = target === null;
    let frame = 0;
    // The URL changes before the old page unmounts; scrolling done for the next page is not ours.
    const path = location.pathname;
    const record = () => {
      if (!restored || location.pathname !== path) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (location.pathname === path) saver.current(window.scrollY);
      });
    };
    const first =
      target === null
        ? 0
        : requestAnimationFrame(() => {
            window.scrollTo(0, target);
            restored = true;
          });
    window.addEventListener("scroll", record, { passive: true });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", record);
    };
  }, [settled]);
}
