import {
  TYPE_LABELS, type AgentConnection, type BranchInfo, type DocSummary, type DocTask, type Project, type ProposalSummary,
} from "./api";
import type { LensKey } from "./lenses";

// The channels of a project workspace: which docs belong together and in which order they read. Pure functions over loaded data.

export type ChannelKind = "start" | "readmes" | "agents" | "folder" | "type" | "tasks" | "activity" | "all" | "gen";

export interface Channel {
  /** The `c` of the address: "start", "readmes", "agents", "d:<path>", "t:<type>", "tasks", "activity", "all" or "gen". */
  key: string;
  name: string;
  /** The full path of a folder, or what "Other folders" holds; the name for the rest. */
  title: string;
  kind: ChannelKind;
  /** Unordered; `orderPosts` puts them in reading order. Empty for tasks and activity. */
  docIds: string[];
  /** Docs, open tasks or events. A doc can be in several channels, so counts are never summed. */
  count: number;
}

/** What a project has besides docs. */
export interface ChannelExtras { connections: number; tasks: number; events: number }

/** Where a loaded activity record came from; used to say which part could not be loaded. */
export type ActivitySource = "proposals" | "tasks" | "connections" | "copies";

/** One row of Activity. `at` is a time the server recorded. */
export type ActivityEvent = { id: string; at: string } & (
  | { kind: "proposal"; proposal: ProposalSummary }
  | { kind: "key"; connection: AgentConnection }
  | { kind: "used"; connection: AgentConnection }
  | { kind: "copied"; branch: BranchInfo }
);

export interface Activity {
  /** True until every source has answered once. */
  loading: boolean;
  failed: ActivitySource[];
  /** Newest first. */
  events: ActivityEvent[];
  /** All of the project's suggested and saved changes, in every state and on every version. */
  proposals: ProposalSummary[];
  /** Open or claimed, newest first. */
  tasks: DocTask[];
  connections: AgentConnection[];
  retry(): void;
}

const AGENT_FILES = new Set(["agents.md", "claude.md", "gemini.md", "copilot-instructions.md"]);
const WORDS_PER_MINUTE = 220;
const READMES_FROM = 3;
/** Up to this many docs one list is enough, so there are no folder channels and no "All docs". */
export const SMALL_PROJECT = 12;
const SPLIT_OVER = 40;
const CHILD_FROM = 3;
const MAX_FOLDER_CHANNELS = 12;
const OTHER = "*";

const collator = new Intl.Collator("en", { numeric: true });
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase();
/** The folder a path is in; "" at the top. */
export const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

export const shortName = (p: Project) => p.name.split("/").pop() ?? p.name;

/** Top-level README: the doc a project opens with. */
export const isStartHere = (path: string) => path.toLowerCase() === "readme.md";
export const isReadme = (path: string) => baseName(path) === "readme.md";
/** Instruction files that coding assistants load. */
export const isAgentFile = (path: string) => AGENT_FILES.has(baseName(path));

export const readMinutes = (words: number | undefined) => Math.max(1, Math.round((words ?? 0) / WORDS_PER_MINUTE));

/** Where a doc's text came from, in words. */
export function sourceWords(doc: Pick<DocSummary, "source" | "trust">, project: Project): string {
  if (doc.source === "generated") return doc.trust === "human" ? "Drafted from code" : "Drafted from code, not checked";
  if (doc.trust === "agent" || doc.trust === "agent_proposed") return "Written by an AI agent";
  if (doc.source === "git") return project.github_repo ? "From GitHub" : "From the folder";
  return "Written in Pro-Dox";
}

/** Whether a fresh list says the same as the one on screen, which is then kept so nothing renders again. */
export function sameDocs(a: DocSummary[], b: DocSummary[]): boolean {
  const key = (d: DocSummary) => `${d.doc_id}:${d.version}:${d.status}:${d.updated_at}`;
  return a.length === b.length && a.every((d, i) => key(d) === key(b[i]));
}

interface Folder { path: string; docs: DocSummary[]; rest: boolean }

