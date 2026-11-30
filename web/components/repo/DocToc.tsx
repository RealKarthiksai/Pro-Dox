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
    // A heading counts as current once it passes the top quarter of the viewport.
    const observer = new IntersectionObserver(
      (entries) => {
        const hit = entries.find((e) => e.isIntersecting);
        if (hit) setActive(hit.target.id);
      },
      { rootMargin: "0px 0px -75% 0px" },
    );
    els.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [headings]);

  return (
    <nav aria-label="On this page" className="sticky top-28 hidden max-h-[calc(100dvh-8rem)] w-56 shrink-0 self-start overflow-y-auto xl:block">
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
