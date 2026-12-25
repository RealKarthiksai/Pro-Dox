"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import { NewDocForm, PlainNewDocForm } from "@/components/NewDocForm";
import type { ShellData } from "@/components/ProjectShell";
import { useGraph } from "@/lib/brain";
import { LENS_NAMES, type LensKey } from "@/lib/lenses";
import { usePageTitle } from "@/lib/title";
import { cn } from "@/lib/utils";
import { activeChannel, workspaceHref, type WorkspaceParams } from "@/lib/workspace";
import { Composer } from "./Composer";
import { ActivityFeed } from "./ActivityFeed";
import { Feed, type FeedData } from "./Feed";
import { TaskFeed } from "./TaskFeed";
import { Thread } from "./Thread";

const TWO_PANES = "(min-width: 1024px)";
const PANE = "min-h-0 min-w-0 overflow-clip bg-card lg:rounded-[28px]";
const SCROLL = "min-h-0 flex-1 overflow-y-auto overscroll-contain outline-offset-[-3px]!";

function useTwoPanes(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(TWO_PANES);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia(TWO_PANES).matches,
    () => false,
  );
}

const inEditable = (el: Element) => el.closest("input, textarea, select, [contenteditable='true'], .cm-editor, [role='dialog'], [role='alertdialog']") !== null;
const postLinks = () => [...document.querySelectorAll<HTMLElement>("#posts-pane [data-post]")];
const focusPost = (docId: string): boolean => {
  const link = postLinks().find((l) => l.dataset.post === docId);
  link?.focus();
  return link !== undefined;
};
const focusComposer = () => document.getElementById("composer")?.focus();

/** No doc open: the page is called after the project. */
function ProjectTitle({ name }: { name: string }) {
  usePageTitle(name);
  return null;
}

