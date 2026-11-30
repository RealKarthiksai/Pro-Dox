"use client";

import { useInView, useReducedMotion } from "motion/react";
import { forwardRef, useRef, type ReactNode } from "react";
import { AnimatedBeam } from "@/components/ui/animated-beam";
import { cn } from "@/lib/utils";

const Node = forwardRef<HTMLDivElement, { children: ReactNode; className?: string }>(function Node({ children, className }, ref) {
  return (
    <div ref={ref} className={cn("relative z-10 rounded-lg border bg-card px-3 py-2 text-center text-sm font-medium text-card-foreground shadow-xs", className)}>
      {children}
    </div>
  );
});

const MIDDLE = ["Structure map", "Exact words", "Similar wording", "Filters"];

/** The path from your Markdown files to your agent's AI; beams run only while it is on screen. */
export function RetrievalDiagram({ compact = false }: { compact?: boolean }) {
  const reduce = useReducedMotion();
  const container = useRef<HTMLDivElement>(null);
  const inView = useInView(container, { margin: "-40px" });
  const beams = inView && !reduce;
  const files = useRef<HTMLDivElement>(null);
  const middle = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const combine = useRef<HTMLDivElement>(null);
  const cited = useRef<HTMLDivElement>(null);
  const agent = useRef<HTMLDivElement>(null);
  const arrow = (
    <span aria-hidden="true" className={cn("text-muted-foreground", beams && "invisible")}>
      →
    </span>
  );

  if (compact) {
    return (
      <div ref={container} data-compact="true" className="relative flex items-center justify-between gap-6 overflow-hidden py-2">
        <Node ref={files}>Your Markdown files</Node>
        {arrow}
        <Node ref={combine}>Combine + double-check</Node>
        {arrow}
        <Node ref={agent}>Your agent&apos;s AI</Node>
        {beams && (
          <>
            <AnimatedBeam containerRef={container} fromRef={files} toRef={combine} duration={3} />
            <AnimatedBeam containerRef={container} fromRef={combine} toRef={agent} duration={3} delay={0.5} />
          </>
        )}
      </div>
    );
  }

  return (
    <div tabIndex={0} role="region" aria-label="How search works, scroll sideways" className="overflow-x-auto">
      <div ref={container} data-compact="false" className="relative flex min-w-[44rem] items-center justify-between gap-4 py-4">
        <Node ref={files}>Your Markdown files</Node>
        {arrow}
        <div className="flex flex-col gap-3">
          {MIDDLE.map((label, i) => (
            <Node key={label} ref={middle[i]}>
              {label}
            </Node>
          ))}
        </div>
        {arrow}
        <Node ref={combine}>Combine + double-check</Node>
        {arrow}
        <Node ref={cited}>Cited passages</Node>
        {arrow}
        <Node ref={agent}>Your agent&apos;s AI</Node>
        {beams && (
          <>
            {middle.map((ref, i) => (
              <AnimatedBeam key={`in-${i}`} containerRef={container} fromRef={files} toRef={ref} curvature={(1.5 - i) * 30} duration={4} delay={i * 0.2} />
            ))}
            {middle.map((ref, i) => (
              <AnimatedBeam key={`out-${i}`} containerRef={container} fromRef={ref} toRef={combine} curvature={(1.5 - i) * -30} duration={4} delay={1 + i * 0.2} />
            ))}
            <AnimatedBeam containerRef={container} fromRef={combine} toRef={cited} duration={3} delay={2} />
            <AnimatedBeam containerRef={container} fromRef={cited} toRef={agent} duration={3} delay={2.5} />
          </>
        )}
      </div>
    </div>
  );
}
