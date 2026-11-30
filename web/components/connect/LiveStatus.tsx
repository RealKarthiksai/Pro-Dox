"use client";

import { CheckCircle2, Loader2 } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { AgentConnection, AgentConnections, listAgentConnections } from "@/lib/api";

const POLL_MS = 3000;
const GIVE_UP_MS = 10 * 60 * 1000;

type Phase = { kind: "waiting" } | { kind: "used"; connection: AgentConnection } | { kind: "stopped"; text: string };

/** Polls every 3 s while the tab is visible and flips to "Connected" when the new key is first used.
 * Polling stops once the key is used, disappears (disconnected or expired), the page unmounts, or 10 minutes pass.
 * Giving up always follows one last poll, so a key used while the tab was hidden is still noticed. */
export function LiveStatus({ projectId, tokenId, onData }: { projectId: string; tokenId: string; onData: (data: AgentConnections) => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: "waiting" });
  const onDataRef = useRef(onData);
  useEffect(() => {
    onDataRef.current = onData;
  });

  useEffect(() => {
    let live = true;
    let expired = false;
    const giveUp: Phase = { kind: "stopped", text: "Still no sign of your agent. Reload this page to keep checking." };
    const stop = (next: Phase) => {
      live = false;
      clearInterval(timer);
      clearTimeout(deadline);
      setPhase(next);
    };
    const poll = async () => {
      if (!live || document.visibilityState !== "visible") return;
      const lastTry = expired;
      try {
        const data = await listAgentConnections(projectId);
        if (!live) return;
        onDataRef.current(data);
        const mine = data.connections.find((c) => c.token_id === tokenId);
        if (!mine) stop({ kind: "stopped", text: "This key is no longer active. Create a new one to connect." });
        else if (mine.last_used_at) stop({ kind: "used", connection: mine });
        else if (lastTry) stop(giveUp);
      } catch {
        // A failed poll is retried on the next tick, unless it was the last one.
        if (live && lastTry) stop(giveUp);
      }
    };
    const timer = setInterval(() => void poll(), POLL_MS);
    const deadline = setTimeout(() => {
      expired = true;
      void poll();
    }, GIVE_UP_MS);
    const onVisible = () => void poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      clearTimeout(deadline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [projectId, tokenId]);

  if (phase.kind === "used") {
    return (
      <motion.p role="status" initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 400, damping: 20 }}
        className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 font-medium">
        <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 15, delay: 0.1 }} className="inline-flex">
          <CheckCircle2 aria-hidden="true" className="size-5 text-emerald-600" />
        </motion.span>
        Connected: your agent just used {phase.connection.last_tool}
      </motion.p>
    );
  }
  if (phase.kind === "stopped") return <p role="status" className="rounded-xl border p-4 text-muted-foreground">{phase.text}</p>;
  return (
    <p role="status" className="flex items-center gap-2 rounded-xl border p-4 text-muted-foreground">
      <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
      Waiting for your agent...
    </p>
  );
}
