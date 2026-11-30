"use client";

import { CheckCircle2, FolderPlus, Lock, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AddFolderDialog } from "@/components/onboarding/AddFolderDialog";
import { ErrorState, LoadingState } from "@/components/States";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MagicCard } from "@/components/ui/magic-card";
import { api, ApiError, RepoCard, waitForJob } from "@/lib/api";
import { friendlyError, GITHUB_LABELS, timeAgo } from "@/lib/labels";
import { Reveal } from "@/lib/motion";

type Opened = { project_id: string; job_id: string | null };

const STAGGER_CAP = 12;
const FOLDER_PREFIX = "folder:";

/** Opens (clones + indexes) a repo or folder, showing progress until the import job is done. */
function useOpener() {
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Resolves to null once the project is opening, or to the error message shown to the person. */
  const open = async (key: string, request: () => Promise<Opened>): Promise<string | null> => {
    setOpening(key);
    setError(null);
    try {
      const r = await request();
      if (r.job_id) await waitForJob(r.project_id, r.job_id);
      router.push(`/p/${r.project_id}`);
      return null;
    } catch (e) {
      const message = friendlyError(e);
      setError(message);
      setOpening(null);
      return message;
    }
  };
  return { opening, error, open };
}

export function GitHubRepos() {
  const [repos, setRepos] = useState<RepoCard[] | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [filter, setFilter] = useState("");
  const [folderOpen, setFolderOpen] = useState(false);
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

  const openFolder = (path: string) => open(`${FOLDER_PREFIX}${path}`, () => api<Opened>("/api/folders", { method: "POST", body: { path } }));
  const addFolder = (
    <Button type="button" variant="outline" onClick={() => setFolderOpen(true)}>
      <FolderPlus aria-hidden="true" /> Add a folder
    </Button>
  );

  return (
    <section aria-labelledby="repos-title" className="space-y-4">
      <h2 id="repos-title" className="text-xl font-semibold">Your GitHub repos</h2>
      {opening?.startsWith(FOLDER_PREFIX) && <p role="status" className="rounded-lg bg-muted px-4 py-3 text-sm">{GITHUB_LABELS.preparing}</p>}
      {error && !folderOpen && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-sm text-destructive">{error}</p>}
      {signedOut ? (
        <>
          <p className="text-sm text-muted-foreground">Sign in with GitHub on the start page to see your repos here.</p>
          <div>{addFolder}</div>
        </>
      ) : loadError ? (
        <ErrorState error={loadError} onRetry={load} title="Can't load your GitHub repos" />
      ) : repos === null ? (
        <LoadingState lines={3} label="Loading your repos" />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-52 flex-1">
              <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" aria-label="Search your repos" placeholder="Find a repo" className="h-10 pl-9" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
            {addFolder}
          </div>
          {shown.length === 0 && <p className="text-sm text-muted-foreground">No repos match “{filter}”.</p>}
          <ul aria-label="Repos" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {shown.map((r, i) => {
              const busyCard = opening === r.full_name;
              return (
                <li key={r.full_name}>
                  <Reveal delay={Math.min(i, STAGGER_CAP) * 0.04} className="h-full">
                    <MagicCard className="h-full rounded-xl" gradientColor="var(--accent)" gradientFrom="var(--brand-1)" gradientTo="var(--brand-2)">
                      <button
                        type="button"
                        className="grid h-full w-full gap-2 rounded-xl p-4 text-left disabled:opacity-60"
                        disabled={opening !== null}
                        aria-label={`Open ${r.full_name}`}
                        onClick={() => {
                          const [owner, name] = r.full_name.split("/");
                          void open(r.full_name, () => api<Opened>(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/open`, { method: "POST" }));
                        }}
                      >
                        <span className="flex items-start justify-between gap-2">
                          <span className="truncate text-base font-semibold">{r.name}</span>
                          {r.project_id && <Badge variant="secondary"><CheckCircle2 aria-hidden="true" />Opened</Badge>}
                        </span>
                        <span className="line-clamp-2 text-sm text-muted-foreground">{r.description || r.full_name}</span>
                        <span className="flex flex-wrap gap-1.5 text-xs">
                          {r.private && <Badge variant="outline"><Lock aria-hidden="true" />Private</Badge>}
                          {r.language && <Badge variant="secondary">{r.language}</Badge>}
                          {r.updated_at && <Badge variant="outline">Updated {timeAgo(r.updated_at)}</Badge>}
                          {r.docs_count !== null && <Badge variant="outline">{r.docs_count} {r.docs_count === 1 ? "doc" : "docs"}</Badge>}
                        </span>
                        {busyCard && (
                          <span role="status" className="grid gap-1.5 text-xs text-muted-foreground">
                            <span aria-hidden="true" className="h-1.5 animate-pulse rounded-full bg-primary/40" />
                            Downloading and indexing, usually a few seconds
                          </span>
                        )}
                      </button>
                    </MagicCard>
                  </Reveal>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <AddFolderDialog open={folderOpen} onOpenChange={setFolderOpen} busy={opening !== null} onOpen={openFolder} />
    </section>
  );
}
