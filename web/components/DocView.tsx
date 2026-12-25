"use client";

import { Bot, ChevronRight, Info, PencilLine, ShieldAlert, TriangleAlert } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { createElement, memo, ReactNode, useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, DocDetail, TRANSITIONS, TYPE_LABELS } from "@/lib/api";
import { recallProject, useGraph } from "@/lib/brain";
import type { SavedProposal } from "@/lib/collab";
import { anchorOf, displayName, friendlyError, statusLabel, timeAgo } from "@/lib/labels";
import { workspaceHref } from "@/lib/workspace";
import { CopyText } from "./repo/CopyText";
import { SectionList } from "./repo/DocToc";
import { LinkedDocs, SameTextNotice } from "./repo/LinkedDocs";
import { StatusPill } from "./StatusPill";
import { docLinkComponents } from "./workspace/docLinkComponents";

// CodeMirror and the Yjs socket only run in the browser.
const LiveEditor = dynamic(() => import("./LiveEditor").then((m) => m.LiveEditor), { ssr: false });

const TRUST_NOTICES: Record<string, { icon: ReactNode; text: string }> = {
  unverified: { icon: <Info />, text: "This page was created automatically from the code. A person hasn't checked it yet." },
  agent_proposed: { icon: <Bot />, text: "An AI agent wrote this page. A person hasn't checked it yet." },
  agent: { icon: <Bot />, text: "An AI agent wrote this page. This project publishes AI changes without a review." },
  generated: { icon: <Info />, text: "This page was created automatically from the code and published without a review." },
};

// Replaced and no-longer-used are final: there is no way back.
const IRREVERSIBLE = new Set(["superseded", "deprecated"]);

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node) return textOf((node as { props: { children?: ReactNode } }).props.children);
  return "";
}

/** The section a link asked for. Jumping around inside the open doc is not a citation, so it takes the mark away. */
function useCited(): string | null {
  const [cited, setCited] = useState<string | null>(null);
  useEffect(() => {
    setCited(decodeURIComponent(window.location.hash.slice(1)) || null);
    const clear = () => setCited(null);
    window.addEventListener("hashchange", clear);
    return () => window.removeEventListener("hashchange", clear);
  }, []);
  return cited;
}

const PLUGINS = [remarkGfm];

/** The text itself; memoised so that nothing around it makes a long doc render again. */
const Prose = memo(function Prose({ body, cited, links }: { body: string; cited: string | null; links: Pick<Components, "a"> }) {
  const heading = (tag: "h2" | "h3" | "h4" | "h5" | "h6") =>
    function Heading({ children }: { children?: ReactNode }) {
      const id = anchorOf(textOf(children));
      return createElement(tag, { id, "data-cited": id === cited || undefined }, children);
    };
  const components: Components = {
    h2: heading("h2"), h3: heading("h3"), h4: heading("h4"), h5: heading("h5"), h6: heading("h6"),
    ...links,
    // Wide code and tables scroll inside their own box, by keyboard too, instead of pushing a narrow pane sideways.
    pre: ({ children }) => <pre role="group" aria-label="Code" tabIndex={0}>{children}</pre>,
    table: ({ children }) => <div role="group" aria-label="Table" tabIndex={0} className="overflow-x-auto"><table>{children}</table></div>,
  };
  return (
    <div className="prose mt-8 break-words">
      <ReactMarkdown remarkPlugins={PLUGINS} components={components}>{body}</ReactMarkdown>
    </div>
  );
});

/** What saving does, in one line, so that nobody has to fear the button. */
function savingNote(projectId: string, plain: boolean, reviewRequired: boolean): string {
  if (reviewRequired) return "A reviewer checks it before it goes live.";
  if (!plain) return "Goes live as soon as you send it.";
  return `Saving keeps it on this computer. Publish sends it to ${recallProject(projectId)?.github_repo === null ? "the folder's repository" : "GitHub"}.`;
}

