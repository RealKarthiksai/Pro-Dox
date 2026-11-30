"use client";

import { motion, useReducedMotion } from "motion/react";
import { EASE } from "@/lib/motion";

const ROWS: { depth: number; kind: string; text: string; target?: boolean }[] = [
  { depth: 0, kind: "Title", text: "Getting started" },
  { depth: 1, kind: "Chapter", text: "Setup" },
  { depth: 2, kind: "Section", text: "Install" },
  { depth: 3, kind: "Section", text: "Windows", target: true },
  { depth: 2, kind: "Section", text: "Configure" },
  { depth: 1, kind: "Chapter", text: "Everyday use" },
  { depth: 2, kind: "Section", text: "Search your docs" },
];

/** A sample document unfolding into title, chapters and sections, then one passage with its path. */
export function StructureTree() {
  const reduce = useReducedMotion();
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <ul className="space-y-1.5 rounded-lg border bg-card p-4 text-sm" aria-label="A document split into chapters and sections">
        {ROWS.map((row, i) => (
          <motion.li
            key={row.text}
            initial={reduce ? false : { opacity: 0, x: -12 }}
            whileInView={{ opacity: 1, x: 0 }}
            viewport={{ once: true, margin: "-40px" }}
            transition={reduce ? { duration: 0 } : { duration: 0.35, ease: EASE, delay: i * 0.12 }}
            style={{ marginLeft: row.depth * 16 }}
            className={row.target ? "flex items-center gap-2 font-semibold text-primary" : "flex items-center gap-2"}
          >
            <span className="w-16 shrink-0 text-xs text-muted-foreground">{row.kind}</span>
            <span>{row.text}</span>
          </motion.li>
        ))}
      </ul>
      <motion.figure
        initial={reduce ? false : { opacity: 0, y: 12 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: "-40px" }}
        transition={reduce ? { duration: 0 } : { duration: 0.4, ease: EASE, delay: 1 }}
        className="rounded-lg border bg-card p-4 text-sm"
      >
        <figcaption className="mb-2 text-xs font-semibold text-muted-foreground">One passage, with the path it lives under</figcaption>
        <p className="font-semibold">Setup &gt; Install &gt; Windows</p>
        <p className="mt-2 text-muted-foreground">Run the installer, then open a new terminal and check that the command works.</p>
        <p className="mt-3 text-xs text-muted-foreground">The path tells the reader (and the search) where this text sits in the book.</p>
      </motion.figure>
    </div>
  );
}
