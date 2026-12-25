"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getGapReport, type Project } from "@/lib/api";
import { CREATE_TYPES } from "@/lib/labels";

/** The kinds of doc this project's profile expects and that nobody wrote, where one can be started here. */
export function MissingDocs({ project, branch, newHref }: { project: Project; branch: string; newHref: string }) {
  const [missing, setMissing] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    // Only an extra: without the report the page is complete.
    getGapReport(project.id, branch).then((r) => { if (live) setMissing(r.items.filter((i) => !i.present).map((i) => i.type)); }, () => undefined);
    return () => { live = false; };
  }, [project.id, branch]);
  const types = CREATE_TYPES.filter((t) => missing.includes(t.type));
  if (types.length === 0) return null;
  return (
    <section aria-labelledby="missing-title" className="border-t px-2 py-5">
      <h3 id="missing-title" className="text-h3">Not written yet</h3>
      <ul className="mt-2 divide-y">
        {types.map((t) => (
          <li key={t.type} className="flex flex-wrap items-center justify-between gap-x-4 py-1">
            <p><span className="font-semibold">{t.name}</span> <span className="text-sm text-muted-foreground">{t.description}</span></p>
            <Link href={`${newHref}&type=${t.type}`} className="link inline-flex min-h-11 items-center text-sm font-medium">Write one<span className="sr-only">: {t.name}</span></Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
