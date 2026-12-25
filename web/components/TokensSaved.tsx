/** What the passages cost next to loading the whole project; hidden when there is no saving to show. */
export function TokensSaved({ used, total, docs, projectName }: { used: number; total: number; docs: number; projectName: string }) {
  if (total <= used) return null;
  return (
    <div className="space-y-2.5 tabular-nums">
      <p className="text-h3">
        About {used.toLocaleString("en")} tokens instead of {total.toLocaleString("en")} if your agent loaded all {docs.toLocaleString("en")} docs in {projectName}.
      </p>
      {/* The lit part is the passages: what is cited. */}
      <div aria-hidden="true" className="h-4 overflow-hidden rounded-full border border-foreground bg-card">
        <div className="h-full min-w-1 border-r border-foreground bg-lit" style={{ width: `${(used / total) * 100}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">Estimate: 4 characters is about 1 token. Tokens are the units AI tools count.</p>
    </div>
  );
}
