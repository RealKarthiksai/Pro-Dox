"use client";

import { Cable, ExternalLink, FilePlus2, Inbox, Settings } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { LensGlyph } from "@/components/home/LensBar";
import type { ShellData } from "@/components/ProjectShell";
import type { Project } from "@/lib/api";
import { hueOf, useGraph } from "@/lib/brain";
import { LABELS } from "@/lib/labels";
import { computeLenses } from "@/lib/lenses";
import { activeChannel, shortName, workspaceHref } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import { GetLatest } from "./GetLatest";
import { RailRows } from "./RailSkeleton";

const MiniLobe = dynamic(() => import("@/components/brain/MiniLobe").then((m) => m.MiniLobe), { ssr: false });

const PROJECTS_SHOWN = 8;
/** How long the rail waits for the graph before it shows its lists without "Look at". */
const GRAPH_WAIT_MS = 1500;

/** True once the browser has nothing better to do. */
function useIdle(): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    // Safari has no requestIdleCallback.
    if (typeof window.requestIdleCallback !== "function") {
      const id = window.setTimeout(() => setIdle(true), 200);
      return () => window.clearTimeout(id);
    }
    const id = window.requestIdleCallback(() => setIdle(true), { timeout: 1500 });
    return () => window.cancelIdleCallback(id);
  }, []);
  return idle;
}

/** The up and down arrows move between the links of a list. */
function moveInList(e: KeyboardEvent<HTMLElement>) {
  const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (step === 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const links = [...e.currentTarget.querySelectorAll<HTMLElement>("a")];
  const at = links.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  links[at + step]?.focus();
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="pt-4" onKeyDown={moveInList}>
      <h3 id={id} className="px-2.5 pb-1 text-[0.8125rem] font-semibold">{label}</h3>
      {children}
    </section>
  );
}

function ProjectRow({ project, current, count, onNavigate }: { project: Project; current: boolean; count: number | null; onNavigate?: () => void }) {
  return (
    <li>
      <Link href={workspaceHref(project.id)} aria-current={current ? "true" : undefined} className="rail-row rail-project" title={project.name} onClick={onNavigate}>
        <span aria-hidden="true" className="size-3.5 shrink-0 rounded-full border-[1.5px] border-[#161711]" style={{ background: `var(--lobe-${hueOf(project.id)})` }} />
        <span className="line-clamp-2 min-w-0 break-words">{shortName(project)}</span>
        {count !== null && <span className="rail-count">{count}</span>}
      </Link>
    </li>
  );
}

