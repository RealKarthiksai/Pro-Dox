"use client";

import { ChevronRight } from "lucide-react";
import { DocSummary } from "@/lib/api";
import { DocCard } from "./DocCard";

const OPEN_LIMIT = 6;

/** A folder's docs; open at once when it has few files, collapsed when it has many. */
export function FolderSection({ folder, docs, projectId, branch }: { folder: string; docs: DocSummary[]; projectId: string; branch: string }) {
  const name = folder || "Top level";
  return (
    <section aria-label={name}>
      <details open={docs.length <= OPEN_LIMIT} className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
          <h2 className="text-sm font-semibold text-muted-foreground">{name}</h2>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{docs.length}</span>
        </summary>
        <ul aria-label={`Docs in ${folder || "the top level"}`} className="mt-3 grid gap-3 sm:grid-cols-2">
          {docs.map((d, i) => <DocCard key={d.doc_id} projectId={projectId} branch={branch} doc={d} index={i} />)}
        </ul>
      </details>
    </section>
  );
}
