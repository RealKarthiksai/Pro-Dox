import type { ReactNode } from "react";
import type { SearchHit } from "@/lib/api";

function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{children}</span>;
}

/** Small chips for one hit: which search found it, whether its doc is checked, and its section. */
export function WhyChips({ hit, max }: { hit: SearchHit; max?: number }) {
  const why = hit.why;
  if (!why) return null;
  const section = hit.heading_path?.join(" > ");
  const chips = [
    why.exact_id && "Exact ID",
    why.keyword_rank != null && `Exact words #${why.keyword_rank}`,
    why.meaning_rank != null && `Similar wording #${why.meaning_rank}`,
    hit.stale ? "Out of date" : hit.status === "approved" ? "Checked" : "Not checked yet",
    section && `Section: ${section}`,
  ].filter((c): c is string => typeof c === "string");
  return (
    <>
      {chips.slice(0, max).map((c) => (
        <Chip key={c}>{c}</Chip>
      ))}
    </>
  );
}
