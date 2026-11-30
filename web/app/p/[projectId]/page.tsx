"use client";

import { FileText } from "lucide-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AskPanel } from "@/components/ask/AskPanel";
import { DocView } from "@/components/DocView";
import { NewDocForm, PlainNewDocForm } from "@/components/NewDocForm";
import { DocCards, DocToolbar } from "@/components/RepoDocs";
import { DocToc } from "@/components/repo/DocToc";
import { ReadingProgress } from "@/components/repo/ReadingProgress";
import { ProjectShell, ShellData } from "@/components/ProjectShell";
import { EmptyState, ErrorState, LoadingState } from "@/components/States";
import { api, DocDetail, DocSummary } from "@/lib/api";

function ReaderBody({ project, docs: shellDocs, branch, currentDoc, me }: ShellData) {
  // Plain-Markdown repos open on the doc cards; other projects open their first doc.
  const plainRepo = project.doc_scope === "all";
  const target = currentDoc ?? (plainRepo ? null : shellDocs[0]?.doc_id ?? null);
  const [doc, setDoc] = useState<DocDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  // "Get latest from GitHub" re-lists the docs here, because the shell only lists them when the view changes.
  const [latest, setLatest] = useState<DocSummary[] | null>(null);
  const docs = latest ?? shellDocs;
  const creating = useSearchParams().get("new") === "1";

  useEffect(() => setLatest(null), [shellDocs]);

  const relist = async () => {
    setLatest(await api<DocSummary[]>(`/api/projects/${project.id}/docs?branch=${encodeURIComponent(branch)}`));
  };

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
      {shown && !creating && <ReadingProgress />}
      <div className="w-full max-w-3xl min-w-0 pb-24">
        {creating && plainRepo && (project.default_format ?? "plain") === "plain" ? (
          <PlainNewDocForm key={branch} projectId={project.id} branch={branch} takenIds={docs.map((d) => d.doc_id)} />
        ) : creating ? (
          <NewDocForm key={branch} projectId={project.id} branch={branch} owner={me.actor} takenIds={docs.map((d) => d.doc_id)} />
        ) : plainRepo && !target ? (
          <DocCards project={project} docs={docs} branch={branch} onRefreshed={relist} />
        ) : (
          <>
            {!plainRepo && <div className="mb-10"><AskPanel projectId={project.id} branch={branch} /></div>}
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
      {headings.length > 0 && !creating && <DocToc headings={headings} />}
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
