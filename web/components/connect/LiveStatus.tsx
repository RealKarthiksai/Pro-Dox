"use client";

import { CheckCircle2, Loader2 } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { AgentConnection, AgentConnections, listAgentConnections } from "@/lib/api";

const POLL_MS = 3000;

/** Polls every 3 s while the tab is visible and flips to "Connected" when the new key is first used. */
export function LiveStatus({ projectId, tokenId, onData }: { projectId: string; tokenId: string; onData: (data: AgentConnections) => void }) {
  const [used, setUsed] = useState<AgentConnection | null>(null);
  const onDataRef = useRef(onData);
  useEffect(() => {
    onDataRef.current = onData;
  });

  useEffect(() => {
    let live = true;
    const poll = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const data = await listAgentConnections(projectId);
        if (!live) return;
        onDataRef.current(data);
        const mine = data.connections.find((c) => c.token_id === tokenId);
        if (mine?.last_used_at) {
          live = false;
          clearInterval(timer);
          setUsed(mine);
        }
      } catch {
        // A failed poll is retried on the next tick.
      }
    };
    const timer = setInterval(() => void poll(), POLL_MS);
    const onVisible = () => void poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [projectId, tokenId]);

  if (used) {
    return (
      <motion.p role="status" initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 400, damping: 20 }}
        className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 font-medium">
        <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 15, delay: 0.1 }} className="inline-flex">
          <CheckCircle2 aria-hidden="true" className="size-5 text-emerald-600" />
        </motion.span>
        Connected: your agent just used {used.last_tool}
      </motion.p>
    );
  }
  return (
    <p role="status" className="flex items-center gap-2 rounded-xl border p-4 text-muted-foreground">
      <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
      Waiting for your agent...
    </p>
  );
}
