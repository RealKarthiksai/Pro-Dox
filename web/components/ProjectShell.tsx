"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState, ViewTransition } from "react";
import { AccountMenu } from "@/components/AccountMenu";
import { AppHeader } from "@/components/AppHeader";
import { ErrorState, LoadingState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { api, ApiError, type DocSummary, getToken, type Me, type Project, type ReviewItem } from "@/lib/api";
import { hueOf, recallProject, rememberProjects } from "@/lib/brain";
import { useIslandScope } from "@/lib/island";
import { cn } from "@/lib/utils";
import { type Activity, type Channel, channelsOf, sameDocs, shortName, workspaceHref } from "@/lib/workspace";
import { Rail } from "./workspace/Rail";
import { RailSkeleton } from "./workspace/RailSkeleton";
import { useActivity } from "./workspace/useActivity";
import "@/app/workspace.css";

export interface ShellData {
  project: Project;
  docs: DocSummary[];
  branch: string;
  currentDoc: string | null;
  me: Me;
  /** Never empty once the project has loaded; "Start here" comes first. */
  channels: Channel[];
  /** What waits for a person on this version. */
  queue: ReviewItem[];
  activity: Activity;
  /** False until docs and activity have answered once: show skeletons, not "no docs". */
  ready: boolean;
  /** Reads the docs again and returns them. */
  relist(): Promise<DocSummary[]>;
}

interface Props {
  projectId: string;
  children: (data: ShellData) => ReactNode;
}

const NO_DOCS: DocSummary[] = [];
const NO_QUEUE: ReviewItem[] = [];

export function ProjectShell({ projectId, children }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [me, setMe] = useState<Me | null>(null);
  const [fetched, setProject] = useState<Project | null>(null);
  const [listed, setListed] = useState<{ key: string; docs: DocSummary[] } | null>(null);
  const [queue, setQueue] = useState<ReviewItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Going from one project to another keeps this component, so the last project must not pass for the new one.
  const project = fetched?.id === projectId ? fetched : null;
  const branch = params.get("branch") ?? project?.default_branch ?? "main";
  const currentDoc = params.get("doc");
  const listKey = `${projectId}:${branch}`;
  const wanted = useRef(listKey);
  // Re-list docs when leaving the new-doc form or opening another doc, so saved docs show up at once.
  const view = `${currentDoc ?? ""}:${params.get("new") ?? ""}`;

  useEffect(() => {
    if (!getToken()) {
      router.replace("/");
      return;
    }
    setError(null);
    setQueue(null);
    Promise.all([
      api<Me>("/api/me"),
      api<Project>(`/api/projects/${projectId}`),
    ])
      .then(([m, p]) => {
        rememberProjects(m.projects);
        setMe(m);
        setProject(p);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) router.replace("/");
        else setError(e);
      });
  }, [projectId, router, attempt]);

  useEffect(() => { wanted.current = listKey; }, [listKey]);

  const relist = useCallback(async () => {
    const key = `${projectId}:${branch}`;
    const fresh = await api<DocSummary[]>(`/api/projects/${projectId}/docs?branch=${encodeURIComponent(branch)}`);
    // A slow answer for a version or project no longer on screen is dropped.
    if (wanted.current === key) setListed((before) => (before?.key === key && sameDocs(before.docs, fresh) ? before : { key, docs: fresh }));
    return fresh;
  }, [projectId, branch]);

  const loadedId = project?.id;
  useEffect(() => {
    if (!loadedId) return;
    let live = true;
    relist().catch((e) => { if (live) setError(e); });
    api<ReviewItem[]>(`/api/projects/${loadedId}/review-queue?branch=${encodeURIComponent(branch)}`)
      .then((r) => { if (live) setQueue(r); })
      .catch(() => { if (live) setQueue([]); });
    return () => { live = false; };
  }, [loadedId, branch, view, relist]);

  const activity = useActivity(loadedId ?? null, view);
  const docs = listed?.key === listKey ? listed.docs : NO_DOCS;
  const channels = useMemo(
    () => (project ? channelsOf(project, docs, { connections: activity.connections.length, tasks: activity.tasks.length, events: activity.events.length }) : []),
    [project, docs, activity],
  );
  const ready = listed?.key === listKey && !activity.loading && queue !== null;

  useIslandScope(project && me ? { project, branch, me } : null);

  const base = `/p/${projectId}`;
  // The reader's panes scroll on their own; the other pages scroll as a whole.
  const panes = pathname === base && params.get("new") !== "1";
  // Coming from the home page, the name and colour are known already, so the tile can grow into the rail.
  const known = project ?? recallProject(projectId);
  const data: ShellData | null = !error && project && me
    ? { project, me, docs, branch, currentDoc, channels, queue: queue ?? NO_QUEUE, activity, ready, relist } : null;
  const rail = (onNavigate?: () => void) => (data
    ? <Rail key={projectId} data={data} branches={activity.branches.map((b) => b.branch)} onBranch={(b) => router.push(workspaceHref(projectId, { branch: b }))} onNavigate={onNavigate} />
    : <RailSkeleton name={known && shortName(known)} />);
  const colour = known ? { background: `var(--lobe-${hueOf(projectId)})` } : undefined;

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <AppHeader
        left={
          <Button variant="ghost" size="icon" className="min-[1240px]:hidden" aria-label="Open menu" disabled={!data} onClick={() => setNavOpen(true)}>
            <Menu aria-hidden="true" />
          </Button>
        }
        right={me && <AccountMenu actor={me.actor} name={me.name} isPerson={me.actor_type === "human"} />}
        below={<></> /* Full width, like the frame under it. */}
      />
      {/* No morph name here: there is one element per name, and that is the rail. Its room is kept while the name is unknown. */}
      <div className={cn("flex h-12 shrink-0 items-center px-4 min-[1240px]:hidden", known ? "rail" : "bg-card")} style={colour}>
        {known && <p className="overflow-hidden font-display text-lg font-bold text-ellipsis whitespace-nowrap">{shortName(known)}</p>}
      </div>
      <div className={cn("grid min-h-0 flex-1 grid-cols-1 min-[1240px]:grid-cols-[264px_minmax(0,1fr)] min-[1240px]:gap-2", panes && "workspace")}>
        <ViewTransition name={`repo-${projectId}`} share="morph" default="none">
          <div className={cn("hidden min-h-0 overflow-hidden rounded-tr-xl min-[1240px]:block", known ? "rail" : "bg-card")} style={colour}>{rail()}</div>
        </ViewTransition>
        <main id="main" tabIndex={-1} className="min-h-0 min-w-0 overflow-y-auto">
          {data ? children(data) : (
            <div className="mx-auto max-w-[1240px] px-4 py-8 md:px-6">
              {error ? (
                <div className="space-y-4">
                  <ErrorState error={error} onRetry={() => setAttempt((n) => n + 1)} title="This project didn't open" />
                  <Link href="/home">Back to home</Link>
                </div>
              ) : <LoadingState />}
            </div>
          )}
        </main>
      </div>
      {data && (
        <Sheet open={navOpen} onOpenChange={setNavOpen}>
          <SheetContent side="left" className="rail w-72 gap-0 p-0 text-base" style={colour}>
            <SheetTitle className="sr-only">{data.project.name}</SheetTitle>
            {rail(() => setNavOpen(false))}
          </SheetContent>
        </Sheet>
      )}
    </div>
  );
}
