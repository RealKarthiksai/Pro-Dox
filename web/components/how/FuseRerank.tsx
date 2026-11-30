"use client";

import { AnimatePresence, LayoutGroup, motion, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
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

/** Cards found by both searches are merged into one, so the copy in the second list fades out. */
const isDuplicate = (title: string) => KEYWORD.includes(title) && MEANING.includes(title);

function Card({ id, title, rank, duration, fadeOut = false }: { id: string; title: string; rank: number; duration: number; fadeOut?: boolean }) {
  return (
    <motion.li
      layoutId={id}
      transition={{ duration, ease: EASE }}
      exit={fadeOut ? { opacity: 0, transition: { duration: duration === 0 ? 0 : 0.2 } } : undefined}
      className="flex gap-2 rounded-md bg-muted px-2 py-1"
    >
      <span className="text-muted-foreground">{rank}</span>
      {title}
    </motion.li>
  );
}

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="mb-2 text-xs font-semibold text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

/** Two ranked lists merge into one and the rules appear beside it; the button replays it. */
export function FuseRerank() {
  const reduce = useReducedMotion();
  const duration = reduce ? 0 : 0.6;
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, margin: "-35% 0px -35% 0px" });
  const [merged, setMerged] = useState(false);

  useEffect(() => {
    if (!seen) return;
    const timer = setTimeout(() => setMerged(true), reduce ? 0 : 1200);
    return () => clearTimeout(timer);
  }, [seen, reduce]);

  return (
    <div ref={ref} className="space-y-4">
      <LayoutGroup>
        <div className="grid min-h-40 gap-4 sm:grid-cols-2">
          <Column title={merged ? "Combined, double-checked" : "Exact words"}>
            <ol className="space-y-1.5 text-sm">
              {(merged ? MERGED : KEYWORD).map((t, i) => <Card key={cardId(t)} id={cardId(t)} title={t} rank={i + 1} duration={duration} />)}
            </ol>
          </Column>
          <Column title={merged ? "Then these rules apply" : "Similar wording"}>
            <ol className="space-y-1.5 text-sm">
              <AnimatePresence initial={false}>
                {!merged && MEANING.map((t, i) => <Card key={`meaning-${t}`} id={`meaning-${t}`} title={t} rank={i + 1} duration={duration} fadeOut={isDuplicate(t)} />)}
              </AnimatePresence>
            </ol>
            {merged && (
              <motion.ul
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.2, delay: reduce ? 0 : 0.2 }}
                className="list-disc space-y-1 pl-5 text-sm text-muted-foreground"
              >
                {RULES.map((r) => <li key={r}>{r}</li>)}
              </motion.ul>
            )}
          </Column>
        </div>
      </LayoutGroup>
      <Button variant="outline" size="sm" onClick={() => setMerged((m) => !m)} aria-pressed={merged}>
        {merged ? "Show the separate lists" : "Combine the lists"}
      </Button>
    </div>
  );
}
