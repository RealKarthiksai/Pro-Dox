"use client";

import { motion, useReducedMotion, useScroll } from "motion/react";

/** A thin bar at the top of the page that fills as you read. Hidden under reduced motion. */
export function ReadingProgress() {
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll();
  if (reduce) return null;
  return <motion.div aria-hidden="true" style={{ scaleX: scrollYProgress }} className="fixed inset-x-0 top-0 z-50 h-0.5 origin-left bg-primary" />;
}
