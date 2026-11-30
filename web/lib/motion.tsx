"use client";

import { motion, useReducedMotion } from "motion/react";
import { Children, type ReactNode } from "react";

export const EASE = [0.22, 1, 0.36, 1] as const;

const STAGGER_STEP = 0.04;
const STAGGER_CAP = 12;

/** Fades up 12px the first time it scrolls into view; renders in place under reduced motion. */
export function Reveal({ children, delay = 0, className }: { children: ReactNode; delay?: number; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { opacity: 0, y: 12 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-40px" }}
      transition={{ duration: 0.4, ease: EASE, delay }}
    >
      {children}
    </motion.div>
  );
}

/** Reveals its children one after another (0.04 s apart); items past the 12th share the last delay. */
export function Stagger({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      {Children.map(children, (child, i) => (
        <Reveal delay={Math.min(i, STAGGER_CAP) * STAGGER_STEP}>{child}</Reveal>
      ))}
    </div>
  );
}