/** A folder's docs by the child folder they are under; "" holds the ones directly inside. */
function byChild(docs: DocSummary[], folder: string): Map<string, DocSummary[]> {
  const from = folder === "" ? 0 : folder.length + 1;
  const out = new Map<string, DocSummary[]>();
  for (const d of docs) {
    const cut = d.path.indexOf("/", from);
    const child = cut < 0 ? "" : d.path.slice(0, cut);
    const list = out.get(child);
    if (list) list.push(d);
    else out.set(child, [d]);
  }
  return out;
}

function split(folder: Folder): Folder[] {
  if (folder.docs.length <= SPLIT_OVER) return [folder];
  const children = byChild(folder.docs, folder.path);
  const loose = children.get("") ?? [];
  children.delete("");
  const own = [...children].filter(([, docs]) => docs.length >= CHILD_FROM);
  if (children.size < 2 || own.length === 0) return [folder];
  const rest = [...loose, ...[...children].filter(([, docs]) => docs.length < CHILD_FROM).flatMap(([, docs]) => docs)];
  return [
    ...own.flatMap(([path, docs]) => split({ path, docs, rest: false })),
    ...(rest.length > 0 ? [{ path: folder.path, docs: rest, rest: true }] : []),
  ];
}

/** Folds the smallest folders back until few enough are left: a nested one into its parent, a top-level one into "Other folders". */
function foldDown(folders: Folder[]): Folder[] {
  const out = new Map(folders.map((f) => [f.path, f]));
  const size = (f: Folder) => f.docs.length;
  while (out.size > MAX_FOLDER_CHANNELS) {
    const others = [...out.values()].filter((f) => f.path !== OTHER);
    const whole = others.filter((f) => !f.rest);
    // What is left of a split folder goes last: its children fold into it.
    const smallest = (whole.length > 0 ? whole : others).reduce((a, b) =>
      (size(b) < size(a) || (size(b) === size(a) && collator.compare(b.path, a.path) > 0) ? b : a));
    const into = folderOf(smallest.path) || OTHER;
    out.delete(smallest.path);
    out.set(into, { path: into, docs: [...(out.get(into)?.docs ?? []), ...smallest.docs], rest: true });
  }
  return [...out.values()].sort((a, b) => Number(a.path === OTHER) - Number(b.path === OTHER) || collator.compare(a.path, b.path));
}

function folderChannels(docs: DocSummary[]): Channel[] {
  const top = byChild(docs, "");
  top.delete("");
  return foldDown([...top].flatMap(([path, list]) => split({ path, docs: list, rest: false }))).map(({ path, docs: list }) => {
    const other = path === OTHER;
    const title = other ? [...byChild(list, "").keys()].sort(collator.compare).join(", ") : path;
    return channel(`d:${path}`, other ? "Other folders" : path, "folder", list, title);
  });
}

function typeChannels(docs: DocSummary[]): Channel[] {
  const order = Object.keys(TYPE_LABELS);
  const rank = (type: string) => (order.includes(type) ? order.indexOf(type) : order.length);
  const types = [...new Set(docs.map((d) => d.type))].sort((a, b) => rank(a) - rank(b) || collator.compare(a, b));
  return types.map((type) => channel(`t:${type}`, TYPE_LABELS[type] ?? type, "type", docs.filter((d) => d.type === type)));
}

function channel(key: string, name: string, kind: ChannelKind, docs: DocSummary[], title = name): Channel {
  return { key, name, title, kind, docIds: docs.map((d) => d.doc_id), count: docs.length };
}

const counted = (key: "tasks" | "activity", name: string, count: number): Channel[] =>
  (count > 0 ? [{ key, name, title: name, kind: key, docIds: [], count }] : []);

