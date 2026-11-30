"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Command, CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { WhyChips } from "@/components/how/WhyChips";
import { docHref, hitPath, Project, ProjectHit, searchExplained } from "@/lib/api";
import { anchorOf, friendlyError } from "@/lib/labels";
import { StatusPill } from "./StatusPill";

// Only the Ask tab needs it, so it loads when that tab first opens.
const AskPanel = dynamic(() => import("@/components/ask/AskPanel").then((m) => m.AskPanel), {
  ssr: false,
  loading: () => <div aria-hidden="true" className="h-24" />,
});

interface Props {
  projectId: string;
  project: Project;
  branch: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "find" lists matching documents; "ask" shows the passages an agent would read. */
  mode?: "find" | "ask";
}

function anchorFor(hit: ProjectHit): string | undefined {
  const path = hitPath(hit);
  return hit.anchor ?? (path.length > 1 ? anchorOf(path[path.length - 1]) : undefined);
}

/** Ctrl+K search inside one project; results open the document at the matching section. */
export function SearchPalette({ projectId, project, branch, open, onOpenChange, mode: initialMode = "find" }: Props) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProjectHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [mode, setMode] = useState(initialMode);

  useEffect(() => setMode(initialMode), [initialMode, open]);

  useEffect(() => {
    if (!open || mode !== "find" || !query.trim()) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      searchExplained(project.id, query, branch)
        .then((r) => { if (!cancelled) { setHits(r.results.map((h) => ({ ...h, project }))); setError(null); } })
        .catch((e) => { if (!cancelled) setError(friendlyError(e)); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 150);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, open, mode, project, branch]);

  const go = (hit: ProjectHit) => {
    onOpenChange(false);
    router.push(docHref(projectId, hit.doc_id, branch === project.default_branch ? undefined : branch, anchorFor(hit)));
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Search this project's documents" className="sm:max-w-2xl">
      <Command shouldFilter={false} label="Search query">
        {mode === "ask" ? (
          <AskPanel projectId={projectId} branch={branch} onNavigate={() => onOpenChange(false)} />
        ) : (
          <>
            <CommandInput autoFocus value={query} onValueChange={setQuery} placeholder="Search, or type a reference like REQ-104" />
            <CommandList label="Results">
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
                    <span className="flex flex-wrap gap-1.5">
                      <WhyChips hit={h} max={3} />
                    </span>
                  </CommandItem>
                );
              })}
            </CommandList>
          </>
        )}
        <div className="flex items-center justify-between gap-3 border-t px-4 py-2 text-xs text-muted-foreground">
          <p>{mode === "find" ? "Enter opens · arrows move · Esc closes" : "Esc closes"}</p>
          <div className="flex gap-1" role="group" aria-label="Search mode">
            {(["find", "ask"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
                className="rounded-md px-2 py-1 font-medium hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground"
              >
                {m === "find" ? "Find files" : "Ask"}
              </button>
            ))}
          </div>
        </div>
      </Command>
    </CommandDialog>
  );
}
