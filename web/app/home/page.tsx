"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountMenu } from "@/components/AccountMenu";
import { AppHeader } from "@/components/AppHeader";
import { AskColumn } from "@/components/home/AskColumn";
import { BrainNotes, BrainPanel } from "@/components/home/BrainPanel";
import { Greeting } from "@/components/home/Greeting";
import { RepoBento } from "@/components/home/RepoBento";
import { GetStarted } from "@/components/onboarding/GetStarted";
import { ErrorState } from "@/components/States";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, getToken, type Me, type ReviewItem } from "@/lib/api";
import { rememberProjects, setLens, useBrain, useLens, type DocRef } from "@/lib/brain";
import { computeLenses, type Lens } from "@/lib/lenses";
import { usePageTitle } from "@/lib/title";

/** People who signed in with GitHub come for their repos; the search box does not take the focus from them. */
const viaGitHub = (me: Me) => me.actor.endsWith("@users.noreply.github.com");

/** The page in its final geometry while the account loads. */
function Loading() {
  return (
    <div role="status" aria-label="Loading" className="space-y-4">
      <Skeleton className="h-[clamp(2.24rem,4.48vw,3.92rem)] w-full max-w-4xl rounded-xl" />
      <Skeleton className="h-13 w-full rounded-xl" />
      <div className="h-[26rem] rounded-xl border border-transparent bg-on-lobe md:h-[clamp(380px,calc(100svh-322px),560px)] md:rounded-2xl dark:border-border" />
    </div>
  );
}

const NO_LENSES: Lens[] = [];
const NO_QUEUES = new Map<string, ReviewItem[]>();

export default function HomePage() {
  usePageTitle("Your repos");
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [queues, setQueues] = useState<Map<string, ReviewItem[]> | null>(null);
  const [list, setList] = useState(false);
  const [picked, setPicked] = useState<DocRef | null>(null);
  const [answering, setAnswering] = useState(false);
  const brain = useBrain(me?.projects ?? null);
  const pressed = useLens()?.key;
  const map = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    setError(null);
    api<Me>("/api/me")
      .then((m) => {
        rememberProjects(m.projects);
        setMe(m);
        const reviewable = m.projects.filter((p) => p.role === "reviewer");
        return Promise.all(reviewable.map((p) => api<ReviewItem[]>(`/api/projects/${p.id}/review-queue`).then((r) => [[p.id, r] as const], () => [])))
          .then((found) => setQueues(new Map(found.flat())));
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) router.replace("/");
        else setError(e);
      });
  }, [router]);

  useEffect(() => {
    if (!getToken()) return router.replace("/");
    load();
  }, [load, router]);

  const graphs = useMemo(() => new Map(brain.lobes.map((l) => [l.project.id, l.graph])), [brain.lobes]);
  const graphOf = useCallback((id: string) => graphs.get(id), [graphs]);
  const docs = brain.loading ? null : brain.lobes.reduce((sum, l) => sum + l.graph.nodes.length, 0);
  const github = me ? viaGitHub(me) : false;
  const partial = brain.failed.length > 0;
  const projects = useMemo(() => new Map(me?.projects.map((p) => [p.id, p])), [me]);

  // Lenses wait for the review queues too, so that no button joins the row later.
  const lenses = useMemo(
    () => (brain.loading || !queues ? NO_LENSES : computeLenses(brain.lobes, queues, partial)),
    [brain.loading, brain.lobes, queues, partial],
  );
  const lens = lenses.find((l) => l.key === pressed) ?? null;
  useEffect(() => {
    setPicked(null);
    // Counts can change while a lens is on: its marks follow, and a lens with nothing left goes away.
    setLens(lens && { key: lens.key, docs: lens.items.map(({ projectId, docId }) => ({ projectId, docId })) });
  }, [lens]);
  useEffect(() => () => setLens(null), []);

  const pick = useCallback((doc: DocRef) => setPicked({ ...doc }), []);
  const showDocs = () => {
    setList(true);
    map.current?.scrollIntoView({ block: "nearest" });
  };
  const goToRepos = () => {
    const title = document.getElementById("repos-title");
    title?.focus({ preventScroll: true });
    title?.scrollIntoView();
  };

  return (
    <>
      <AppHeader right={me && <AccountMenu actor={me.actor} name={me.name} isPerson={me.actor_type === "human"} />} />
      <main id="main" tabIndex={-1} className="mx-auto max-w-[1240px] px-4 pt-3 pb-18 md:px-6">
        {error ? (
          <ErrorState error={error} onRetry={load} />
        ) : !me ? (
          <Loading />
        ) : (
          <div className="space-y-4">
            <Greeting me={me} docs={docs} partial={partial} onDocs={showDocs} onProjects={goToRepos} />
            <GetStarted me={me} />
            <div ref={map} className="scroll-mt-20">
              <BrainPanel projects={me.projects} brain={brain} lenses={lenses} list={list} onList={setList} onPick={pick} compact={answering} />
              <AskColumn me={me} projects={projects} graphOf={graphOf} lens={lens} picked={picked} autoFocus={!github} onActive={setAnswering} />
            </div>
            <BrainNotes brain={brain} />
            <div className="pt-10">
              <RepoBento me={me} lobes={brain.lobes} queues={queues ?? NO_QUEUES} withGitHub={me.actor_type === "human"} />
            </div>
          </div>
        )}
      </main>
    </>
  );
}
