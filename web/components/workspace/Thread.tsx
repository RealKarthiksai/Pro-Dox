"use client";

import { Maximize2, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DocView } from "@/components/DocView";
import type { ShellData } from "@/components/ProjectShell";
import { UnpublishedStrip } from "@/components/repo/UnpublishedStrip";
import { ErrorState, LoadingState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { api, type DocDetail } from "@/lib/api";
import { usePageTitle } from "@/lib/title";
import { DocSuggestions } from "./DocSuggestions";
import { DocToolbar } from "./DocToolbar";

// Loads after the document so it never delays it.
const DocToc = dynamic(() => import("@/components/repo/DocToc").then((m) => m.DocToc), {
  ssr: false,
  loading: () => <div aria-hidden="true" className="col-start-3 hidden w-40 @min-[71rem]:block" />, // keeps the column from shifting when it arrives
});

interface Props {
  data: ShellData;
  target: string;
  backHref: string;
  wide: boolean;
  /** Whether there is room for posts beside the doc, so widening means something. */
  canWiden: boolean;
  /** A doc chosen by the person (not the one a project opens with) gets focus where it is the only pane. */
  takeFocus: boolean;
  onClose: () => void;
  onWide: () => void;
}

/** The doc that is open beside the posts. */
export function Thread({ data, target, backHref, wide, canWiden, takeFocus, onClose, onWide }: Props) {
  const { project, branch, activity, relist } = data;
  const plain = project.doc_scope === "all";
  const [doc, setDoc] = useState<DocDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    api<DocDetail>(`/api/projects/${project.id}/docs/${encodeURIComponent(target)}?branch=${encodeURIComponent(branch)}`).then(
      (d) => { if (live) setDoc(d); },
      (e) => {
        if (!live) return;
        setDoc(null);
        setError(e);
      },
    );
    return () => { live = false; };
  }, [project.id, target, branch, reload]);

  const changed = useCallback(() => {
    setReload((n) => n + 1);
    relist().catch(() => undefined); // The doc itself is read again above and reports its own failure.
  }, [relist]);

  const shown = doc && doc.doc_id === target && doc.branch === branch ? doc : null;
  const shownId = shown?.doc_id;
  usePageTitle(shown?.title ?? project.name);

  useEffect(() => {
    if (!shownId) return;
    const pane = document.getElementById("document-pane");
    // Links to "#section": the heading only exists once the document has rendered.
    const hash = decodeURIComponent(window.location.hash.slice(1));
    const heading = hash ? document.getElementById(hash) : null;
    if (heading) heading.scrollIntoView();
    else pane?.scrollTo({ top: 0 });
    if (!takeFocus) return;
    const title = pane?.querySelector<HTMLElement>(".doc-title");
    if (!title) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }, [shownId, takeFocus]);

  const headings = useMemo(() => (shown?.headings ?? []).filter((h) => h.level > 1 && h.level < 4), [shown?.headings]);
  return (
    <>
      <div className="sticky top-0 z-10 flex min-h-12 items-center justify-end gap-1 border-b bg-card px-3">
        {canWiden && (
          <Button type="button" variant="ghost" size="sm" className="h-11" aria-pressed={wide} onClick={onWide}><Maximize2 aria-hidden="true" /> Read full width</Button>
        )}
        <Button type="button" variant="ghost" size="icon" aria-label="Close doc" title="Close doc" onClick={onClose}><X aria-hidden="true" /></Button>
      </div>
      <div className="@container">
        <div className="mx-auto grid grid-cols-[minmax(0,48rem)] justify-center gap-6 px-4 py-5 md:px-8 @min-[71rem]:grid-cols-[10rem_minmax(0,48rem)_10rem] @min-[71rem]:px-0">
          <div className="min-w-0 pb-24 @min-[71rem]:col-start-2">
            {error ? (
              <ErrorState error={error} onRetry={() => setReload((n) => n + 1)} title="This page didn't open" />
            ) : !shown ? (
              <LoadingState lines={8} label="Loading document" />
            ) : (
              <>
                <div className="mb-6 space-y-3">
                  <DocToolbar project={project} doc={shown} branch={branch} backHref={backHref} onChanged={changed} />
                  <UnpublishedStrip project={project} doc={shown} />
                </div>
                <DocView
                  key={`${shown.branch}:${shown.doc_id}:${shown.version}`}
                  projectId={project.id}
                  projectName={project.name}
                  doc={shown}
                  canPropose={Boolean(project.can?.propose)}
                  canTransition={Boolean(project.can?.transition)}
                  onChanged={changed}
                  plain={plain}
                  reviewRequired={Boolean(project.require_human_approval)}
                />
                <DocSuggestions project={project} doc={shown} proposals={activity.proposals} branchQuery={branch === project.default_branch ? "" : `?branch=${encodeURIComponent(branch)}`} />
              </>
            )}
          </div>
          <DocToc headings={headings} />
        </div>
      </div>
      <p role="status" className="sr-only">{shown ? `${shown.title} opened` : ""}</p>
    </>
  );
}
