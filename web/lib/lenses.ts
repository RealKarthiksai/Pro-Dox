import type { GraphNode, Project, ProjectGraph, ReviewItem } from "./api";

// Questions the map can answer. Every count comes from the loaded graphs and review queues and nothing else.

export type LensKey = "attention" | "copies" | "biggest" | "empty" | "unlinked" | "started";
export type LensAction = "review" | "finish" | "publish" | "sections" | "write" | "open" | "link";

/** One doc of a lens; in "started" one project, with an empty `docId`. */
export interface LensItem {
  projectId: string; docId: string; title: string; path: string; tokens: number; reason: string; action: LensAction;
  /** In "copies": docs with the same key hold the same text. */
  textKey?: string;
}
export interface LensGroup { label: string; items: LensItem[] }
export interface Lens { key: LensKey; name: string; count: number; sentence: string; items: LensItem[]; groups?: LensGroup[] }

interface Lobe { project: Project; graph: ProjectGraph }

export const LENS_NAMES: Record<LensKey, string> = {
  attention: "Needs you", copies: "Same text", biggest: "Biggest", empty: "Nearly empty", unlinked: "No links found", started: "Just started",
};
/** In tokens: about a sentence. */
export const NEARLY_EMPTY = 50;
const COPIES_SHARE = 0.5;
const EMPTY_SHARE = 0.3;
const STARTED_UNDER = 3;
const TOKENS_NOTE = "Tokens are the units AI tools count.";

const num = (n: number) => n.toLocaleString("en");
const plural = (n: number, word: string) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;
const docs = (n: number) => plural(n, "doc");
const shortName = (p: Project) => p.name.split("/").pop() ?? p.name;
const bySize = (a: LensItem, b: LensItem) =>
  b.tokens - a.tokens || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.projectId < b.projectId ? -1 : 1);

const itemOf = (project: Project, n: GraphNode, reason: string, action: LensAction): LensItem =>
  ({ projectId: project.id, docId: n.doc_id, title: n.title, path: n.path, tokens: n.tokens, reason, action });

/** The projects with two docs or fewer, once there are enough of both kinds that grouping them says something. */
export function startedProjects(lobes: Lobe[]): Set<string> {
  const few = lobes.filter((l) => l.graph.nodes.length < STARTED_UNDER);
  return new Set(few.length >= 2 && lobes.length - few.length >= 2 ? few.map((l) => l.project.id) : []);
}

/** What a doc waits for, in the order a person would act on it. */
interface Wait { suggested: boolean; unchecked: boolean; draft: boolean; inReview: boolean; stale: boolean; unpublished: boolean }
interface Waiting { item: LensItem; wait: Wait; project: Project }

const NOT_WAITING: Wait = { suggested: false, unchecked: false, draft: false, inReview: false, stale: false, unpublished: false };

const notPublished = (onGitHub: boolean) => (onGitHub ? "saved here, not on GitHub yet" : "saved here, not published yet");

function reasonFor(w: Wait, project: Project): string {
  const parts = [
    w.suggested && "a suggested change", w.unchecked && "written automatically, not checked yet", w.inReview && "in review",
    w.stale && "its linked code changed", w.draft && "a draft", w.unpublished && notPublished(Boolean(project.github_repo)),
  ].filter((p): p is string => Boolean(p));
  const text = parts.join(", ");
  return text[0].toUpperCase() + text.slice(1);
}

const waitAction = (w: Wait, queued: boolean): LensAction =>
  queued ? "review" : w.draft ? "finish" : w.unpublished ? "publish" : "open";

function waitingDocs(lobes: Lobe[], queues: Map<string, ReviewItem[]>): Waiting[] {
  return lobes.flatMap(({ project, graph }) => {
    const waits = new Map<string, Wait>();
    const mark = (docId: string, w: Partial<Wait>) => waits.set(docId, { ...(waits.get(docId) ?? NOT_WAITING), ...w });
    const queue = queues.get(project.id) ?? [];
    for (const q of queue) mark(q.doc_id, q.kind === "proposal" ? { suggested: true } : q.reason === "linked code changed" ? { stale: true } : { unchecked: true });
    for (const n of graph.nodes) {
      if (n.status === "draft") mark(n.doc_id, { draft: true });
      if (n.status === "in_review") mark(n.doc_id, { inReview: true });
      if (n.stale) mark(n.doc_id, { stale: true });
      if (n.unpublished) mark(n.doc_id, { unpublished: true });
    }
    const nodes = new Map(graph.nodes.map((n) => [n.doc_id, n]));
    const queued = new Map(queue.map((q) => [q.doc_id, q]));
    return [...waits].map(([docId, wait]): Waiting => {
      const node = nodes.get(docId);
      const q = queued.get(docId);
      const about = { title: node?.title ?? q!.title, path: node?.path ?? q!.path, tokens: node?.tokens ?? 0 };
      return { project, wait, item: { projectId: project.id, docId, ...about, reason: reasonFor(wait, project), action: waitAction(wait, q !== undefined) } };
    });
  });
}

