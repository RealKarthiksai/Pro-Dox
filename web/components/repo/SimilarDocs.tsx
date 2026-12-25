"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FocusEvent } from "react";
import { api, docHref, type SearchHit } from "@/lib/api";

const LONG_ENOUGH = 4;
const MOST = 3;

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];

/** Search always finds something; only a doc that shares a word (or its stem) with the title is worth mentioning. */
function alike(title: string, hit: SearchHit): boolean {
  const theirs = words(`${hit.title} ${hit.heading}`);
  return words(title).some((w) => theirs.some((t) => t.startsWith(w) || w.startsWith(t)));
}

/** Looks for docs like the one being named, once the title field is left. It only informs, so a failed search says nothing. */
export function useSimilarDocs(projectId: string, branch: string) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const asked = useRef("");
  // Forgets the question when the form goes away, so a late answer is dropped.
  useEffect(() => () => { asked.current = ""; }, []);

  const onTitleBlur = (e: FocusEvent<HTMLInputElement>) => {
    const title = e.target.value.trim();
    // Pressing the save button also leaves the field; the person has decided by then.
    if (e.relatedTarget instanceof HTMLButtonElement && e.relatedTarget.type === "submit") return;
    if (title === asked.current) return;
    asked.current = title;
    if (title.length < LONG_ENOUGH) return setHits([]);
    const q = new URLSearchParams({ q: title, k: String(MOST), branch });
    api<{ results: SearchHit[] }>(`/api/projects/${projectId}/search?${q}`).then(
      ({ results }) => {
        if (asked.current !== title) return;
        setHits([...new Map(results.filter((h) => alike(title, h)).map((h) => [h.doc_id, h])).values()]);
      },
      () => { if (asked.current === title) setHits([]); },
    );
  };
  return { hits, onTitleBlur };
}

export function SimilarDocs({ hits, projectId, branch }: { hits: SearchHit[]; projectId: string; branch: string }) {
  return (
    <div aria-live="polite" className="empty:hidden">
      {hits.length > 0 && (
        <div className="rounded-lg border border-input px-4 py-3 text-sm">
          <p className="font-semibold">You may already have this</p>
          <ul aria-label="You may already have this" className="mt-1">
            {hits.map((h) => (
              <li key={h.doc_id} className="flex flex-wrap items-center gap-x-3">
                {/* A new tab, so that looking does not lose what is typed here. */}
                <Link href={docHref(projectId, h.doc_id, branch)} target="_blank" className="link inline-flex min-h-8 items-center font-medium break-words">{h.title}</Link>
                <span className="font-mono text-xs break-all text-muted-foreground">{h.path}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
