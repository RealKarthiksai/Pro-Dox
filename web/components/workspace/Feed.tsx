"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { LensList } from "@/components/home/LensList";
import type { ShellData } from "@/components/ProjectShell";
import { LoadingState } from "@/components/States";
import { listDecisions, type GraphNode, type ProjectGraph } from "@/lib/api";
import { computeLenses, LENS_NAMES, type LensKey } from "@/lib/lenses";
import { orderPosts, type Channel, type WorkspaceParams } from "@/lib/workspace";
import { PostList } from "./PostList";
import { Results } from "./Results";
import { StartHere } from "./StartHere";

/** What every part of the feed needs. */
export interface FeedData extends ShellData {
  channel: Channel;
  /** The doc open in the thread. */
  target: string | null;
  graph: ProjectGraph | null;
  nodes: Map<string, GraphNode>;
  maxTokens: number;
  /** An address in this workspace, on the version that is open. */
  to: (p: WorkspaceParams) => string;
  /** Opens a doc beside what is listed now. */
  hrefOf: (docId: string, anchor?: string) => string;
}

const SKELETONS = [0, 1, 2, 3, 4];

export function PostSkeletons() {
  return (
    <div role="status">
      <span className="sr-only">Loading posts</span>
      {SKELETONS.map((i) => (
        <div key={i} aria-hidden="true" className="flex h-[136px] gap-3 border-t px-2 py-4 first:border-t-0">
          <span className="size-10 shrink-0 rounded-full bg-muted" />
          <span className="flex-1 space-y-3"><span className="block h-5 w-1/2 rounded-full bg-muted" /><span className="block h-4 w-4/5 rounded-full bg-muted" /><span className="block h-4 w-2/3 rounded-full bg-muted" /></span>
        </div>
      ))}
    </div>
  );
}

/** One sentence about a channel; every number in it is counted from what is loaded. */
function aboutChannel({ channel, nodes, docs, project }: FeedData): string {
  switch (channel.kind) {
    case "start": return "What to read first.";
    case "readmes": return "Every README, by folder.";
    case "agents": {
      const tokens = channel.docIds.reduce((sum, id) => sum + (nodes.get(id)?.tokens ?? 0), 0);
      if (channel.docIds.length === 0) return "No instruction files yet. An AI assistant is connected to this project.";
      return tokens > 0 ? `About ${tokens.toLocaleString("en")} tokens together. Many assistants load these at the start of a session.` : "Many assistants load these at the start of a session.";
    }
    case "folder": return channel.key === "d:*" ? `From ${channel.title}.` : `Docs in ${channel.title}.`;
    case "type": return `${channel.name} of ${project.name.split("/").pop()}.`;
    case "tasks": return "Open or being worked on, newest first.";
    case "activity": return "What people and AI agents changed here, newest first.";
    case "gen": return "Drafted from the code's structure. Check them before you rely on them.";
    case "all": return `All ${docs.length.toLocaleString("en")} docs, by folder.`;
  }
}

/** What was decided, for a channel of decisions. */
function useDecisions(projectId: string, branch: string, wanted: boolean): Map<string, string> | undefined {
  const [map, setMap] = useState<Map<string, string>>();
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    // Without them the excerpts are shown.
    listDecisions(projectId, branch).then((list) => { if (live) setMap(new Map(list.filter((d) => d.decision).map((d) => [d.doc_id, d.decision]))); }, () => undefined);
    return () => { live = false; };
  }, [projectId, branch, wanted]);
  return wanted ? map : undefined;
}

function ChannelPosts({ data }: { data: FeedData }) {
  const { docs, channel } = data;
  const items = useMemo(() => orderPosts(docs, channel), [docs, channel]);
  const summaries = useDecisions(data.project.id, data.branch, channel.key === "t:adr");
  if (items.length === 0) return <p className="px-2 py-6">Nothing here yet.</p>;
  return <PostList items={items} label={channel.name} data={data} summaries={summaries} />;
}

function LensPosts({ data, lens }: { data: FeedData; lens: LensKey }) {
  const { project, graph, queue, branch } = data;
  const found = useMemo(
    () => (graph ? computeLenses([{ project, graph }], new Map([[project.id, queue]])).find((l) => l.key === lens) : undefined),
    [project, graph, queue, lens],
  );
  const projects = useMemo(() => new Map([[project.id, project]]), [project]);
  if (!graph) return <PostSkeletons />;
  if (graph.branch !== branch) return <p className="px-2 py-6">This list is counted on {graph.branch}. Switch to that version to see it.</p>;
  return (
    // The pane is narrower than the page the list was made for, so its rows never sit side by side here.
    <div className="px-2 py-4 [&_ul]:grid-cols-1!">
      {found ? <LensList key={lens} lens={found} projects={projects} picked={null} /> : (
        <><h2 className="text-h2">{LENS_NAMES[lens]}</h2><p className="mt-2">Nothing here now.</p></>
      )}
    </div>
  );
}

interface Props {
  data: FeedData;
  lens: LensKey | null;
  q: string;
  as: "ask" | "find";
  /** Channels that list something other than docs. */
  special: ReactNode;
}

/** The middle pane: one channel's posts, or what was asked for instead. */
export function Feed({ data, lens, q, as, special }: Props) {
  const { project, channel, target, ready } = data;
  const name = <>{project.name}</>;
  const instead = Boolean(q || lens);
  const back = (
    <Link href={data.to({ c: channel.key, doc: target })} className="link inline-flex min-h-11 items-center gap-1.5 text-sm font-medium">
      <ArrowLeft aria-hidden="true" className="size-4" /> Back to {channel.name}
    </Link>
  );
  return (
    <div className="mx-auto w-full max-w-[760px] px-4 pb-6">
      {/* With a doc open, its title is the page's only level-1 heading. */}
      {target ? <p className="px-2 pt-5 text-sm font-semibold wrap-anywhere text-muted-foreground">{name}</p> : <h1 id="docs-title" className="px-2 pt-7 pb-1 text-d2 wrap-anywhere">{name}</h1>}
      <div className="sticky top-0 z-10 flex min-h-16 flex-col justify-center border-b bg-card px-2 py-2">
        {instead ? back : (
          <>
            <h2 className="flex items-baseline gap-2 text-h2"><span className="min-w-0 wrap-anywhere" title={channel.title}>{channel.name}</span> {channel.count > 0 && <span className="font-mono text-sm font-normal tracking-normal text-muted-foreground tabular-nums">{channel.count.toLocaleString("en")}</span>}</h2>
            <p className="text-sm text-muted-foreground">{aboutChannel(data)}</p>
          </>
        )}
      </div>
      {!ready ? <PostSkeletons />
        : q ? <Results data={data} q={q} as={as} />
        : lens ? <LensPosts data={data} lens={lens} />
        : channel.kind === "start" ? <StartHere data={data} />
        : special ?? <ChannelPosts data={data} />}
    </div>
  );
}
