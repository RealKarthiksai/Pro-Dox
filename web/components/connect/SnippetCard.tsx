"use client";

import { AlertTriangle, Check, Copy } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { AnimatedSpan, Terminal, TypingAnimation } from "@/components/ui/terminal";
import type { McpConfig } from "@/lib/api";

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setDone(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDone(false), 2000);
  };
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={done ? "done" : "copy"} initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }} transition={{ duration: 0.12 }} className="inline-flex">
          {done ? <Check aria-hidden="true" className="size-4 text-emerald-600" /> : <Copy aria-hidden="true" className="size-4" />}
        </motion.span>
      </AnimatePresence>
      {done ? "Copied" : "Copy"}
    </Button>
  );
}

/** The ready-to-paste command or JSON, with where to paste it and what to do next. */
export function SnippetCard({ config }: { config: McpConfig }) {
  const reduce = useReducedMotion();
  const typed = config.language === "shell" && !reduce;
  return (
    <section aria-labelledby="snippet-title" className="space-y-4 rounded-xl border p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 id="snippet-title" className="text-lg font-semibold">{config.language === "shell" ? "Paste this command" : "Paste this JSON"}</h2>
        <CopyButton text={config.snippet} />
      </div>
      {typed ? (
        <Terminal className="max-w-none">
          <AnimatedSpan><TypingAnimation duration={3} className="whitespace-pre-wrap break-all">{config.snippet}</TypingAnimation></AnimatedSpan>
        </Terminal>
      ) : (
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-4 text-xs">{config.snippet}</pre>
      )}
      <p className="text-sm"><strong>Where:</strong> {config.where}</p>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        {config.steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
      <p role="note" className="flex items-start gap-2 rounded-lg bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        This key is shown once. Don&apos;t share it or commit it to Git.
      </p>
    </section>
  );
}
