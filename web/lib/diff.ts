export type DiffRow = { kind: "same" | "removed" | "added"; left: string | null; right: string | null };

// Documents are a few hundred lines; beyond this the O(n*m) table is too big, so show a plain replace instead.
const MAX_CELLS = 4_000_000;

/** Line diff (longest common subsequence) as rows for a side-by-side view. */
export function lineDiff(before: string, after: string): DiffRow[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > MAX_CELLS) {
    return [...a.map((l) => ({ kind: "removed" as const, left: l, right: null })), ...b.map((l) => ({ kind: "added" as const, left: null, right: l }))];
  }
  const w = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) rows.push({ kind: "same", left: a[i++], right: b[j++] });
    else if (j < b.length && (i === a.length || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) rows.push({ kind: "added", left: null, right: b[j++] });
    else rows.push({ kind: "removed", left: a[i++], right: null });
  }
  return rows;
}
