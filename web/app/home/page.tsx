"use client";

import { BookOpenText, CheckCircle2, FolderOpen, Inbox, Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AccountMenu } from "@/components/AccountMenu";
import { GitHubRepos } from "@/components/GitHubRepos";
import { EmptyState, ErrorState, LoadingState } from "@/components/States";
import { StatusPill } from "@/components/StatusPill";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, ApiError, docHref, getToken, hitPath, Me, ProjectHit, searchProjects } from "@/lib/api";
import { anchorOf, displayName } from "@/lib/labels";

const ONBOARDED_KEY = "prodox.onboarded";
const STEPS = [
  { title: "Find a document", text: "Type a topic in the search box above, like “charge”." },
  { title: "Open one", text: "Pick a result. It opens at the matching section." },
  { title: "Suggest an edit", text: "On any document, choose “Suggest an edit”. A reviewer checks it before it goes live." },
];

function FirstRun({ onDismiss }: { onDismiss: () => void }) {
  return (
    <section aria-labelledby="first-run-title" className="rounded-xl border bg-info-soft/40 p-5">
      <div className="flex items-start justify-between gap-4">
        <h2 id="first-run-title" className="text-lg font-semibold">Getting started</h2>
        <Button variant="ghost" size="icon-sm" aria-label="Hide getting started" onClick={onDismiss}><X aria-hidden="true" /></Button>
      </div>
      <ol className="mt-3 grid gap-3 sm:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title} className="rounded-lg bg-background p-4">
            <p className="text-sm font-semibold"><span className="mr-2 text-primary">{i + 1}.</span>{s.title}</p>
            <p className="mt-1 text-sm text-muted-foreground">{s.text}</p>
          </li>
        ))}
      </ol>
      <Button className="mt-4" variant="secondary" onClick={onDismiss}><CheckCircle2 aria-hidden="true" /> Got it</Button>
    </section>
  );
}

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
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reviewCount, setReviewCount] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProjectHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<unknown>(null);
  const [onboarded, setOnboarded] = useState(true);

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
    setOnboarded(window.localStorage.getItem(ONBOARDED_KEY) === "1");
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

  const dismiss = () => {
    window.localStorage.setItem(ONBOARDED_KEY, "1");
    setOnboarded(true);
  };

  return (
    <>
      <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-4">
          <Link href="/home" className="flex items-center gap-2 font-bold text-foreground"><BookOpenText aria-hidden="true" className="size-5 text-primary" />Pro-Dox</Link>
          <div className="ml-auto">{me && <AccountMenu actor={me.actor} name={me.name} isPerson={me.actor_type === "human"} />}</div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-5xl space-y-10 px-4 py-10">
        {error ? (
          <ErrorState error={error} onRetry={load} />
        ) : !me ? (
          <LoadingState />
        ) : (
          <>
            {viaGitHub(me) && (
              <>
                <h1 className="text-3xl font-bold tracking-tight">Hi {displayName(me.name || me.actor)}</h1>
                <GitHubRepos />
                {reviewCount !== null && reviewCount > 0 && (
                  <p className="text-sm">
                    <Link href={`/p/${me.projects.find((p) => p.role === "reviewer")!.id}/review`}>
                      {reviewCount} {reviewCount === 1 ? "change is" : "changes are"} waiting for review
                    </Link>
                  </p>
                )}
              </>
            )}
            <section aria-labelledby="search-title" className="space-y-4">
              {viaGitHub(me) ? (
                <h2 id="search-title" className="text-xl font-semibold">Search all documents</h2>
              ) : (
                <h1 id="search-title" className="text-3xl font-bold tracking-tight">Hi {displayName(me.name || me.actor)}, what are you looking for?</h1>
              )}
              <div className="relative">
                <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="search"
                  aria-label="Search all documents"
                  placeholder="Search every project, e.g. charge or REQ-104"
                  className="h-14 rounded-xl pl-12 text-lg"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoFocus={!viaGitHub(me)}
                />
              </div>
              <div aria-live="polite">
                {searchError ? <ErrorState error={searchError} /> : searching && !hits ? <LoadingState lines={2} label="Searching" /> : hits && <Results hits={hits} query={query} />}
              </div>
            </section>

            {!onboarded && !viaGitHub(me) && <FirstRun onDismiss={dismiss} />}

            {reviewCount !== null && reviewCount > 0 && !viaGitHub(me) && (
              <section aria-label="Waiting for your review" className="flex flex-wrap items-center gap-3 rounded-xl border p-4">
                <Inbox aria-hidden="true" className="size-5 text-primary" />
                <p className="font-medium">{reviewCount} {reviewCount === 1 ? "change is" : "changes are"} waiting for your review</p>
                <Link className={buttonVariants({ variant: "secondary", className: "ml-auto" })} href={`/p/${me.projects.find((p) => p.role === "reviewer")!.id}/review`}>
                  Review now
                </Link>
              </section>
            )}

            {me.actor_type === "human" && !viaGitHub(me) && <GitHubRepos />}

            <section aria-labelledby="projects-title" className="space-y-4">
              <h2 id="projects-title" className="text-xl font-semibold">On this computer</h2>
              {me.projects.length === 0 ? (
                <EmptyState icon={<FolderOpen />} title="No projects yet">
                  Ask the person who set up Pro-Dox to add you to a project. It will show up here.
                </EmptyState>
              ) : (
                <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {me.projects.map((p) => (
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
          </>
        )}
      </main>
    </>
  );
}
