"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { getProjectGraph, getToken, listAgentConnections, type AgentConnections, type GraphNode, type Project, type ProjectGraph } from "./api";
import type { LensKey } from "./lenses";

export type LobeHue = 1 | 2 | 3 | 4 | 5 | 6;
export type DocRef = { projectId: string; docId: string };
export type Lit = DocRef & { n?: number };
/** The lens pressed on the map and the docs it marks. */
export type LensPick = { key: LensKey; docs: DocRef[] };
/** The doc a person points at, in the list or on the map. */
export type Pointed = DocRef & { from: "map" | "list" };

const HUES: readonly LobeHue[] = [1, 2, 3, 4, 5, 6];
const HUES_KEY = "prodox.hues";
const MAX_PARALLEL = 4;
/** Long enough for one page to share the answer, short enough that a new connection shows on the next visit. */
const CONNECTIONS_FRESH_MS = 15_000;

/** A value that lives outside React and tells its readers when it changes. */
function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    initial,
    get: () => value,
    set: (next: T) => {
      if (Object.is(next, value)) return;
      value = next;
      listeners.forEach((notify) => notify());
    },
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}

type Store<T> = ReturnType<typeof createStore<T>>;

function useStore<T, R>(store: Store<T>, select: (value: T) => R): R {
  return useSyncExternalStore(store.subscribe, () => select(store.get()), () => select(store.initial));
}

const all = <T,>(value: T): T => value;

// Everything below belongs to one signed-in person and lives in memory only. A changed token (sign-out, another account) drops it.
let owner: string | null = null;
const graphs = new Map<string, { promise: Promise<ProjectGraph>; value?: ProjectGraph }>();
const connections = new Map<string, { promise: Promise<AgentConnections>; at: number }>();
const known = new Map<string, Project>();
/** Which colour each project has. Unlike the rest it is remembered in the browser, so a project looks the same on every visit. */
let hues: Record<string, LobeHue> | null = null;
/** Goes up each time a graph arrives or is dropped. */
const loads = createStore(0);

const NONE: Lit[] = [];
const litStore = createStore<Lit[]>(NONE);
const lensStore = createStore<LensPick | null>(null);
const pointedStore = createStore<Pointed | null>(null);

function claim(): void {
  const token = getToken();
  if (token === owner) return;
  owner = token;
  graphs.clear();
  connections.clear();
  known.clear();
  hues = null;
  setLit([]);
  setLens(null);
}

function storedHues(): Record<string, LobeHue> {
  if (hues) return hues;
  if (typeof window === "undefined") return {};
  hues = {};
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(HUES_KEY) ?? "{}");
    for (const [id, hue] of Object.entries(saved ?? {})) if (HUES.includes(hue as LobeHue)) hues[id] = hue as LobeHue;
  } catch {
    // Unreadable or blocked storage: the colours are worked out again.
  }
  return hues;
}

/** Gives every project without a colour one, the biggest first, so that the biggest differ as much as six colours allow. */
export function assignHues(counts: { id: string; docs: number }[]): void {
  const size = new Map(counts.map((c) => [c.id, c.docs]));
  const next: Record<string, LobeHue> = {};
  const docsOf = new Map(HUES.map((h) => [h, 0]));
  const give = (id: string, hue: LobeHue) => {
    next[id] = hue;
    docsOf.set(hue, docsOf.get(hue)! + (size.get(id) ?? 0));
  };
  for (const [id, hue] of Object.entries(storedHues())) if (known.has(id) || size.has(id)) give(id, hue);
  const rest = counts.filter((c) => !(c.id in next)).sort((a, b) => b.docs - a.docs || (a.id < b.id ? -1 : 1));
  for (const { id } of rest) give(id, HUES.reduce((best, h) => (docsOf.get(h)! < docsOf.get(best)! ? h : best)));
  hues = next;
  try {
    window.localStorage.setItem(HUES_KEY, JSON.stringify(next));
  } catch {
    // Blocked storage: the colours last until the page is closed.
  }
}

