"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { anchorOf } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { CopyText } from "./CopyText";
import { headingText, listedSections, type Section } from "./sections";

export interface TocHeading { level: number; text: string }

const about = (n: number) => `about ${n.toLocaleString("en")} tokens`;
/** What an agent needs: the section and where it came from. */
const forAgent = (path: string, s: Section) => `${s.source}\n\n[${path}#${s.id}]`;

/** The heading being read: the last one that has scrolled past the top quarter of the window. */
function useActiveHeading(headings: TocHeading[]): string | null {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      // Looked up each time: opening and closing the editor replaces the headings.
      const els = headings.map((h) => document.getElementById(anchorOf(headingText(h.text)))).filter((el): el is HTMLElement => el !== null);
      if (els.length === 0) return;
      // Never above the headings' scroll margin (8.5rem), so a heading jumped to counts as passed on short screens.
      const line = Math.max(window.innerHeight * 0.25, 140);
      const passed = els.filter((el) => el.getBoundingClientRect().top <= line);
      setActive((passed.length > 0 ? passed[passed.length - 1] : els[0]).id);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    // Capturing, because in a side pane it is the pane that scrolls and its scroll events do not bubble.
    document.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      cancelAnimationFrame(frame);
    };
  }, [headings]);
  return active;
}

/** "On this page" beside the text: jumps between headings and marks the one being read. */
export function DocToc({ headings }: { headings: TocHeading[] }) {
  const active = useActiveHeading(headings);
  // The column stays reserved even with nothing to list, so the page doesn't jump sideways when a document loads.
  if (headings.length === 0) return <div aria-hidden="true" className="col-start-3 hidden w-40 @min-[71rem]:block" />;
  return (
    <nav aria-label="On this page" className="sticky top-32 col-start-3 hidden max-h-[calc(100dvh-9rem)] w-40 self-start overflow-y-auto @min-[71rem]:block">
      <p className="mb-2 text-sm font-semibold">On this page</p>
      <ul className="text-sm">
        {headings.map((h, i) => {
          const text = headingText(h.text);
          const id = anchorOf(text);
          const on = id === active;
          return (
            <li key={i} className={cn("border-l-2", on ? "border-foreground" : "border-border")}>
              <a href={`#${id}`} aria-current={on ? "location" : undefined} className={cn("block py-1.5 pl-3 leading-snug break-words outline-offset-[-3px]!", h.level > 2 && "pl-6", on ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground")}>{text}</a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The doc's sections as a tool: how big each is, and a copy of just that part for an agent. Closed above the text, at any width. */
export function SectionList({ body, path }: { body: string; path: string }) {
  const sections = useMemo(() => listedSections(body), [body]);
  const active = useActiveHeading(sections);
  if (sections.length === 0) return null;
  return (
    <details className="group mt-6 rounded-lg border bg-card">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-lg px-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 transition-transform group-open:rotate-90" />
        Sections <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">{sections.length}</span>
        <span className="ml-auto hidden text-xs font-normal text-muted-foreground sm:inline sm:group-open:hidden">Jump, or copy one for your agent</span>
      </summary>
      <ul className="border-t px-4 text-sm">
        {sections.map((s, i) => {
          const on = s.id === active;
          return (
            <li key={i} className={cn("flex items-center gap-x-3 border-b py-1 last:border-b-0", s.level > 2 && "pl-4")}>
              <a href={`#${s.id}`} aria-current={on ? "location" : undefined} className={cn("min-w-0 flex-1 py-2 leading-snug break-words hover:underline", on && "font-semibold")}>
                {s.text} <span className="block font-mono text-xs font-normal text-muted-foreground tabular-nums">{about(s.tokens)}</span>
              </a>
              {on
                ? <CopyText text={forAgent(path, s)} label="Copy this section for my agent" className="h-auto min-h-11 max-w-40 shrink py-1.5 text-left whitespace-normal sm:max-w-none" />
                : <CopyText text={forAgent(path, s)} label={`Copy “${s.text}” for my agent`} icon />}
            </li>
          );
        })}
      </ul>
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">Estimate: 4 characters is about 1 token. Tokens are the units AI tools count.</p>
    </details>
  );
}
