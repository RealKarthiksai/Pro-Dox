"use client";

import { FolderOpen, Inbox, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AccountMenu } from "@/components/AccountMenu";
import { AppHeader } from "@/components/AppHeader";
import { GitHubRepos } from "@/components/GitHubRepos";
import { EmptyState, ErrorState, LoadingState } from "@/components/States";
import { GetStarted } from "@/components/onboarding/GetStarted";
import { StatusPill } from "@/components/StatusPill";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, ApiError, docHref, getToken, hitPath, Me, ProjectHit, searchProjects } from "@/lib/api";
import { anchorOf, displayName } from "@/lib/labels";
import { usePageTitle } from "@/lib/title";

function Results({ hits, query }: { hits: ProjectHit[]; query: string }) {
  if (hits.length === 0) {
    return <p className="py-4 text-sm text-muted-foreground">Nothing matches “{query}”. Try a shorter word, or a reference like REQ-104.</p>;
  }
  return (
    <ul aria-label="Search results" className="divide-y rounded-xl border">
      {hits.map((h) => {
        const path = hitPath(h);
        const anchor = h.anchor ?? (path.length > 1 ? anchorOf(path[path.length - 1]) : undefined);
        return (
          <li key={`${h.project.id}:${h.doc_id}:${anchor ?? ""}`}>
            <Link href={docHref(h.project.id, h.doc_id, undefined, anchor)} className="block px-4 py-3 text-foreground hover:bg-muted">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{path.join(" › ")}</span>
                <StatusPill status={h.stale ? "stale" : h.status} explain={false} />
              </span>
              <span className="mt-1 block text-sm text-muted-foreground">{h.snippet}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{h.project.name}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** People who signed in with GitHub get the repo cards first and none of the demo onboarding. */
const viaGitHub = (me: Me) => me.actor.endsWith("@users.noreply.github.com");

export default function HomePage() {
  usePageTitle("Your repos");
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reviewCount, setReviewCount] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProjectHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<unknown>(null);

  const load = useCallback(() => {
    setError(null);
    api<Me>("/api/me")
      .then((m) => {
        setMe(m);
        const reviewable = m.projects.filter((p) => p.role === "reviewer");
        return Promise.all(reviewable.map((p) => api<unknown[]>(`/api/projects/${p.id}/review-queue`).then((r) => r.length, () => 0)))
          .then((counts) => setReviewCount(counts.reduce((a, b) => a + b, 0)));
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

  useEffect(() => {
    if (!me || !query.trim()) return setHits(null);
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      searchProjects(me.projects, query, 10)
        .then((r) => { if (!cancelled) { setHits(r); setSearchError(null); } })
        .catch((e) => { if (!cancelled) setSearchError(e); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [me, query]);

  const github = me ? viaGitHub(me) : false;
  const localProjects = me ? (github ? me.projects.filter((p) => !p.github_repo) : me.projects) : [];
  const reviewProject = me?.projects.find((p) => p.role === "reviewer");

  return (
    <>
      <AppHeader right={me && <AccountMenu actor={me.actor} name={me.name} isPerson={me.actor_type === "human"} />} />
      <main id="main" tabIndex={-1} className="mx-auto max-w-5xl space-y-10 px-4 py-10">
        {error ? (
          <ErrorState error={error} onRetry={load} />
        ) : !me ? (
          <LoadingState />
        ) : (
          <>
            <h1 className="text-3xl font-bold tracking-tight">Hi {displayName(me.name || me.actor)}</h1>
            <GetStarted me={me} />
            {github && <GitHubRepos />}
            {github && reviewCount !== null && reviewCount > 0 && reviewProject && (
              <p className="text-sm">
                <Link href={`/p/${reviewProject.id}/review`}>
                  {reviewCount} {reviewCount === 1 ? "change is" : "changes are"} waiting for review
                </Link>
              </p>
            )}
            <section aria-labelledby="search-title" className="space-y-4">
              <h2 id="search-title" className="text-xl font-semibold">Search all documents</h2>
              <div className="relative">
                <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="search"
                  aria-label="Search all documents"
                  placeholder="Search every project, e.g. charge or REQ-104"
                  className="h-14 rounded-xl pl-12 text-lg"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoFocus={!github}
                />
              </div>
              {!query.trim() && <p className="text-sm text-muted-foreground">Type a topic, like “charge”. Pick a result to open it at the matching section.</p>}
              <div aria-live="polite">
                {searchError ? <ErrorState error={searchError} /> : searching && !hits ? <LoadingState lines={2} label="Searching" /> : hits && <Results hits={hits} query={query} />}
              </div>
            </section>

            {!github && reviewCount !== null && reviewCount > 0 && reviewProject && (
              <section aria-label="Waiting for your review" className="flex flex-wrap items-center gap-3 rounded-xl border p-4">
                <Inbox aria-hidden="true" className="size-5 text-primary" />
                <p className="font-medium">{reviewCount} {reviewCount === 1 ? "change is" : "changes are"} waiting for your review</p>
                <Link className={buttonVariants({ variant: "secondary", className: "ml-auto" })} href={`/p/${reviewProject.id}/review`}>
                  Review now
                </Link>
              </section>
            )}

            {!github && me.actor_type === "human" && <GitHubRepos />}

            {(!github || localProjects.length > 0) && (
              <section aria-labelledby="projects-title" className="space-y-4">
                <h2 id="projects-title" className="text-xl font-semibold">{github ? "Folders and demo projects" : "On this computer"}</h2>
                {localProjects.length === 0 ? (
                  <EmptyState icon={<FolderOpen />} title="No projects yet">
                    Ask the person who set up Pro-Dox to add you to a project. It will show up here.
                  </EmptyState>
                ) : (
                  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {localProjects.map((p) => (
                      <li key={p.id}>
                        <Link href={`/p/${p.id}`} className="block h-full rounded-xl text-foreground">
                          <Card className="h-full transition-colors hover:bg-muted/50">
                            <CardHeader>
                              <CardTitle><h3>{p.name}</h3></CardTitle>
                              <CardDescription>{p.role === "reviewer" ? "You can review changes" : p.role === "developer" ? "You can suggest changes" : "You can read"}</CardDescription>
                            </CardHeader>
                          </Card>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </>
  );
}
