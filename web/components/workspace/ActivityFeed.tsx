"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { CLIENTS } from "@/components/connect/ClientPicker";
import type { ShellData } from "@/components/ProjectShell";
import { Button } from "@/components/ui/button";
import type { AgentConnection, ProposalSummary } from "@/lib/api";
import { displayName, timeAgo } from "@/lib/labels";
import { type ActivityEvent, type ActivitySource, workspaceHref } from "@/lib/workspace";

const SOURCE_NAMES: Record<ActivitySource, string> = {
  proposals: "suggestions", tasks: "tasks", connections: "connected agents", copies: "copies of the docs",
};
/** Who decided when the project lets changes through without a person. */
const AUTOMATIC = "policy:auto";

const clientName = (c: AgentConnection) => CLIENTS.find((x) => x.key === c.client && x.key !== "other")?.label ?? c.label;

function dayOf(iso: string): string {
  const day = new Date(iso);
  const now = new Date();
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(day).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long", ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

export function When({ iso }: { iso: string }) {
  return <time dateTime={iso} title={new Date(iso).toLocaleString()} className="text-[0.8125rem] whitespace-nowrap text-muted-foreground">{timeAgo(iso)}</time>;
}

/** Says what could not be read, so that a short list is not taken for the whole. */
export function CouldNotLoad({ what, retry }: { what: string; retry: () => void }) {
  return (
    <p role="status" className="mx-4 my-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-warning-soft px-4 py-2 text-warning">
      Couldn&apos;t load {what}.
      <Button variant="outline" size="sm" onClick={retry}>Try again</Button>
    </p>
  );
}

/** Rows under day headings, in the order given. */
export function Days<T>({ items, at, children }: { items: T[]; at: (item: T) => string; children: (item: T) => ReactNode }) {
  const days = new Map<string, T[]>();
  for (const item of items) {
    const day = dayOf(at(item));
    const list = days.get(day);
    if (list) list.push(item);
    else days.set(day, [item]);
  }
  return [...days].map(([day, list]) => (
    <section key={day} aria-label={day}>
      <h3 className="px-4 pt-6 pb-2 text-sm font-semibold">{day}</h3>
      <ol>{list.map(children)}</ol>
    </section>
  ));
}

function actorName(p: ProposalSummary): string {
  if (p.actor_type !== "agent") return displayName(p.actor);
  return p.model ? `AI agent (${p.model})` : displayName(`agent:${p.actor.replace(/^agent:/, "")}`);
}

function verb(p: ProposalSummary): string {
  if (p.decided_by === AUTOMATIC) return p.kind === "new" ? "wrote" : "saved a change to";
  return p.kind === "new" ? "suggested a new doc" : "suggested a change to";
}

function stateWords(p: ProposalSummary): string | null {
  if (p.state === "pending") return "Waiting for review";
  if (p.decided_by === AUTOMATIC) return null;
  const by = p.decided_by ? ` by ${displayName(p.decided_by)}` : "";
  return p.state === "approved" ? `Approved${by}` : p.state === "rejected" ? `Not accepted${by}` : null;
}

function Change({ data, proposal: p }: { data: ShellData; proposal: ProposalSummary }) {
  const { project, docs, branch } = data;
  const other = branch === project.default_branch ? null : branch;
  const doc = p.branch === branch ? docs.find((d) => d.doc_id === p.doc_id) : undefined;
  const state = stateWords(p);
  return (
    <>
      <p>
        <strong className="font-semibold">{actorName(p)}</strong> {verb(p)}{" "}
        {doc
          ? <Link data-post-link href={workspaceHref(project.id, { c: "activity", doc: doc.doc_id, branch: other })} className="link">{doc.title}</Link>
          : <span className="font-mono text-sm break-all">{p.path}</span>}
        {p.branch !== branch && <> in version {p.branch}</>}
      </p>
      {p.rationale && <blockquote className="border-l-4 pl-3 break-words text-muted-foreground">{p.rationale}</blockquote>}
      {state && (
        <p className="text-sm">
          {state}
          {p.state === "pending" && <>. <Link href={`/p/${project.id}/review${p.branch === project.default_branch ? "" : `?branch=${encodeURIComponent(p.branch)}`}`} className="link">Review now</Link></>}
        </p>
      )}
    </>
  );
}

function Words({ data, event }: { data: ShellData; event: ActivityEvent }) {
  const { project } = data;
  switch (event.kind) {
    case "proposal": return <Change data={data} proposal={event.proposal} />;
    case "key": return <p>Key made for <strong className="font-semibold">{clientName(event.connection)}</strong></p>;
    case "used": return (
      <p>
        <strong className="font-semibold">{clientName(event.connection)}</strong> last used{" "}
        {event.connection.last_tool ? <code className="font-mono text-sm">{event.connection.last_tool}</code> : "this project"}
      </p>
    );
    case "copied": return (
      <p>
        Docs copied from {project.github_repo ? "GitHub" : "the folder"}
        {event.branch.branch !== project.default_branch && <> (version {event.branch.branch})</>}
      </p>
    );
  }
}

/** Everything the server recorded about this project, newest first. Each row is one record. */
export function ActivityFeed(data: ShellData) {
  const { activity } = data;
  const failed = activity.failed.filter((f) => f !== "tasks"); // Tasks have their own channel.
  return (
    <>
      {failed.length > 0 && <CouldNotLoad what={failed.map((f) => SOURCE_NAMES[f]).join(" and ")} retry={activity.retry} />}
      <Days items={activity.events} at={(e) => e.at}>
        {(e) => (
          <li key={e.id} data-event={e.kind} className="event-row grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-t px-4 py-3">
            <div className="space-y-1"><Words data={data} event={e} /></div>
            <When iso={e.at} />
          </li>
        )}
      </Days>
    </>
  );
}
