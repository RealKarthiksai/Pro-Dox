"use client";

import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { useIsland, useIslandState } from "@/lib/island";
import { cn } from "@/lib/utils";
import type { WorkspaceParams } from "@/lib/workspace";

type Mode = "ask" | "find" | "start";
const MODES: { mode: Mode; name: string; submit: string }[] = [
  { mode: "ask", name: "Ask", submit: "Find passages" },
  { mode: "find", name: "Find", submit: "Search" },
  { mode: "start", name: "Start a doc", submit: "Start the doc" },
];
const REASON = "composer";
const ROWS = 4;

/** The workspace's one box. What it finds is shown to this person only; nothing is stored. */
export function Composer({ canWrite, to, keep, q, as }: { canWrite: boolean; to: (p: WorkspaceParams) => string; keep: WorkspaceParams; q: string; as: "ask" | "find" }) {
  const router = useRouter();
  const { hide, show } = useIsland();
  const { reasons } = useIslandState();
  const editing = reasons.includes("editing");
  const [text, setText] = useState(q);
  const [mode, setMode] = useState<Mode>(as);

  useEffect(() => {
    setText(q);
    if (q) setMode(as);
  }, [q, as]);
  // One ask control at a time: the pill steps aside while this box is here.
  useEffect(() => {
    if (editing) return;
    hide(REASON);
    return () => show(REASON);
  }, [editing, hide, show]);

  if (editing) return null;
  const chosen = MODES.find((m) => m.mode === mode)!;
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const asked = text.trim();
    if (mode === "start") router.push(to({ new: true, title: asked || null }));
    else if (asked) router.push(to({ ...keep, q: asked, as: mode }));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    submit();
  };
  return (
    <form onSubmit={submit} className="shrink-0 px-3 pt-2 pb-3 md:px-4">
      <div className="rounded-[28px] border-[1.5px] border-input bg-card px-4 pt-2 pb-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
        <textarea
          id="composer" aria-label="Ask, search or start a doc" placeholder="Ask, search or start a doc" rows={Math.min(ROWS, text.split("\n").length)}
          className="block min-h-11 w-full resize-none bg-transparent py-2.5 outline-none placeholder:text-muted-foreground" value={text}
          onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown}
        />
        <div className="flex flex-wrap items-center gap-1">
          <div role="group" aria-label="What to do" className="flex gap-1">
            {MODES.filter((m) => m.mode !== "start" || canWrite).map((m) => (
              <button key={m.mode} type="button" aria-pressed={mode === m.mode} onClick={() => setMode(m.mode)}
                className={cn("min-h-11 rounded-full px-3.5 text-sm font-medium", mode === m.mode ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
                {m.name}
              </button>
            ))}
          </div>
          <Button type="submit" size="icon" aria-label={chosen.submit} title={chosen.submit} className="ml-auto" disabled={mode !== "start" && !text.trim()}>
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      </div>
      <p className="mt-1.5 px-4 text-[0.8125rem] text-muted-foreground">Only you see this. Nothing is posted to anyone.</p>
    </form>
  );
}
