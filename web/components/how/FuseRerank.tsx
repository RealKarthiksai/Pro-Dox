"use client";

import { LayoutGroup, motion, useInView, useReducedMotion } from "motion/react";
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

/** A card keeps the id of the list it came from, so merging slides it from there into its new place. */
const cardId = (title: string) => (KEYWORD.includes(title) ? `exact-${title}` : `meaning-${title}`);

function Card({ id, title, rank, duration }: { id: string; title: string; rank: number; duration: number }) {
  return (
    <motion.li layoutId={id} transition={{ duration, ease: EASE }} className="flex gap-2 rounded-md bg-muted px-2 py-1">
      <span className="text-muted-foreground">{rank}</span>
      {title}
    </motion.li>
  );
}

function Column({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <motion.div layout className="rounded-lg border bg-card p-3">
      <p className="mb-2 text-xs font-semibold text-muted-foreground">{title}</p>
      <ol className="space-y-1.5 text-sm">{children}</ol>
    </motion.div>
  );
}

/** Two ranked lists merge into one; the button replays it. */
export function FuseRerank() {
  const reduce = useReducedMotion();
  const duration = reduce ? 0 : 0.6;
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
      <LayoutGroup>
        <div className={merged ? "grid max-w-sm gap-4" : "grid gap-4 sm:grid-cols-2"}>
          {merged ? (
            <Column title="Combined, double-checked">
              {MERGED.map((t, i) => <Card key={cardId(t)} id={cardId(t)} title={t} rank={i + 1} duration={duration} />)}
            </Column>
          ) : (
            <>
              <Column title="Exact words">
                {KEYWORD.map((t, i) => <Card key={`exact-${t}`} id={`exact-${t}`} title={t} rank={i + 1} duration={duration} />)}
              </Column>
              <Column title="Meaning">
                {MEANING.map((t, i) => <Card key={`meaning-${t}`} id={`meaning-${t}`} title={t} rank={i + 1} duration={duration} />)}
              </Column>
            </>
          )}
        </div>
      </LayoutGroup>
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
