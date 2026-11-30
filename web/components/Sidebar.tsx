"use client";

import { FilePlus2, Inbox } from "lucide-react";
import Link from "next/link";
import { DocSummary, Project, TYPE_LABELS } from "@/lib/api";
import { LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";

interface Props {
  project: Project;
  docs: DocSummary[];
  currentDoc: string | null;
  branch: string;
  branches: string[];
  onBranch: (branch: string) => void;
  onNavigate: () => void;
  reviewCount: number;
}

const item = "flex min-h-10 items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-foreground hover:bg-muted";

export function Sidebar({ project, docs, currentDoc, branch, branches, onBranch, onNavigate, reviewCount }: Props) {
  const groups = new Map<string, DocSummary[]>();
  for (const d of docs) groups.set(d.type, [...(groups.get(d.type) ?? []), d]);
  const order = Object.keys(TYPE_LABELS);
  const rank = (t: string) => (order.includes(t) ? order.indexOf(t) : order.length);
  const types = [...groups.keys()].sort((a, b) => rank(a) - rank(b));
  const all = [...new Set([project.default_branch, ...branches])];
  const q = branch === project.default_branch ? "" : `branch=${encodeURIComponent(branch)}&`;

  return (
    <nav aria-label="Documents" className="space-y-1 p-3">
      <Link className={item} href={`/p/${project.id}/review${q ? `?${q.slice(0, -1)}` : ""}`} onClick={onNavigate}>
        <span className="flex items-center gap-2"><Inbox aria-hidden="true" className="size-4 text-muted-foreground" />Review changes</span>
        {reviewCount > 0 && <span className="rounded-full bg-primary px-2 text-xs font-semibold text-primary-foreground">{reviewCount}</span>}
      </Link>
      {project.can?.propose && (
        <Link className={item} href={`/p/${project.id}?${q}new=1`} onClick={onNavigate}>
          <span className="flex items-center gap-2"><FilePlus2 aria-hidden="true" className="size-4 text-muted-foreground" />New document</span>
        </Link>
      )}
      {all.length > 1 && (
        <div className="px-3 pt-3">
          <label htmlFor="version-select" className="text-xs font-semibold text-muted-foreground uppercase">{LABELS.branch}</label>
          <select
            id="version-select"
            className="mt-1 h-10 w-full rounded-lg border bg-background px-3 text-sm"
            value={branch}
            onChange={(e) => onBranch(e.target.value)}
          >
            {all.map((b) => <option key={b} value={b}>{b === project.default_branch ? `${b} (current)` : b}</option>)}
          </select>
        </div>
      )}
      {types.map((t) => (
        <div key={t} className="pt-4">
          <h2 className="px-3 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{TYPE_LABELS[t] ?? t}</h2>
          <ul>
            {groups.get(t)!.map((d) => (
              <li key={d.doc_id}>
                <Link
                  className={cn(item, d.doc_id === currentDoc && "bg-accent font-semibold text-accent-foreground")}
                  href={`/p/${project.id}?${q}doc=${encodeURIComponent(d.doc_id)}`}
                  aria-current={d.doc_id === currentDoc ? "page" : undefined}
                  onClick={onNavigate}
                >
                  {d.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {docs.length === 0 && (
        <p className="px-3 pt-4 text-sm text-muted-foreground">No documents here yet. {project.can?.propose ? "Start one with New document." : "Ask a project owner to add some."}</p>
      )}
    </nav>
  );
}
