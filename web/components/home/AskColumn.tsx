"use client";

import { ArrowRight, FilePlus2, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Passage, promptFor } from "@/components/ask/AskPanel";
import { CopyButton } from "@/components/onboarding/CopyButton";
import { ErrorState, LoadingState } from "@/components/States";
import { StatusPill } from "@/components/StatusPill";
import { TokensSaved } from "@/components/TokensSaved";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { docHref, getAnswerContext, hitPath, searchProjects, type AnswerContext, type Me, type PackItem, type Project, type ProjectGraph, type ProjectHit } from "@/lib/api";
import { pointAt, sameText, setLens, setLit, setPointed, unpoint, usePointedOnMap, type DocRef, type Lit } from "@/lib/brain";
import { useIsland } from "@/lib/island";
import { anchorOf } from "@/lib/labels";
import type { Lens } from "@/lib/lenses";
import { cn } from "@/lib/utils";
import { LensList } from "./LensList";

const DEBOUNCE_MS = 200;
const HITS = 10;
const OTHERS = 4;

interface Found { query: string; hits: ProjectHit[] }
interface Answer { question: string; project: Project; context: AnswerContext }

/** A hit, the number of its doc, and the other docs with exactly the same text, which share the number. */
interface Card { hit: ProjectHit; n: number; copies: ReturnType<typeof sameText> }

const docKey = (projectId: string, docId: string) => `${projectId}:${docId}`;
const hitKey = (h: ProjectHit) => docKey(h.project.id, h.doc_id);
const refOf = (h: ProjectHit): DocRef => ({ projectId: h.project.id, docId: h.doc_id });

/** One card per hit, except that a text found in several docs shows once, at its best hit. Two hits in one doc share its number. */
function cardsFor(hits: ProjectHit[]): Card[] {
  const shown = new Map<string, number>();
  const repeats = new Set<string>();
  const cards: Card[] = [];
  for (const hit of hits) {
    const key = hitKey(hit);
    if (repeats.has(key)) continue;
    const before = shown.get(key);
    const copies = before === undefined ? sameText(hit.project.id, hit.doc_id) : [];
    const n = before ?? shown.size + 1;
    shown.set(key, n);
    for (const c of copies) repeats.add(docKey(c.project.id, c.node.doc_id));
    cards.push({ hit, n, copies });
  }
  return cards;
}

/** The passages of an answer, or else the docs of the search hits. */
function litFor(cards: Card[], answer: Answer | null): Lit[] {
  if (!answer) {
    const docs = new Map(cards.flatMap(({ hit, n, copies }) =>
      [refOf(hit), ...copies.map((c) => ({ projectId: c.project.id, docId: c.node.doc_id }))].map((d) => [docKey(d.projectId, d.docId), { ...d, n }] as const)));
    return [...docs.values()];
  }
  const first = new Map<string, Lit>();
  for (const it of answer.context.items) if (!first.has(it.doc_id)) first.set(it.doc_id, { projectId: answer.project.id, docId: it.doc_id, n: it.n });
  return [...first.values()];
}

function ResultCard({ card: { hit, n, copies }, numbered }: { card: Card; numbered: boolean }) {
  const path = hitPath(hit);
  const anchor = hit.anchor ?? (path.length > 1 ? anchorOf(path[path.length - 1]) : undefined);
  const pointed = usePointedOnMap([refOf(hit), ...copies.map((c) => ({ projectId: c.project.id, docId: c.node.doc_id }))]);
  return (
    <li className={cn("flex flex-col rounded-xl border bg-card transition-colors hover:border-foreground", pointed && "shadow-[inset_4px_0_0_var(--lit)]")} data-pointed={pointed || undefined}>
      <Link href={docHref(hit.project.id, hit.doc_id, undefined, anchor)} data-doc-id={hit.doc_id} className="flex grow gap-4 rounded-xl p-5" {...pointAt(hit.project.id, hit.doc_id)}>
        {numbered && (
          <span className="flex h-7 min-w-7 items-center justify-center self-start rounded-full bg-lit px-1 font-mono text-sm font-semibold text-on-lit">{n}</span>
        )}
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold">{path.join(" › ")}</span>
            <StatusPill status={hit.stale ? "stale" : hit.status} explain={false} />
          </span>
          <span className="mt-1.5 line-clamp-2 text-sm text-muted-foreground">{hit.snippet}</span>
          <span className="mt-1.5 block text-xs text-muted-foreground">{hit.project.name}</span>
        </span>
      </Link>
      {copies.length > 0 && (
        <p className={cn("-mt-2 flex flex-wrap gap-x-4 px-5 pb-4 text-sm", numbered && "pl-16")}>
          {copies.map(({ project, node }) => (
            <Link key={docKey(project.id, node.doc_id)} href={docHref(project.id, node.doc_id)} data-doc-id={node.doc_id} className="link inline-flex min-h-6 items-center" {...pointAt(project.id, node.doc_id)}>
              Also in {project.id === hit.project.id ? node.path : project.name}
            </Link>
          ))}
        </p>
      )}
    </li>
  );
}