/** Every channel that has something in it, in rail order; "Start here" is always the first. */
export function channelsOf(project: Project, docs: DocSummary[], extras: ChannelExtras): Channel[] {
  const plain = project.doc_scope === "all";
  const generated = docs.filter((d) => d.source === "generated");
  const written = docs.filter((d) => d.source !== "generated");
  const readmes = written.filter((d) => isReadme(d.path));
  const agents = written.filter((d) => isAgentFile(d.path));
  const start = written.length <= SMALL_PROJECT ? written : written.filter((d) => isStartHere(d.path) || (plain && !d.path.includes("/") && !isAgentFile(d.path)));
  return [
    channel("start", "Start here", "start", start),
    ...(readmes.length >= READMES_FROM ? [channel("readmes", "READMEs", "readmes", readmes)] : []),
    ...(agents.length > 0 || extras.connections > 0 ? [channel("agents", "For AI agents", "agents", agents)] : []),
    ...(!plain ? typeChannels(written) : written.length > SMALL_PROJECT ? folderChannels(written) : []),
    ...counted("tasks", "Tasks", extras.tasks),
    ...counted("activity", "Activity", extras.events),
    ...(docs.length > SMALL_PROJECT ? [channel("all", "All docs", "all", docs)] : []),
    ...(generated.length > 0 ? [channel("gen", "Drafted from code", "gen", generated)] : []),
  ];
}

/** Where a doc opens when the address names no channel: its folder or type, else the first channel that lists it. */
export function homeChannel(doc: Pick<DocSummary, "doc_id">, channels: Channel[]): Channel {
  const holds = channels.filter((c) => c.docIds.includes(doc.doc_id));
  return holds.find((c) => c.kind === "folder" || c.kind === "type") ?? holds.find((c) => c.kind !== "all") ?? channels[0];
}

/** The channel on screen. An unknown `c` is "Start here". */
export function activeChannel(channels: Channel[], c: string | null, docId: string | null): Channel {
  if (c === null && docId !== null) return homeChannel({ doc_id: docId }, channels);
  return channels.find((x) => x.key === c) ?? channels[0];
}

export interface PostItem { /** A heading above this post: the folder that starts here. */ divider?: string; doc: DocSummary }

/** A channel's docs in reading order: the folder's own README and files first, then each subfolder under its name. */
export function orderPosts(docs: DocSummary[], channel: Channel): PostItem[] {
  const ids = new Set(channel.docIds);
  const mine = docs.filter((d) => ids.has(d.doc_id));
  const byPath = (a: DocSummary, b: DocSummary) => collator.compare(a.path, b.path);
  if (channel.kind === "type") return mine.sort((a, b) => collator.compare(a.doc_id, b.doc_id)).map((doc) => ({ doc }));
  if (channel.kind === "readmes" || channel.kind === "agents" || channel.kind === "gen") return mine.sort(byPath).map((doc) => ({ doc }));

  const base = channel.kind === "folder" && channel.key !== `d:${OTHER}` ? channel.key.slice(2) : "";
  const own = (d: DocSummary) => folderOf(d.path) === base;
  const first = (d: DocSummary) => (own(d) && isReadme(d.path) ? 0 : own(d) ? 1 : 2);
  mine.sort((a, b) => first(a) - first(b) || collator.compare(folderOf(a.path), folderOf(b.path)) || byPath(a, b));
  return mine.map((doc, i) => {
    const folder = folderOf(doc.path);
    return own(doc) || (i > 0 && folderOf(mine[i - 1].path) === folder) ? { doc } : { divider: folder, doc };
  });
}

export interface WorkspaceParams {
  c?: string | null;
  doc?: string | null;
  lens?: LensKey | null;
  q?: string | null;
  as?: "ask" | "find" | null;
  wide?: boolean;
  /** Leave out on the project's default version. */
  branch?: string | null;
  anchor?: string | null;
  /** The new-doc form, and the title it starts with. */
  new?: boolean;
  title?: string | null;
  edit?: boolean;
}

export function workspaceHref(projectId: string, p: WorkspaceParams = {}): string {
  const q = new URLSearchParams();
  for (const key of ["branch", "doc", "c", "lens", "q", "as"] as const) {
    const value = p[key];
    if (value) q.set(key, value);
  }
  if (p.wide) q.set("wide", "1");
  if (p.new) q.set("new", "1");
  if (p.title) q.set("title", p.title);
  if (p.edit) q.set("edit", "1");
  const query = q.toString();
  return `/p/${projectId}${query ? `?${query}` : ""}${p.anchor ? `#${p.anchor}` : ""}`;
}
