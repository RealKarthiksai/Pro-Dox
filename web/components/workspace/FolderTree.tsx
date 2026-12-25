"use client";

import { ChevronRight, Folder } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { Channel } from "@/lib/workspace";
import { cn } from "@/lib/utils";

/** A folder in the rail. Without a channel it only holds others. */
interface Branch { path: string; channel: Channel | null; children: Branch[] }

const topOf = (path: string) => path.split("/", 1)[0];

/** Folder channels under the nearest folder that is shown too, so that no name repeats what is above it. */
function treeOf(folders: Channel[]): Branch[] {
  const at = new Map<string, Branch>(folders.map((c) => [c.key.slice(2), { path: c.key.slice(2), channel: c, children: [] }]));
  const tops = new Map<string, number>();
  for (const path of at.keys()) tops.set(topOf(path), (tops.get(topOf(path)) ?? 0) + 1);
  for (const [top, n] of tops) if (n > 1 && !at.has(top)) at.set(top, { path: top, channel: null, children: [] });

  const roots: Branch[] = [];
  for (const branch of at.values()) {
    let up = branch.path;
    let parent: Branch | undefined;
    while (!parent && up.includes("/")) {
      up = up.slice(0, up.lastIndexOf("/"));
      parent = at.get(up);
    }
    (parent?.children ?? roots).push(branch);
  }
  const byPath = (a: Branch, b: Branch) => Number(a.path === "*") - Number(b.path === "*") || a.path.localeCompare(b.path, "en", { numeric: true });
  for (const branch of at.values()) branch.children.sort(byPath);
  return roots.sort(byPath);
}

interface Props { hrefOf: (channel: Channel) => string; active: Channel | null; onNavigate?: () => void }

function Row({ branch, under, ...props }: Props & { branch: Branch; under: string }) {
  const { hrefOf, active, onNavigate } = props;
  const { path, channel, children } = branch;
  const [open, setOpen] = useState(true);
  const name = path === "*" && channel ? channel.name : path.slice(under.length);
  const label = (
    <>
      <span className="line-clamp-1 min-w-0 break-all">{under && <span className="sr-only">{under}</span>}{name}</span>
      {channel && <span className="rail-count">{channel.count}</span>}
    </>
  );
  return (
    <li>
      <div className="flex items-center">
        {children.length > 0 ? (
          <button type="button" className="tree-toggle" aria-expanded={open} aria-label={`Folders in ${path}`} onClick={() => setOpen((o) => !o)}>
            <ChevronRight aria-hidden="true" className={cn("size-3.5 transition-transform", open && "rotate-90")} />
          </button>
        ) : under === "" && <span aria-hidden="true" className="grid w-6 shrink-0 place-items-center text-muted-foreground pointer-coarse:w-11"><Folder className="size-3.5" /></span>}
        {channel
          ? <Link href={hrefOf(channel)} aria-current={channel === active ? "true" : undefined} title={channel.title} className="rail-row tree-row min-w-0 flex-1" onClick={onNavigate}>{label}</Link>
          : <span className="rail-row min-w-0 flex-1">{label}</span>}
      </div>
      {open && children.length > 0 && (
        <ul className="ml-3 border-l pl-2 pointer-coarse:ml-5">{children.map((c) => <Row key={c.path} branch={c} under={`${path}/`} {...props} />)}</ul>
      )}
    </li>
  );
}

/** The folders of a repo, with short names and their own counts. */
export function FolderTree({ folders, ...props }: Props & { folders: Channel[] }) {
  const roots = useMemo(() => treeOf(folders), [folders]);
  return <ul>{roots.map((b) => <Row key={b.path} branch={b} under="" {...props} />)}</ul>;
}