/** The numbers match the lit dots on the map; they are left out while the map shows an answer's passages instead. */
function Results({ cards, numbered, className }: { cards: Card[]; numbered: boolean; className?: string }) {
  return (
    <ul aria-label="Search results" className={cn("grid gap-3", className)}>
      {cards.map((card, i) => <ResultCard key={`${hitKey(card.hit)}:${card.hit.anchor ?? i}`} card={card} numbered={numbered} />)}
    </ul>
  );
}

function AnswerPassage({ item, project }: { item: PackItem; project: Project }) {
  const doc = { projectId: project.id, docId: item.doc_id };
  const pointed = usePointedOnMap([doc]);
  return (
    <Passage
      item={item}
      projectId={project.id}
      branch={project.default_branch}
      pointed={pointed}
      onPoint={(on) => (on ? setPointed({ ...doc, from: "list" }) : unpoint("list", doc))}
    />
  );
}

/** The way out of a search without a match, for people who may write. */
function WriteAbout({ project, title }: { project: Project | undefined; title: string }) {
  if (!project) return null;
  return (
    <Link href={`/p/${project.id}?${new URLSearchParams({ new: "1", title })}`} className={cn(buttonVariants({ variant: "outline" }))}>
      <FilePlus2 aria-hidden="true" /> Write a doc about this
    </Link>
  );
}

function AnswerView({ answer, projects, graph, cards, busy, onProject }: {
  answer: Answer; projects: Project[]; graph: ProjectGraph | undefined; cards: Card[]; busy: boolean; onProject: (project: Project) => void;
}) {
  const { items, used_tokens } = answer.context;
  const cited = new Set(items.map((it) => docKey(answer.project.id, it.doc_id)));
  // A card stands for its copies too, so one copy among the passages is enough to leave it out.
  const others = cards.filter(({ hit, copies }) => !cited.has(hitKey(hit)) && !copies.some((c) => cited.has(docKey(c.project.id, c.node.doc_id)))).slice(0, OTHERS);
  return (
    <section aria-label="What was found" aria-busy={busy} className="grid gap-8 lg:grid-cols-12">
      <div className="min-w-0 space-y-4 lg:col-span-7">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-h2">Passages</h2>
          <label className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-input bg-card pr-2 pl-4 text-sm">
            in
            <select
              aria-label="Project to ask"
              className="min-h-10 max-w-52 rounded-full bg-card pr-1 font-semibold"
              value={answer.project.id}
              disabled={busy}
              onChange={(e) => onProject(projects.find((p) => p.id === e.target.value)!)}
            >
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
        {items.length === 0 ? (
          <div className="space-y-4">
            <p className="text-muted-foreground">Nothing matches in {answer.project.name}. Try a shorter word.</p>
            <WriteAbout project={answer.project.can?.propose ? answer.project : undefined} title={answer.question} />
          </div>
        ) : (
          <ul aria-label="Passages" className="space-y-3">
            {items.map((item) => <AnswerPassage key={`${item.doc_id}#${item.n}`} item={item} project={answer.project} />)}
          </ul>
        )}
      </div>
      <div className="min-w-0 space-y-6 lg:col-span-5">
        {items.length > 0 && (
          <div className="space-y-4 rounded-xl bg-muted p-6">
            {graph && <TokensSaved used={used_tokens} total={graph.total_tokens} docs={graph.nodes.length} projectName={answer.project.name} />}
            <p className="text-sm">These are the exact passages your agent reads. Pro-Dox doesn&apos;t write answers; your agent&apos;s AI does.</p>
            <div className="flex flex-wrap items-center gap-4">
              <CopyButton text={promptFor(answer.question, items)} label="Copy as prompt for my agent" />
              <Link href={`/p/${answer.project.id}/connect`} className="link text-sm">Connect your agent</Link>
            </div>
          </div>
        )}
        {others.length > 0 && (
          <>
            <h2 className="text-h3">Other matches</h2>
            <Results cards={others} numbered={false} />
          </>
        )}
      </div>
    </section>
  );
}

