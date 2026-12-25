"use client";

import { CheckCircle2, ChevronDown, Circle, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { CopyButton } from "@/components/onboarding/CopyButton";
import { Button } from "@/components/ui/button";
import type { Me } from "@/lib/api";
import { agentConnections } from "@/lib/brain";
import { cn } from "@/lib/utils";

const HIDDEN_KEY = "prodox.checklist.hidden";
const ASK_TOOLS = ["search_docs", "get_answer_context"];
export const PROMPT = "Use the Pro-Dox tools to find how this project is set up and cite your sources.";
const RING_R = 18;
const RING_LENGTH = 2 * Math.PI * RING_R;

type AgentState = { connected: boolean; asked: boolean };

function ProgressRing({ done, total }: { done: number; total: number }) {
  return (
    <svg viewBox="0 0 44 44" className="size-8 shrink-0 -rotate-90" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <circle cx="22" cy="22" r={RING_R} fill="none" strokeWidth="7" className="stroke-border" />
      <circle cx="22" cy="22" r={RING_R} fill="none" strokeWidth="7" className="stroke-foreground" strokeDasharray={RING_LENGTH} strokeDashoffset={RING_LENGTH * (1 - done / total)} />
    </svg>
  );
}

function Row({ done, title, children }: { done: boolean; title: string; children?: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      {done ? <CheckCircle2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" /> : <Circle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1 space-y-2 text-sm">
        <p className="text-base font-medium">{title}<span className="sr-only">{done ? " (done)" : " (not done yet)"}</span></p>
        {!done && children}
      </div>
    </li>
  );
}

/** The "Get started" checklist, ticked from real state: repos opened, agent connections and the tools agents called. */
export function GetStarted({ me }: { me: Me }) {
  // Read once on first render (this only renders after sign-in data loads) so the list never pops in and shifts the page.
  const [hidden, setHidden] = useState(() => window.localStorage.getItem(HIDDEN_KEY) === "1");
  const [open, setOpen] = useState(false);
  const [agent, setAgent] = useState<AgentState>({ connected: false, asked: false });

  useEffect(() => {
    let cancelled = false;
    const writable = me.projects.filter((p) => p.can?.propose);
    void Promise.allSettled(writable.map((p) => agentConnections(p.id))).then((results) => {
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
  const connect = repo && <Link href={`/p/${repo.id}/connect`} className="link font-medium">Connect Claude Code, Cursor or Antigravity</Link>;
  const next = !repo ? "Next: open a repo" : !agent.connected ? connect : !agent.asked ? "Next: ask your agent" : "All set";

  const hide = () => {
    window.localStorage.setItem(HIDDEN_KEY, "1");
    setHidden(true);
  };

  return (
    <section aria-labelledby="get-started-title" className="min-w-0 flex-1 rounded-xl border">
      <div className="flex min-h-12 items-center gap-3 pr-1 pl-3">
        <ProgressRing done={done} total={steps.length} />
        <h2 id="get-started-title" className="font-semibold whitespace-nowrap">Get started</h2>
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          <span className="whitespace-nowrap">{done} of {steps.length} steps done</span>
          <span className="ml-3 text-foreground max-md:hidden">{next}</span>
        </p>
        <Button variant="ghost" size="icon" aria-label={open ? "Hide the steps" : "Show the steps"} aria-expanded={open} aria-controls="get-started-steps" onClick={() => setOpen(!open)}>
          <ChevronDown aria-hidden="true" className={cn("transition-transform", open && "rotate-180")} />
        </Button>
        <Button variant="ghost" size="icon" className="-ml-3" aria-label="Hide checklist" onClick={hide}><X aria-hidden="true" /></Button>
      </div>
      <ol id="get-started-steps" hidden={!open} className={cn(open && "grid gap-6 px-4 pt-3 pb-5 md:grid-cols-4")}>
        <Row done={steps[0]} title="Sign in" />
        <Row done={steps[1]} title="Open a repo">
          <p className="text-muted-foreground">Pick one of your repos below. Pro-Dox copies its docs to this computer.</p>
        </Row>
        <Row done={steps[2]} title="Connect your agent">
          {connect ?? <p className="text-muted-foreground">Open a repo first</p>}
        </Row>
        <Row done={steps[3]} title="Ask your agent">
          <code className="block rounded-md bg-muted px-2 py-1.5 text-xs">{PROMPT}</code>
          <CopyButton text={PROMPT} label="Copy prompt" />
        </Row>
      </ol>
    </section>
  );
}
