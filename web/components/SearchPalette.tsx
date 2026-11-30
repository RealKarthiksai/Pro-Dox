"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Command, CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { docHref, hitPath, Project, ProjectHit, searchProjects } from "@/lib/api";
import { anchorOf, friendlyError } from "@/lib/labels";
import { StatusPill } from "./StatusPill";

interface Props {
  projectId: string;
  project: Project;
  branch: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "find" lists matching documents; "ask" is implemented by the Ask track. */
  mode?: "find" | "ask";
}

function anchorFor(hit: ProjectHit): string | undefined {
  const path = hitPath(hit);
  return hit.anchor ?? (path.length > 1 ? anchorOf(path[path.length - 1]) : undefined);
}

/** Ctrl+K search inside one project; results open the document at the matching section. */
export function SearchPalette({ projectId, project, branch, open, onOpenChange }: Props) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProjectHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!open || !query.trim()) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      searchProjects([project], query, 8, branch)
        .then((r) => { if (!cancelled) { setHits(r); setError(null); } })
        .catch((e) => { if (!cancelled) setError(friendlyError(e)); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 150);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, open, project, branch]);

  const go = (hit: ProjectHit) => {
    onOpenChange(false);
    router.push(docHref(projectId, hit.doc_id, branch === project.default_branch ? undefined : branch, anchorFor(hit)));
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Search this project's documents" className="sm:max-w-2xl">
      <Command shouldFilter={false} label="Search query">
        <CommandInput autoFocus value={query} onValueChange={setQuery} placeholder="Search, or type a reference like REQ-104" />
        <CommandList label="Results" className="max-h-[60vh]">
          {error && <p role="alert" className="p-4 text-sm text-destructive">{error}</p>}
          {query.trim() && !searching && !error && <CommandEmpty>Nothing matches. Try a shorter word.</CommandEmpty>}
          {hits.map((h) => {
            const path = hitPath(h);
            return (
              <CommandItem key={`${h.doc_id}#${anchorFor(h) ?? ""}`} value={`${h.doc_id}#${anchorFor(h) ?? ""}`} data-doc={h.doc_id} onSelect={() => go(h)} className="flex-col items-start gap-1 py-2.5">
                <span className="flex w-full flex-wrap items-center gap-2">
                  <span className="font-semibold">{path.join(" › ")}</span>
                  <StatusPill status={h.stale ? "stale" : h.status} explain={false} />
                </span>
                <span className="line-clamp-2 text-xs text-muted-foreground">{h.snippet}</span>
              </CommandItem>
            );
          })}
        </CommandList>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">Enter opens · arrows move · Esc closes</p>
      </Command>
    </CommandDialog>
  );
}
