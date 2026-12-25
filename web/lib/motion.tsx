"use client";

import { motion, useReducedMotion } from "motion/react";
import { Children, type ReactNode } from "react";

/** The same curve as `--ease-out` in globals.css. */
export const EASE = [0.23, 1, 0.32, 1] as const;

const STAGGER_STEP = 0.03;
const STAGGER_CAP = 6;

/** Fades up 8px once, when it mounts; renders in place under reduced motion. */
export function Reveal({ children, delay = 0, className }: { children: ReactNode; delay?: number; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: EASE, delay }}
    >
      {children}
    </motion.div>
  );
}

/** Reveals its children one after another (0.03 s apart); items past the 6th share the last delay. */
export function Stagger({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      {Children.map(children, (child, i) => (
        <Reveal delay={Math.min(i, STAGGER_CAP) * STAGGER_STEP}>{child}</Reveal>
      ))}
    </div>
  );
}
