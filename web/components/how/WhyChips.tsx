import type { ReactNode } from "react";
import type { SearchHit } from "@/lib/api";

function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded-full border bg-card px-2 py-0.5 text-xs font-medium text-muted-foreground">{children}</span>;
}

/** Small chips for one hit: which search found it, whether its doc is checked, and its section. `matchOnly`: just the first of these. */
export function WhyChips({ hit, matchOnly = false }: { hit: SearchHit; matchOnly?: boolean }) {
  const why = hit.why;
  if (!why) return null;
  const section = hit.heading_path?.join(" > ");
  const chips = [
    why.exact_id && "Exact ID",
    why.keyword_rank != null && `Exact words #${why.keyword_rank}`,
    why.meaning_rank != null && `Similar wording #${why.meaning_rank}`,
    !matchOnly && (hit.stale ? "Out of date" : hit.status === "approved" ? "Checked" : "Not checked yet"),
    !matchOnly && section && `Section: ${section}`,
  ].filter((c): c is string => typeof c === "string");
  return (
    <>
      {chips.map((c) => (
        <Chip key={c}>{c}</Chip>
      ))}
    </>
  );
}
