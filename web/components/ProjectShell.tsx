"use client";

import { ChevronsUpDown, Menu, Search } from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ReactNode, useCallback, useEffect, useState } from "react";
import { AccountMenu } from "@/components/AccountMenu";
import { AppHeader } from "@/components/AppHeader";
import { ErrorState, LoadingState } from "@/components/States";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, ApiError, DocSummary, getToken, Me, Project } from "@/lib/api";
import { cn } from "@/lib/utils";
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
  const [paletteMode, setPaletteMode] = useState<"find" | "ask">("find");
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
        setPaletteMode("find");
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openPalette = useCallback((mode: "find" | "ask") => {
    setPaletteMode(mode);
    setPaletteOpen(true);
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

  const base = `/p/${projectId}`;
  const branchQ = params.get("branch") ? `?branch=${encodeURIComponent(params.get("branch")!)}` : "";
  const tabs: { label: string; href?: string; active: boolean }[] = [
    { label: "Docs", href: `${base}${branchQ}`, active: pathname === base },
    { label: "Ask", active: false },
    { label: "Connect agent", href: `${base}/connect`, active: pathname.startsWith(`${base}/connect`) },
    ...(!plain || reviewCount > 0 ? [{ label: "Review", href: `${base}/review${branchQ}`, active: pathname.startsWith(`${base}/review`) }] : []),
  ];

  return (
    <div className="min-h-dvh">
      <AppHeader
        left={
          plain ? null : (
            <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu" onClick={() => setNavOpen(true)}>
              <Menu aria-hidden="true" />
            </Button>
          )
        }
        right={
          <>
            <Button variant="outline" className="gap-2 text-muted-foreground sm:w-64 sm:justify-start" onClick={() => openPalette("find")}>
              <Search aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Search</span>
              <kbd aria-hidden="true" className="ml-auto hidden rounded bg-muted px-1.5 font-mono text-xs sm:inline">Ctrl K</kbd>
            </Button>
            <AccountMenu actor={me.actor} name={me.name} isPerson={me.actor_type === "human"} />
          </>
        }
        below={
          <nav aria-label="Project" className="flex h-10 items-center gap-1 overflow-x-auto px-3 md:px-4">
            {tabs.map((t) => {
              const cls = cn("relative shrink-0 rounded-md px-3 py-1.5 text-sm font-medium", t.active ? "text-foreground" : "text-muted-foreground hover:text-foreground");
              const inner = (
                <>
                  {t.active && <motion.span layoutId="tab-pill" className="absolute inset-0 rounded-md bg-accent" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
                  <span className="relative">{t.label}</span>
                </>
              );
              return t.href ? (
                <Link key={t.label} href={t.href} aria-current={t.active ? "page" : undefined} className={cls}>{inner}</Link>
              ) : (
                <button key={t.label} type="button" className={cls} onClick={() => openPalette("ask")}>{inner}</button>
              );
            })}
          </nav>
        }
      >
        <div className="flex min-w-0 items-center gap-1">
          <span aria-hidden="true" className="hidden text-muted-foreground sm:inline">Repos /</span>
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
        </div>
      </AppHeader>
      <div className="flex">
        {sidebar && (
          <>
            <aside className="sticky top-24 hidden h-[calc(100dvh-6rem)] w-64 shrink-0 overflow-y-auto border-r bg-muted/30 md:block">{sidebar}</aside>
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
      <SearchPalette projectId={projectId} project={project} branch={branch} open={paletteOpen} onOpenChange={setPaletteOpen} mode={paletteMode} />
    </div>
  );
}
