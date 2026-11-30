"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AnswerContext, docHref, getAnswerContext, PackItem } from "@/lib/api";
import { friendlyError } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** The prompt a person pastes into their agent: the question plus each numbered passage. */
export function promptFor(question: string, items: PackItem[]): string {
  const blocks = items.map((it) => `[${it.n}] ${it.cite}\n${it.text}`).join("\n\n");
  return `Answer this question using only the passages below. Cite them as [n].\n\nQuestion: ${question}\n\n${blocks}`;
}

// Inside the search palette cmdk would otherwise swallow these keys and stop Enter from submitting the form.
const stopCmdkKeys = (e: KeyboardEvent) => {
  if (e.key === "Enter" || e.key === "Home" || e.key === "End") e.stopPropagation();
};

function Passage({ item, projectId, branch, onNavigate }: { item: PackItem; projectId: string; branch: string; onNavigate?: () => void }) {
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = text.current;
    if (el && !open) setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [item.text, open]);
  return (
    <li className="rounded-lg border bg-card p-3 text-left">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">[{item.n}]</span>
        <Link href={docHref(projectId, item.doc_id, branch, item.anchor || undefined)} onClick={onNavigate} className="text-sm font-semibold underline-offset-4 hover:underline">
          {item.heading_path.length ? item.heading_path.join(" > ") : item.title}
        </Link>
        <StatusPill status={item.status} explain={false} />
      </div>
      <p ref={text} className={cn("mt-2 whitespace-pre-wrap text-xs text-muted-foreground", !open && "line-clamp-6")}>{item.text}</p>
      {(clamped || open) && (
        <Button variant="link" size="xs" className="px-0" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Show less" : "Show more"}
        </Button>
      )}
    </li>
  );
}

/** Shows the exact passages an agent would read for a question; Pro-Dox never writes an answer. */
export function AskPanel({ projectId, branch, onNavigate }: { projectId: string; branch: string; onNavigate?: () => void }) {
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [result, setResult] = useState<AnswerContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q) return;
    setBusy(true);
    setCopied(false);
    try {
      setResult(await getAnswerContext(projectId, q, branch));
      setAsked(q);
      setError(null);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(promptFor(asked, result.items));
      setCopied(true);
    } catch {
      setError("Couldn't copy. Select the passages and copy them by hand.");
    }
  };

  return (
    <div className="space-y-3 p-4">
      <form onSubmit={submit} onKeyDown={stopCmdkKeys} className="flex gap-2">
        <Input aria-label="Ask about this repo" className="h-10" autoFocus={Boolean(onNavigate)} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask about this repo" />
        <Button type="submit" disabled={busy || !question.trim()}>
          Find passages
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">These are the exact passages your agent reads. Pro-Dox doesn&apos;t write answers; your agent&apos;s AI does.</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {result && result.items.length === 0 && <p className="text-sm text-muted-foreground">Nothing matches. Try a shorter word.</p>}
      {result && result.items.length > 0 && (
        <>
          <ul aria-label="Passages" className="max-h-[40vh] space-y-2 overflow-y-auto">
            {result.items.map((item) => (
              <Passage key={`${item.doc_id}#${item.n}`} item={item} projectId={projectId} branch={branch} onNavigate={onNavigate} />
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" size="sm" onClick={copy}>
              {copied ? "Copied" : "Copy as prompt for my agent"}
            </Button>
            <Link href={`/p/${projectId}/connect`} onClick={onNavigate} className="text-sm underline underline-offset-4">
              Connect your agent
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
