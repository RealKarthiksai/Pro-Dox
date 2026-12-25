"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { memo, useEffect, useState } from "react";
import { CopyText } from "@/components/repo/CopyText";
import { headingText } from "@/components/repo/sections";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import type { DocDetail, DocSummary, GraphNode, Project } from "@/lib/api";
import { hueOf, useSameText } from "@/lib/brain";
import { anchorOf, friendlyError } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { readMinutes, shortName, sourceWords } from "@/lib/workspace";
import { loadDoc, PostBody } from "./PostBody";

const DOT_MIN = 5;
const DOT_MAX = 16;
const SECTION_LINKS = 5;
const CHIP = "rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-foreground";

/** The doc's dot on the map: the same area scale, the project's colour. Smallest while its size is not known. */
function Dot({ project, tokens, max }: { project: Project; tokens: number; max: number }) {
  const r = DOT_MIN + (DOT_MAX - DOT_MIN) * Math.sqrt(tokens / Math.max(1, max));
  return (
    <svg aria-hidden="true" width="40" height="40" viewBox="0 0 40 40" className="shrink-0">
      <circle cx="20" cy="20" r={r} fill={`var(--lobe-${hueOf(project.id)})`} stroke="var(--foreground)" strokeWidth="1.5" />
    </svg>
  );
}

/** Other docs that hold exactly this text. */
function SameText({ project, docId }: { project: Project; docId: string }) {
  const same = useSameText(project.id, docId);
  if (same.length === 0) return null;
  const { project: other, node } = same[0];
  return <span className={CHIP}>Same text as {other.id === project.id ? node.path : shortName(other)}{same.length > 1 && ` and ${same.length - 1} more`}</span>;
}

export interface PostProps {
  project: Project;
  doc: DocSummary;
  docs: DocSummary[];
  branch: string;
  node: GraphNode | undefined;
  /** The biggest doc's tokens, for the dot. */
  maxTokens: number;
  /** Open in the thread: the same text is never on screen twice. */
  open: boolean;
  hrefOf: (docId: string, anchor?: string) => string;
  /** Shown instead of the excerpt, e.g. what was decided. */
  summary?: string;
  /** Starts with its text open and lists its sections. */
  featured?: boolean;
}

/** One doc in the feed: what it is, where it is from, its first lines, and its text on request. */
export const Post = memo(function Post({ project, doc, docs, branch, node, maxTokens, open, hrefOf, summary, featured = false }: PostProps) {
  const [reading, setReading] = useState(featured);
  const [text, setText] = useState<DocDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const shown = reading && !open && !doc.blocked;

  useEffect(() => {
    if (!shown) return;
    let live = true;
    setError(null);
    loadDoc(project, doc, branch).then((d) => { if (live) setText(d); }, (e) => { if (live) setError(friendlyError(e)); });
    return () => { live = false; };
  }, [shown, project, doc, branch, attempt]);

  const current = text && text.doc_id === doc.doc_id && text.version === doc.version ? text : null;
  const sections = featured && current ? current.headings.filter((h) => h.level === 2).slice(0, SECTION_LINKS) : [];
  const excerpt = summary ?? doc.excerpt;
  return (
    <article className={cn("flex gap-3 rounded-[16px] px-2 py-4", open && "bg-muted")}>
      <Dot project={project} tokens={node?.tokens ?? 0} max={maxTokens} />
      <div className="min-w-0 flex-1">
        <h3 className="text-h3 wrap-anywhere">
          <Link href={hrefOf(doc.doc_id)} data-post={doc.doc_id} aria-current={open || undefined} className="inline-block min-h-6 hover:underline">{doc.title}</Link>
        </h3>
        {open ? (
          <p className="mt-0.5 text-sm text-muted-foreground">Open beside</p>
        ) : (
          <>
            <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
              <span className="font-mono text-xs leading-5 wrap-anywhere">{doc.path}</span>
              <span>{readMinutes(doc.words)} min read</span>
              <span>{sourceWords(doc, project)}</span>
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5 empty:hidden">
              {(doc.status === "draft" || doc.status === "in_review") && <StatusPill status={doc.status} explain={false} />}
              {doc.stale && <StatusPill status="stale" explain={false} />}
              {node?.unpublished && <span className={CHIP}>Not published</span>}
              <SameText project={project} docId={doc.doc_id} />
            </div>
            {doc.blocked && <p className="mt-2 text-sm font-medium">Hidden: this file seems to contain a secret</p>}
            {!shown && !doc.blocked && excerpt && <p className="mt-2 line-clamp-3 max-w-[66ch] wrap-anywhere">{excerpt}</p>}
            {shown && (
              <div id={`read-${doc.doc_id}`}>
                {error ? (
                  <p role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-sm text-destructive">
                    {error} <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
                  </p>
                ) : current ? (
                  <PostBody project={project} doc={current} docs={docs} branch={branch} hrefOf={hrefOf} />
                ) : (
                  <p className="mt-3 line-clamp-3 text-muted-foreground">{excerpt || "Opening"}</p>
                )}
              </div>
            )}
            {sections.length > 0 && shown && (
              <ul aria-label={`Sections of ${doc.title}`} className="mt-1 flex flex-wrap gap-x-4">
                {sections.map((s, i) => {
                  const label = headingText(s.text);
                  return (
                    <li key={i}>
                      <Link href={hrefOf(doc.doc_id, anchorOf(label))} className="link inline-flex min-h-11 items-center text-sm font-medium">{label}</Link>
                    </li>
                  );
                })}
              </ul>
            )}
            {!doc.blocked && (
              <div className="mt-2 -ml-3 flex flex-wrap items-center gap-1">
                <Button type="button" variant="ghost" size="sm" className="h-11" aria-expanded={shown} aria-controls={shown ? `read-${doc.doc_id}` : undefined} aria-label={`Read here: ${doc.title}`} onClick={() => setReading((r) => !r)}>
                  <ChevronRight aria-hidden="true" className={cn("transition-transform motion-reduce:transition-none", shown && "rotate-90")} /> Read here
                </Button>
                <CopyText text={() => loadDoc(project, doc, branch).then((d) => `[${d.path}]\n\n${d.raw}`)} label="Copy for my AI" className="h-11 border-transparent bg-transparent" />
              </div>
            )}
          </>
        )}
      </div>
    </article>
  );
});
