"use client";

import { useEffect, useMemo, useRef, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { buildScene, draw, readPalette, type BeamState, type Spot, type Star } from "./scene";

const FRAME_MS = 33;
const GATHER_MS = 1100;
const REACH_PX = 26;

interface Props {
  stars: Star[];
  links: readonly (readonly [string, string])[];
  /** The docs fill this element, wherever it sits over the canvas. */
  stage: RefObject<HTMLElement | null>;
  lit?: readonly string[];
  labels?: "all" | "lit";
  /** A thread runs from the lit docs to this element, with one bead per word. */
  thread?: { to: RefObject<HTMLElement | null>; beads: number };
  beam?: { to: RefObject<HTMLElement | null>; state: BeamState };
  onPick?: (id: string) => void;
  className?: string;
}

/**
 * Docs as a slowly turning cloud of light. Every point, link and mote is real. It draws still frames, and moves at 30 frames a
 * second only while visible and never under reduced motion; on touch screens it waits for the first touch. The page says the
 * same in words, so the picture is hidden from screen readers.
 */
export function Constellation({ stars, links, stage, lit, labels = "lit", thread, beam, onPick, className }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useMemo(() => buildScene(stars, links), [stars, links]);
  const live = { scene, lit: new Set(lit), labels, thread, beam, onPick };
  const latest = useRef(live);
  const redraw = useRef<() => void>(() => undefined);
  useEffect(() => {
    latest.current = live;
    redraw.current();
  });

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext("2d");
    if (!el || !g) return;
    const palette = readPalette(el);
    const font = getComputedStyle(el).fontFamily;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let awake = !window.matchMedia("(pointer: coarse)").matches;
    let onScreen = false;
    let ready = false;
    let raf = 0;
    let last = 0;
    let t = 0;
    let gather = still.matches || !awake ? 1 : 0;
    let spots: Spot[] = [];
    let hover: string | null = null;
    let width = 0;
    let height = 0;
    const aim = { x: 0, y: 0 };
    const lean = { x: 0, y: 0 };

    const frame = () => {
      const now = latest.current;
      const box = el.getBoundingClientRect();
      const room = stage.current?.getBoundingClientRect();
      if (!ready || !room || room.width === 0) return;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      if (box.width !== width || box.height !== height) {
        width = box.width;
        height = box.height;
        el.width = Math.round(width * ratio);
        el.height = Math.round(height * ratio);
      }
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.clearRect(0, 0, width, height);
      const ry = room.height / 2 / now.scene.spread;
      const to = now.thread?.to.current?.getBoundingClientRect();
      const end = now.beam?.to.current?.getBoundingClientRect();
      const stacked = end !== undefined && room.top > end.bottom - 8;
      spots = draw(g, now.scene, {
        t,
        gather: 1 - (1 - gather) ** 4,
        width,
        view: {
          cx: room.left - box.left + room.width / 2,
          cy: room.top - box.top + room.height / 2,
          rx: Math.min(room.width / 2 / now.scene.spread, ry * 2.1),
          ry,
        },
        yaw: Math.sin(t * 0.13) * 0.42 + lean.x * 0.22,
        pitch: -0.18 + Math.sin(t * 0.09) * 0.06 + lean.y * 0.12,
        lit: now.lit,
        hover,
        labels: now.labels,
        thread: to && now.thread ? { x: to.left - box.left + 1, y: to.top - box.top + Math.min(28, to.height / 2), beads: now.thread.beads } : undefined,
        beam: end && now.beam ? {
          x: stacked ? end.left - box.left + end.width / 2 : end.right - box.left,
          y: stacked ? end.bottom - box.top : end.top - box.top + end.height / 2,
          state: now.beam.state,
        } : undefined,
        palette,
        font,
      });
    };
    const moving = () => awake && onScreen && !still.matches && document.visibilityState === "visible";
    const loop = (at: number) => {
      raf = 0;
      if (!moving()) return;
      if (at - last >= FRAME_MS) {
        const step = last ? Math.min(100, at - last) : FRAME_MS;
        last = at;
        t += step / 1000;
        gather = Math.min(1, gather + step / GATHER_MS);
        lean.x += (aim.x - lean.x) * 0.08;
        lean.y += (aim.y - lean.y) * 0.08;
        frame();
      }
      raf = requestAnimationFrame(loop);
    };
    const start = () => {
      if (still.matches) gather = 1;
      if (raf) return;
      if (moving()) {
        last = 0;
        raf = requestAnimationFrame(loop);
      } else frame();
    };
    redraw.current = () => { if (!raf) frame(); };

    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      aim.x = (e.clientX / window.innerWidth) * 2 - 1;
      aim.y = (e.clientY / window.innerHeight) * 2 - 1;
      const box = el.getBoundingClientRect();
      let best: string | null = null;
      let near = REACH_PX ** 2;
      if (e.target === el) {
        for (const s of spots) {
          const d = (s.x - (e.clientX - box.left)) ** 2 + (s.y - (e.clientY - box.top)) ** 2;
          if (d < near) {
            near = d;
            best = s.id;
          }
        }
      }
      if (best === hover) return;
      hover = best;
      el.style.cursor = hover && latest.current.onPick ? "pointer" : "";
      redraw.current();
    };
    const click = () => { if (hover) latest.current.onPick?.(hover); };
    const wake = () => {
      awake = true;
      start();
    };

    const seen = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      start();
    });
    const sized = new ResizeObserver(() => redraw.current());
    const begin = () => {
      ready = true;
      seen.observe(el);
      sized.observe(el);
      if (stage.current) sized.observe(stage.current);
    };
    // The picture waits until the page itself is ready.
    const idles = typeof window.requestIdleCallback === "function";
    const idle = idles ? window.requestIdleCallback(begin, { timeout: 800 }) : window.setTimeout(begin, 200);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", wake, { once: true, passive: true });
    document.addEventListener("visibilitychange", start);
    still.addEventListener("change", start);
    el.addEventListener("click", click);
    return () => {
      if (idles) window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
      cancelAnimationFrame(raf);
      redraw.current = () => undefined;
      seen.disconnect();
      sized.disconnect();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", wake);
      document.removeEventListener("visibilitychange", start);
      still.removeEventListener("change", start);
      el.removeEventListener("click", click);
    };
  }, [stage]);

  return <canvas ref={canvas} aria-hidden="true" className={cn("absolute inset-0 size-full", className)} />;
}
