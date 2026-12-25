"use client";

import { ChevronsUpDown } from "lucide-react";
import { useMemo, useState } from "react";
import { countChanges, foldRows, type DiffBlock, type DiffRow } from "@/lib/diff";
import { cn } from "@/lib/utils";

const MARK = { same: "", removed: "−", added: "+" };
const SPOKEN = { same: "", removed: "Removed: ", added: "Added: " };
const FILL = { same: "", removed: "bg-danger-soft", added: "bg-success-soft" };
const INK = { same: "", removed: "text-destructive", added: "text-success" };

/** "+4 −1 lines", in words for screen readers. */
export function ChangeCount({ rows }: { rows: DiffRow[] }) {
  const { added, removed } = useMemo(() => countChanges(rows), [rows]);
  return (
    <span className="font-mono text-sm whitespace-nowrap tabular-nums" data-added={added} data-removed={removed}>
      <span aria-hidden="true">
        <span className="font-semibold text-success">+{added}</span> <span className="font-semibold text-destructive">−{removed}</span> lines
      </span>
      <span className="sr-only">{added} lines added, {removed} removed</span>
    </span>
  );
}

function Block({ block }: { block: DiffBlock }) {
  const [open, setOpen] = useState(!block.fold);
  if (!open) {
    return (
      <tr>
        <td colSpan={2} className="p-0">
          <button type="button" onClick={() => setOpen(true)} className="flex min-h-11 w-full items-center gap-2 bg-muted px-2 text-left font-sans text-xs text-muted-foreground outline-offset-[-3px]! hover:text-foreground">
            <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0" />{block.rows.length.toLocaleString("en")} unchanged lines
          </button>
        </td>
      </tr>
    );
  }
  return block.rows.map((r, i) => (
    <tr key={i} className={cn("align-top", FILL[r.kind])}>
      <td className={cn("w-8 py-0.5 text-center font-semibold select-none", INK[r.kind])}><span aria-hidden="true">{MARK[r.kind]}</span></td>
      <td className="py-0.5 pr-3 break-words whitespace-pre-wrap">
        {r.kind !== "same" && <span className="sr-only">{SPOKEN[r.kind]}</span>}{r.left ?? r.right}
      </td>
    </tr>
  ));
}

/** A line diff in one column, so it reads the same on a phone, in a side pane and on a full page. Long unchanged runs are folded. */
export function DiffTable({ rows }: { rows: DiffRow[] }) {
  const blocks = useMemo(() => foldRows(rows), [rows]);
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <table className="w-full table-fixed border-collapse font-mono text-xs leading-relaxed">
        <caption className="sr-only">What changes. Removed lines are marked with a minus and red, added lines with a plus and green.</caption>
        <colgroup><col className="w-8" /><col /></colgroup>
        <tbody>{blocks.map((b, i) => <Block key={`${i}:${b.rows.length}`} block={b} />)}</tbody>
      </table>
    </div>
  );
}
