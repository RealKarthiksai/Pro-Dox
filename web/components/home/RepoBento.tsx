"use client";

import { FolderOpen, FolderPlus, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AddFolderDialog } from "@/components/onboarding/AddFolderDialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError, waitForJob, type AgentConnections, type Me, type Project, type RepoCard, type ReviewItem } from "@/lib/api";
import { agentConnections, hueOf, rememberProjects, type LobeHue, type useBrain } from "@/lib/brain";
import { friendlyError, GITHUB_LABELS, timeAgo } from "@/lib/labels";
import { attentionLine } from "@/lib/lenses";
import { cn } from "@/lib/utils";
import { RepoTile, type Tile, type TileSize } from "./RepoTile";

type Opened = { project_id: string; job_id: string | null };

const FOLDER_PREFIX = "folder:";
const COLUMNS = 4;
const AGENT_NAMES: Record<string, string> = { claude: "Claude", cursor: "Cursor", antigravity: "Antigravity" };
const HUES: readonly LobeHue[] = [1, 2, 3, 4, 5, 6];
/** Below this many projects a filter is only in the way. */
const FILTER_FROM = 9;

/** Opens (clones + indexes) a repo or folder, showing progress until the import job is done. */
function useOpener() {
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);
  const [landing, setLanding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Resolves to null once the project is opening, or to the error message shown to the person. */
  const open = async (key: string, request: () => Promise<Opened>): Promise<string | null> => {
    setOpening(key);
    setError(null);
    try {
      const r = await request();
      if (r.job_id) {
        await waitForJob(r.project_id, r.job_id);
        // The card can only morph into the project's page if that page already knows its name; without it, it just opens.
        await api<Me>("/api/me").then((m) => rememberProjects(m.projects), () => undefined);
      }
      setLanding(r.project_id);
      router.push(`/p/${r.project_id}`);
      return null;
    } catch (e) {
      const message = friendlyError(e);
      setError(message);
      setOpening(null);
      return message;
    }
  };
  return { opening, landing, error, open };
}

interface Place { x: number; y: number; w: number; h: number }

const sizeAt = (i: number, opened: number): TileSize =>
  i >= opened ? "small" : opened < 3 ? "wide" : i === 0 ? "large" : i < 3 ? "wide" : "small";

/** Where each tile lands in the 4-column grid, so that neighbours are known before they are drawn. */
function places(count: number, opened: number): Place[] {
  const out: Place[] = [];
  const taken = new Set<string>();
  let x = 0;
  let y = 0;
  for (let i = 0; i < count; i++) {
    const size = sizeAt(i, opened);
    const w = size === "small" ? 1 : 2;
    const h = size === "large" ? 2 : 1;
    const blocked = () => x + w > COLUMNS || Array.from({ length: w }, (_, k) => `${x + k},${y}`).some((c) => taken.has(c));
    while (blocked()) {
      x++;
      if (x >= COLUMNS) { x = 0; y++; }
    }
    for (let dx = 0; dx < w; dx++) for (let dy = 0; dy < h; dy++) taken.add(`${x + dx},${y + dy}`);
    out.push({ x, y, w, h });
    x += w;
    if (x >= COLUMNS) { x = 0; y++; }
  }
  return out;
}

function touching(a: Place, b: Place): boolean {
  const overlapX = a.x < b.x + b.w && b.x < a.x + a.w;
  const overlapY = a.y < b.y + b.h && b.y < a.y + a.h;
  return (overlapY && (a.x + a.w === b.x || b.x + b.w === a.x)) || (overlapX && (a.y + a.h === b.y || b.y + b.h === a.y));
}

/**
 * Opened projects first, most docs first, then the repos not opened yet. An opened project keeps its colour and steps back
 * a place if it would sit next to its own colour; an unopened repo has no colour yet, so it takes one its neighbours do not have.
 */
