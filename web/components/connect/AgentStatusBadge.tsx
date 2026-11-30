"use client";

export function AgentStatusBadge({ projectId }: { projectId: string }) {
  return <span data-project={projectId} className="text-sm text-muted-foreground">No agent connected</span>;
}
