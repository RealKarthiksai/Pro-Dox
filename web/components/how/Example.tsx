"use client";

import { useRef, useState } from "react";
import { EXAMPLES, SAMPLE_DOCS, SAMPLE_LINKS } from "@/lib/example";
import { cn } from "@/lib/utils";
import { Constellation } from "./Constellation";
import css from "./how.module.css";
import type { Star } from "./scene";

const STARS: Star[] = SAMPLE_DOCS.map((d) => ({ id: d.id, label: d.title, hue: d.kind, size: 0.5, motes: d.words }));

/**
 * A worked example on the demo project, so a newcomer can see what Pro-Dox returns without signing in. Always tagged "Example".
 * With `bleed` the docs spread behind the whole page; the page's `main` must be positioned.
 */
export function Example({ bleed = false, className }: { bleed?: boolean; className?: string }) {
  const [chosen, setChosen] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const quote = useRef<HTMLQuoteElement>(null);
  const pick = EXAMPLES[chosen];
  const doc = SAMPLE_DOCS.find((d) => d.id === pick.docId) ?? SAMPLE_DOCS[0];
  const choose = (docId: string) => {
    const at = EXAMPLES.findIndex((e) => e.docId === docId);
    if (at >= 0) setChosen(at);
  };

  return (
    <section aria-labelledby="example-title" className={cn("flex min-w-0 flex-col", !bleed && "panel relative overflow-hidden p-4 sm:p-6", className)}>
      <Constellation
        stars={STARS}
        links={SAMPLE_LINKS}
        stage={stage}
        lit={[doc.id]}
        labels="all"
        onPick={choose}
        thread={{ to: quote, beads: pick.quote.split(/\s+/).length }}
      />
      <div ref={stage} aria-hidden="true" className={cn("pointer-events-none grow", bleed ? "min-h-72" : "min-h-80 sm:min-h-96")} />
      <div className="panel-float relative z-10 min-w-0 rounded-xl p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="example-title" className="text-h3">Example</h2>
          <p className="text-xs text-muted-foreground">From the demo project that comes with Pro-Dox.</p>
        </div>
        <div role="group" aria-label="Pick a question" className="mt-3 flex flex-wrap gap-2">
          {EXAMPLES.map((e, i) => (
            <button
              key={e.question}
              type="button"
              aria-pressed={i === chosen}
              onClick={() => setChosen(i)}
              className={cn(
                "min-h-11 rounded-full border px-4 py-2 text-left text-sm font-medium transition-colors active:scale-97",
                i === chosen ? "border-primary bg-primary text-primary-foreground" : "border-white/18 bg-white/4 hover:border-white/30 hover:bg-white/9",
              )}
            >
              {e.question}
            </button>
          ))}
        </div>
        <div aria-live="polite" className="mt-5 min-h-40 sm:min-h-24">
          <blockquote ref={quote} className="border-l-2 border-lit pl-4 font-reading text-lg leading-snug sm:text-xl sm:leading-snug">
            <span key={pick.docId} className={css.unveil}>{pick.quote}</span>
          </blockquote>
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 pl-4 text-xs text-muted-foreground">
            <span className="font-semibold text-lit">{doc.title}</span>
            <span className="font-mono break-all">{doc.path}</span>
          </p>
        </div>
      </div>
    </section>
  );
}