function arrange(tiles: Tile[]): Tile[] {
  const opened = tiles.filter((t) => t.projectId !== null).sort((a, b) => (b.docs ?? 0) - (a.docs ?? 0) || (a.name < b.name ? -1 : 1));
  const rest = tiles.filter((t) => t.projectId === null).sort((a, b) => ((b.repo?.updated_at ?? "") < (a.repo?.updated_at ?? "") ? -1 : 1));
  const grid = places(tiles.length, opened.length);
  const out: Tile[] = [];
  for (let i = 0; i < tiles.length; i++) {
    // The last two also cover the narrower layouts, where they are the tile to the left and the one above.
    const near = new Set(out.flatMap((t, j) => (i - j <= 2 || touching(grid[i], grid[j]) ? [t.hue] : [])));
    if (opened.length > 0) {
      const pick = Math.max(0, opened.findIndex((t) => !near.has(t.hue)));
      out.push(...opened.splice(pick, 1));
    } else {
      const step = Math.max(0, HUES.findIndex((_, k) => !near.has(HUES[(i + k) % HUES.length])));
      out.push({ ...rest.shift()!, hue: HUES[(i + step) % HUES.length] });
    }
  }
  return out;
}

const SPAN: Record<TileSize, string> = { large: "sm:col-span-2 lg:row-span-2", wide: "sm:col-span-2", small: "" };

/** The agent that used a project last, per project and in words. */
function useLastUsed(projects: Project[]): Map<string, { name: string; ago: string }> {
  const [last, setLast] = useState(new Map<string, { name: string; ago: string }>());
  useEffect(() => {
    let live = true;
    const asked = projects.filter((p) => p.can?.propose);
    void Promise.all(asked.map((p) => agentConnections(p.id).then((r) => lastUsed(r), () => null))).then((used) => {
      if (live) setLast(new Map(used.flatMap((u, i) => (u ? [[asked[i].id, u] as const] : []))));
    });
    return () => { live = false; };
  }, [projects]);
  return last;
}

function lastUsed({ connections }: AgentConnections): { name: string; ago: string } | null {
  let at = "";
  let client: string | null = null;
  for (const c of connections) if (c.last_used_at && c.last_used_at > at) [at, client] = [c.last_used_at, c.client];
  return at ? { name: AGENT_NAMES[client ?? ""] ?? "Your agent", ago: timeAgo(at) } : null;
}

