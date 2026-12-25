"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { LensGlyph } from "@/components/home/LensBar";
import { docHref, type Project } from "@/lib/api";
import { useGraph } from "@/lib/brain";
import { computeLenses, type Lens } from "@/lib/lenses";

const SHOWN = 8;

function LensDocs({ lens, project }: { lens: Lens; project: Project }) {
  return (
    <details className="group border-t last:border-b">
      <summary className="flex min-h-13 cursor-pointer list-none items-center gap-3 py-2 font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
        <LensGlyph lens={lens.key} />
        {lens.name} <span className="font-mono font-normal text-muted-foreground tabular-nums">{lens.count.toLocaleString("en")}</span>
      </summary>
      <div className="pb-4 pl-7 text-sm">
        <p>{lens.sentence}</p>
        <ul aria-label={lens.name} className="mt-2">
          {lens.items.slice(0, SHOWN).map((it) => (
            <li key={it.docId} className="flex flex-wrap items-center gap-x-3">
              <Link href={docHref(project.id, it.docId)} className="link inline-flex min-h-8 items-center font-medium break-words">{it.title}</Link>
              <span className="text-muted-foreground tabular-nums">{it.reason}</span>
            </li>
          ))}
        </ul>
        {lens.count > SHOWN && <p className="mt-2 text-muted-foreground">and {(lens.count - SHOWN).toLocaleString("en")} more</p>}
      </div>
    </details>
  );
}

/** Nothing is waiting, so here is what else could be looked at: this project's lenses, each with its docs. */
export function CaughtUpLenses({ project, branch }: { project: Project; branch: string }) {
  const graph = useGraph(project.id);
  // The queue is empty on this screen; drafts and unpublished docs still come from the graph.
  const lenses = useMemo(() => (graph ? computeLenses([{ project, graph }], new Map()) : []), [project, graph]);
  if (graph?.branch !== branch || lenses.length === 0) return null;
  return (
    <section aria-labelledby="look-at" className="pt-4">
      <h2 id="look-at" className="mb-3 text-h3">What you could look at next</h2>
      {lenses.map((l) => <LensDocs key={l.key} lens={l} project={project} />)}
    </section>
  );
}