/** A project's name, channels and tools on its own colour. `onNavigate` closes the drawer it may be in. */
export function Rail({ data, branches, onBranch, onNavigate }: {
  data: ShellData; branches: string[]; onBranch: (branch: string) => void; onNavigate?: () => void;
}) {
  const { project, docs, branch, currentDoc, me, channels, queue, activity, ready, relist } = data;
  const params = useSearchParams();
  const pathname = usePathname();
  const versionId = useId();
  const plain = project.doc_scope === "all";
  const other = branch === project.default_branch ? null : branch;
  const base = `/p/${project.id}`;
  const reading = pathname === base && params.get("new") !== "1";
  const lensKey = params.get("lens");
  const active = reading && !lensKey && !params.get("q") ? activeChannel(channels, params.get("c"), currentDoc) : null;

  const graph = useGraph(project.id);
  const lenses = useMemo(
    // The graph is of the default version, and its counts say nothing about another one.
    () => (graph && graph.branch === branch ? computeLenses([{ project, graph }], new Map([[project.id, queue]])).filter((l) => l.key !== "started") : []),
    [project, graph, branch, queue],
  );

  // All lists appear together and stay: a late row would push the others down.
  const [settled, setSettled] = useState(false);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setWaited(true), GRAPH_WAIT_MS);
    return () => window.clearTimeout(id);
  }, []);
  useEffect(() => { if (ready && (graph || waited)) setSettled(true); }, [ready, graph, waited]);
  const idle = useIdle();

  const row = (p: Project) => {
    const current = p.id === project.id;
    return <ProjectRow key={p.id} project={p} current={current} count={current ? docs.length : null} onNavigate={onNavigate} />;
  };
  const more = me.projects.slice(PROJECTS_SHOWN);
  const versions = [...new Set([project.default_branch, ...branches])];
  const agents = activity.connections.length;

  return (
    <div role="region" aria-label="Channels" tabIndex={0} className="flex h-full flex-col overflow-x-hidden overflow-y-auto p-3">
      <h2 className="px-2.5 pt-3 pb-3 text-h2 break-words" title={project.name}>
        {shortName(project)}
        {ready && docs.length > 0 && <sup aria-hidden="true" className="sup-count ml-1 text-[.5em]! text-current!">{docs.length}</sup>}
      </h2>
      <nav aria-label="Project">
        <ul>
          {project.can?.propose && (
            <li>
              <Link href={workspaceHref(project.id, { new: true, branch: other })} className="rail-row font-semibold" onClick={onNavigate}>
                <FilePlus2 aria-hidden="true" className="size-4 shrink-0" />{plain ? "New doc" : "New document"}
              </Link>
            </li>
          )}
          {(!plain || (settled && queue.length > 0)) && (
            <li>
              <Link href={`${base}/review${other ? `?branch=${encodeURIComponent(other)}` : ""}`} aria-current={pathname.startsWith(`${base}/review`) ? "page" : undefined} className="rail-row" onClick={onNavigate}>
                <Inbox aria-hidden="true" className="size-4 shrink-0" />Review changes
                {queue.length > 0 && <span className="rail-count">{queue.length}</span>}
              </Link>
            </li>
          )}
        </ul>

        {!settled ? <RailRows className="pt-6" /> : (
          <>
            <Group label="Channels">
              <ul>
                {channels.map((c) => (
                  <li key={c.key}>
                    <Link href={workspaceHref(project.id, { c: c.key, branch: other })} aria-current={c === active ? "true" : undefined} title={c.title} className="rail-row" onClick={onNavigate}>
                      <span className="line-clamp-2 min-w-0 break-words">{c.name}</span>
                      {c.count > 0 && <span className="rail-count">{c.count}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </Group>
            {lenses.length > 0 && (
              <Group label="Look at">
                <ul>
                  {lenses.map((l) => (
                    <li key={l.key}>
                      <Link href={workspaceHref(project.id, { lens: l.key, branch: other })} aria-current={reading && lensKey === l.key ? "true" : undefined} className="rail-row" onClick={onNavigate}>
                        <LensGlyph lens={l.key} />{l.name}<span className="rail-count">{l.count}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </Group>
            )}
            <Group label="Projects">
              <ul>{me.projects.slice(0, PROJECTS_SHOWN).map(row)}</ul>
              {more.length > 0 && (
                <details>
                  <summary className="rail-row cursor-pointer list-none underline underline-offset-4">{more.length} more</summary>
                  <ul>{more.map(row)}</ul>
                </details>
              )}
            </Group>
            <ul className="mt-4 border-t-[1.5px] border-[#161711]/30 pt-3">
              <li>
                <Link href={`${base}/connect`} aria-current={pathname.startsWith(`${base}/connect`) ? "page" : undefined} className="rail-row" onClick={onNavigate}>
                  <Cable aria-hidden="true" className="size-4 shrink-0" />Connect agent
                  {agents > 0 && <span className="ml-auto shrink-0 text-[0.8125rem]">{agents} connected</span>}
                </Link>
              </li>
              {project.github_repo && (
                <li>
                  <a href={`https://github.com/${project.github_repo}`} target="_blank" rel="noopener noreferrer" className="rail-row">
                    <ExternalLink aria-hidden="true" className="size-4 shrink-0" />View on GitHub
                  </a>
                </li>
              )}
              {project.can?.sync && project.github_repo && <li><GetLatest project={project} onRefreshed={relist} /></li>}
              <li>
                <Link href={`/settings?project=${project.id}`} className="rail-row" onClick={onNavigate}>
                  <Settings aria-hidden="true" className="size-4 shrink-0" />Settings
                </Link>
              </li>
              {versions.length > 1 && (
                <li className="px-2.5 pt-2">
                  <label htmlFor={versionId} className="text-[0.8125rem] font-semibold">{LABELS.branch}</label>
                  <select
                    id={versionId}
                    className="mt-1 h-11 w-full rounded-[10px] border-[1.5px] border-[#161711] bg-transparent px-2.5 [&>option]:bg-[#FCFCFA] [&>option]:text-[#161711]"
                    value={branch}
                    onChange={(e) => { onBranch(e.target.value); onNavigate?.(); }}
                  >
                    {versions.map((b) => <option key={b} value={b}>{b === project.default_branch ? `${b} (current)` : b}</option>)}
                  </select>
                </li>
              )}
            </ul>
          </>
        )}
      </nav>
      {/* Its own room under the links, so the dots never run behind text. */}
      <div className={cn("relative -mx-3 mt-6 -mb-3 flex-1", docs.length > 0 && "min-h-40")}>
        {idle && settled && graph && graph.nodes.length > 0 && <MiniLobe graph={graph} anchor={[0.22, 0.9]} reach={0.8} />}
      </div>
    </div>
  );
}
