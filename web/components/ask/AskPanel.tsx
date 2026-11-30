"use client";

export function AskPanel({ projectId, branch }: { projectId: string; branch: string }) {
  return <p data-project={projectId} data-branch={branch} className="text-sm text-muted-foreground">Ask is coming soon.</p>;
}