function statusLine(found: Found | null, answer: Answer | null, cards: Card[]): string {
  if (!found) return "";
  if (answer) return `${answer.context.items.length} ${answer.context.items.length === 1 ? "passage" : "passages"} from ${answer.project.name}`;
  if (cards.length === 0) return `Nothing matches “${found.query}”. Try a shorter word, or a reference like REQ-104.`;
  const places = new Set(cards.flatMap(({ hit, copies }) => [hit.project.id, ...copies.map((c) => c.project.id)])).size;
  return `${cards.length} ${cards.length === 1 ? "match" : "matches"} in ${places} ${places === 1 ? "project" : "projects"}`;
}

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The first link to a doc (or, without a `docId`, to a project) inside an element. */
function linkTo(inside: HTMLElement, { projectId, docId }: DocRef): HTMLAnchorElement | undefined {
  return [...inside.querySelectorAll<HTMLAnchorElement>("a[href]")].find((a) => {
    const url = new URL(a.href);
    return url.pathname === `/p/${projectId}` && (url.searchParams.get("doc") ?? "") === docId;
  });
}

/**
 * Search across every project, the passages for a question, or the docs of the pressed lens. Whatever it shows is marked on the
 * map above it, and `picked` is the marked dot a person clicked there.
 */
export function AskColumn({ me, projects, graphOf, lens, picked, autoFocus, onActive }: {
  me: Me; projects: Map<string, Project>; graphOf: (projectId: string) => ProjectGraph | undefined; lens: Lens | null; picked: DocRef | null;
  autoFocus: boolean; onActive: (active: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const column = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLParagraphElement>(null);
  /** Counts searches and questions; only the newest one may change what is shown. */
  const turn = useRef(0);
  const { hide, show } = useIsland();
  const wanted = query.trim();

  // preventScroll: on a short screen the box is below the fold, and the page must still open at the top.
  useEffect(() => { if (autoFocus) box.current?.focus({ preventScroll: true }); }, [autoFocus]);

  useEffect(() => {
    const seen = new IntersectionObserver((entries) => (entries[entries.length - 1].isIntersecting ? hide : show)("home-hero"));
    hide("home-hero");
    seen.observe(form.current!);
    return () => {
      seen.disconnect();
      show("home-hero");
    };
  }, [hide, show]);

  useEffect(() => {
    const mine = ++turn.current;
    setAnswer(null);
    setError(null);
    setBusy(false);
    if (!wanted) return setFound(null);
    const timer = setTimeout(() => {
      if (mine !== turn.current) return;
      setBusy(true);
      searchProjects(me.projects, wanted, HITS)
        .then((hits) => { if (mine === turn.current) setFound({ query: wanted, hits }); })
        .catch((e) => { if (mine === turn.current) setError(e); })
        .finally(() => { if (mine === turn.current) setBusy(false); });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [me, wanted]);

  const hits = found?.hits;
  // `graphOf` changes when graphs arrive, and with them which texts are the same.
  const cards = useMemo(() => cardsFor(hits ?? []), [hits, graphOf]);
  const lit = useMemo(() => litFor(cards, answer), [cards, answer]);
  useEffect(() => setLit(lit), [lit]);
  useEffect(() => () => setLit([]), []);
  const active = found !== null;
  const lensKey = lens?.key;
  useEffect(() => { if (lensKey) setQuery(""); }, [lensKey]);
  useEffect(() => onActive(active), [active, onActive]);

  // What is found usually starts below the fold: bring the map to the top, so both are in view.
  const open = active || lensKey !== undefined;
  useEffect(() => {
    const top = results.current?.getBoundingClientRect().top;
    if (!open || top === undefined || top < window.innerHeight * 0.75) return;
    const map = form.current!.parentElement!.parentElement!;
    map.scrollIntoView({ block: "start", behavior: calm() ? "instant" : "smooth" });
  }, [open]);

  useEffect(() => {
    const link = picked && linkTo(column.current!, picked);
    if (!link) return;
    for (let el = link.closest("details"); el; el = el.parentElement!.closest("details")) el.open = true;
    link.scrollIntoView({ block: "center", behavior: calm() ? "instant" : "smooth" });
    link.focus({ preventScroll: true });
  }, [picked]);

  const ask = async (inProject?: Project) => {
    if (!wanted) return;
    const mine = ++turn.current;
    setBusy(true);
    setError(null);
    try {
      const hits = found?.query === wanted ? found.hits : await searchProjects(me.projects, wanted, HITS);
      const project = inProject ?? hits[0]?.project;
      const context = project && (await getAnswerContext(project.id, wanted, project.default_branch));
      if (mine !== turn.current) return;
      setFound({ query: wanted, hits });
      setAnswer(context ? { question: wanted, project, context } : null);
    } catch (e) {
      if (mine === turn.current) setError(e);
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask();
  };

  const status = error ? "" : lens ? `${lens.name}. ${lens.sentence}` : statusLine(found, answer, cards);
  const writable = me.projects.find((p) => p.can?.propose);

  return (
    <div ref={column} className="space-y-5">
      <form ref={form} onSubmit={submit} className="relative z-20 mx-auto -mt-8 w-[calc(100%-2rem)] max-w-[760px]">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-5 size-5 sm:left-6 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={box}
          type="search"
          aria-label="Search all documents"
          placeholder="Search every project, e.g. charge or REQ-104"
          className="h-16 rounded-full pr-17 pl-13 text-base text-ellipsis sm:pr-46 sm:pl-14 sm:text-lg [&::-webkit-search-cancel-button]:grayscale"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (e.target.value.trim()) setLens(null);
          }}
        />
        <Button type="submit" size="lg" aria-label="Find passages" disabled={!wanted} className="absolute top-2 right-2 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 max-sm:size-12 max-sm:p-0">
          <span className="max-sm:hidden">Find passages</span>
          <ArrowRight aria-hidden="true" className="sm:hidden" />
        </Button>
      </form>

      {!wanted && !lens && <p className="text-center text-sm text-muted-foreground">Type a topic, like “charge”, or ask a question. The docs it finds light up on the map.</p>}
      <p ref={results} aria-live="polite" className={cn("text-sm font-medium", (!status || lens) && "sr-only")}>{status}</p>
      {error ? <ErrorState error={error} onRetry={() => void ask()} /> : busy && !found ? <LoadingState lines={2} label="Searching" /> : null}
      {lens && !wanted && <LensList key={lens.key} lens={lens} projects={projects} picked={picked} />}
      {!error && answer && <AnswerView answer={answer} projects={me.projects} graph={graphOf(answer.project.id)} cards={cards} busy={busy} onProject={(p) => void ask(p)} />}
      {!error && found && !answer && !busy && cards.length === 0 && <WriteAbout project={writable} title={found.query} />}
      {!error && !answer && cards.length > 0 && (
        <section aria-label="What was found" aria-busy={busy} className="space-y-4">
          <p className="text-sm text-muted-foreground">Pick one to open it at the matching section, or press Enter for the passages your agent would read.</p>
          <Results cards={cards} numbered className="lg:grid-cols-2" />
        </section>
      )}
    </div>
  );
}
