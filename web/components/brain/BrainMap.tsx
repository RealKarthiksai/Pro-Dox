"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { docHref } from "@/lib/api";
import { setPointed, unpoint, useLens, useLit, usePointed, type DocRef, type LensPick, type Lit, type Pointed } from "@/lib/brain";
import { cn } from "@/lib/utils";
import {
  composeScene, dotKey, fitCanvas, marksOf, paintCaptions, paintDim, paintDocs, paintLens, paintLinks, paintLit, paintLobes, paintPointed, readInk,
  type Dot, type Frame, type Ink, type LitDot, type Lobe, type Scene,
} from "./draw";

const LENS = 90;
const LENS_GAIN = 0.6;
const STIFFNESS = 320;
const DAMPING = 30;
const MAX_STEP = 1 / 60;
/** Above this many docs the lens would cost too much per frame; the rest of the map still works. */
const LENS_LIMIT = 2000;
/** Lit dots and lens marks take this long to appear. */
const APPEAR_MS = 160;
const MEASURE = "brain-draw";

interface Point { x: number; y: number }

/** The ask box covers the middle of the bottom edge; the lens buttons, the caption and the list button lie along the top. */
function frameFor(width: number, height: number): Frame {
  if (width >= 1180) return { top: 76, bottom: 44, side: 28, names: true, blocked: [{ left: 0, right: 300, top: 0, bottom: 104 }] };
  // Once results show, a phone's map is a strip with only the list button on it.
  if (height < 200) return { top: 10, bottom: 38, side: 12, names: false, blocked: [{ left: width - 68, right: width, top: 0, bottom: 64 }] };
  return { top: width < 600 ? 112 : 124, bottom: 42, side: 12, names: true, blocked: [] };
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** The canvas side of the map. It draws only when something changed, and its frame loop stops once everything has settled. */
class Painter {
  private scene: Scene | null = null;
  private ink: Ink | null = null;
  private lobes: Lobe[] = [];
  private wanted: Lit[] = [];
  private lit: LitDot[] = [];
  private litLobes = new Set<number>();
  private lens: LensPick | null = null;
  private lensDots: Dot[] = [];
  private pointed: Pointed | null = null;
  private changedAt = 0;
  private scale = new Float32Array(0);
  private speed = new Float32Array(0);
  private pointer: Point | null = null;
  private hovered: Dot | null = null;
  private frame = 0;
  private last = 0;
  private readonly base = document.createElement("canvas");
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");

  constructor(private readonly canvas: HTMLCanvasElement) {}

  setLobes(lobes: Lobe[]): void {
    this.lobes = lobes;
    this.compose();
  }

  /** Lays everything out again and repaints: new data, size, colours or fonts. */
  compose(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (width === 0 || height === 0 || this.lobes.length === 0) return;
    const ctx = fitCanvas(this.canvas, width, height);
    const base = fitCanvas(this.base, width, height);
    if (!ctx || !base) return;
    this.ink = readInk(this.canvas);
    this.scene = composeScene(ctx, this.ink, this.lobes, width, height, frameFor(width, height));
    this.scale = new Float32Array(this.scene.dots.length).fill(1);
    this.speed = new Float32Array(this.scene.dots.length);
    this.hovered = null;
    paintLobes(base, this.scene, this.ink);
    this.placeLit();
    this.placeLens();
    this.draw(performance.now());
  }

  /** Observers also report the size the map was first drawn at; that needs no second layout. */
  resized(): void {
    if (this.scene?.width !== this.canvas.clientWidth || this.scene.height !== this.canvas.clientHeight) this.compose();
  }

  setLit(lit: Lit[]): void {
    this.wanted = lit;
    this.placeLit();
    this.appear();
  }

  setLens(lens: LensPick | null): void {
    this.lens = lens;
    this.placeLens();
    this.appear();
  }

  setPointed(pointed: Pointed | null): void {
    this.pointed = pointed;
    this.wake();
  }

  /** The number of this dot while it is lit (0 without one), "lens" while a lens marks it, or null. */
  marked(dot: Dot): number | "lens" | null {
    const lit = this.lit.find((l) => l.dot === dot);
    if (lit) return lit.n ?? 0;
    return this.lit.length === 0 && this.lensDots.includes(dot) ? "lens" : null;
  }

  /** Moves the lens and returns the doc under the pointer, if any. */
  point(pointer: Point | null): Dot | null {
    this.pointer = pointer;
    const hit = pointer ? this.dotAt(pointer) : null;
    const changed = hit !== this.hovered;
    this.hovered = hit;
    if (changed || this.lensOn()) this.wake();
    return hit;
  }

  dotAt({ x, y }: Point): Dot | null {
    if (!this.scene) return null;
    let best: Dot | null = null;
    let bestDistance = (this.scene.cell * 0.6) ** 2;
    for (const dots of [this.scene.dots, this.scene.rings]) {
      for (const d of dots) {
        const distance = (d.x - x) ** 2 + (d.y - y) ** 2;
        if (distance < bestDistance) [best, bestDistance] = [d, distance];
      }
    }
    return best;
  }

  /** The project whose lobe or name is at this point. */
  projectAt({ x, y }: Point): string | null {
    const lobe = this.scene?.lobes.find((l) =>
      Math.hypot(l.x - x, l.y - y) <= l.r || (Math.abs(l.x - x) <= l.caption.width / 2 && y < l.y && y > l.y - l.r - l.caption.size * 1.3));
    return lobe?.project?.id ?? null;
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private placeLit(): void {
    const { scene } = this;
    this.lit = this.wanted.flatMap(({ projectId, docId, n }) => {
      const dot = scene?.byKey.get(dotKey(projectId, docId));
      return dot ? [{ dot, n }] : [];
    });
    this.litLobes = new Set(this.lit.map((l) => l.dot.lobe));
  }

  private placeLens(): void {
    const { scene } = this;
    this.lensDots = scene && this.lens ? this.lens.docs.flatMap((d) => marksOf(scene, d.projectId, d.docId)) : [];
  }

  private appear(): void {
    this.changedAt = performance.now();
    this.wake();
  }

  private lensOn(): boolean {
    return !this.calm.matches && this.scale.length <= LENS_LIMIT;
  }

  private wake(): void {
    if (this.frame !== 0 || !this.scene) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    this.frame = 0;
    const moving = this.stepLens(Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const drawing = this.draw(now);
    if (moving || drawing) this.frame = requestAnimationFrame(this.tick);
    // Measures pile up in the browser's timeline, so clear them whenever the map comes to rest.
    else performance.clearMeasures(MEASURE);
  };

  /** Advances the springs; true while any dot still moves. */
  private stepLens(elapsed: number): boolean {
    const { scene, scale, speed, pointer } = this;
    if (!scene || !this.lensOn()) return false;
    const span = Math.min(elapsed, 4 * MAX_STEP);
    const steps = Math.max(1, Math.ceil(span / MAX_STEP));
    const dt = span / steps;
    let moving = false;
    for (let i = 0; i < scale.length; i++) {
      const d = scene.dots[i];
      let target = 1;
      if (pointer) {
        const distance = Math.hypot(d.x - pointer.x, d.y - pointer.y);
        if (distance < LENS) target += LENS_GAIN * (1 - (distance / LENS) ** 2);
      }
      if (target === 1 && scale[i] === 1) continue;
      for (let s = 0; s < steps; s++) {
        speed[i] += (STIFFNESS * (target - scale[i]) - DAMPING * speed[i]) * dt;
        scale[i] += speed[i] * dt;
      }
      if (Math.abs(target - scale[i]) < 0.004 && Math.abs(speed[i]) < 0.04) {
        scale[i] = target;
        speed[i] = 0;
      } else moving = true;
    }
    return moving;
  }

  /** Paints one frame; true while lit dots or lens marks are still appearing. */
  private draw(now: number): boolean {
    const { scene, ink, lens } = this;
    const ctx = this.canvas.getContext("2d");
    if (!scene || !ink || !ctx) return false;
    const start = performance.now();
    const shows = this.lit.length > 0 || this.lensDots.length > 0;
    const progress = this.calm.matches || !shows ? 1 : Math.min(1, Math.max(0, (now - this.changedAt) / APPEAR_MS));
    ctx.clearRect(0, 0, scene.width, scene.height);
    ctx.drawImage(this.base, 0, 0, scene.width, scene.height);
    paintDocs(ctx, this.swollen(scene), ink);
    if (this.hovered) paintLinks(ctx, scene, ink, this.hovered);
    if (this.lit.length > 0) paintDim(ctx, scene, ink, this.litLobes);
    else if (lens && this.lensDots.length > 0) paintLens(ctx, scene, ink, this.lensDots, lens.key, easeOut(progress));
    paintCaptions(ctx, scene, ink);
    for (const l of this.lit) paintLit(ctx, scene, ink, l, easeOut(progress));
    this.drawPointed(ctx, scene, ink);
    performance.measure(MEASURE, { start, end: performance.now() });
    return progress < 1;
  }

  /** The dot of the card or row a person points at. A dot pointed at on the map itself already has its tooltip. */
  private drawPointed(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink): void {
    const { pointed } = this;
    if (pointed?.from !== "list") return;
    for (const dot of marksOf(scene, pointed.projectId, pointed.docId).slice(0, 1)) {
      const lit = this.lit.find((l) => l.dot === dot) ?? null;
      paintPointed(ctx, scene, ink, dot, lit, this.marked(dot) === "lens" ? this.lens!.key : null, pointed.docId ? dot.title : dot.own?.project);
    }
  }

  private *swollen(scene: Scene): Generator<{ x: number; y: number; r: number; own?: Dot["own"] }> {
    for (let i = 0; i < this.scale.length; i++) {
      const s = this.scale[i];
      const { x, y, r, own } = scene.dots[i];
      if (s !== 1) yield { x, y, r: r * s, own };
    }
  }
}

interface Tip { dot: Dot; left: number; top: number; below: boolean; hint: string }

const TIP_HALF = 140;

/**
 * The map of every project: one blob per project, one dot per doc. `BrainList` says the same in text.
 * A lit or marked dot belongs to a card below the map: clicking it calls `onPick`; any other dot opens its doc.
 */
export function BrainMap({ lobes, label, className, reasonOf, onPick }: {
  lobes: Lobe[]; label: string; className?: string; reasonOf: (doc: DocRef) => string | undefined; onPick: (doc: DocRef) => void;
}) {
  const router = useRouter();
  const canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef<Painter | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const lit = useLit();
  const lens = useLens();
  const pointed = usePointed();

  useEffect(() => {
    const el = canvas.current!;
    const p = new Painter(el);
    painter.current = p;
    let live = true;
    const repaint = () => { if (live) p.compose(); };
    const resize = new ResizeObserver(() => { if (live) p.resized(); });
    resize.observe(el);
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", repaint);
    // Names are measured and drawn in the display font, so lay out again if it was not here yet.
    const font = `700 20px ${getComputedStyle(el).fontFamily}`;
    if (!document.fonts.check(font)) document.fonts.load(font).then(repaint, () => undefined);
    return () => {
      live = false;
      p.stop();
      resize.disconnect();
      dark.removeEventListener("change", repaint);
      painter.current = null;
    };
  }, []);

  useEffect(() => {
    painter.current?.setLobes(lobes);
    setTip(null);
  }, [lobes]);
  useEffect(() => painter.current?.setLit(lit), [lit]);
  useEffect(() => painter.current?.setLens(lens), [lens]);
  useEffect(() => painter.current?.setPointed(pointed), [pointed]);
  useEffect(() => () => unpoint("map"), []);

  const at = (e: React.MouseEvent): Point => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };

  /** In the "Just started" lens a dot stands for its whole project. */
  const refOf = (dot: Dot): DocRef => ({ projectId: dot.projectId, docId: lens?.key === "started" && dot.own ? "" : dot.docId });

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "touch") return;
    const el = e.currentTarget;
    const point = at(e);
    const dot = painter.current?.point(point) ?? null;
    el.style.cursor = dot || painter.current?.projectAt(point) ? "pointer" : "";
    if (dot === (tip?.dot ?? null)) return;
    const mark = dot && painter.current!.marked(dot);
    if (dot && mark !== null) setPointed({ ...refOf(dot), from: "map" });
    else unpoint("map");
    const below = dot !== null && dot.y < 150;
    setTip(dot && {
      dot,
      hint: mark === null ? "Open" : mark === "lens" ? "Go to it in the list" : mark > 0 ? `Go to [${mark}]` : "Go to it in the list",
      below,
      left: Math.max(TIP_HALF + 8, Math.min(dot.x, el.clientWidth - TIP_HALF - 8)),
      top: below ? dot.y + dot.r + 18 : dot.y - dot.r - 18,
    });
  };

  const onLeave = () => {
    painter.current?.point(null);
    setTip(null);
    unpoint("map");
  };

  const onClick = (e: React.MouseEvent) => {
    const dot = painter.current?.dotAt(at(e));
    const project = painter.current?.projectAt(at(e));
    if (dot && painter.current!.marked(dot) !== null) onPick(refOf(dot));
    else if (dot) router.push(dot.docId ? docHref(dot.projectId, dot.docId) : `/p/${dot.projectId}`);
    else if (project) router.push(`/p/${project}`);
  };

  return (
    <div className={className} data-pointed={pointed ? pointed.docId || pointed.projectId : undefined}>
      <canvas ref={canvas} role="img" aria-label={label} className="block size-full font-display" onPointerMove={onMove} onPointerLeave={onLeave} onClick={onClick} />
      {tip && (
        <div
          aria-hidden="true"
          className={cn("pointer-events-none absolute z-10 w-max max-w-[280px] -translate-x-1/2 rounded-lg bg-[#F4F4EF] px-3.5 py-2 text-on-lobe", !tip.below && "-translate-y-full")}
          style={{ left: tip.left, top: tip.top }}
        >
          <p className="line-clamp-2 text-sm font-semibold">{tip.dot.title}</p>
          <p className="font-mono text-xs break-all text-[#5A5B52]">{tip.dot.docId ? tip.dot.path : "No docs yet"}</p>
          {tip.dot.own && tip.dot.docId && <p className="text-xs">{tip.dot.own.project}</p>}
          {reasonOf(refOf(tip.dot)) && <p className="text-xs">{reasonOf(refOf(tip.dot))}</p>}
          <p className="mt-1 text-xs font-semibold">{tip.hint}</p>
        </div>
      )}
    </div>
  );
}
