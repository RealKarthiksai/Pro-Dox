import Link from "next/link";
import type { DocDetail, Project, ProposalSummary } from "@/lib/api";
import { displayName, timeAgo } from "@/lib/labels";

const STATES: Record<string, string> = { pending: "Waiting for a person", approved: "Approved", rejected: "Not accepted", auto_approved: "Saved without a review" };

/** Every change suggested or saved for the open doc, newest first. */
export function DocSuggestions({ project, doc, proposals, branchQuery }: { project: Project; doc: DocDetail; proposals: ProposalSummary[]; branchQuery: string }) {
  const mine = proposals
    .filter((p) => p.doc_id === doc.doc_id && p.branch === doc.branch)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (mine.length === 0) return null;
  return (
    <section aria-labelledby="suggested-title" className="mt-12">
      <h2 id="suggested-title" className="mb-3 text-h3">Suggested changes</h2>
      <ul className="border-t text-sm">
        {mine.map((p) => (
          <li key={p.id} className="border-b py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p>
                <span className="font-semibold">{p.actor_type === "agent" ? `AI agent${p.model ? ` (${p.model})` : ""}` : displayName(p.actor)}</span>
                {" · "}{STATES[p.state] ?? p.state}
                {p.decided_by && p.state !== "pending" && <> by {displayName(p.decided_by)}</>}
              </p>
              <time dateTime={p.created_at} title={new Date(p.created_at).toLocaleString()} className="text-muted-foreground">{timeAgo(p.created_at)}</time>
            </div>
            {p.rationale && <blockquote className="mt-1.5 border-l-4 pl-3 wrap-anywhere text-muted-foreground">{p.rationale}</blockquote>}
            {p.state === "pending" && <Link href={`/p/${project.id}/review${branchQuery}`} className="link inline-flex min-h-11 items-center font-medium">Review now</Link>}
          </li>
        ))}
      </ul>
    </section>
  );
}
