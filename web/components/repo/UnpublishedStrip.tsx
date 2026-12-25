"use client";

import { UploadCloud } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, ApiError, type DocDetail, type Project } from "@/lib/api";
import { friendlyError, GITHUB_LABELS } from "@/lib/labels";

/** While a saved change of this doc is not published: says so, with the button that publishes it. Otherwise nothing. */
export function UnpublishedStrip({ project, doc }: { project: Project; doc: DocDetail }) {
  const [unpublished, setUnpublished] = useState(false);
  const [published, setPublished] = useState<{ url: string | null; branch: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canPublish = project.doc_scope === "all" && Boolean(project.can?.publish);

  useEffect(() => {
    if (!canPublish) return;
    let live = true;
    api<{ unpublished: boolean }>(`/api/projects/${project.id}/publish-state?doc_id=${encodeURIComponent(doc.doc_id)}`).then(
      (r) => { if (live) setUnpublished(r.unpublished); },
      () => { if (live) setUnpublished(false); },
    );
    return () => { live = false; };
  }, [canPublish, project.id, doc.doc_id, doc.version, doc.updated_at, published]);

  const publish = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ url: string | null; branch: string }>(`/api/projects/${project.id}/publish`, { method: "POST", body: { doc_id: doc.doc_id } });
      setPublished(r);
      setUnpublished(false);
      toast.success(r.url ? "Pull request opened on GitHub." : "Sent to the folder's repository.");
    } catch (e) {
      setError(e instanceof ApiError && e.code === "CONFLICT" ? e.message : friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {canPublish && unpublished && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg bg-warning-soft py-2.5 pr-2.5 pl-4 text-sm text-warning">
          <p className="min-w-52 flex-1"><strong className="font-semibold">Saved here, not {project.github_repo ? "on GitHub" : "published"} yet.</strong> Other people do not see this change until you publish it.</p>
          <Button disabled={busy} onClick={() => void publish()}>
            <UploadCloud aria-hidden="true" />{busy ? "Publishing" : project.github_repo ? GITHUB_LABELS.publish : GITHUB_LABELS.publishFolder}
          </Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {published && (
        <p role="status" className="rounded-lg bg-info-soft px-4 py-3 text-sm text-info">
          {published.url
            ? <>Pull request ready: <a className="link" href={published.url} target="_blank" rel="noopener noreferrer">open it on GitHub</a></>
            : <>Sent as branch {published.branch}.</>}
        </p>
      )}
    </>
  );
}
