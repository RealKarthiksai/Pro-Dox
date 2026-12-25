"use client";

import { Check, Undo2 } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ProjectShell, ShellData } from "@/components/ProjectShell";
import { CaughtUpLenses } from "@/components/repo/CaughtUp";
import { ChangeCount, DiffTable } from "@/components/repo/DiffTable";
import { EmptyState, ErrorState, LoadingState } from "@/components/States";
import { StatusPill } from "@/components/StatusPill";
import { Button, buttonVariants } from "@/components/ui/button";
import { api, ApiError, docHref, DocDetail, Project, Proposal, ReviewItem } from "@/lib/api";
import { DiffRow, lineDiff } from "@/lib/diff";
import { displayName, friendlyError } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** Who wants what, in front of the document's name; and, where nobody asked, why it is here. */
function about(item: ReviewItem): { lead: string; why: string | null } {
  const proposed = /^(\w+) proposed by (.+)$/.exec(item.reason);
  if (proposed) return { lead: `${displayName(proposed[2])} suggested ${proposed[1] === "create" ? "a new document" : "a change"}:`, why: null };
  if (item.reason.startsWith("unverified")) return { lead: "Please check:", why: "Created automatically from the code. Check it reads correctly." };
  if (item.reason === "linked code changed") return { lead: "Still right?", why: "The code this page describes has changed. Check it is still right." };
  return { lead: "", why: item.reason };
}

interface Change { proposal: Proposal; rows: DiffRow[] }

async function loadChange(projectId: string, branch: string, item: ReviewItem): Promise<Change> {
  const base = `/api/projects/${projectId}`;
  const [proposal, current] = await Promise.all([
    api<Proposal>(`${base}/proposals/${item.id}`),
    api<DocDetail>(`${base}/docs/${encodeURIComponent(item.doc_id)}?branch=${encodeURIComponent(branch)}`)
      .then((d) => d.raw)
      .catch((e) => { if (e instanceof ApiError && e.status === 404) return ""; throw e; }),
  ]);
  // A new document starts from nothing, not from one empty line.
  const rows = lineDiff(current, proposal.content).filter((r) => current !== "" || r.kind !== "removed");
  return { proposal, rows };
}

/** How many cards show their reason and size before anyone opens them. */
const PRELOADED = 10;
const AT_ONCE = 2;

