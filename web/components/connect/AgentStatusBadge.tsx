"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { listAgentConnections } from "@/lib/api";

/** "Agent connected" once any agent key has been used; otherwise a link to the connect page. */
export function AgentStatusBadge({ projectId }: { projectId: string }) {
  const [connected, setConnected] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    listAgentConnections(projectId)
      .then((r) => live && setConnected(r.connections.some((c) => c.last_used_at !== null)))
      .catch(() => live && setConnected(false));
    return () => {
      live = false;
    };
  }, [projectId]);

  if (connected === null) return null;
  if (connected) {
    return (
      <Link href={`/p/${projectId}/connect`} className="inline-flex items-center gap-1.5 text-sm text-foreground">
        <span aria-hidden="true" className="relative flex size-2">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60 motion-reduce:animate-none" />
          <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
        </span>
        Agent connected
      </Link>
    );
  }
  return <Link href={`/p/${projectId}/connect`} className="text-sm">Connect your agent</Link>;
}
