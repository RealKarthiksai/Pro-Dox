"use client";

import { Command as CommandPrimitive } from "cmdk";
import { FilePlus2, Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { AskPanel } from "@/components/ask/AskPanel";
import { LensGlyph } from "@/components/home/LensBar";
import { WhyChips } from "@/components/how/WhyChips";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Command, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { api, docHref, hitPath, searchExplained, searchProjects, type Me, type Project, type ProjectGraph, type ProjectHit, type ReviewItem } from "@/lib/api";
import { hueOf, rememberProjects, setLit, useGraph, useLit } from "@/lib/brain";
import { useIslandState, type IslandScope } from "@/lib/island";
import { anchorOf, friendlyError } from "@/lib/labels";
import { computeLenses, type Lens } from "@/lib/lenses";
import { cn } from "@/lib/utils";
import { cardsFor, litFor, type HitCard } from "./cards";

const DEBOUNCE_MS = 150;
const HITS = 8;

type Go = (href: string) => void;

const projectHref = (p: Project, query: Record<string, string>) => `/p/${p.id}?${new URLSearchParams(query)}`;

function LobeDot({ project }: { project: Project }) {
  return <span aria-hidden="true" className="size-3 shrink-0 rounded-full" style={{ background: `var(--lobe-${hueOf(project.id)})` }} />;
}

function anchorFor(hit: ProjectHit): string | undefined {
  const path = hitPath(hit);
  return hit.anchor ?? (path.length > 1 ? anchorOf(path[path.length - 1]) : undefined);
}

const valueOf = (hit: ProjectHit) => `${hit.project.id}:${hit.doc_id}#${anchorFor(hit) ?? ""}`;

function hrefOf(hit: ProjectHit, branch: string | undefined): string {
  const other = branch && branch !== hit.project.default_branch ? branch : undefined;
  return docHref(hit.project.id, hit.doc_id, other, anchorFor(hit));
}

function HitOption({ card: { hit, n, copies }, showProject, onSelect }: { card: HitCard; showProject: boolean; onSelect: () => void }) {
  const also = copies.map((c) => (c.project.id === hit.project.id ? c.node.path : c.project.name));
  return (
    <CommandItem value={valueOf(hit)} data-doc={hit.doc_id} onSelect={onSelect} className="items-start gap-3 py-3 [&>svg:last-child]:hidden">
      <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-lit px-1 font-mono text-sm font-semibold text-on-lit">{n}</span>
      <span className="flex min-w-0 grow flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold wrap-anywhere">{hitPath(hit).join(" › ")}</span>
          <StatusPill status={hit.stale ? "stale" : hit.status} explain={false} />
        </span>
        <span className="line-clamp-2 text-muted-foreground wrap-anywhere">{hit.snippet}</span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {showProject && <span className="mr-1 flex items-center gap-1.5 font-medium text-foreground"><LobeDot project={hit.project} />{hit.project.name}</span>}
          <WhyChips hit={hit} matchOnly />
          {also.length > 0 && <span>Also in {also.join(", ")}</span>}
        </span>
      </span>
    </CommandItem>
  );
}

/** A jump that needs no second line: several fit on one row. */
function Chip({ value, onSelect, children }: { value: string; onSelect: () => void; children: ReactNode }) {
  return (
    <CommandItem value={value} onSelect={onSelect} className="min-h-11 rounded-full! border border-input px-4 py-0 font-medium data-selected:border-foreground [&>svg:last-child]:hidden">
      {children}
    </CommandItem>
  );
}

const CHIPS = "**:[[cmdk-group-items]]:flex **:[[cmdk-group-items]]:flex-wrap **:[[cmdk-group-items]]:gap-2 **:[[cmdk-group-items]]:px-2 **:[[cmdk-group-items]]:pb-1";

/** This project's lenses, with the counts its map shows; a person who reviews also counts what waits for review. */
function useProjectLenses({ project, branch }: IslandScope, graph: ProjectGraph | null): Lens[] {
  const reviews = project.role === "reviewer";
  const [queue, setQueue] = useState<ReviewItem[] | null>(null);
  useEffect(() => {
    if (!reviews) return;
    let live = true;
    api<ReviewItem[]>(`/api/projects/${project.id}/review-queue`).then((q) => { if (live) setQueue(q); }, () => { if (live) setQueue([]); });
    return () => { live = false; };
  }, [project.id, reviews]);
  return useMemo(() => {
    // Counts of the default branch say nothing about another one, and half a count is wrong.
    if (!graph || graph.branch !== branch || (reviews && !queue)) return [];
    return computeLenses([{ project, graph }], new Map([[project.id, queue ?? []]])).filter((l) => l.key !== "started");
  }, [project, branch, graph, reviews, queue]);
}

function LookAt({ scope, go }: { scope: IslandScope; go: Go }) {
  const lenses = useProjectLenses(scope, useGraph(scope.project.id));
  if (lenses.length === 0) return null;
  return (
    <CommandGroup heading="Look at" className={CHIPS}>
      {lenses.map((l) => (
        <Chip key={l.key} value={`lens:${l.key}`} onSelect={() => go(projectHref(scope.project, { lens: l.key }))}>
          <LensGlyph lens={l.key} />
          {l.name} <span className="font-mono tabular-nums">{l.count.toLocaleString("en")}</span>
        </Chip>
      ))}
    </CommandGroup>
  );
}

function pagesFor(project: Project | undefined): { href: string; label: string }[] {
  return [
    { href: "/home", label: "Home" },
    { href: "/how-it-works", label: "How it works" },
    ...(project ? [
      { href: `/p/${project.id}/connect`, label: "Connect agent" },
      { href: `/p/${project.id}/review`, label: "Review" },
      { href: `/settings?project=${project.id}`, label: "Settings" },
    ] : []),
  ];
}

interface Found { query: string; hits: ProjectHit[] }

/** Hits for what is typed; with nothing typed, where a person can go from here. */
function Find({ me, scope, query, setQuery, onHits, go }: {
  me: Me | null; scope: IslandScope | null; query: string; setQuery: (q: string) => void; onHits: (hits: ProjectHit[]) => void; go: Go;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<{ query: string; text: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [value, setValue] = useState("");
  const here = usePathname();
  const wanted = query.trim();
  const project = scope?.project;
  const branch = scope?.branch;
  const projects = me?.projects;

  useEffect(() => {
    if (!wanted || !projects) return;
    let live = true;
    const timer = setTimeout(() => {
      (project
        ? searchExplained(project.id, wanted, branch, HITS).then((r) => r.results.map((h) => ({ ...h, project })))
        : searchProjects(projects, wanted, HITS))
        .then((hits) => {
          if (!live) return;
          setError(null);
          setFound({ query: wanted, hits });
          setValue(hits.length > 0 ? valueOf(hits[0]) : "");
        })
        .catch((e) => { if (live) setError({ query: wanted, text: friendlyError(e) }); });
    }, DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [wanted, projects, project, branch, attempt]);

  const shown = wanted ? found : null;
  const failed = wanted && error?.query === wanted ? error.text : null;
  const settled = shown?.query === wanted;
  const hits = shown?.hits;
  const cards = useMemo(() => cardsFor(hits ?? []), [hits]);
  useEffect(() => setLit(litFor(cards)), [cards]);
  useEffect(() => () => setLit([]), []);
  useEffect(() => onHits(hits ?? []), [hits, onHits]);

  // While the answer to the newest words is on its way, Enter must not open something else.
  const open: Go = (href) => { if (!wanted || settled) go(href); };
  const jumping = !wanted || (settled && cards.length > 0);
  const named = (label: string) => !wanted || label.toLowerCase().includes(wanted.toLowerCase());
  const pages = wanted && !settled ? [] : pagesFor(project).filter((p) => p.href.split("?")[0] !== here && (named(p.label) || !jumping));
  const others = !wanted || settled ? (projects ?? []).filter((p) => p.id !== project?.id && named(p.name)) : [];
  const writable = project ? (project.can?.propose ? project : undefined) : projects?.find((p) => p.can?.propose);
  const status = !wanted || failed ? "" : !settled ? "Searching" : cards.length === 0 ? "Nothing matches. Try a shorter word." : `${cards.length} ${cards.length === 1 ? "match" : "matches"}`;

  return (
    <Command shouldFilter={false} label="Search query" value={value} onValueChange={setValue} className="min-h-0 grow rounded-none! p-0">
      <div className="relative shrink-0 border-b p-1.5">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-6 size-5 -translate-y-1/2 text-muted-foreground" />
        <CommandPrimitive.Input
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder={project ? "Search, or type REQ-104" : "Search every project"}
          className="h-14 w-full rounded-[22px] bg-transparent pr-4 pl-13 text-lg text-ellipsis outline-offset-[-3px]! placeholder:text-muted-foreground"
        />
      </div>
      <p role="status" className={cn("px-5 pt-3 text-xs text-muted-foreground", (!status || (settled && cards.length > 0)) && "sr-only", settled && cards.length === 0 && "text-sm")}>{status}</p>
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-3 px-5 pt-3 text-sm text-destructive">
          {failed}
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </div>
      )}
      <CommandList label="Results" className={cn("max-h-none min-h-0 grow p-2 transition-opacity duration-150", wanted && !settled && "opacity-60")}>
        {cards.length > 0 && (
          <CommandGroup>
            {cards.map((card) => (
              <HitOption key={valueOf(card.hit)} card={card} showProject={!project} onSelect={() => open(hrefOf(card.hit, branch))} />
            ))}
          </CommandGroup>
        )}
        {settled && cards.length === 0 && writable && (
          <CommandGroup heading="Create">
            <CommandItem value="write" onSelect={() => open(projectHref(writable, { new: "1", title: wanted }))}>
              <FilePlus2 aria-hidden="true" />
              Write a doc about “{wanted}”{!project && ` in ${writable.name}`}
            </CommandItem>
          </CommandGroup>
        )}
        {pages.length > 0 && (
          <CommandGroup heading="Go to" className={CHIPS}>
            {pages.map((p) => <Chip key={p.href} value={`page:${p.href}`} onSelect={() => open(p.href)}>{p.label}</Chip>)}
          </CommandGroup>
        )}
        {!wanted && scope && <LookAt scope={scope} go={go} />}
        {!wanted && project?.can?.propose && (
          <CommandGroup heading="Create" className={CHIPS}>
            <Chip value="new" onSelect={() => go(projectHref(project, { new: "1" }))}><FilePlus2 aria-hidden="true" /> New doc here</Chip>
          </CommandGroup>
        )}
        {others.length > 0 && (
          <CommandGroup heading={project ? "Other projects" : "Projects"}>
            {others.map((p) => (
              <CommandItem key={p.id} value={`project:${p.id}`} onSelect={() => open(`/p/${p.id}`)} className="min-h-11 py-0">
                <LobeDot project={p} />
                <span className="truncate">{p.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}

/** The passages for a question about the open project, or about one a person picks. */
function Ask({ me, scope, question, best, onNavigate }: { me: Me | null; scope: IslandScope | null; question: string; best: Project | undefined; onNavigate: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const project = scope?.project ?? me?.projects.find((p) => p.id === (picked ?? best?.id)) ?? me?.projects[0];
  if (!me) return null;
  if (!project) return <p className="p-6 text-sm text-muted-foreground">Open a repo on Home first, then ask about it here.</p>;
  return (
    <>
      {!scope && (
        <label className="mx-4 mt-4 flex shrink-0 items-center gap-2 rounded-full border border-input bg-card pr-3 pl-4 text-sm whitespace-nowrap">
          <LobeDot project={project} />
          Ask in
          <select
            aria-label="Project to ask"
            value={project.id}
            onChange={(e) => setPicked(e.target.value)}
            className="h-11 min-w-0 grow rounded-full bg-card font-semibold"
          >
            {me.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      <AskPanel projectId={project.id} branch={scope?.branch ?? project.default_branch} question={question} onNavigate={onNavigate} />
    </>
  );
}

/** Gives the map back the docs that were lit before the island opened. Last in the panel, so that it runs after the others put theirs out. */
function KeepLit({ leaving }: { leaving: RefObject<boolean> }) {
  const before = useRef(useLit());
  useEffect(() => () => { if (!leaving.current) setLit(before.current); }, [leaving]);
  return null;
}

/** What is inside the open island: everything in the open project, or in all of them. */
export function IslandPanel() {
  const { mode, scope, query: initial, close } = useIslandState();
  const router = useRouter();
  const [query, setQuery] = useState(initial);
  const [hits, setHits] = useState<ProjectHit[]>([]);
  const [loaded, setLoaded] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const leaving = useRef(false);
  const me = scope?.me ?? loaded;
  const missing = me === null;

  useEffect(() => {
    if (!missing) return;
    let live = true;
    setError(null);
    api<Me>("/api/me").then(
      (m) => {
        if (!live) return;
        rememberProjects(m.projects);
        setLoaded(m);
      },
      (e) => { if (live) setError(friendlyError(e)); },
    );
    return () => { live = false; };
  }, [missing, attempt]);

  const leave = () => {
    leaving.current = true;
    close({ instant: true });
  };
  const go: Go = (href) => {
    leave();
    router.push(href);
  };

  return (
    <>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 px-5 pt-4 text-sm text-destructive">
          {error}
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </div>
      )}
      {mode === "find"
        ? <Find me={me} scope={scope} query={query} setQuery={setQuery} onHits={setHits} go={go} />
        : <Ask me={me} scope={scope} question={query} best={hits[0]?.project} onNavigate={leave} />}
      <KeepLit leaving={leaving} />
    </>
  );
}
