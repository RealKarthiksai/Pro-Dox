export const API = process.env.NEXT_PUBLIC_PRODOX_API ?? "http://127.0.0.1:8000";
const TOKEN_KEY = "prodox.token";
// Set only for tokens minted by the sign-in screen: signing out revokes those, never a pasted admin or agent token.
const SESSION_KEY = "prodox.session";

export function getToken(): string | null {
  return typeof window === "undefined" ? null : window.localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  window.localStorage.removeItem(SESSION_KEY);
  if (token) window.localStorage.setItem(TOKEN_KEY, token);
  else window.localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (data as { error?: { code: string; message: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? "ERROR", err?.message ?? res.statusText);
  }
  return data as T;
}

export interface Project {
  id: string;
  name: string;
  profile: string;
  default_branch: string;
  role: string | null;
  actor_type?: string;
  require_human_approval?: boolean;
  github_repo?: string | null;
  /** "all": a plain-Markdown repo (GitHub or folder) where every .md file is a doc. */
  doc_scope?: "docs" | "all";
  default_format?: string | null;
  can?: Record<string, boolean>;
}

export interface DocSummary {
  doc_id: string;
  title: string;
  type: string;
  status: string;
  trust: string;
  owner: string;
  version: number;
  path: string;
  source: string;
  stale: boolean;
  blocked: boolean;
  confidence: number | null;
  pr_ref: string | null;
  updated_at: string;
  excerpt?: string;
  words?: number;
}

export interface DocDetail extends DocSummary {
  body: string;
  raw: string;
  branch: string;
  commit: string | null;
  headings: { level: number; text: string; slug: string }[];
  backlinks: { doc_id: string; kind: string; title: string }[];
  code_links: { target: string; path: string; symbol: string | null; lines: number[] | null }[];
  history: { version: number; actor_type: string; actor: string | null; model: string | null; task_id: string | null; pr: string | null; created_at: string; note: string | null }[];
  flags: string[];
  fm: Record<string, unknown>;
}

export interface SearchHit {
  doc_id: string;
  title: string;
  heading: string;
  snippet: string;
  path: string;
  status: string;
  trust: string;
  stale: boolean;
  score: number;
  flags: string[];
  /** From structure-aware search; absent on older servers, so fall back to `heading`. */
  heading_path?: string[];
  anchor?: string;
  cite?: string;
  why?: SearchWhy;
}

export interface SearchWhy { keyword_rank: number | null; meaning_rank: number | null; reranked: boolean; trust_boost: number; exact_id: boolean }
export interface PackItem { n: number; doc_id: string; title: string; heading_path: string[]; anchor: string; cite: string; path: string; status: string; trust: string; text: string; truncated: boolean; tokens: number; siblings: string[]; parent: { heading: string; anchor: string; summary: string } | null }
export interface AnswerContext { query: string; branch: string; items: PackItem[]; used_tokens: number; omitted: string[] }
export type AgentClient = "claude" | "cursor" | "antigravity" | "other";
export interface McpConfig { token_id: string; expires_at: number | null; server_name: string; client: AgentClient; language: "shell" | "json"; snippet: string; where: string; steps: string[] }
export interface AgentConnection { token_id: string; label: string; client: string | null; created_at: string; last_used_at: string | null; last_tool: string | null; expires_at: number | null }
export interface AgentConnections { can_manage: boolean; uv_found: boolean; connections: AgentConnection[] }
export const getAnswerContext = (pid: string, q: string, branch?: string, k = 6) =>
  api<AnswerContext>(`/api/projects/${pid}/answer-context?${new URLSearchParams({ q, k: String(k), ...(branch ? { branch } : {}) })}`);
export const searchExplained = (pid: string, q: string, branch?: string, k = 8) =>
  api<{ query: string; branch: string; results: SearchHit[] }>(`/api/projects/${pid}/search?${new URLSearchParams({ q, k: String(k), explain: "true", ...(branch ? { branch } : {}) })}`);
export const createMcpConfig = (pid: string, client: AgentClient) => api<McpConfig>(`/api/projects/${pid}/mcp-config`, { method: "POST", body: { client } });
export const listAgentConnections = (pid: string) => api<AgentConnections>(`/api/projects/${pid}/agent-connections`);
export const disconnectAgent = (pid: string, tokenId: string) => api<{ revoked: boolean }>(`/api/projects/${pid}/agent-connections/${encodeURIComponent(tokenId)}`, { method: "DELETE" });

/**
 * One doc on the brain map. `tokens` is an estimate (4 characters is about 1 token); `text_key` is equal for docs with exactly
 * the same text (null when blank); `unpublished` means saved here but not sent to GitHub yet.
 */
export interface GraphNode { doc_id: string; title: string; path: string; type: string; status: string; stale: boolean; tokens: number; text_key: string | null; unpublished: boolean }
export interface GraphEdge { source: string; target: string; kind: string }
export interface ProjectGraph { project_id: string; branch: string; nodes: GraphNode[]; edges: GraphEdge[]; total_tokens: number }
export const getProjectGraph = (pid: string, branch?: string) =>
  api<ProjectGraph>(`/api/projects/${pid}/graph${branch ? `?${new URLSearchParams({ branch })}` : ""}`);

/** A hit tagged with the project it came from (home search spans every visible project). */
export interface ProjectHit extends SearchHit {
  project: Project;
}

export interface ReviewItem {
  kind: "doc" | "proposal";
  id: string;
  doc_id: string;
  title: string;
  status: string;
  trust: string;
  path: string;
  reason: string;
  priority: number;
  model?: string | null;
  confidence?: number | null;
}

export interface Proposal {
  id: string;
  doc_id: string;
  path: string;
  kind: string;
  actor: string;
  actor_type: string;
  model: string | null;
  rationale: string | null;
  task_id: string | null;
  created_at?: string;
  content: string;
}

/** A suggested or saved change as it is listed, in any state, without its text. */
export interface ProposalSummary extends Omit<Proposal, "content" | "created_at"> {
  branch: string;
  state: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
}
/** `state` "" lists every state. */
export const listProposals = (pid: string, state = "") =>
  api<ProposalSummary[]>(`/api/projects/${pid}/proposals?${new URLSearchParams({ state })}`);

export interface DocTask { id: string; title: string; kind: string; state: string; requirement_ids: string[]; doc_id: string | null; paths: string[]; holder: string | null; lease_active: boolean; created_at: string }
export const listTasks = (pid: string) => api<DocTask[]>(`/api/projects/${pid}/tasks`);

/** What an agent left for the next one when it stopped working on a task. */
export interface Handoff { id: number; task_id: string; task_title: string | null; summary: string; done: string[]; next_steps: string[]; actor: string | null; created_at: string }
export const listHandoffs = (pid: string, limit = 50) => api<Handoff[]>(`/api/projects/${pid}/handoffs?${new URLSearchParams({ limit: String(limit) })}`);

export interface BranchInfo { branch: string; head_commit: string | null; synced_at: string | null }
export const listBranches = (pid: string) => api<BranchInfo[]>(`/api/projects/${pid}/branches`);

export interface DecisionSummary { doc_id: string; title: string; status: string; path: string; topics: string[]; decision: string; supersedes: string[] }
export const listDecisions = (pid: string, branch: string) =>
  api<DecisionSummary[]>(`/api/projects/${pid}/decisions?${new URLSearchParams({ status: "all", branch })}`);

export interface GapReport { profile: string; branch: string; items: { type: string; label: string; present: boolean; satisfied_by: string | null }[]; missing: string[]; coverage: number }
export const getGapReport = (pid: string, branch: string) => api<GapReport>(`/api/projects/${pid}/gap-report?${new URLSearchParams({ branch })}`);

export interface Account {
  email: string;
  name: string;
  has_password: boolean;
}

export interface Me {
  actor_type: string;
  actor: string;
  /** The person's display name (GitHub profile name for GitHub sign-ins). */
  name?: string | null;
  org_role: string | null;
  projects: Project[];
}

export async function signIn(email: string, password?: string): Promise<void> {
  const r = await api<{ token: string }>("/api/auth/login", { method: "POST", body: { email, password: password || undefined } });
  startSession(r.token);
}

export async function signOut(): Promise<void> {
  try {
    if (window.localStorage.getItem(SESSION_KEY)) await api("/api/auth/logout", { method: "POST" });
  } finally {
    setToken(null);
  }
}

function startSession(token: string): void {
  setToken(token);
  window.localStorage.setItem(SESSION_KEY, "1");
}

export interface GitHubStatus {
  gh_available: boolean;
  device_flow: boolean;
  pat_guide_url: string;
}

export type GitHubLogin =
  | { token: string; name: string }
  | { device_id: string; user_code: string; verification_uri: string; interval: number }
  | { need_pat: true; pat_guide_url: string };

/** One click: device flow when Pro-Dox has a client id, else the gh CLI; otherwise the caller asks for a token. */
export async function gitHubLogin(token?: string): Promise<GitHubLogin> {
  const r = await api<GitHubLogin>("/api/github/login", { method: "POST", body: token ? { method: "pat", token } : { method: "auto" } });
  if ("token" in r) startSession(r.token);
  return r;
}

export async function gitHubPoll(deviceId: string): Promise<{ pending: true; interval: number } | { token: string; name: string }> {
  const r = await api<{ pending: true; interval: number } | { token: string; name: string }>("/api/github/login/poll", { method: "POST", body: { device_id: deviceId } });
  if ("token" in r) startSession(r.token);
  return r;
}

export interface RepoCard {
  full_name: string;
  name: string;
  description: string | null;
  language: string | null;
  private: boolean;
  updated_at: string | null;
  default_branch: string;
  project_id: string | null;
  docs_count: number | null;
}

export interface FormatCard {
  key: string;
  name: string;
  what: string;
  how_to_read: string;
  advantage: string;
  disadvantage: string;
  example: string;
  changeable: boolean;
}

export interface Job {
  id: string;
  state: string;
  error: string | null;
}

/** Poll a background job until it finishes; rejects with its error. */
export async function waitForJob(projectId: string, jobId: string, timeoutMs = 300_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await api<Job>(`/api/projects/${projectId}/jobs/${jobId}`);
    if (job.state === "done") return;
    if (job.state === "failed") throw new ApiError(500, "JOB_FAILED", job.error ?? "the job failed");
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new ApiError(504, "TIMEOUT", "this is taking too long; try again");
}

/** Search several projects at once and merge the hits by score. Projects that fail are skipped. */
export async function searchProjects(projects: Project[], query: string, k = 8, branch?: string): Promise<ProjectHit[]> {
  const q = encodeURIComponent(query);
  const per = await Promise.allSettled(
    projects.map((p) =>
      api<{ results: SearchHit[] }>(`/api/projects/${p.id}/search?q=${q}&k=${k}&branch=${encodeURIComponent(branch ?? p.default_branch)}`)
        .then((r) => r.results.map((h) => ({ ...h, project: p }))),
    ),
  );
  if (per.length > 0 && per.every((r) => r.status === "rejected")) throw (per[0] as PromiseRejectedResult).reason;
  return per.flatMap((r) => (r.status === "fulfilled" ? r.value : [])).sort((a, b) => b.score - a.score).slice(0, k);
}

/** Breadcrumb for a hit: "Title > Section > Sub". */
export function hitPath(hit: SearchHit): string[] {
  const path = hit.heading_path ?? (hit.heading ? hit.heading.split(" > ") : []);
  return path[0] === hit.title ? path : [hit.title, ...path];
}

export function docHref(projectId: string, docId: string, branch?: string, anchor?: string): string {
  const q = new URLSearchParams({ ...(branch ? { branch } : {}), doc: docId });
  return `/p/${projectId}?${q.toString()}${anchor ? `#${anchor}` : ""}`;
}

export interface AskResult {
  answer: string;
  mode: string;
  citations: { n: number; doc_id: string; title: string; status: string }[];
}

export const TYPE_LABELS: Record<string, string> = {
  prd: "Product", requirement: "Requirements", architecture: "Architecture", adr: "Decisions", api: "API",
  "data-model": "Data model", conventions: "Conventions", glossary: "Glossary", "test-spec": "Tests", module: "Modules",
  runbook: "Runbooks", threat: "Threats", risk: "Risks", hazard: "Hazards", "safety-case": "Safety case", guide: "Guides", "task-spec": "Tasks",
};

// Mirrors server/prodox/schema.py so the reader offers only transitions the server accepts.
export const TRANSITIONS: Record<string, { to: string; label: string }[]> = {
  draft: [{ to: "in_review", label: "Ask for review" }],
  in_review: [{ to: "approved", label: "Approve" }, { to: "draft", label: "Back to draft" }],
  approved: [{ to: "superseded", label: "Mark as replaced" }, { to: "deprecated", label: "Mark as no longer used" }],
};
