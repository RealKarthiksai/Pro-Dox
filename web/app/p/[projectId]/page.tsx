"use client";

import { FileText, MessageCircleQuestion } from "lucide-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { DocView } from "@/components/DocView";
import { NewDocForm, PlainNewDocForm } from "@/components/NewDocForm";
import { DocCards, DocToolbar } from "@/components/RepoDocs";
import { ProjectShell, ShellData } from "@/components/ProjectShell";
import { EmptyState, ErrorState, LoadingState } from "@/components/States";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, AskResult, docHref, DocDetail } from "@/lib/api";
import { anchorOf, friendlyError } from "@/lib/labels";

function AskBox({ projectId, branch }: { projectId: string; branch: string }) {
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AskResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ask = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setResult(await api<AskResult>(`/api/projects/${projectId}/ask`, { method: "POST", body: { question, branch } }));
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Ask a question" className="mb-10">
      <form onSubmit={ask} className="flex gap-2">
        <div className="relative flex-1">
          <MessageCircleQuestion aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask a question about this project" aria-label="Question" required className="pl-9" />
        </div>
        <Button type="submit" variant="secondary" disabled={busy}>{busy ? "Thinking" : "Ask"}</Button>
      </form>
      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
      {result && (
        <div className="mt-3 rounded-xl border bg-muted/40 p-4" aria-live="polite">
          <p>{result.answer}</p>
          {result.citations.length > 0 && (
            <ol className="mt-3 space-y-1 text-sm">
              {result.citations.map((c) => (
                <li key={c.n} className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">[{c.n}]</span>
                  <Link href={docHref(projectId, c.doc_id, branch)}>{c.title}</Link>
                  <StatusPill status={c.status} />
                </li>
              ))}
            </ol>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            {result.mode === "llm" ? "Written by AI from the documents listed." : "Quoted from the documents listed."}
          </p>
        </div>
      )}
    </section>
  );
}

function ReaderBody({ project, docs, branch, currentDoc, me }: ShellData) {
  // Plain-Markdown repos open on the doc cards; other projects open their first doc.
  const plainRepo = project.doc_scope === "all";
  const target = currentDoc ?? (plainRepo ? null : docs[0]?.doc_id ?? null);
  const [doc, setDoc] = useState<DocDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const creating = useSearchParams().get("new") === "1";

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setError(null);
    api<DocDetail>(`/api/projects/${project.id}/docs/${encodeURIComponent(target)}?branch=${encodeURIComponent(branch)}`)
      .then((d) => { if (!cancelled) setDoc(d); })
      .catch((e) => { if (!cancelled) { setDoc(null); setError(e); } });
    return () => { cancelled = true; };
  }, [project.id, target, branch, reload]);

  // Search hits link to "#section"; the heading only exists once the document has rendered.
  useEffect(() => {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    if (doc && hash) document.getElementById(hash)?.scrollIntoView();
  }, [doc]);

  const shown = doc && doc.doc_id === target ? doc : null;
  const headings = shown ? shown.headings.filter((h) => h.level > 1 && h.level < 4) : [];

  return (
    <div className="mx-auto flex max-w-6xl justify-center gap-12 px-5 py-8 md:px-8">
      <div className="w-full max-w-3xl min-w-0 pb-24">
        {creating && plainRepo && (project.default_format ?? "plain") === "plain" ? (
          <PlainNewDocForm key={branch} projectId={project.id} branch={branch} takenIds={docs.map((d) => d.doc_id)} />
        ) : creating ? (
          <NewDocForm key={branch} projectId={project.id} branch={branch} owner={me.actor} takenIds={docs.map((d) => d.doc_id)} />
        ) : plainRepo && !target ? (
          <DocCards project={project} docs={docs} branch={branch} />
        ) : (
          <>
            {!plainRepo && <AskBox projectId={project.id} branch={branch} />}
            {error ? (
              <ErrorState error={error} onRetry={() => setReload((n) => n + 1)} title="This page didn't open" />
            ) : !target ? (
              <EmptyState icon={<FileText />} title="No documents yet" action={project.can?.propose ? <Link href={`/p/${project.id}?new=1`}>Write the first one</Link> : undefined}>
                {project.can?.propose ? "Start with a guide or a decision. A reviewer checks it before it goes live." : "Documents will appear here once someone adds them."}
              </EmptyState>
            ) : !shown ? (
              <LoadingState lines={8} label="Loading document" />
            ) : (
              <>
              <DocToolbar project={project} doc={shown} branch={branch} onChanged={() => setReload((n) => n + 1)} />
              <DocView
                key={`${shown.branch}:${shown.doc_id}:${shown.version}`}
                projectId={project.id}
                projectName={project.name}
                doc={shown}
                canPropose={Boolean(project.can?.propose)}
                canTransition={Boolean(project.can?.transition)}
                onChanged={() => setReload((n) => n + 1)}
                plain={plainRepo}
                reviewRequired={Boolean(project.require_human_approval)}
              />
              </>
            )}
          </>
        )}
      </div>
      {headings.length > 0 && !creating && (
        <aside aria-label="On this page" className="sticky top-20 hidden max-h-[calc(100dvh-6rem)] w-56 shrink-0 self-start overflow-y-auto xl:block">
          <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">On this page</p>
          <ul className="space-y-1 text-sm">
            {headings.map((h) => (
              <li key={`${h.level}:${h.text}`} className={h.level > 2 ? "pl-3" : undefined}>
                <a href={`#${anchorOf(h.text)}`} className="block py-1 text-muted-foreground hover:text-foreground">{h.text}</a>
              </li>
            ))}
          </ul>
        </aside>
      )}
    </div>
  );
}

export default function ReaderPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <Suspense fallback={<main id="main" className="mx-auto max-w-2xl px-5 py-16"><LoadingState /></main>}>
      <ProjectShell projectId={projectId}>{(data) => <ReaderBody {...data} />}</ProjectShell>
    </Suspense>
  );
}