const ACTION_ORDER: LensAction[] = ["review", "open", "finish", "publish"];

function attention(lobes: Lobe[], queues: Map<string, ReviewItem[]>): Lens {
  const waiting = waitingDocs(lobes, queues);
  const count = (w: keyof Wait) => waiting.filter((x) => x.wait[w]).length;
  const part = (n: number, one: string, many: string) => (n === 0 ? [] : [`${num(n)} ${n === 1 ? one : many}`]);
  const unpublished = waiting.filter((x) => x.wait.unpublished);
  const onGitHub = unpublished.every((x) => x.project.github_repo);
  const parts = [
    ...part(count("suggested"), "suggested change", "suggested changes"),
    ...part(count("unchecked"), "written automatically, not checked yet", "written automatically, not checked yet"),
    ...part(count("inReview"), "in review", "in review"),
    ...part(count("stale"), "whose linked code changed", "whose linked code changed"),
    ...part(count("draft"), "draft", "drafts"),
    ...part(unpublished.length, notPublished(onGitHub), notPublished(onGitHub)),
  ];
  const items = waiting.map((x) => x.item).sort((a, b) => ACTION_ORDER.indexOf(a.action) - ACTION_ORDER.indexOf(b.action) || bySize(a, b));
  const n = items.length;
  return { key: "attention", name: LENS_NAMES.attention, count: n, items, sentence: `${docs(n)} ${n === 1 ? "is" : "are"} waiting for a person: ${parts.join(", ")}.` };
}

/** Docs by their text, only texts that more than one doc holds. */
function sharedTexts(lobes: Lobe[]): Map<string, { project: Project; node: GraphNode }[]> {
  const byText = new Map<string, { project: Project; node: GraphNode }[]>();
  for (const { project, graph } of lobes) {
    for (const node of graph.nodes) {
      if (!node.text_key) continue;
      const list = byText.get(node.text_key);
      if (list) list.push({ project, node });
      else byText.set(node.text_key, [{ project, node }]);
    }
  }
  for (const [key, list] of byText) if (list.length < 2) byText.delete(key);
  return byText;
}

function copies(lobes: Lobe[]): Lens {
  const groups = new Map<string, { projects: Project[]; items: LensItem[] }>();
  for (const [textKey, list] of sharedTexts(lobes)) {
    const projects = [...new Map(list.map((x) => [x.project.id, x.project])).values()];
    const id = projects.map((p) => p.id).sort().join("\0");
    const group = groups.get(id) ?? { projects, items: [] };
    groups.set(id, group);
    for (const { project, node } of list) {
      group.items.push({ ...itemOf(project, node, `Same text as ${plural(list.length - 1, "other doc")}`, "open"), textKey });
    }
  }
  const sizeOf = new Map(lobes.map((l) => [l.project.id, l.graph.nodes.length]));
  const labelled = [...groups.values()].map(({ projects, items }): LensGroup => {
    // The smaller project is the one that mostly repeats the others.
    const [first, ...others] = [...projects].sort((a, b) => sizeOf.get(a.id)! - sizeOf.get(b.id)! || (a.name < b.name ? 1 : -1));
    const mine = items.filter((it) => it.projectId === first.id).length;
    const label = others.length === 0
      ? `${docs(mine)} in ${shortName(first)} match each other`
      : `${docs(mine)} in ${shortName(first)} ${mine === 1 ? "matches" : "match"} docs in ${others.map(shortName).join(" and ")}`;
    // Equal texts are the same size, so sorting by key next keeps them side by side.
    return { label, items: items.sort((a, b) => b.tokens - a.tokens || (a.textKey! < b.textKey! ? -1 : a.textKey! > b.textKey! ? 1 : bySize(a, b))) };
  }).sort((a, b) => b.items.length - a.items.length || (a.label < b.label ? -1 : 1));
  const items = labelled.flatMap((g) => g.items);
  return {
    key: "copies", name: LENS_NAMES.copies, count: items.length, items, groups: labelled,
    sentence: `${docs(items.length)} have exactly the same text as another doc. A search can show each copy.`,
  };
}

function biggest(lobes: Lobe[], partial: boolean): Lens {
  const total = lobes.reduce((sum, l) => sum + l.graph.total_tokens, 0);
  const sorted = lobes.flatMap((l) => l.graph.nodes.map((n) => itemOf(l.project, n, `About ${num(n.tokens)} tokens`, "sections"))).sort(bySize);
  let held = 0;
  let n = 0;
  while (total > 0 && held < total / 2) held += sorted[n++].tokens;
  const items = sorted.slice(0, n);
  const everything = partial ? `everything in the ${num(lobes.length)} projects loaded` : "everything";
  return {
    key: "biggest", name: LENS_NAMES.biggest, count: n, items,
    sentence: `${docs(n)} ${n === 1 ? "holds" : "hold"} half of ${everything}: about ${num(held)} of ${num(total)} tokens if an agent loaded it all. ${TOKENS_NOTE}`,
  };
}

