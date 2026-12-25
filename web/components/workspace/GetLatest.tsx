"use client";

import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api, getProjectGraph, type Project, type ProjectGraph, waitForJob } from "@/lib/api";
import { useBrain } from "@/lib/brain";
import { friendlyError } from "@/lib/labels";

/** Docs that are new, gone or have another text, title or place. */
function changedDocs(before: ProjectGraph, after: ProjectGraph): number {
  const key = (n: ProjectGraph["nodes"][number]) => `${n.text_key}\0${n.title}\0${n.path}`;
  const old = new Map(before.nodes.map((n) => [n.doc_id, key(n)]));
  const kept = after.nodes.filter((n) => old.has(n.doc_id));
  return after.nodes.length - kept.length + (old.size - kept.length) + kept.filter((n) => old.get(n.doc_id) !== key(n)).length;
}

/** Copies the repo's current docs from GitHub and says how many changed. */
export function GetLatest({ project, onRefreshed }: { project: Project; onRefreshed: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const { reload } = useBrain(null);

  const getLatest = async () => {
    setBusy(true);
    try {
      // Every copy renews `updated_at`, so only the graph's text keys tell what changed. Without them the number is left out.
      const before = await getProjectGraph(project.id).catch(() => null);
      const job = await api<{ id: string }>(`/api/projects/${project.id}/refresh`, { method: "POST" });
      await waitForJob(project.id, job.id);
      await onRefreshed();
      const after = before && await getProjectGraph(project.id).catch(() => null);
      reload();
      const n = before && after ? changedDocs(before, after) : null;
      toast.success("Up to date with GitHub.", n === null ? undefined : { description: n === 0 ? "No docs changed" : `${n} ${n === 1 ? "doc" : "docs"} changed` });
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" className="rail-row" disabled={busy} onClick={() => void getLatest()}>
      <RefreshCw aria-hidden="true" className={busy ? "size-4 shrink-0 animate-spin" : "size-4 shrink-0"} />
      {busy ? "Getting latest" : "Get latest from GitHub"}
    </button>
  );
}
