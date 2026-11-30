"use client";

import { motion, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { EASE } from "@/lib/motion";

const KEYWORD = ["Billing limits", "Refund policy", "Install guide"];
const MEANING = ["Refund policy", "Payment errors", "Billing limits"];
const MERGED = ["Refund policy", "Billing limits", "Payment errors", "Install guide"];
const RULES = [
  "Checked docs come first.",
  "Out-of-date and unchecked docs rank lower.",
  "An exact ID (like REQ-104) is always first.",
];

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="mb-2 text-xs font-semibold text-muted-foreground">{title}</p>
      <ol className="space-y-1.5 text-sm">
        {items.map((it, i) => (
          <motion.li layout transition={{ duration: 0.5, ease: EASE }} key={it} className="flex gap-2 rounded-md bg-muted px-2 py-1">
            <span className="text-muted-foreground">{i + 1}</span>
            {it}
          </motion.li>
        ))}
      </ol>
    </div>
  );
}

/** Two ranked lists merge into one; the button replays it. */
export function FuseRerank() {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, margin: "-80px" });
  const [merged, setMerged] = useState(false);

  useEffect(() => {
    if (!seen) return;
    const timer = setTimeout(() => setMerged(true), reduce ? 0 : 900);
    return () => clearTimeout(timer);
  }, [seen, reduce]);

  return (
    <div ref={ref} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[1fr_1fr_1fr]">
        <List title="Exact words" items={KEYWORD} />
        <List title="Meaning" items={MEANING} />
        <List title={merged ? "Combined, double-checked" : "Combined (not merged yet)"} items={merged ? MERGED : []} />
      </div>
      <Button variant="outline" size="sm" onClick={() => setMerged((m) => !m)} aria-pressed={merged}>
        {merged ? "Show the separate lists" : "Combine the lists"}
      </Button>
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {RULES.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
    </div>
  );
}
