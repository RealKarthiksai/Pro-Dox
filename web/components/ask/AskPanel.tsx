"use client";

import { ArrowRight, Check, Copy, FilePlus2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type FormEvent } from "react";
import { StatusPill } from "@/components/StatusPill";
import { TokensSaved } from "@/components/TokensSaved";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AnswerContext, docHref, getAnswerContext, PackItem } from "@/lib/api";
import { recallProject, setLit, useGraph, type Lit } from "@/lib/brain";
import { friendlyError } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** The prompt a person pastes into their agent: the question plus each numbered passage. */
export function promptFor(question: string, items: PackItem[]): string {
  const blocks = items.map((it) => `[${it.n}] ${it.cite}\n${it.text}`).join("\n\n");
  return `Answer this question using only the passages below. Cite them as [n].\n\nQuestion: ${question}\n\n${blocks}`;
}

/** Copies `text`; says so for two seconds, or says that it failed. */
function CopyText({ text, label, ...props }: { text: string; label: string } & ComponentProps<typeof Button>) {
  const [outcome, setOutcome] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!outcome) return;
    const timer = setTimeout(() => setOutcome(null), 2000);
    return () => clearTimeout(timer);
  }, [outcome]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setOutcome("copied");
    } catch {
      setOutcome("failed");
    }
  };
  return (
    <Button type="button" variant="outline" size="sm" onClick={copy} {...props}>
      {outcome === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {outcome === "copied" ? "Copied" : outcome === "failed" ? "Couldn't copy. Select the text instead." : label}
    </Button>
  );
}

/** Where a passage opens, for a page that keeps its own address around the doc. */
type HrefOf = (docId: string, anchor?: string) => string;

/** One numbered passage; the number is also its lit dot on the map. `pointed` shows that the pointer is on that dot; `onPoint` says when it is on the passage. */
export function Passage({ item, projectId, branch, onNavigate, hrefOf, pointed, onPoint }: {
  item: PackItem; projectId: string; branch: string; onNavigate?: () => void; hrefOf?: HrefOf; pointed?: boolean; onPoint?: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = text.current;
    if (el && !open) setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [item.text, open]);
  return (
    <li
      className={cn("rounded-lg border bg-card p-4 text-left", pointed && "shadow-[inset_4px_0_0_var(--lit)]")}
      data-pointed={pointed || undefined}
      onPointerEnter={() => onPoint?.(true)}
      onPointerLeave={() => onPoint?.(false)}
      onFocus={() => onPoint?.(true)}
      onBlur={() => onPoint?.(false)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-lit px-1 font-mono text-sm font-semibold text-on-lit">{item.n}</span>
        <Link href={hrefOf ? hrefOf(item.doc_id, item.anchor || undefined) : docHref(projectId, item.doc_id, branch, item.anchor || undefined)} onClick={onNavigate} className="text-sm font-semibold underline-offset-4 hover:underline">
          {item.heading_path.length ? item.heading_path.join(" > ") : item.title}
        </Link>
        <StatusPill status={item.status} explain={false} />
      </div>
      <p ref={text} className={cn("mt-2 text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground", !open && "line-clamp-6")}>{item.text}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <CopyText text={`${item.text}\n\n${item.cite}`} label="Copy this passage" variant="ghost" size="xs" className="-ml-2.5" />
        {(clamped || open) && (
          <Button variant="link" size="xs" className="px-0" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? "Show less" : "Show more"}
          </Button>
        )}
      </div>
    </li>
  );
}

/** The saving, only where the loaded graph is of the branch that was asked. */
function Saved({ projectId, branch, used }: { projectId: string; branch: string; used: number }) {
  const graph = useGraph(projectId);
  const name = recallProject(projectId)?.name;
  if (!graph || graph.branch !== branch || !name) return null;
  return <TokensSaved used={used} total={graph.total_tokens} docs={graph.nodes.length} projectName={name} />;
}

/** Each doc once, under its first passage's number. */
export function litFor(projectId: string, items: PackItem[]): Lit[] {
  const first = new Map<string, Lit>();
  for (const { doc_id: docId, n } of items) if (!first.has(docId)) first.set(docId, { projectId, docId, n });
  return [...first.values()];
}

