"use client";

import { ArrowLeft, Bot, UploadCloud } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AskPanel } from "@/components/ask/AskPanel";
import { DocCard, isAgentFile, isStartHere } from "@/components/repo/DocCard";
import { FolderSection } from "@/components/repo/FolderSection";
import { RepoHero } from "@/components/repo/RepoHero";
import { Button } from "@/components/ui/button";
import { api, ApiError, docHref, DocDetail, DocSummary, FormatCard, Project } from "@/lib/api";
import { friendlyError, GITHUB_LABELS } from "@/lib/labels";

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** The repo page with no doc open: hero, ask, README first, files for AI agents, then docs by folder. */
export function DocCards({ project, docs, branch, onRefreshed }: {
  project: Project; docs: DocSummary[]; branch: string; onRefreshed: () => Promise<void>;
}) {
  const { start, agents, groups, generated, authoredCount, folderCount } = useMemo(() => {
    const authored = docs.filter((d) => d.source !== "generated").sort((a, b) => a.path.localeCompare(b.path));
    const byFolder = new Map<string, DocSummary[]>();
    for (const d of authored) {
      if (isStartHere(d.path) || isAgentFile(d.path)) continue;
      byFolder.set(folderOf(d.path), [...(byFolder.get(folderOf(d.path)) ?? []), d]);
    }
    return {
      start: authored.filter((d) => isStartHere(d.path)),
      agents: authored.filter((d) => isAgentFile(d.path)),
      groups: [...byFolder.entries()].sort(([a], [b]) => a.localeCompare(b)),
      generated: docs.filter((d) => d.source === "generated"),
      authoredCount: authored.length,
      folderCount: new Set(authored.map((d) => folderOf(d.path)).filter(Boolean)).size,
    };
  }, [docs]);

  return (
    <section aria-labelledby="docs-title" className="space-y-8">
      <RepoHero project={project} fileCount={authoredCount} folderCount={folderCount} onRefreshed={onRefreshed} />
      <AskPanel projectId={project.id} branch={branch} />
      {authoredCount === 0 && <p className="text-muted-foreground">No Markdown files yet. Click New doc to write the first one.</p>}
      {start.length > 0 && (
        <section aria-label="Start here" className="space-y-3">
          <h2 className="text-lg font-semibold">Start here</h2>
          <ul className="grid gap-3">
            {start.map((d) => <DocCard key={d.doc_id} projectId={project.id} branch={branch} doc={d} featured />)}
          </ul>
        </section>
      )}
      {agents.length > 0 && (
        <section aria-label="For AI agents" className="space-y-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold"><Bot aria-hidden="true" className="size-5 text-agent" />For AI agents</h2>
          <p className="text-sm text-muted-foreground">Instruction files that tell coding assistants how to work in this repo.</p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {agents.map((d, i) => <DocCard key={d.doc_id} projectId={project.id} branch={branch} doc={d} index={i} />)}
          </ul>
        </section>
      )}
      {groups.map(([folder, items]) => (
        <FolderSection key={folder || "top"} folder={folder} docs={items} projectId={project.id} branch={branch} />
      ))}
      {generated.length > 0 && (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer font-medium">Auto-drafted from code ({generated.length})</summary>
          <p className="mt-2 text-sm text-muted-foreground">Pro-Dox drafted these from the code&apos;s structure. No person or AI has checked them.</p>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {generated.map((d, i) => <DocCard key={d.doc_id} projectId={project.id} branch={branch} doc={d} index={i} />)}
          </ul>
        </details>
      )}
    </section>
  );
}

