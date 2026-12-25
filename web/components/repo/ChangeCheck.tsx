"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import type * as Y from "yjs";
import { countChanges, lineDiff, type DiffRow } from "@/lib/diff";
import { ChangeCount, DiffTable } from "./DiffTable";

const PAUSE_MS = 500;

/** "See what you changed": the saved text next to the text in the editor, worked out only while it is open. */
export function ChangeCheck({ original, text }: { original: string; text: Y.Text }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<DiffRow[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let timer: number | undefined;
    const compare = () => setRows(lineDiff(original, text.toString()));
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(compare, PAUSE_MS);
    };
    compare();
    text.observe(later);
    return () => {
      window.clearTimeout(timer);
      text.unobserve(later);
    };
  }, [open, original, text]);

  const changes = rows && countChanges(rows);
  return (
    <details className="group rounded-lg border bg-card" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center gap-x-2 rounded-lg px-4 py-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 transition-transform group-open:rotate-90" />
        See what you changed
        {open && rows && <span className="ml-auto"><ChangeCount rows={rows} /></span>}
      </summary>
      <div className="border-t p-3">
        {changes && changes.added + changes.removed === 0
          ? <p className="px-1 text-sm text-muted-foreground">Nothing yet. Your changes show here as you type.</p>
          : rows && <DiffTable rows={rows} />}
      </div>
    </details>
  );
}