/** What was found for a question, to read or to hand to an agent; or that nothing was, with the offer to write it. */
export function AskResults({ projectId, branch, asked, result, busy = false, onNavigate, hrefOf }: {
  projectId: string; branch: string; asked: string; result: AnswerContext; busy?: boolean; onNavigate?: () => void; hrefOf?: HrefOf;
}) {
  const items = result.items;
  if (items.length === 0) {
    return (
      <div className="space-y-4 px-4 pb-4">
        <p className="text-sm text-muted-foreground">Nothing matches. Try a shorter word.</p>
        {recallProject(projectId)?.can?.propose && (
          <Link href={`/p/${projectId}?${new URLSearchParams({ new: "1", title: asked })}`} onClick={onNavigate} className={buttonVariants({ variant: "outline" })}>
            <FilePlus2 aria-hidden="true" /> Write a doc about this
          </Link>
        )}
      </div>
    );
  }
  return (
    <>
      <div aria-busy={busy} className={cn("min-h-0 space-y-4 overflow-y-auto px-4 pb-4 transition-opacity duration-150", busy && "opacity-60")}>
        <ul aria-label="Passages" className="space-y-2">
          {items.map((item) => (
            <Passage key={`${item.doc_id}#${item.n}`} item={item} projectId={projectId} branch={branch} onNavigate={onNavigate} hrefOf={hrefOf} />
          ))}
        </ul>
        <Saved projectId={projectId} branch={branch} used={result.used_tokens} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t px-4 py-3">
        <CopyText text={promptFor(asked, items)} label="Copy as prompt for my agent" />
        <Link href={`/p/${projectId}/connect`} onClick={onNavigate} className="link inline-flex min-h-9 items-center text-sm">
          Connect your agent
        </Link>
      </div>
    </>
  );
}

interface Asked { question: string; projectId: string; context: AnswerContext }

/** Shows the exact passages an agent would read for a question; Pro-Dox never writes an answer. A `question` is asked at once. */
export function AskPanel({ projectId, branch, onNavigate, question: initial = "" }: { projectId: string; branch: string; onNavigate?: () => void; question?: string }) {
  const [question, setQuestion] = useState(initial);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Counts questions; only the newest one may change what is shown. */
  const turn = useRef(0);
  /** What a change of project asks again. */
  const latest = useRef(initial.trim());

  const ask = useCallback(async (q: string) => {
    const mine = ++turn.current;
    latest.current = q;
    setBusy(true);
    setError(null);
    try {
      const context = await getAnswerContext(projectId, q, branch);
      if (mine === turn.current) setAsked({ question: q, projectId, context });
    } catch (err) {
      if (mine === turn.current) setError(friendlyError(err));
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  }, [projectId, branch]);

  useEffect(() => {
    if (latest.current) void ask(latest.current);
    return () => { turn.current++; };
  }, [ask]);

  // After a change of project, the old project's passages would open docs of the wrong one.
  const result = asked?.projectId === projectId ? asked : null;
  const items = result?.context.items;
  useEffect(() => setLit(items ? litFor(projectId, items) : []), [projectId, items]);
  useEffect(() => () => setLit([]), []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (q) void ask(q);
  };

  return (
    <div className="flex min-h-0 flex-col">
      <div className="shrink-0 space-y-3 p-4 pb-3">
        <form onSubmit={submit} className="flex gap-2">
          <Input aria-label="Ask about this repo" className="h-12" autoFocus={Boolean(onNavigate)} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask about this repo" />
          <Button type="submit" size="lg" aria-label="Find passages" className="max-sm:w-12 max-sm:p-0" disabled={busy || !question.trim()}>
            <span className="max-sm:hidden">Find passages</span>
            <ArrowRight aria-hidden="true" className="sm:hidden" />
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">These are the exact passages your agent reads. Pro-Dox doesn&apos;t write answers; your agent&apos;s AI does.</p>
        <p aria-live="polite" className="sr-only">{busy ? "Finding passages" : items ? `${items.length} ${items.length === 1 ? "passage" : "passages"} found` : ""}</p>
        {error && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            {error}
            <Button variant="outline" size="sm" onClick={() => void ask(latest.current)}>Try again</Button>
          </div>
        )}
      </div>
      {result && <AskResults projectId={projectId} branch={branch} asked={result.question} result={result.context} busy={busy} onNavigate={onNavigate} />}
    </div>
  );
}
