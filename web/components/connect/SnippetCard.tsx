"use client";

import { AlertTriangle } from "lucide-react";
import { CopyButton } from "@/components/onboarding/CopyButton";
import type { McpConfig } from "@/lib/api";

/** The ready-to-paste command or JSON, with where to paste it and what to do next. */
export function SnippetCard({ config }: { config: McpConfig }) {
  return (
    <section aria-labelledby="snippet-title" className="space-y-4 rounded-xl border bg-card p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 id="snippet-title" className="text-h3">{config.language === "shell" ? "Paste this command" : "Paste this JSON"}</h3>
        <CopyButton text={config.snippet} label="Copy" />
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-4 font-mono text-xs">{config.snippet}</pre>
      <p className="text-sm"><strong>Where:</strong> {config.where}</p>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        {config.steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
      <p role="note" className="flex items-start gap-2 rounded-lg bg-warning-soft p-3 text-sm text-warning">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        This key is shown once. Don&apos;t share it or commit it to Git.
      </p>
    </section>
  );
}
