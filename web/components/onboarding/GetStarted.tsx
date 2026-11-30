"use client";

import { CheckCircle2, Circle } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { CopyButton } from "@/components/onboarding/CopyButton";
import { Button } from "@/components/ui/button";
import { NumberTicker } from "@/components/ui/number-ticker";
import { listAgentConnections, Me } from "@/lib/api";

const HIDDEN_KEY = "prodox.checklist.hidden";
const ASK_TOOLS = ["search_docs", "get_answer_context"];
const PROMPT = "Use the Pro-Dox tools to find how this project is set up and cite your sources.";
const RING_R = 18;
const RING_LENGTH = 2 * Math.PI * RING_R;

type AgentState = { connected: boolean; asked: boolean };

function ProgressRing({ done, total }: { done: number; total: number }) {
  return (
    <div className="relative size-14 shrink-0" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <svg viewBox="0 0 44 44" className="size-full -rotate-90" aria-hidden="true">
        <circle cx="22" cy="22" r={RING_R} fill="none" strokeWidth="4" className="stroke-muted" />
        <circle
          cx="22" cy="22" r={RING_R} fill="none" strokeWidth="4" strokeLinecap="round"
          className="stroke-primary transition-[stroke-dashoffset] duration-500"
          strokeDasharray={RING_LENGTH}
          strokeDashoffset={RING_LENGTH * (1 - done / total)}
        />
      </svg>
      <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center text-sm font-semibold"><NumberTicker value={done} />/{total}</span>
    </div>
  );
}

function Row({ done, title, children }: { done: boolean; title: string; children?: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3 rounded-lg bg-background/60 p-3">
      {done ? <CheckCircle2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" /> : <Circle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">{title}<span className="sr-only">{done ? " (done)" : " (not done yet)"}</span></p>
        {children}
      </div>
    </li>
  );
}

/** The "Get started" checklist, ticked from real state: repos opened, agent connections and the tools agents called. */
export function GetStarted({ me }: { me: Me }) {
  const [hidden, setHidden] = useState(true);
  const [agent, setAgent] = useState<AgentState>({ connected: false, asked: false });

  useEffect(() => setHidden(window.localStorage.getItem(HIDDEN_KEY) === "1"), []);

  useEffect(() => {
    let cancelled = false;
    const writable = me.projects.filter((p) => p.can?.propose);
    void Promise.allSettled(writable.map((p) => listAgentConnections(p.id))).then((results) => {
      if (cancelled) return;
      const connections = results.flatMap((r) => (r.status === "fulfilled" ? r.value.connections : []));
      setAgent({
        connected: connections.some((c) => c.last_used_at),
        asked: connections.some((c) => c.last_tool && ASK_TOOLS.includes(c.last_tool)),
      });
    });
    return () => { cancelled = true; };
  }, [me.projects]);

  if (hidden) return null;

  const repo = me.projects.find((p) => p.github_repo);
  const steps = [true, Boolean(repo), agent.connected, agent.asked];
  const done = steps.filter(Boolean).length;

  const hide = () => {
    window.localStorage.setItem(HIDDEN_KEY, "1");
    setHidden(true);
  };

  return (
    <section aria-labelledby="get-started-title" className="rounded-xl border bg-card/60 p-5">
      <div className="flex items-center gap-4">
        <ProgressRing done={done} total={steps.length} />
        <div className="min-w-0 flex-1">
          <h2 id="get-started-title" className="text-lg font-semibold">Get started</h2>
          <p className="text-sm text-muted-foreground">{done} of {steps.length} steps done</p>
        </div>
        <Button variant="ghost" size="sm" onClick={hide}>Hide checklist</Button>
      </div>
      <ol className="mt-4 grid gap-2">
        <Row done={steps[0]} title="Sign in" />
        <Row done={steps[1]} title="Open a repo">
          <p className="text-sm text-muted-foreground">Pick one of your repos below. Pro-Dox copies its docs to this computer.</p>
        </Row>
        <Row done={steps[2]} title="Connect your agent">
          {repo ? (
            <Link href={`/p/${repo.id}/connect`} className="text-sm font-medium underline underline-offset-4">Connect Claude Code, Cursor or Antigravity</Link>
          ) : (
            <p className="text-sm text-muted-foreground">Open a repo first</p>
          )}
        </Row>
        <Row done={steps[3]} title="Ask your agent">
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 rounded-md bg-muted px-2 py-1.5 text-xs">{PROMPT}</code>
            <CopyButton text={PROMPT} label="Copy prompt" />
          </div>
        </Row>
      </ol>
    </section>
  );
}
