"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ShellData } from "@/components/ProjectShell";
import { type DocTask, type Handoff, listHandoffs } from "@/lib/api";
import { displayName } from "@/lib/labels";
import { workspaceHref } from "@/lib/workspace";
import { CouldNotLoad, Days, When } from "./ActivityFeed";

function Points({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="text-sm font-semibold">{label}</p>
      <ul className="list-disc pl-5">{items.map((text, i) => <li key={i} className="break-words">{text}</li>)}</ul>
    </div>
  );
}

function Note({ handoff: h }: { handoff: Handoff }) {
  return (
    <li className="space-y-2 border-l-4 pl-3">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span>Note left by <strong className="font-semibold">{displayName(h.actor)}</strong></span><When iso={h.created_at} />
      </p>
      <p className="break-words">{h.summary}</p>
      <Points label="Done" items={h.done} />
      <Points label="Next" items={h.next_steps} />
    </li>
  );
}

function Task({ data, task, notes }: { data: ShellData; task: DocTask; notes: Handoff[] }) {
  const { project, docs, branch } = data;
  const other = branch === project.default_branch ? null : branch;
  const about = [...new Set([...(task.doc_id ? [task.doc_id] : []), ...task.requirement_ids])].flatMap((id) => docs.find((d) => d.doc_id === id) ?? []);
  return (
    <li className="event-row space-y-2 border-t px-4 py-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4">
        <p className="text-h3 break-words">{task.title}</p>
        <When iso={task.created_at} />
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <span>{task.lease_active && task.holder ? `${displayName(task.holder)} is working on it` : "Open"}</span>
        {about.map((d) => <Link key={d.doc_id} data-post-link href={workspaceHref(project.id, { c: "tasks", doc: d.doc_id, branch: other })} className="link">{d.title}</Link>)}
      </p>
      {notes.length > 0 && <ol className="space-y-3 pt-1">{notes.map((h) => <Note key={h.id} handoff={h} />)}</ol>}
    </li>
  );
}

/** Work that is open or taken, with the notes agents left on it. */
export function TaskFeed(data: ShellData) {
  const { project, activity } = data;
  const [notes, setNotes] = useState<Handoff[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    listHandoffs(project.id).then((r) => { if (live) setNotes(r); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [project.id, attempt]);

  return (
    <>
      {activity.failed.includes("tasks") && <CouldNotLoad what="tasks" retry={activity.retry} />}
      {failed && <CouldNotLoad what="the notes agents left" retry={() => setAttempt((n) => n + 1)} />}
      <Days items={activity.tasks} at={(t) => t.created_at}>
        {(t) => <Task key={t.id} data={data} task={t} notes={notes.filter((h) => h.task_id === t.id)} />}
      </Days>
    </>
  );
}
