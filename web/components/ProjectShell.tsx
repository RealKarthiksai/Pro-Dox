"use client";

import { ArrowLeft, BookOpenText, ChevronsUpDown, Menu, Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ReactNode, useCallback, useEffect, useState } from "react";
import { AccountMenu } from "@/components/AccountMenu";
import { ErrorState, LoadingState } from "@/components/States";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, ApiError, DocSummary, getToken, Me, Project } from "@/lib/api";
import { SearchPalette } from "./SearchPalette";
import { Sidebar } from "./Sidebar";

export interface ShellData {
  project: Project;
  docs: DocSummary[];
  branch: string;
  currentDoc: string | null;
  me: Me;
}

interface Props {
  projectId: string;
  children: (data: ShellData) => ReactNode;
}

export function ProjectShell({ projectId, children }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [me, setMe] = useState<Me | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [reviewCount, setReviewCount] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const branch = params.get("branch") ?? project?.default_branch ?? "main";
  const currentDoc = params.get("doc");
  // Re-list docs when leaving the new-doc form or opening another doc, so saved docs show up at once.
  const view = `${currentDoc ?? ""}:${params.get("new") ?? ""}`;

  useEffect(() => {
    if (!getToken()) {
      router.replace("/");
      return;
    }
    setError(null);
    Promise.all([
      api<Me>("/api/me"),
      api<Project>(`/api/projects/${projectId}`),
      api<{ branch: string }[]>(`/api/projects/${projectId}/branches`),
    ])
      .then(([m, p, b]) => {
        setMe(m);
        setProject(p);
        setBranches(b.map((x) => x.branch));
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) router.replace("/");
        else setError(e);
      });
  }, [projectId, router, attempt]);

  useEffect(() => {
    if (!project) return;
    const q = `branch=${encodeURIComponent(branch)}`;
    api<DocSummary[]>(`/api/projects/${projectId}/docs?${q}`).then(setDocs).catch(setError);
    api<unknown[]>(`/api/projects/${projectId}/review-queue?${q}`)
      .then((r) => setReviewCount(r.length))
      .catch(() => setReviewCount(0));
  }, [project, projectId, branch, view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onBranch = useCallback((b: string) => router.push(`${pathname}?branch=${encodeURIComponent(b)}`), [router, pathname]);

  if (error || !project || !me) {
    return (
      <main id="main" className="mx-auto max-w-2xl px-5 py-16">
        {error ? (
          <div className="space-y-4">
            <ErrorState error={error} onRetry={() => setAttempt((n) => n + 1)} title="This project didn't open" />
            <Link href="/home">Back to home</Link>
          </div>
        ) : (
          <LoadingState />
        )}
      </main>
    );
  }

  // Plain-Markdown repos (GitHub or a folder) get a top bar only; the doc cards replace the sidebar.
  const plain = project.doc_scope === "all";
  const sidebar = plain ? null : (
    <Sidebar
      project={project}
      docs={docs}
      currentDoc={currentDoc}
      branch={branch}
      branches={branches}
      onBranch={onBranch}
      onNavigate={() => setNavOpen(false)}
      reviewCount={reviewCount}
    />
  );

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur">
        <div className="flex h-14 items-center gap-2 px-3 md:px-4">
          {plain ? (
            <Link href="/home" className="flex items-center gap-1 text-sm font-medium"><ArrowLeft aria-hidden="true" className="size-4" />All repos</Link>
          ) : (
            <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu" onClick={() => setNavOpen(true)}>
              <Menu aria-hidden="true" />
            </Button>
          )}
          <Link href="/home" className="hidden items-center gap-2 font-bold text-foreground sm:flex">
            <BookOpenText aria-hidden="true" className="size-5 text-primary" />Pro-Dox
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" className="max-w-[45vw] font-semibold" aria-label={`Project: ${project.name}. Switch project`} />}>
              <span className="truncate">{project.name}</span>
              <ChevronsUpDown aria-hidden="true" className="text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-56">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Switch project</DropdownMenuLabel>
                {me.projects.map((p) => (
                  <DropdownMenuItem key={p.id} onClick={() => router.push(`/p/${p.id}`)}>{p.name}</DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" className="ml-auto gap-2 text-muted-foreground sm:w-64 sm:justify-start" onClick={() => setPaletteOpen(true)}>
            <Search aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Search</span>
            <kbd aria-hidden="true" className="ml-auto hidden rounded bg-muted px-1.5 font-mono text-xs sm:inline">Ctrl K</kbd>
          </Button>
          <AccountMenu actor={me.actor} name={me.name} isPerson={me.actor_type === "human"} />
        </div>
      </header>
      <div className="flex">
        {sidebar && (
          <>
            <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-64 shrink-0 overflow-y-auto border-r bg-muted/30 md:block">{sidebar}</aside>
            <Sheet open={navOpen} onOpenChange={setNavOpen}>
              <SheetContent side="left" className="w-72 overflow-y-auto p-0">
                <SheetHeader>
                  <SheetTitle>{project.name}</SheetTitle>
                </SheetHeader>
                {sidebar}
              </SheetContent>
            </Sheet>
          </>
        )}
        <main id="main" tabIndex={-1} className="min-w-0 flex-1">
          {children({ project, docs, branch, currentDoc, me })}
        </main>
      </div>
      <SearchPalette projectId={projectId} project={project} branch={branch} open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}