/** Above an open doc: back link, publish state, and the quiet format controls at the right end. */
export function DocToolbar({ project, doc, branch, onChanged }: { project: Project; doc: DocDetail; branch: string; onChanged: () => void }) {
  const router = useRouter();
  const [formats, setFormats] = useState<FormatCard[]>([]);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [published, setPublished] = useState<{ url: string | null; branch: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unpublished, setUnpublished] = useState(false);
  const plainRepo = project.doc_scope === "all";
  const current = doc.fm.plain ? "plain" : doc.type;

  useEffect(() => {
    api<FormatCard[]>("/api/formats").then(setFormats).catch(() => setFormats([]));
  }, []);
  useEffect(() => {
    if (!plainRepo) return;
    let cancelled = false;
    api<{ unpublished: boolean }>(`/api/projects/${project.id}/publish-state?doc_id=${encodeURIComponent(doc.doc_id)}`)
      .then((r) => { if (!cancelled) setUnpublished(r.unpublished); })
      .catch(() => { if (!cancelled) setUnpublished(false); });
    return () => { cancelled = true; };
  }, [plainRepo, project.id, doc.doc_id, doc.version, doc.updated_at, published]);
  const choices = formats.filter((f) => f.changeable && f.key !== current && (f.key !== "plain" || plainRepo));
  const currentName = formats.find((f) => f.key === current)?.name ?? current;

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "CONFLICT" ? e.message : friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  const changeFormat = () => run("format", async () => {
    const r = await api<{ doc_id: string; state: string }>(`/api/projects/${project.id}/docs/${encodeURIComponent(doc.doc_id)}/format`, {
      method: "POST", body: { format: target, branch },
    });
    toast.success(r.state === "approved" ? "Format changed and saved." : "Format change sent for review.");
    if (r.state === "approved" && r.doc_id !== doc.doc_id) router.push(docHref(project.id, r.doc_id, branch));
    else onChanged();
  });

  const publish = () => run("publish", async () => {
    const r = await api<{ url: string | null; branch: string }>(`/api/projects/${project.id}/publish`, { method: "POST", body: { doc_id: doc.doc_id } });
    setPublished(r);
    toast.success(r.url ? "Pull request opened on GitHub." : "Sent to the folder's repository.");
  });

  const canPublish = plainRepo && project.can?.publish;
  return (
    <div className="mb-6 space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {plainRepo && (
          <Link href={`/p/${project.id}`} className="inline-flex items-center gap-1 text-sm"><ArrowLeft aria-hidden="true" className="size-4" />Back to docs</Link>
        )}
        {canPublish && unpublished && <span className="rounded-full bg-warning-soft px-2.5 py-0.5 text-xs font-medium text-warning">1 change not published yet</span>}
        <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
          {canPublish && (
            // A wrapper carries the hint: disabled buttons get no hover events.
            <span title={unpublished ? undefined : "Nothing new to publish. Edit and save this doc first."}>
              <Button disabled={busy !== null || !unpublished} onClick={() => void publish()}>
                <UploadCloud aria-hidden="true" />{busy === "publish" ? "Publishing" : project.github_repo ? GITHUB_LABELS.publish : GITHUB_LABELS.publishFolder}
              </Button>
            </span>
          )}
          <span className="text-xs text-muted-foreground">Format: <strong data-testid="doc-format" className="font-medium">{currentName}</strong></span>
          {project.can?.propose && choices.length > 0 && (
            // Closed by default: changing a doc's format is rare, so it stays out of the main toolbar.
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer list-none rounded-md px-1 py-1 hover:text-foreground [&::-webkit-details-marker]:hidden">Format options</summary>
              <span className="mt-2 flex items-center gap-2">
                <label htmlFor="change-format" className="sr-only">New format</label>
                <select id="change-format" className="h-10 rounded-md border bg-background px-2 text-xs text-muted-foreground" value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">Choose a format</option>
                  {choices.map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}
                </select>
                <Button variant="outline" disabled={!target || busy !== null} onClick={() => void changeFormat()}>
                  {busy === "format" ? "Changing" : "Change format"}
                </Button>
              </span>
            </details>
          )}
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {published && (
        <p role="status" className="rounded-lg bg-info-soft px-4 py-3 text-info">
          {published.url ? <>Pull request ready: <a href={published.url} target="_blank" rel="noopener noreferrer">open it on GitHub</a></> : <>Sent as branch {published.branch}.</>}
        </p>
      )}
    </div>
  );
}
