"use client";

import { ArrowLeft, FilePlus2, FileText, Settings, UploadCloud } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, ApiError, docHref, DocDetail, DocSummary, FormatCard, Project } from "@/lib/api";
import { friendlyError, GITHUB_LABELS } from "@/lib/labels";

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const isReadme = (path: string) => /^readme\.md$/i.test(path);

function DocCard({ projectId, branch, doc }: { projectId: string; branch: string; doc: DocSummary }) {
  return (
    <li>
      <Link href={docHref(projectId, doc.doc_id, branch)} className="block h-full rounded-xl text-foreground">
        <Card className="h-full transition-colors hover:bg-muted/50">
          <CardHeader>
            <CardTitle><h3 className="flex items-center gap-2"><FileText aria-hidden="true" className="size-4 text-primary" />{doc.title}</h3></CardTitle>
            <CardDescription className="truncate">{doc.path}</CardDescription>
          </CardHeader>
        </Card>
      </Link>
    </li>
  );
}

/** The repo page with no doc open: README first, then docs grouped by folder; generated docs tucked away. */
export function DocCards({ project, docs, branch }: { project: Project; docs: DocSummary[]; branch: string }) {
  const { groups, generated } = useMemo(() => {
    const authored = docs.filter((d) => d.source !== "generated");
    const byFolder = new Map<string, DocSummary[]>();
    for (const d of [...authored].sort((a, b) => Number(isReadme(b.path)) - Number(isReadme(a.path)) || a.path.localeCompare(b.path))) {
      const key = isReadme(d.path) ? "" : folderOf(d.path);
      byFolder.set(key, [...(byFolder.get(key) ?? []), d]);
    }
    return { groups: [...byFolder.entries()], generated: docs.filter((d) => d.source === "generated") };
  }, [docs]);

  return (
    <section aria-labelledby="docs-title" className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 id="docs-title" className="text-3xl font-bold tracking-tight">{project.name}</h1>
        <Link href={`/settings?project=${project.id}`} className="ml-auto inline-flex items-center gap-1 text-sm"><Settings aria-hidden="true" className="size-4" />Settings</Link>
        {project.can?.propose && (
          <Link href={`/p/${project.id}?new=1`} className={buttonVariants({ size: "lg" })}><FilePlus2 aria-hidden="true" />New doc</Link>
        )}
      </div>
      {groups.length === 0 && <p className="text-muted-foreground">No Markdown files yet. Click New doc to write the first one.</p>}
      {groups.map(([folder, items]) => (
        <section key={folder || "top"} aria-label={folder || "Top level"} className="space-y-2">
          <h2 className="text-sm font-semibold text-muted-foreground">{folder || "Top level"}</h2>
          <ul aria-label={`Docs in ${folder || "the top level"}`} className="grid gap-3 sm:grid-cols-2">
            {items.map((d) => <DocCard key={d.doc_id} projectId={project.id} branch={branch} doc={d} />)}
          </ul>
        </section>
      ))}
      {generated.length > 0 && (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer font-medium">{GITHUB_LABELS.madeByProdox} ({generated.length})</summary>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {generated.map((d) => <DocCard key={d.doc_id} projectId={project.id} branch={branch} doc={d} />)}
          </ul>
        </details>
      )}
    </section>
  );
}

/** Above an open doc: back link, its format with "Change format", and Publish for repo-backed projects. */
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

  return (
    <div className="mb-6 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {plainRepo && (
          <Link href={`/p/${project.id}`} className="inline-flex items-center gap-1 text-sm"><ArrowLeft aria-hidden="true" className="size-4" />Back to docs</Link>
        )}
        <span className="text-sm text-muted-foreground">Format: <strong data-testid="doc-format">{currentName}</strong></span>
        {project.can?.propose && choices.length > 0 && (
          <span className="flex items-center gap-2">
            <label htmlFor="change-format" className="sr-only">New format</label>
            <select id="change-format" className="h-9 rounded-md border bg-background px-2 text-sm" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose a format</option>
              {choices.map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}
            </select>
            <Button variant="outline" size="sm" disabled={!target || busy !== null} onClick={() => void changeFormat()}>
              {busy === "format" ? "Changing" : "Change format"}
            </Button>
          </span>
        )}
        {plainRepo && project.can?.publish && (
          // A wrapper carries the hint: disabled buttons get no hover events.
          <span className="ml-auto" title={unpublished ? undefined : "Nothing new to publish. Edit and save this doc first."}>
            <Button disabled={busy !== null || !unpublished} onClick={() => void publish()}>
              <UploadCloud aria-hidden="true" />{busy === "publish" ? "Publishing" : project.github_repo ? GITHUB_LABELS.publish : GITHUB_LABELS.publishFolder}
            </Button>
          </span>
        )}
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