/** A project's colour; one without a colour yet gets a stable stand-in. */
export function hueOf(projectId: string): LobeHue {
  const stored = storedHues()[projectId];
  if (stored) return stored;
  let place = [...known.keys()].indexOf(projectId);
  if (place < 0) {
    // FNV-1a over the id.
    place = 0x811c9dc5;
    for (let i = 0; i < projectId.length; i++) place = Math.imul(place ^ projectId.charCodeAt(i), 0x01000193);
  }
  return HUES[(place >>> 0) % HUES.length];
}

let active = 0;
const waiting: (() => void)[] = [];

async function limited<T>(run: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) await new Promise<void>((go) => waiting.push(go));
  else active++;
  try {
    return await run();
  } finally {
    // Hand the slot straight to the next waiter, so the count never overshoots.
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

const keyOf = (pid: string, branch: string | undefined) => `${pid}\0${branch ?? ""}`;

function loadGraph(pid: string, branch: string | undefined): Promise<ProjectGraph> {
  claim();
  const key = keyOf(pid, branch);
  const hit = graphs.get(key);
  if (hit) return hit.promise;
  const entry: { promise: Promise<ProjectGraph>; value?: ProjectGraph } = { promise: limited(() => getProjectGraph(pid, branch)) };
  graphs.set(key, entry);
  entry.promise.then(
    (g) => {
      entry.value = g;
      loads.set(loads.get() + 1);
    },
    () => { if (graphs.get(key) === entry) graphs.delete(key); }, // a failure is not cached; the caller gets the rejection
  );
  return entry.promise;
}

function cachedGraph(pid: string, branch: string | undefined): ProjectGraph | null {
  return owner === getToken() ? graphs.get(keyOf(pid, branch))?.value ?? null : null;
}

/** The agents connected to a project. Everything on one page that asks shares one request; a failure is not kept. */
export function agentConnections(pid: string): Promise<AgentConnections> {
  claim();
  const hit = connections.get(pid);
  if (hit && Date.now() - hit.at < CONNECTIONS_FRESH_MS) return hit.promise;
  const entry = { promise: limited(() => listAgentConnections(pid)), at: Date.now() };
  connections.set(pid, entry);
  entry.promise.catch(() => { if (connections.get(pid) === entry) connections.delete(pid); });
  return entry.promise;
}

interface Loaded { key: string; graphs: Map<string, ProjectGraph> }

/** Every project's graph for the map. Projects that fail are listed in `failed`; the rest still draw. */
export function useBrain(projects: Project[] | null): {
  lobes: { project: Project; graph: ProjectGraph; hue: LobeHue }[]; loading: boolean; failed: Project[]; reload(): void;
} {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Callers may build a new array on each render; only the projects and branches in it matter.
  const ids = projects ? JSON.stringify(projects.map((p) => [p.id, p.default_branch])) : null;
  const key = ids === null ? null : `${attempt}:${ids}`;

  useEffect(() => {
    if (ids === null || key === null) return;
    let live = true;
    const wanted = JSON.parse(ids) as [string, string][];
    Promise.allSettled(wanted.map(([pid, branch]) => loadGraph(pid, branch))).then((results) => {
      if (!live) return;
      const ok = new Map<string, ProjectGraph>();
      results.forEach((r, i) => { if (r.status === "fulfilled") ok.set(wanted[i][0], r.value); });
      assignHues([...ok].map(([id, graph]) => ({ id, docs: graph.nodes.length })));
      setLoaded({ key, graphs: ok });
    });
    return () => { live = false; };
  }, [ids, key]);

  const reload = useCallback(() => {
    graphs.clear();
    loads.set(loads.get() + 1); // `useGraph` holds one of these graphs too
    setAttempt((n) => n + 1);
  }, []);

  const lobes = useMemo(
    () => (projects ?? []).flatMap((project) => {
      const graph = loaded?.graphs.get(project.id);
      return graph ? [{ project, graph, hue: hueOf(project.id) }] : [];
    }),
    [projects, loaded],
  );
  const loading = key === null || loaded?.key !== key;
  const failed = loading ? [] : (projects ?? []).filter((p) => !loaded.graphs.has(p.id));
  return { lobes, loading, failed, reload };
}

/** One project's graph, or null while it loads or if it failed (callers then leave the graph's numbers out). */
export function useGraph(pid: string): ProjectGraph | null {
  const branch = recallProject(pid)?.default_branch;
  const graph = useStore(loads, () => cachedGraph(pid, branch));
  const missing = graph === null;
  useEffect(() => {
    // A failure leaves null; the next page that needs the graph asks again.
    if (missing) loadGraph(pid, branch).catch(() => undefined);
  }, [pid, branch, missing]);
  return graph;
}

/** The other docs, among the loaded graphs, with exactly the same text as this one. */
export function sameText(projectId: string, docId: string): { project: Project; node: GraphNode }[] {
  const loaded = [...known.values()].flatMap((project) => {
    const graph = cachedGraph(project.id, project.default_branch);
    return graph ? [{ project, graph }] : [];
  });
  const key = loaded.find((l) => l.project.id === projectId)?.graph.nodes.find((n) => n.doc_id === docId)?.text_key;
  if (!key) return [];
  return loaded.flatMap(({ project, graph }) =>
    graph.nodes.filter((n) => n.text_key === key && !(project.id === projectId && n.doc_id === docId)).map((node) => ({ project, node })));
}

/** `sameText`, kept up to date while more graphs load. */
export function useSameText(projectId: string, docId: string): ReturnType<typeof sameText> {
  useStore(loads, all);
  return sameText(projectId, docId);
}

/** Lights the dots of these docs on every map; an empty list puts them out. */
export function setLit(next: Lit[]): void {
  litStore.set(next.length === 0 ? NONE : next);
  if (next.length === 0) setPointed(null);
}

export const useLit = (): Lit[] => useStore(litStore, all);

/** Marks the docs of one lens on the map; null takes the marks away. */
export function setLens(next: LensPick | null): void {
  setPointed(null);
  lensStore.set(next);
}

export const useLens = (): LensPick | null => useStore(lensStore, all);

export function setPointed(next: Pointed | null): void {
  pointedStore.set(next);
}

/** Ends pointing that began on this side, at this doc if one is given; any other is left alone (a page that scrolls moves under a still pointer). */
export function unpoint(from: Pointed["from"], doc?: DocRef): void {
  const p = pointedStore.get();
  if (p?.from === from && (!doc || (doc.projectId === p.projectId && doc.docId === p.docId))) pointedStore.set(null);
}

export const usePointed = (): Pointed | null => useStore(pointedStore, all);

/** Whether the pointer is on the dot of one of these docs; only the cards it changes for render again. */
export function usePointedOnMap(docs: DocRef[]): boolean {
  return useStore(pointedStore, (p) => p?.from === "map" && docs.some((d) => d.projectId === p.projectId && d.docId === p.docId));
}

/** Handlers for a card or row that stands for a doc: pointing at it, or focusing inside it, points at its dot. */
export function pointAt(projectId: string, docId: string): {
  onPointerEnter(): void; onPointerLeave(): void; onFocus(): void; onBlur(): void;
} {
  const on = () => setPointed({ projectId, docId, from: "list" });
  const off = () => unpoint("list", { projectId, docId });
  return { onPointerEnter: on, onPointerLeave: off, onFocus: on, onBlur: off };
}

/** Keeps the whole list from `/api/me`, so the next page can draw its header before its own requests return. */
export function rememberProjects(projects: Project[]): void {
  claim();
  known.clear();
  for (const p of projects) known.set(p.id, p);
}

export function recallProject(id: string): Project | null {
  return owner !== null && owner === getToken() ? known.get(id) ?? null : null;
}