function Queue({ project, branch }: ShellData) {
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [changes, setChanges] = useState<ReadonlyMap<string, Change>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [requireApproval, setRequireApproval] = useState(Boolean(project.require_human_approval));
  const canReview = Boolean(project.can?.approve);
  const canChangeSettings = Boolean(project.can?.settings);
  const base = `/api/projects/${project.id}`;

  const load = useCallback(() => {
    setError(null);
    api<ReviewItem[]>(`${base}/review-queue?branch=${encodeURIComponent(branch)}`).then(setItems).catch(setError);
  }, [base, branch]);

  useEffect(load, [load]);

  useEffect(() => {
    if (!items) return;
    let live = true;
    const todo = items.filter((i) => i.kind === "proposal").slice(0, PRELOADED);
    const worker = async () => {
      for (let item = todo.shift(); live && item; item = todo.shift()) {
        const { id } = item;
        // A card without its change still works: opening it asks again and shows the error.
        const change = await loadChange(project.id, branch, item).catch(() => null);
        if (live && change) setChanges((m) => new Map(m).set(id, change));
      }
    };
    for (let i = 0; i < AT_ONCE; i++) void worker();
    return () => { live = false; };
  }, [items, project.id, branch]);

  const toggleApproval = async (required: boolean) => {
    try {
      // The PATCH returns the fresh project detail, so the checkbox reflects what the server stored.
      const updated = await api<Project>(`${base}/settings`, { method: "PATCH", body: { require_human_approval: required } });
      setRequireApproval(Boolean(updated.require_human_approval));
      toast.success(updated.require_human_approval ? "AI and imported changes now wait for a person to approve them." : "AI and imported changes are now published straight away.");
      load();
    } catch (e) {
      toast.error(friendlyError(e));
    }
  };

  const act = async (key: string, done: string, path: string, body: unknown) => {
    setBusy(key);
    try {
      await api(`${base}${path}`, { method: "POST", body });
      toast.success(done);
      setOpen(null);
      setChanges(new Map());
      load();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  const view = async (item: ReviewItem) => {
    if (open === item.id) return setOpen(null);
    try {
      if (!changes.has(item.id)) {
        const change = await loadChange(project.id, branch, item);
        setChanges((m) => new Map(m).set(item.id, change));
      }
      setOpen(item.id);
    } catch (e) {
      toast.error(friendlyError(e));
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-5 py-8 pb-24 md:px-8">
      <div>
        <h1 className="text-d2">Review changes</h1>
        <p className="mt-2 text-muted-foreground">Suggested edits and new pages wait here until a reviewer approves them. Most important first.</p>
      </div>
      {canChangeSettings && (
        <label className="flex items-start gap-3 rounded-lg border px-4 py-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-primary" checked={requireApproval} onChange={(e) => toggleApproval(e.target.checked)} />
          <span>
            <span className="block font-medium">A person must approve AI and imported changes</span>
            <span className="text-muted-foreground">When off, changes from AI agents and imports go live straight away.</span>
          </span>
        </label>
      )}
      {!canReview && <p className="rounded-lg bg-info-soft px-4 py-3 text-sm text-info">You can see what&apos;s waiting, but only reviewers can approve changes.</p>}
      {error ? (
        <ErrorState error={error} onRetry={load} />
      ) : items === null ? (
        <LoadingState lines={6} label="Loading changes" />
      ) : items.length === 0 ? (
        <>
          <EmptyState title="You're all caught up" action={<Link className={buttonVariants({ variant: "secondary" })} href={`/p/${project.id}`}>Back to documents</Link>}>
            Nothing is waiting for review right now.
          </EmptyState>
          <CaughtUpLenses project={project} branch={branch} />
        </>
      ) : (
        <ul className="space-y-4">
          {items.map((item) => {
            const key = `${item.kind}:${item.id}:${item.reason}`;
            const change = changes.get(item.id);
            const shown = open === item.id && change;
            const { lead, why } = about(item);
            return (
              <li key={key}>
                <article className="review-card rounded-xl border bg-card p-5 sm:p-6" data-doc={item.doc_id}>
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <h2 className="min-w-52 flex-1 text-h3 break-words">
                      {lead && <span className="block font-sans text-sm font-normal tracking-normal text-muted-foreground">{lead} </span>}
                      {item.title}
                    </h2>
                    <span className="flex items-center gap-3">
                      {change && <ChangeCount rows={change.rows} />}
                      <StatusPill status={item.reason === "linked code changed" ? "stale" : item.trust} />
                    </span>
                  </div>
                  {change?.proposal.rationale && <p className="mt-1.5">{change.proposal.rationale}</p>}
                  {why && <p className="mt-1.5">{why}</p>}
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    <span className="font-mono text-xs break-all">{item.doc_id}</span>
                    {item.confidence != null && ` · The AI was ${Math.round(item.confidence * 100)}% sure.`}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {item.kind === "proposal" ? (
                      <>
                        <Button variant="outline" aria-expanded={Boolean(shown)} onClick={() => void view(item)}>See the change</Button>
                        <Button disabled={!canReview || busy !== null} onClick={() => act(key, "Approved. It's now live.", `/proposals/${item.id}/approve`, {})}>
                          <Check aria-hidden="true" />Approve
                        </Button>
                        <Button variant="destructive" disabled={!canReview || busy !== null} onClick={() => act(key, "Sent back. Nothing was changed.", `/proposals/${item.id}/reject`, { reason: "Changes requested in review" })}>
                          <Undo2 aria-hidden="true" />Request changes
                        </Button>
                      </>
                    ) : (
                      <>
                        <Link className={cn(buttonVariants({ variant: "outline" }))} href={docHref(project.id, item.doc_id, branch === project.default_branch ? undefined : branch)}>Open page</Link>
                        {item.reason.startsWith("unverified") && (
                          <>
                            <Button disabled={!canReview || busy !== null} onClick={() => act(key, "Approved. It's now live.", `/docs/${encodeURIComponent(item.doc_id)}/transition`, { to: "approved", branch })}>
                              <Check aria-hidden="true" />Approve
                            </Button>
                            <Button variant="destructive" disabled={!canReview || busy !== null} onClick={() => act(key, "Removed from the queue.", `/docs/${encodeURIComponent(item.doc_id)}/transition`, { to: "rejected", branch })}>
                              <Undo2 aria-hidden="true" />Request changes
                            </Button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                  {shown && <div className="mt-4"><DiffTable rows={shown.rows} /></div>}
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function ReviewPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <Suspense fallback={<main id="main" className="mx-auto max-w-2xl px-5 py-16"><LoadingState /></main>}>
      <ProjectShell projectId={projectId}>{(data) => <Queue {...data} />}</ProjectShell>
    </Suspense>
  );
}