interface Props {
  projectId: string;
  projectName: string;
  doc: DocDetail;
  canPropose: boolean;
  canTransition: boolean;
  onChanged: () => void;
  /** A plain-Markdown repo doc: file path instead of ids, types and owners; simple Edit / Save. */
  plain?: boolean;
  reviewRequired?: boolean;
}

export function DocView({ projectId, projectName, doc, canPropose, canTransition: canTransitionProp, onChanged, plain = false, reviewRequired = true }: Props) {
  const canTransition = canTransitionProp && !plain;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<{ to: string; label: string } | null>(null);
  const [sent, setSent] = useState<SavedProposal | null>(null);
  const trust = TRUST_NOTICES[doc.trust];
  const cited = useCited();
  const params = useSearchParams();
  const editAsked = params.get("edit") === "1";
  const channel = params.get("c");
  const version = params.get("branch");
  const graph = useGraph(projectId);
  const links = useMemo(() => docLinkComponents({
    fromPath: doc.path, nodes: graph?.nodes ?? null, githubRepo: recallProject(projectId)?.github_repo, branch: doc.branch,
    // Stays in the channel that is open.
    hrefOf: (docId, anchor) => workspaceHref(projectId, { doc: docId, c: channel, branch: version, anchor }),
  }), [doc.path, doc.branch, graph, projectId, version, channel]);

  useEffect(() => {
    if (!editAsked) return;
    if (canPropose) setEditing(true);
    // The request is used up: a reload, or the new version after saving, shows the text.
    const url = new URL(window.location.href);
    url.searchParams.delete("edit");
    window.history.replaceState(null, "", url);
  }, [editAsked, canPropose]);

  const proposed = (r: SavedProposal) => {
    setEditing(false);
    if (r.auto_approved) {
      // Published straight away (the project doesn't require review): reload to show the new version.
      toast.success(plain ? "Saved" : "Saved. It's live now.");
      onChanged();
      return;
    }
    setSent(r);
    toast.success("Thanks! Your change was sent for review.");
  };

  const transition = async (to: string) => {
    setBusy(true);
    try {
      await api(`/api/projects/${projectId}/docs/${encodeURIComponent(doc.doc_id)}/transition`, { method: "POST", body: { to, branch: doc.branch } });
      toast.success(`Done. This page is now “${statusLabel(to)}”.`);
      onChanged();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article>
      <Dialog open={confirming !== null} onOpenChange={(open) => { if (!open) setConfirming(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirming?.label}?</DialogTitle>
            <DialogDescription>
              “{doc.title}” will show as {confirming ? statusLabel(confirming.to) : ""}. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" autoFocus onClick={() => setConfirming(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { const to = confirming!.to; setConfirming(null); void transition(to); }}>Yes, {confirming?.label.toLowerCase()}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {!plain && (
        <nav aria-label="Breadcrumb" className="mb-4 text-sm text-muted-foreground">
          <ol className="flex flex-wrap items-center gap-1">
            <li><Link href={`/p/${projectId}`} className="text-muted-foreground hover:text-foreground">{projectName}</Link></li>
            <li aria-hidden="true"><ChevronRight className="size-3.5" /></li>
            <li>{TYPE_LABELS[doc.type] ?? doc.type}</li>
            <li aria-hidden="true"><ChevronRight className="size-3.5" /></li>
            <li aria-current="page" className="text-foreground">{doc.title}</li>
          </ol>
        </nav>
      )}

      <header className="space-y-3">
        <h1 className="doc-title text-d2 [overflow-wrap:anywhere]">{doc.title}</h1>
        <div className="doc-meta flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
          {plain ? (
            <span className="font-mono text-xs break-all">{doc.path}</span>
          ) : (
            <>
              <StatusPill status={doc.status} />
              {doc.stale && <StatusPill status="stale" />}
              <span className="font-mono text-xs">{doc.doc_id}</span>
              <span>Owner: {doc.owner ? displayName(doc.owner) : "nobody yet"}</span>
              <span>Version {doc.version}</span>
            </>
          )}
          <span title={new Date(doc.updated_at).toLocaleString()}>{plain ? "Copied here" : "Updated"} {timeAgo(doc.updated_at)}</span>
          {doc.pr_ref && !plain && <span className="chip rounded-full bg-muted px-2.5 py-0.5 text-xs break-all">{doc.pr_ref}</span>}
        </div>
        {trust && (
          <Alert className="[&>svg]:text-agent">
            {trust.icon}
            <AlertDescription>{trust.text}</AlertDescription>
          </Alert>
        )}
        {doc.stale && (
          <Alert>
            <TriangleAlert className="text-warning" />
            <AlertDescription>The code this page describes changed after the page was last updated. Some details may be out of date.</AlertDescription>
          </Alert>
        )}
        {doc.flags.includes("suspicious") && (
          <Alert>
            <ShieldAlert className="text-destructive" />
            <AlertDescription>Part of this page looks like hidden instructions for an AI assistant, so AI assistants don&apos;t see it.</AlertDescription>
          </Alert>
        )}
        <SameTextNotice projectId={projectId} doc={doc} />
      </header>

      {sent && (
        <p role="status" data-proposal-id={sent.id} className="mt-4 rounded-lg bg-info-soft px-4 py-3 text-sm text-info">
          Your change was sent for review. A reviewer will check it before it goes live.
          {sent.warnings.length > 0 && <> Things to look at: {sent.warnings.join("; ")}.</>}
        </p>
      )}

      {editing ? (
        <LiveEditor projectId={projectId} docId={doc.doc_id} branch={doc.branch} onProposed={proposed} onClose={() => setEditing(false)}
          original={doc.raw} note={savingNote(projectId, plain, reviewRequired)} saveLabel={reviewRequired ? undefined : plain ? "Save" : "Send"} />
      ) : (
        <>
          {(canPropose || canTransition) && (
            <div className="mt-5 flex flex-wrap gap-2">
              {canPropose && <Button onClick={() => setEditing(true)}><PencilLine aria-hidden="true" />{plain ? "Edit" : "Suggest an edit"}</Button>}
              {canTransition && (TRANSITIONS[doc.status] ?? []).map((t) => (
                <Button key={t.to} variant="outline" disabled={busy} onClick={() => (IRREVERSIBLE.has(t.to) ? setConfirming(t) : transition(t.to))}>{t.label}</Button>
              ))}
            </div>
          )}
          <SectionList body={doc.body} path={doc.path} />
          <Prose body={doc.body} cited={cited} links={links} />
        </>
      )}

      <LinkedDocs projectId={projectId} doc={doc} />

      {doc.code_links.length > 0 && (
        <section className="mt-12">
          <h2 className="mb-3 text-h3">Related code</h2>
          <ul className="border-t text-sm">
            {doc.code_links.map((c) => (
              <li key={c.target} className="flex items-center gap-3 border-b py-1">
                <span className="min-w-0 flex-1 break-words">
                  <code className="font-mono">{c.path}</code>
                  {c.symbol && <> · <code className="font-mono">{c.symbol}</code></>}
                  {c.lines && <span className="text-muted-foreground"> · lines {c.lines[0]}–{c.lines[1]}</span>}
                </span>
                <CopyText text={c.path} label={`Copy the path ${c.path}`} icon />
              </li>
            ))}
          </ul>
        </section>
      )}

      {doc.history.length > 0 && (
        <details className="group mt-12">
          <summary className="mb-3 flex cursor-pointer list-none items-center gap-2 text-h3 [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
            History ({doc.history.length})
          </summary>
          <ul className="border-t text-sm">
            {doc.history.map((h, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-2 border-b py-3">
                <span>
                  {h.version === 1 ? "Created" : "Edited"} by {h.actor_type === "agent" ? `an AI agent${h.model ? ` (${h.model})` : ""}` : displayName(h.actor)}
                  {h.note ? ` · ${h.note}` : ""}
                </span>
                <time dateTime={h.created_at} title={new Date(h.created_at).toLocaleString()} className="text-muted-foreground">{timeAgo(h.created_at)}</time>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
