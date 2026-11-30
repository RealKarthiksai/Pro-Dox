"use client";

import { FolderPlus, Lock, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ErrorState, LoadingState } from "@/components/States";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError, RepoCard, waitForJob } from "@/lib/api";
import { friendlyError, GITHUB_LABELS, timeAgo } from "@/lib/labels";

type Opened = { project_id: string; job_id: string | null };

/** Opens (clones + indexes) a repo or folder, showing progress until the import job is done. */
function useOpener() {
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = async (key: string, request: () => Promise<Opened>) => {
    setOpening(key);
    setError(null);
    try {
      const r = await request();
      if (r.job_id) await waitForJob(r.project_id, r.job_id);
      router.push(`/p/${r.project_id}`);
    } catch (e) {
      setError(friendlyError(e));
      setOpening(null);
    }
  };
  return { opening, error, open };
}

function AddFolder({ busy, onOpen }: { busy: boolean; onOpen: (path: string) => void }) {
  const [path, setPath] = useState("");
  return (
    <Card className="h-full">
      <CardHeader className="gap-3">
        <CardTitle><h3 className="flex items-center gap-2"><FolderPlus aria-hidden="true" className="size-5 text-primary" />Add a folder</h3></CardTitle>
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (path.trim()) onOpen(path.trim()); }}>
          <Label htmlFor="folder-path">Folder on this computer (a Git repository)</Label>
          <Input id="folder-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\Users\me\my-project" />
          <Button type="submit" variant="secondary" disabled={busy || !path.trim()}>Open folder</Button>
        </form>
      </CardHeader>
    </Card>
  );
}

export function GitHubRepos() {
  const [repos, setRepos] = useState<RepoCard[] | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [filter, setFilter] = useState("");
  const { opening, error, open } = useOpener();

  const load = useCallback(() => {
    setLoadError(null);
    api<RepoCard[]>("/api/github/repos").then(setRepos).catch((e) => {
      if (e instanceof ApiError && e.status === 401) setSignedOut(true);
      else setLoadError(e);
    });
  }, []);
  useEffect(load, [load]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (repos ?? []).filter((r) => !q || `${r.full_name} ${r.description ?? ""} ${r.language ?? ""}`.toLowerCase().includes(q));
  }, [repos, filter]);

  const openFolder = (path: string) => open(`folder:${path}`, () => api<Opened>("/api/folders", { method: "POST", body: { path } }));

  return (
    <section aria-labelledby="repos-title" className="space-y-4">
      <h2 id="repos-title" className="text-xl font-semibold">Your GitHub repos</h2>
      {opening && <p role="status" className="rounded-lg bg-muted px-4 py-3 text-sm">{GITHUB_LABELS.preparing}</p>}
      {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-sm text-destructive">{error}</p>}
      {signedOut ? (
        <p className="text-sm text-muted-foreground">Sign in with GitHub on the start page to see your repos here.</p>
      ) : loadError ? (
        <ErrorState error={loadError} onRetry={load} title="Can't load your GitHub repos" />
      ) : repos === null ? (
        <LoadingState lines={3} label="Loading your repos" />
      ) : (
        <>
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label="Search your repos" placeholder="Find a repo" className="pl-9" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          {shown.length === 0 && <p className="text-sm text-muted-foreground">No repos match “{filter}”.</p>}
          <ul aria-label="Repos" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {shown.map((r) => (
              <li key={r.full_name}>
                <button
                  type="button"
                  className="block h-full w-full rounded-xl text-left disabled:opacity-60"
                  disabled={opening !== null}
                  aria-label={`Open ${r.full_name}`}
                  onClick={() => {
                    const [owner, name] = r.full_name.split("/");
                    void open(r.full_name, () => api<Opened>(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/open`, { method: "POST" }));
                  }}
                >
                  <Card className="h-full transition-colors hover:bg-muted/50">
                    <CardHeader className="gap-2">
                      <CardTitle><h3 className="truncate">{r.name}</h3></CardTitle>
                      <CardDescription className="line-clamp-2">{r.description || r.full_name}</CardDescription>
                      <div className="flex flex-wrap gap-1.5 text-xs">
                        {r.private && <Badge variant="outline"><Lock aria-hidden="true" />Private</Badge>}
                        {r.language && <Badge variant="secondary">{r.language}</Badge>}
                        {r.updated_at && <Badge variant="outline">Updated {timeAgo(r.updated_at)}</Badge>}
                        {r.docs_count !== null && <Badge variant="outline">{r.docs_count} {r.docs_count === 1 ? "doc" : "docs"}</Badge>}
                      </div>
                    </CardHeader>
                  </Card>
                </button>
              </li>
            ))}
            <li><AddFolder busy={opening !== null} onOpen={openFolder} /></li>
          </ul>
        </>
      )}
      {signedOut && <AddFolder busy={opening !== null} onOpen={openFolder} />}
    </section>
  );
}
