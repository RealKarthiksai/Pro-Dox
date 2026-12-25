"use client";

import { useEffect, useRef } from "react";
import type { ProjectGraph } from "@/lib/api";
import { random, seedOf } from "@/lib/lattice";
import { cn } from "@/lib/utils";
import { fitCanvas, haze, stamp, star, STAR_REACH, withAlpha } from "./sprites";

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const FRAME_MS = 1000 / 30;
/** A full turn takes this long while the pointer is on the card. */
const TURN_MS = 26_000;
const MAX_DOT = 9;

interface Star { angle: number; far: number; r: number }

/** One project's docs as a small galaxy: sorted by path from the middle outwards, sized by length. Radius 1. */
function galaxy(graph: ProjectGraph): { stars: Star[]; links: [Star, Star][] } {
  const key = (n: ProjectGraph["nodes"][number]) => `${n.path}\0${n.doc_id}`;
  const nodes = [...graph.nodes].sort((a, b) => (key(a) < key(b) ? -1 : 1));
  const longest = Math.max(1, ...nodes.map((n) => n.tokens));
  const stars = nodes.map((n, i): Star => {
    const next = random(seedOf(n.doc_id));
    return { angle: i * GOLDEN + (next() - 0.5) * 0.5, far: Math.sqrt((i + 0.5) / nodes.length) * (0.94 + next() * 0.12), r: 0.4 + 0.9 * Math.sqrt(n.tokens / longest) };
  });
  const byId = new Map(nodes.map((n, i) => [n.doc_id, stars[i]]));
  const links = graph.edges.flatMap((e): [Star, Star][] => {
    const [a, b] = [byId.get(e.source), byId.get(e.target)];
    return a && b && a !== b ? [[a, b]] : [];
  });
  return { stars, links };
}

/**
 * One project's docs as a glowing constellation with its real links, in the colour of the nearest `--hue`. Its middle sits at
 * `anchor` (fractions of the box) and its radius is `reach` times the box's shorter side, so it can run off the edges.
 * While the pointer is on the parent, it turns.
 */
export function MiniLobe({ graph, anchor = [0.5, 0.5], reach = 0.5, className }: {
  graph: ProjectGraph; anchor?: readonly [number, number]; reach?: number; className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ax, ay] = anchor;

  useEffect(() => {
    const canvas = ref.current!;
    const host = canvas.parentElement!;
    const { stars, links } = galaxy(graph);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let ctx: CanvasRenderingContext2D | null = null;
    let hue = "";
    let sprite: HTMLCanvasElement | null = null;
    let cloud: HTMLCanvasElement | null = null;
    let turn = 0;
    let frame = 0;
    let last = 0;

    const draw = () => {
      if (!ctx || !sprite || !cloud) return;
      const { clientWidth: w, clientHeight: h } = canvas;
      const radius = reach * Math.min(w, h);
      const [cx, cy] = [ax * w, ay * h];
      const unit = Math.min(MAX_DOT, (radius / Math.sqrt(Math.max(4, stars.length))) * 0.36);
      const at = (s: Star) => ({ x: cx + Math.cos(s.angle + turn) * s.far * radius, y: cy + Math.sin(s.angle + turn) * s.far * radius * 0.82 });
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.2;
      stamp(ctx, cloud, cx, cy, radius * 1.5);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = withAlpha(hue, 0.3);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (const [a, b] of links) {
        const [p, q] = [at(a), at(b)];
        ctx.moveTo(p.x, p.y);
        ctx.quadraticCurveTo((p.x + q.x) / 2 + (cx - p.x) * 0.15, (p.y + q.y) / 2 + (cy - p.y) * 0.15, q.x, q.y);
      }
      ctx.stroke();
      for (const s of stars) {
        const p = at(s);
        stamp(ctx, sprite, p.x, p.y, unit * s.r * STAR_REACH);
      }
      ctx.globalCompositeOperation = "source-over";
    };

    const compose = () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (w === 0 || h === 0) return;
      ctx = fitCanvas(canvas, w, h);
      const own = getComputedStyle(canvas).getPropertyValue("--hue").trim();
      // A custom property keeps its var(): ask the browser for the colour it stands for.
      hue = own.startsWith("#") ? own : getComputedStyle(document.documentElement).getPropertyValue("--foreground").trim();
      sprite = star(hue);
      cloud = haze(hue);
      draw();
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - last < FRAME_MS) return;
      turn += (Math.min(64, now - last) / TURN_MS) * Math.PI * 2;
      last = now;
      draw();
    };
    const start = (e: PointerEvent) => {
      if (e.pointerType === "touch" || calm.matches || frame !== 0) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };

    const resize = new ResizeObserver(compose);
    resize.observe(canvas);
    host.addEventListener("pointerenter", start);
    host.addEventListener("pointerleave", stop);
    return () => {
      stop();
      resize.disconnect();
      host.removeEventListener("pointerenter", start);
      host.removeEventListener("pointerleave", stop);
    };
  }, [graph, ax, ay, reach]);

  return <canvas ref={ref} aria-hidden="true" className={cn("pointer-events-none absolute inset-0 size-full", className)} />;
}
