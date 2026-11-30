"use client";

import { Check, Inbox, Undo2 } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ProjectShell, ShellData } from "@/components/ProjectShell";
import { EmptyState, ErrorState, LoadingState } from "@/components/States";
import { StatusPill } from "@/components/StatusPill";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, ApiError, docHref, DocDetail, Project, Proposal, ReviewItem } from "@/lib/api";
import { DiffRow, lineDiff } from "@/lib/diff";
import { displayName, friendlyError } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** One plain sentence saying what a queue item is and why it is here. */
function summary(item: ReviewItem): string {
  const proposed = /^(\w+) proposed by (.+)$/.exec(item.reason);
  if (proposed) return `${displayName(proposed[2])} suggested ${proposed[1] === "create" ? "a new document" : "a change"}.`;
  if (item.reason.startsWith("unverified")) return "Created automatically from the code. Check it reads correctly.";
  if (item.reason === "linked code changed") return "The code this page describes has changed. Check it is still right.";
  return item.reason;
}

const CELL: Record<DiffRow["kind"], string> = { same: "", removed: "bg-danger-soft", added: "bg-success-soft" };

function SideBySide({ rows }: { rows: DiffRow[] }) {
  return (
    <div className="mt-4 overflow-x-auto rounded-lg border">
      <table className="w-full table-fixed border-collapse font-mono text-xs">
        <caption className="sr-only">Before and after. Removed lines are marked red, added lines green.</caption>
        <thead>
          <tr className="bg-muted text-left font-sans text-muted-foreground">
            <th scope="col" className="w-1/2 px-3 py-2">Before</th>
            <th scope="col" className="w-1/2 px-3 py-2">After</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="align-top">
              <td className={cn("px-3 py-0.5 break-words whitespace-pre-wrap", r.kind === "removed" && CELL.removed)}>
                {r.kind === "removed" && <span className="sr-only">Removed: </span>}{r.left ?? ""}
              </td>
              <td className={cn("border-l px-3 py-0.5 break-words whitespace-pre-wrap", r.kind === "added" && CELL.added)}>
                {r.kind === "added" && <span className="sr-only">Added: </span>}{r.right ?? ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Queue({ project, branch }: ShellData) {
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<{ id: string; proposal: Proposal; rows: DiffRow[] } | null>(null);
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
      load();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  const view = async (item: ReviewItem) => {
    if (open?.id === item.id) return setOpen(null);
    try {
      const proposal = await api<Proposal>(`${base}/proposals/${item.id}`);
      const current = await api<DocDetail>(`${base}/docs/${encodeURIComponent(item.doc_id)}?branch=${encodeURIComponent(branch)}`)
        .then((d) => d.raw)
        .catch((e) => { if (e instanceof ApiError && e.status === 404) return ""; throw e; });
      setOpen({ id: item.id, proposal, rows: lineDiff(current, proposal.content) });
    } catch (e) {
      toast.error(friendlyError(e));
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-5 py-8 pb-24 md:px-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Review changes</h1>
        <p className="mt-1 text-muted-foreground">Suggested edits and new pages wait here until a reviewer approves them. Most important first.</p>
      </div>
      {canChangeSettings && (
        <label className="flex items-start gap-3 rounded-xl border bg-muted/30 p-4 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={requireApproval} onChange={(e) => toggleApproval(e.target.checked)} />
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
        <EmptyState icon={<Inbox />} title="You're all caught up" action={<Link className={buttonVariants({ variant: "secondary" })} href={`/p/${project.id}`}>Back to documents</Link>}>
          Nothing is waiting for review right now.
        </EmptyState>
      ) : (
        <ul className="space-y-4">
          {items.map((item) => {
            const key = `${item.kind}:${item.id}:${item.reason}`;
            const shown = open?.id === item.id ? open : null;
            return (
              <li key={key}>
                <Card className="review-card shadow-sm transition-shadow hover:shadow-md" data-doc={item.doc_id}>
                  <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle><h2 className="text-lg">{item.title}{item.title !== item.doc_id && <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{item.doc_id}</span>}</h2></CardTitle>
                      <StatusPill status={item.reason === "linked code changed" ? "stale" : item.trust} />
                    </div>
                    <CardDescription>
                      {summary(item)}
                      {item.confidence != null && ` The AI was ${Math.round(item.confidence * 100)}% sure.`}
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {shown?.proposal.rationale && <p className="mb-2 text-sm"><span className="font-medium">Why:</span> {shown.proposal.rationale}</p>}
                    <div className="flex flex-wrap gap-2">
                      {item.kind === "proposal" ? (
                        <>
                          <Button variant="outline" aria-expanded={Boolean(shown)} onClick={() => view(item)}>See the change</Button>
                          <Button disabled={!canReview || busy !== null} onClick={() => act(key, "Approved. It's now live.", `/proposals/${item.id}/approve`, {})}>
                            <Check aria-hidden="true" />Approve
                          </Button>
                          <Button variant="destructive" disabled={!canReview || busy !== null} onClick={() => act(key, "Sent back. Nothing was changed.", `/proposals/${item.id}/reject`, { reason: "Changes requested in review" })}>
                            <Undo2 aria-hidden="true" />Request changes
                          </Button>
                        </>
                      ) : (
                        <>
                          <Link className={buttonVariants({ variant: "outline" })} href={docHref(project.id, item.doc_id, branch === project.default_branch ? undefined : branch)}>Open page</Link>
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
                    {shown && <SideBySide rows={shown.rows} />}
                  </CardContent>
                </Card>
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
