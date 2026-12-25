"use client";

import { FilePlus2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AskResults, litFor } from "@/components/ask/AskPanel";
import { WhyChips } from "@/components/how/WhyChips";
import { ErrorState, LoadingState } from "@/components/States";
import { StatusPill } from "@/components/StatusPill";
import { buttonVariants } from "@/components/ui/button";
import { type AnswerContext, getAnswerContext, hitPath, searchExplained, type SearchHit } from "@/lib/api";
import { setLit } from "@/lib/brain";
import type { FeedData } from "./Feed";

const MATCHES = 20;

type Answer = { as: "ask"; context: AnswerContext } | { as: "find"; hits: SearchHit[] };

function Match({ hit, n, hrefOf }: { hit: SearchHit; n: number; hrefOf: FeedData["hrefOf"] }) {
  return (
    <li className="flex gap-3 border-t px-2 py-4">
      <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-lit px-1 font-mono text-sm font-semibold text-on-lit">{n}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={hrefOf(hit.doc_id, hit.anchor || undefined)} data-post={hit.doc_id} className="font-semibold wrap-anywhere hover:underline">{hitPath(hit).join(" › ")}</Link>
          <StatusPill status={hit.stale ? "stale" : hit.status} explain={false} />
        </div>
        <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{hit.path}</p>
        <p className="mt-1.5 line-clamp-3 wrap-anywhere">{hit.snippet}</p>
        <div className="mt-2 flex flex-wrap gap-1.5"><WhyChips hit={hit} matchOnly /></div>
      </div>
    </li>
  );
}

/** What a question or a search found in this project, in place of the posts. */
export function Results({ data, q, as }: { data: FeedData; q: string; as: "ask" | "find" }) {
  const { project, branch } = data;
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setAnswer(null);
    setError(null);
    const asked: Promise<Answer> = as === "ask"
      ? getAnswerContext(project.id, q, branch).then((context) => ({ as, context }))
      : searchExplained(project.id, q, branch, MATCHES).then((r) => ({ as, hits: r.results }));
    asked.then((a) => {
      if (!live) return;
      setAnswer(a);
      setLit(a.as === "ask" ? litFor(project.id, a.context.items) : a.hits.map((h, i) => ({ projectId: project.id, docId: h.doc_id, n: i + 1 })));
    }, (e) => { if (live) setError(e); });
    return () => {
      live = false;
      setLit([]);
    };
  }, [project.id, branch, q, as, attempt]);

  const found = answer && (answer.as === "ask" ? answer.context.items.length : answer.hits.length);
  return (
    <section aria-labelledby="results-title" className="space-y-4 py-4">
      <h3 id="results-title" className="px-2 text-h3 wrap-anywhere">{as === "ask" ? "Passages for" : "Matches for"} “{q}”</h3>
      {as === "ask" && found !== 0 && <p className="px-2 text-sm text-muted-foreground">These are the exact passages your agent reads. Pro-Dox doesn&apos;t write answers; your agent&apos;s AI does.</p>}
      {error ? (
        <ErrorState error={error} onRetry={() => setAttempt((n) => n + 1)} title="The search didn't work" />
      ) : !answer ? (
        <LoadingState lines={6} label={as === "ask" ? "Finding passages" : "Searching"} />
      ) : found === 0 ? (
        <div className="space-y-4 px-2">
          <p>Nothing matches. Try a shorter word.</p>
          {project.can?.propose && (
            <Link href={data.to({ new: true, title: q })} className={buttonVariants({ variant: "outline" })}><FilePlus2 aria-hidden="true" /> Write a doc about “{q.length > 40 ? `${q.slice(0, 40)}…` : q}”</Link>
          )}
        </div>
      ) : answer.as === "ask" ? (
        <AskResults projectId={project.id} branch={branch} asked={q} result={answer.context} hrefOf={data.hrefOf} />
      ) : (
        <ol aria-label="Matches">{answer.hits.map((h, i) => <Match key={i} hit={h} n={i + 1} hrefOf={data.hrefOf} />)}</ol>
      )}
      <p role="status" className="sr-only">{found === null ? "" : `${found} ${as === "ask" ? "passages" : "matches"} found`}</p>
    </section>
  );
}
