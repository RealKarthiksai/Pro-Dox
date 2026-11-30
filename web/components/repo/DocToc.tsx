"use client";

import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { anchorOf } from "@/lib/labels";
import { cn } from "@/lib/utils";

export interface TocHeading { level: number; text: string }

/** "On this page": highlights the heading being read (scroll-spy). */
export function DocToc({ headings }: { headings: TocHeading[] }) {
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const els = headings.map((h) => document.getElementById(anchorOf(h.text))).filter((el): el is HTMLElement => el !== null);
    if (els.length === 0) return;
    // The current heading is the last one that has scrolled past the top quarter of the viewport, so it
    // also updates when scrolling back up. Never above 8rem, so a heading jumped to (scroll-margin-top 7rem in
    // globals.css) counts as passed on short screens. One check per frame.
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = Math.max(window.innerHeight * 0.25, 128);
      const passed = els.filter((el) => el.getBoundingClientRect().top <= line);
      setActive((passed.length > 0 ? passed[passed.length - 1] : els[0]).id);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [headings]);

  // The column stays reserved even with nothing to list, so the page doesn't jump sideways when a document loads.
  if (headings.length === 0) return <div aria-hidden="true" className="col-start-3 hidden w-40 @min-[71rem]:block" />;
  return (
    <nav aria-label="On this page" className="sticky top-28 col-start-3 hidden max-h-[calc(100dvh-8rem)] w-40 self-start overflow-y-auto @min-[71rem]:block">
      <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">On this page</p>
      <ul className="space-y-1 text-sm">
        {headings.map((h) => {
          const id = anchorOf(h.text);
          const on = id === active;
          return (
            <li key={`${h.level}:${h.text}`} className={cn("relative", h.level > 2 && "pl-3")}>
              {on && <motion.span layoutId="toc-dot" aria-hidden="true" className="absolute top-1/2 -left-3 size-1.5 -translate-y-1/2 rounded-full bg-primary" />}
              <a href={`#${id}`} aria-current={on ? "location" : undefined} className={cn("block py-1", on ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>{h.text}</a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