/** Every repo in one grid: the ones opened in Pro-Dox and, for people signed in with GitHub, the ones that could be. */
export function RepoBento({ me, lobes, queues, withGitHub }: {
  me: Me; lobes: ReturnType<typeof useBrain>["lobes"]; queues: Map<string, ReviewItem[]>; withGitHub: boolean;
}) {
  const [repos, setRepos] = useState<RepoCard[] | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [filter, setFilter] = useState("");
  const [folderOpen, setFolderOpen] = useState(false);
  const { opening, landing, error, open } = useOpener();

  const load = useCallback(() => {
    if (!withGitHub) return;
    setLoadError(null);
    api<RepoCard[]>("/api/github/repos").then(setRepos).catch((e) => {
      if (e instanceof ApiError && e.status === 401) setSignedOut(true);
      else setLoadError(e);
    });
  }, [withGitHub]);
  useEffect(load, [load]);

  const connections = useLastUsed(me.projects);
  const tiles = useMemo(() => {
    const graphs = new Map(lobes.map((l) => [l.project.id, l.graph]));
    const known = new Map(me.projects.map((p) => [p.id, p]));
    const about = (id: string, updated: string | null) => {
      const project = known.get(id);
      const graph = graphs.get(id);
      const line = project && graph ? attentionLine(project, graph, queues.get(id) ?? [], lobes, connections.get(id) ?? null) : null;
      return { projectId: id, graph, hue: hueOf(id), line: line ?? (updated && `Updated ${timeAgo(updated)}`) };
    };
    const fromGitHub = new Set((repos ?? []).flatMap((r) => (r.project_id ? [r.project_id] : [])));
    const projects = me.projects.filter((p) => !fromGitHub.has(p.id)).map((p): Tile => ({
      key: p.id, name: p.name, docs: graphs.get(p.id)?.nodes.length ?? null, ...about(p.id, null),
    }));
    const github = (repos ?? []).map((repo): Tile => {
      const opened = repo.project_id ? about(repo.project_id, repo.updated_at) : { projectId: null, hue: HUES[0], line: null };
      return { key: repo.full_name, name: repo.full_name, repo, docs: graphs.get(repo.project_id ?? "")?.nodes.length ?? repo.docs_count, ...opened };
    });
    return [...projects, ...github];
  }, [me.projects, repos, lobes, queues, connections]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return arrange(tiles.filter((t) => !q || `${t.name} ${t.repo?.description ?? ""} ${t.repo?.language ?? ""}`.toLowerCase().includes(q)));
  }, [tiles, filter]);

  const openRepo = (r: RepoCard) => {
    const [owner, name] = r.full_name.split("/");
    void open(r.full_name, () => api<Opened>(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/open`, { method: "POST" }));
  };
  const openFolder = (path: string) => open(`${FOLDER_PREFIX}${path}`, () => api<Opened>("/api/folders", { method: "POST", body: { path } }));

  const loading = withGitHub && repos === null && !signedOut && !loadError;
  const opened = shown.filter((t) => t.projectId !== null).length;

  return (
    <section aria-labelledby="repos-title" className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="repos-title" tabIndex={-1} className="mr-auto scroll-mt-24 text-d2 focus-visible:outline-none!">
          Your repos{tiles.length > 0 && <sup aria-hidden="true" className="sup-count ml-1">{tiles.length}</sup>}
        </h2>
        {(repos !== null || tiles.length >= FILTER_FROM) && (
          <div className="relative w-full sm:w-64">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label="Search your repos" placeholder="Find a repo" className="rounded-full pl-10" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        )}
        {withGitHub && (
          <Button type="button" variant="outline" onClick={() => setFolderOpen(true)}>
            <FolderPlus aria-hidden="true" /> Add a folder
          </Button>
        )}
      </div>
      {opening?.startsWith(FOLDER_PREFIX) && <p role="status" className="rounded-lg bg-muted px-4 py-3 text-sm">{GITHUB_LABELS.preparing}</p>}
      {error && !folderOpen && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-sm text-destructive">{error}</p>}
      {signedOut && <p className="text-sm text-muted-foreground">Sign in with GitHub on the start page to see your repos here.</p>}
      {loadError != null && <ErrorState error={loadError} onRetry={load} title="Can't load your GitHub repos" />}
      {filter.trim() !== "" && shown.length === 0 && <p className="text-sm text-muted-foreground">No repos match “{filter}”.</p>}
      {tiles.length === 0 && !loading && !loadError && (
        <EmptyState icon={<FolderOpen />} title="No projects yet">
          Ask the person who set up Pro-Dox to add you to a project. It will show up here.
        </EmptyState>
      )}
      {shown.length > 0 && (
        <ul aria-label="Repos" className="grid auto-rows-[minmax(9.5rem,auto)] sm:auto-rows-[minmax(12.5rem,auto)] gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {shown.map((t, i) => {
            const size = sizeAt(i, opened);
            return (
              <li key={t.key} className={cn("min-w-0", SPAN[size], size === "large" && "max-lg:min-h-64")}>
                <RepoTile tile={t} size={size} busy={opening === t.key} disabled={opening !== null} landing={opening === t.key ? landing : null} onOpen={openRepo} />
              </li>
            );
          })}
        </ul>
      )}
      {loading && <LoadingState lines={3} label="Loading your repos" />}
      <AddFolderDialog open={folderOpen} onOpenChange={setFolderOpen} busy={opening !== null} onOpen={openFolder} />
    </section>
  );
}