/** A project's page: one channel of posts, the open doc beside it, and one box at the bottom. */
export function Workspace(shell: ShellData) {
  const { project, docs, branch, currentDoc, channels, me } = shell;
  const router = useRouter();
  const params = useSearchParams();
  const twoPanes = useTwoPanes();
  const graph = useGraph(project.id);

  const plain = project.doc_scope === "all";
  const creating = params.get("new") === "1";
  const c = params.get("c");
  const lensAsked = params.get("lens");
  const lens = lensAsked !== null && lensAsked in LENS_NAMES ? (lensAsked as LensKey) : null;
  const q = params.get("q")?.trim() ?? "";
  const as = params.get("as") === "find" ? "find" : "ask";
  const version = params.get("branch");
  const channel = activeChannel(channels, c, currentDoc);

  // A documentation project opens on its first doc where there is room for it; a repo opens on its README post.
  const opensOn = !plain && twoPanes && c === null && !lens && !q ? docs[0]?.doc_id ?? null : null;
  const target = creating ? null : currentDoc ?? opensOn;
  const wide = params.get("wide") === "1" && target !== null && twoPanes;
  const showFeed = !creating && (target === null || (twoPanes && !wide));

  const to = useCallback((p: WorkspaceParams) => workspaceHref(project.id, { branch: version, ...p }), [project.id, version]);
  const key = channel?.key ?? null;
  // What is listed stays listed while docs open and close beside it.
  const listing = useMemo<WorkspaceParams>(() => ({ c: key, lens: q ? null : lens, q: q || null, as: q ? as : null }), [key, lens, q, as]);
  const hrefOf = useCallback((docId: string, anchor?: string) => to({ ...listing, doc: docId, anchor }), [to, listing]);
  const closeHref = to(listing);

  const nodes = useMemo(() => new Map((graph?.branch === branch ? graph.nodes : []).map((n) => [n.doc_id, n])), [graph, branch]);
  const maxTokens = useMemo(() => Math.max(1, ...[...nodes.values()].map((n) => n.tokens)), [nodes]);

  // A closed doc hands focus back to its post, however it was closed, unless the person has moved it elsewhere.
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    const closed = lastOpen.current;
    lastOpen.current = target;
    if (target !== null || closed === null || creating) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.isConnected && active.id !== "main") return;
    if (!focusPost(closed)) focusComposer();
  }, [target, creating]);

  if (creating) {
    return (
      <div className={cn(PANE, "h-full overflow-x-clip overflow-y-auto")} tabIndex={0} role="region" aria-label="New doc form">
        <ProjectTitle name={project.name} />
        <div className="mx-auto max-w-[48rem] px-4 py-8 pb-24 md:px-8">
          {plain && (project.default_format ?? "plain") === "plain"
            ? <PlainNewDocForm key={branch} projectId={project.id} branch={branch} takenIds={docs.map((d) => d.doc_id)} />
            : <NewDocForm key={branch} projectId={project.id} branch={branch} owner={me.actor} takenIds={docs.map((d) => d.doc_id)} reviewRequired={Boolean(project.require_human_approval)} />}
        </div>
      </div>
    );
  }

  const close = () => router.push(closeHref);
  const data: FeedData = { ...shell, channel, target, graph, nodes, maxTokens, to, hrefOf };
  const special = channel.kind === "activity" ? <ActivityFeed {...shell} /> : channel.kind === "tasks" ? <TaskFeed {...shell} /> : null;

  /** Keys that belong to this page; never ones a field, an editor, a dialog or a modifier wants. */
  const mine = (e: KeyboardEvent<HTMLElement>): HTMLElement | null => {
    const el = e.target as HTMLElement;
    // Dialogs are React children of the pane but live elsewhere in the page.
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !e.currentTarget.contains(el) || inEditable(el)) return null;
    if (e.key === "/") {
      const box = document.getElementById("composer");
      if (box) {
        e.preventDefault();
        box.focus();
      }
      return null;
    }
    return el;
  };

  const onFeedKey = (e: KeyboardEvent<HTMLElement>) => {
    const el = mine(e);
    if (!el) return;
    const onTitle = el.matches("[data-post]");
    const step = e.key === "j" || (onTitle && e.key === "ArrowDown") ? 1 : e.key === "k" || (onTitle && e.key === "ArrowUp") ? -1 : 0;
    if (step !== 0) {
      const links = postLinks();
      const here = links.findIndex((l) => l === el || l.closest("article, li")?.contains(el));
      const next = links[here < 0 ? 0 : here + step];
      if (next) {
        e.preventDefault();
        next.focus();
      }
    } else if (onTitle && e.key === "ArrowRight") {
      const pane = document.getElementById("document-pane");
      if (pane) {
        e.preventDefault();
        pane.focus();
      }
    } else if (e.key === "Escape") {
      if (q || lens) router.push(to({ c: key, doc: currentDoc }));
      else if (currentDoc) close();
    }
  };

  const onThreadKey = (e: KeyboardEvent<HTMLElement>) => {
    const el = mine(e);
    if (!el || target === null) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (opensOn && !currentDoc) focusPost(target);
      else {
        // Without this the focused part of the doc would keep focus until it is gone.
        close();
      }
    } else if (e.key === "ArrowLeft" && !el.closest("pre, [role='group']") && focusPost(target)) {
      e.preventDefault();
    }
  };

  return (
    <div
      className={cn(
        "grid h-full min-h-0 grid-rows-[minmax(0,1fr)] gap-2",
        showFeed && target !== null && "lg:grid-cols-[minmax(400px,1fr)_minmax(560px,1.2fr)] min-[1240px]:grid-cols-[minmax(400px,1fr)_clamp(560px,44vw,720px)]",
      )}
    >
      {target === null && <ProjectTitle name={project.name} />}
      {showFeed && (
        <div className={cn(PANE, "flex flex-col")}>
          <div id="posts-pane" role="region" aria-label="Posts" tabIndex={0} className={SCROLL} onKeyDown={onFeedKey}>
            <Feed data={data} lens={lens} q={q} as={as} special={special} />
          </div>
          <div className="mx-auto w-full max-w-[760px] min-h-[124px]">
            <Composer canWrite={Boolean(project.can?.propose)} to={to} keep={{ c: key, doc: twoPanes ? currentDoc : null }} q={q} as={as} />
          </div>
        </div>
      )}
      {target !== null && (
        <div className={cn(PANE, "flex flex-col")}>
          <div id="document-pane" role="region" aria-label="Document" tabIndex={0} className={cn(SCROLL, "relative")} onKeyDown={onThreadKey}>
            <Thread
              data={shell} target={target} backHref={closeHref} wide={wide} canWiden={twoPanes} takeFocus={!twoPanes}
              onClose={() => router.push(currentDoc ? closeHref : to({ c: "start" }))}
              onWide={() => router.replace(to({ ...listing, doc: target, wide: !wide }))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
