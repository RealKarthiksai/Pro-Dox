"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { type AgentConnection, type BranchInfo, type DocTask, listBranches, listProposals, listTasks, type ProposalSummary } from "@/lib/api";
import { agentConnections } from "@/lib/brain";
import type { Activity, ActivityEvent, ActivitySource } from "@/lib/workspace";

interface Records { proposals: ProposalSummary[]; tasks: DocTask[]; connections: AgentConnection[]; copies: BranchInfo[] }
interface Loaded { key: string; records: Records; failed: ActivitySource[] }

const EMPTY: Records = { proposals: [], tasks: [], connections: [], copies: [] };
const byTime = (a: { created_at: string }, b: { created_at: string }) => Date.parse(b.created_at) - Date.parse(a.created_at);

/** One row per record the server keeps: each change, each key made, each key's last use, each copy of a version. */
function eventsOf({ proposals, connections, copies }: Records): ActivityEvent[] {
  const events: ActivityEvent[] = [
    ...proposals.map((proposal): ActivityEvent => ({ id: `change:${proposal.id}`, at: proposal.created_at, kind: "proposal", proposal })),
    ...connections.map((connection): ActivityEvent => ({ id: `key:${connection.token_id}`, at: connection.created_at, kind: "key", connection })),
    ...connections.flatMap((connection): ActivityEvent[] =>
      (connection.last_used_at ? [{ id: `used:${connection.token_id}`, at: connection.last_used_at, kind: "used", connection }] : [])),
    ...copies.flatMap((branch): ActivityEvent[] =>
      (branch.synced_at ? [{ id: `copied:${branch.branch}`, at: branch.synced_at, kind: "copied", branch }] : [])),
  ];
  return events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** What happened in a project. `view` changes when the page shows something else; the records are then read again. */
export function useActivity(projectId: string | null, view: string): Activity & { branches: BranchInfo[] } {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (projectId === null) return;
    let live = true;
    void Promise.allSettled([
      listProposals(projectId), listTasks(projectId), agentConnections(projectId).then((r) => r.connections), listBranches(projectId),
    ]).then(([proposals, tasks, connections, copies]) => {
      if (!live) return;
      const results = { proposals, tasks, connections, copies };
      setLoaded((before) => {
        // A source that fails later keeps what it said before.
        const kept = before?.key === projectId ? before.records : EMPTY;
        const or = <T,>(r: PromiseSettledResult<T>, fallback: T): T => (r.status === "fulfilled" ? r.value : fallback);
        return {
          key: projectId,
          records: {
            proposals: or(proposals, kept.proposals), tasks: or(tasks, kept.tasks),
            connections: or(connections, kept.connections), copies: or(copies, kept.copies),
          },
          failed: (Object.keys(results) as ActivitySource[]).filter((s) => results[s].status === "rejected"),
        };
      });
    });
    return () => { live = false; };
  }, [projectId, view, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const current = loaded !== null && loaded.key === projectId ? loaded : null;
  return useMemo(() => {
    const records = current?.records ?? EMPTY;
    return {
      loading: current === null,
      failed: current?.failed ?? [],
      events: eventsOf(records),
      proposals: records.proposals,
      tasks: records.tasks.filter((t) => t.state === "open" || t.state === "claimed").sort(byTime),
      connections: records.connections,
      branches: records.copies,
      retry,
    };
  }, [current, retry]);
}