function nearlyEmpty(lobes: Lobe[]): Lens {
  const items = lobes.flatMap((l) => l.graph.nodes.filter((n) => n.tokens < NEARLY_EMPTY).map((n) =>
    itemOf(l.project, n, n.text_key === null ? "No text" : `About ${num(n.tokens)} tokens`, "write"))).sort(bySize);
  return {
    key: "empty", name: LENS_NAMES.empty, count: items.length, items,
    sentence: `${docs(items.length)} ${items.length === 1 ? "has" : "have"} about a sentence or less.`,
  };
}

function unlinked(lobes: Lobe[]): Lens {
  const items = lobes.flatMap(({ project, graph }) => {
    const linked = new Set(graph.edges.flatMap((e) => [e.source, e.target]));
    return graph.nodes.filter((n) => !linked.has(n.doc_id)).map((n) => itemOf(project, n, "No links to or from it", "link"));
  }).sort(bySize);
  return {
    key: "unlinked", name: LENS_NAMES.unlinked, count: items.length, items,
    sentence: `No links found to or from ${docs(items.length)}. People and agents reach ${items.length === 1 ? "it" : "them"} only by searching.`,
  };
}

function started(lobes: Lobe[]): Lens {
  const ids = startedProjects(lobes);
  const items = lobes.filter((l) => ids.has(l.project.id)).map(({ project, graph }): LensItem => ({
    projectId: project.id, docId: "", title: shortName(project), path: "", tokens: graph.total_tokens,
    reason: graph.nodes.length === 0 ? "No docs yet" : docs(graph.nodes.length), action: "write",
  })).sort(bySize);
  return { key: "started", name: LENS_NAMES.started, count: items.length, items, sentence: `${num(items.length)} projects hold two docs or fewer.` };
}

/** Every lens that has something to show, in a fixed order. `partial`: some projects did not load. */
export function computeLenses(lobes: Lobe[], queues: Map<string, ReviewItem[]>, partial = false): Lens[] {
  return [attention(lobes, queues), copies(lobes), biggest(lobes, partial), nearlyEmpty(lobes), unlinked(lobes), started(lobes)].filter((l) => l.count > 0);
}

/** How many docs of a project have the same text as docs of one other project (or as each other), for the project with most. */
function mostCopied(project: Project, lobes: Lobe[]): { copied: number; other: Project } | null {
  const counts = new Map<string, { copied: number; other: Project }>();
  for (const list of sharedTexts(lobes).values()) {
    const mine = list.filter((x) => x.project.id === project.id).length;
    if (mine === 0) continue;
    const others = new Map(list.filter((x) => mine > 1 || x.project.id !== project.id).map((x) => [x.project.id, x.project]));
    for (const [id, other] of others) counts.set(id, { copied: (counts.get(id)?.copied ?? 0) + mine, other });
  }
  return [...counts.values()].sort((a, b) => b.copied - a.copied || (a.other.name < b.other.name ? -1 : 1))[0] ?? null;
}

/** The one thing worth saying about a project on its tile, or null. `connection`: the agent that used it last, already in words. */
export function attentionLine(
  project: Project, graph: ProjectGraph, queue: ReviewItem[], allLobes: Lobe[], connection: { name: string; ago: string } | null,
): string | null {
  const total = graph.nodes.length;
  const changes = new Set(queue.map((q) => q.doc_id)).size;
  if (changes > 0) return `${plural(changes, "change")} waiting`;
  const unpublished = graph.nodes.filter((n) => n.unpublished).length;
  if (unpublished > 0) return `${num(unpublished)} ${notPublished(Boolean(project.github_repo))}`;
  if (total === 0) return project.can?.propose ? "No docs yet. Write the first one." : "No docs yet.";
  const twin = mostCopied(project, allLobes);
  if (twin && twin.copied >= total * COPIES_SHARE) {
    return `${num(twin.copied)} of ${docs(total)} ${twin.copied === 1 ? "has" : "have"} the same text as ${twin.other.id === project.id ? "another doc here" : shortName(twin.other)}`;
  }
  const empty = graph.nodes.filter((n) => n.tokens < NEARLY_EMPTY).length;
  if (empty >= total * EMPTY_SHARE) return total === 1 ? "Its only doc is nearly empty" : `${num(empty)} of ${docs(total)} ${empty === 1 ? "is" : "are"} nearly empty`;
  return connection && `${connection.name} last used this ${connection.ago}`;
}
