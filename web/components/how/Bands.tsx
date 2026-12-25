import type { ReactNode } from "react";
import type { AnswerContext, SearchHit } from "@/lib/api";

const sectionOf = (h: SearchHit) => (h.heading_path?.length ? h.heading_path[h.heading_path.length - 1] : h.heading);

interface Band { title: string; count: number; unit: [string, string]; text: string; note?: ReactNode; rows: { key: string; label: string }[] }

/** The four steps of one real search, filled from the API's answer: every number here is a count of what came back. */
export function Bands({ hits, pack }: { hits: SearchHit[]; pack: AnswerContext }) {
  const byWords = hits.filter((h) => h.why?.keyword_rank != null).sort((a, b) => (a.why?.keyword_rank ?? 0) - (b.why?.keyword_rank ?? 0));
  const byMeaning = hits.filter((h) => h.why?.meaning_rank != null).sort((a, b) => (a.why?.meaning_rank ?? 0) - (b.why?.meaning_rank ?? 0));
  const row = (h: SearchHit) => ({ key: `${h.doc_id}#${h.heading}`, label: `${h.title}, ${sectionOf(h)}` });
  const bands: Band[] = [
    { title: "Found by exact words", count: byWords.length, unit: ["section", "sections"], text: "Finds names, error messages and codes like REQ-104, word for word.", rows: byWords.map(row) },
    { title: "Found by similar wording", count: byMeaning.length, unit: ["section", "sections"], text: "Finds close word forms, such as \"payment\" and \"payments\". Matching ideas needs an optional embedding model, which is off by default.", rows: byMeaning.map(row) },
    { title: "Kept after checking", count: hits.length, unit: ["section", "sections"], text: "The lists are merged into one, then a few simple rules put the most trustworthy passage first. They are listed below under \"Why each result matched\".", rows: [] },
    {
      title: "Handed to your agent",
      count: pack.items.length,
      unit: ["passage", "passages"],
      text: "Your agent receives the exact text with a number and a path, so every claim can point back to its source. The passages are listed below under \"What your agent would read\".",
      note: <>About {pack.used_tokens.toLocaleString()} tokens. This is an estimate: 4 characters is about 1 token.</>,
      rows: [],
    },
  ];

  return (
    <ol aria-label="What happened to your question" className="grid gap-3">
      {bands.map((b) => (
        <li key={b.title} className="grid gap-4 rounded-xl border bg-card p-5 sm:grid-cols-[7.5rem_1fr]">
          <div className="flex items-baseline gap-2 sm:block">
            <p className="text-d2 tabular-nums"><span className="rounded-lg bg-lit px-2 text-on-lit">{b.count}</span></p>
            <p className="text-sm text-muted-foreground sm:mt-2">{b.count === 1 ? b.unit[0] : b.unit[1]}</p>
          </div>
          <div className="min-w-0">
            <h3 className="text-h3">{b.title}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{b.text}</p>
            {b.note && <p className="mt-1 text-sm text-muted-foreground">{b.note}</p>}
            {b.rows.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {b.rows.map((r) => <li key={r.key} className="break-words">{r.label}</li>)}
              </ul>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
