import { ApiError } from "./api";

/** Plain-language names for lifecycle and trust words, with a one-line explanation for the tooltip. */
export const STATUS: Record<string, { label: string; hint: string; tone: Tone }> = {
  approved: { label: "Approved", hint: "Checked by a person and safe to rely on.", tone: "success" },
  in_review: { label: "Waiting for review", hint: "Someone has asked a reviewer to check this.", tone: "info" },
  draft: { label: "Draft", hint: "Still being written. Not checked yet.", tone: "neutral" },
  agent_proposed: { label: "Suggested by an AI agent", hint: "An AI assistant wrote this. A person has not checked it yet.", tone: "agent" },
  unverified: { label: "Not yet checked", hint: "Created automatically from code. A person has not checked it yet.", tone: "warning" },
  superseded: { label: "Replaced by a newer version", hint: "Kept for history. Read the newer document instead.", tone: "neutral" },
  deprecated: { label: "No longer used", hint: "Kept for history. It no longer describes how things work.", tone: "neutral" },
  stale: { label: "May be out of date", hint: "The code this page describes changed after the page was last updated.", tone: "danger" },
  rejected: { label: "Not accepted", hint: "A reviewer decided not to use this.", tone: "neutral" },
};

export type Tone = "success" | "info" | "neutral" | "agent" | "warning" | "danger";

export function statusLabel(status: string): string {
  return STATUS[status]?.label ?? status.replace(/_/g, " ");
}

export const LABELS = {
  branch: "Version",
  rationale: "What did you change and why?",
  editor: "Document text",
};

/** Document types people can create from the reader, with what each is for. */
export const CREATE_TYPES: { type: string; prefix: string; folder: string; name: string; description: string }[] = [
  { type: "guide", prefix: "GUIDE", folder: "guides", name: "Guide", description: "Explain how to do something, step by step." },
  { type: "requirement", prefix: "REQ", folder: "requirements", name: "Requirement", description: "Something the product must do, and how we check it." },
  { type: "adr", prefix: "ADR", folder: "adr", name: "Decision", description: "A choice the team made, and why." },
  { type: "runbook", prefix: "RB", folder: "runbooks", name: "Runbook", description: "What to do when something goes wrong." },
  { type: "architecture", prefix: "ARC", folder: "architecture", name: "Architecture", description: "How the parts of the system fit together." },
];

/** A readable name from an email when the server has no display name: "rita@acme.test" -> "Rita". */
export function displayName(nameOrEmail: string | null | undefined): string {
  if (!nameOrEmail) return "Someone";
  if (nameOrEmail.startsWith("agent:")) return `AI agent (${nameOrEmail.slice(6)})`;
  const base = nameOrEmail.split("@")[0].replace(/[._-]+/g, " ").trim();
  return base.replace(/\b\w/g, (c) => c.toUpperCase()) || nameOrEmail;
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of UNITS) if (Math.abs(seconds) >= size) return fmt.format(Math.round(seconds / size), unit);
  return "just now";
}

const ERROR_TEXT: Record<string, string> = {
  UNAUTHENTICATED: "Your session has ended. Please sign in again.",
  FORBIDDEN: "You don't have permission to do that here. Ask a project owner for access.",
  NOT_FOUND: "We couldn't find that. It may have been moved or removed.",
  CONFLICT: "Someone else changed this at the same time. Reload and try again.",
  DUPLICATE: "That already exists.",
  RATE_LIMITED: "Too many requests at once. Wait a moment and try again.",
};

// The document checker's messages (server/prodox/schema.py) in plain words.
const LINT_TEXT: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^vague word '(.+)'$/, (m) => `“${m[1]}” is too vague. Say exactly what you mean, with a number if you can.`],
  [/^requirement must use 'shall' or 'must'$/, () => "Say what the product must do using “shall” or “must”, for example “The app shall …”."],
  [/^no acceptance criteria$/, () => "Add how we check it's done."],
  [/^no number or unit/, () => "Add a number someone can check, for example “within 2 seconds” or “at most 3 tries”."],
];

function plainInputError(message: string): string {
  return message.split("; ").map((part) => {
    for (const [re, say] of LINT_TEXT) {
      const m = re.exec(part);
      if (m) return say(m);
    }
    return part;
  }).join(" ");
}

/** Plain text for an error: input problems in plain words, a friendly sentence otherwise. */
export function friendlyError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "INVALID_INPUT") return plainInputError(e.message);
    if (e.code === "UNAUTHENTICATED" && e.message === "Wrong email or password") return e.message;
    if (e.code === "RATE_LIMITED" && e.message.startsWith("Too many")) return e.message;
    return ERROR_TEXT[e.code] ?? e.message;
  }
  if (e instanceof TypeError) return "Can't reach the Pro-Dox server. Check that it is running, then try again.";
  return e instanceof Error ? e.message : "Something unexpected happened.";
}

/** GitHub-style heading anchor; mirrors `search.slug` on the server so search hits deep-link to sections. */
export function anchorOf(heading: string): string {
  return heading.toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, "").trim().replace(/ /g, "-");
}

/** Plain-language steps for making a GitHub token when one-click sign-in isn't available. */
export const PAT_STEPS = [
  "Open the GitHub token page (the button below) and sign in to GitHub.",
  "Give the token a name like “Pro-Dox”. Under “Resource owner” pick the account or organisation whose repos you want — the token only sees that owner’s repos.",
  "Under “Repository access” choose the repos. Under “Permissions” set Contents and Pull requests to “Read and write” (Metadata stays “Read”).",
  "Click “Generate token”, copy it, and paste it here.",
];

export const GITHUB_LABELS = {
  signIn: "Sign in with GitHub",
  withoutGitHub: "Use without GitHub",
  preparing: "Getting your repo ready...",
  publish: "Publish to GitHub",
  publishFolder: "Send to the folder's repository",
  madeByProdox: "Made by Pro-Dox",
};
