import type { GraphEdge, Project, ProjectGraph } from "@/lib/api";
import type { LobeHue } from "@/lib/brain";
import { hexSpiral, layoutLobe, packLobes, type Focus, type Rect, type Room } from "@/lib/lattice";
import { LENS_NAMES, startedProjects, type LensKey } from "@/lib/lenses";

export interface Lobe { project: Project; graph: ProjectGraph; hue: LobeHue }

/** Colours and fonts as the page resolves them right now. */
export interface Ink { lobe: string[]; ink: string; lit: string; display: string; sans: string; mono: string }

/** One doc, placed in CSS pixels; with an empty `docId`, a project without docs. */
export interface Dot {
  docId: string; projectId: string; title: string; path: string; lobe: number; x: number; y: number; r: number;
  /** Set in the "Just started" lobe, whose docs keep their project's colour. */
  own?: { hue: LobeHue; project: string };
}

interface Caption { text: string; count: string; size: number; width: number; countX: number }
/** `project` is null for the lobe that gathers the projects just started. */
interface PlacedLobe { project: Project | null; hue: LobeHue | null; x: number; y: number; r: number; above: number; empty: boolean; caption: Caption }

export interface Scene {
  width: number; height: number; cell: number; lobes: PlacedLobe[]; dots: Dot[];
  /** The projects without docs in the "Just started" lobe. */
  rings: Dot[];
  byKey: Map<string, Dot>; edges: Map<string, Dot[]>;
}

/** The map panel is ink in both colour schemes, so its light text is fixed too. */
const PAPER = "#F4F4EF";
const QUIET = "#A9AA9C";
/** How far a lobe's colour reaches around each dot, in cells: the circles merge into one blob. */
const BLOB = 0.95;
const EMPTY_RADIUS = 1.3;
const MAX_CELL = 84;
const LIT_MIN_RADIUS = 9.5;
/** Below this cell size numbers would cover each other, so lit dots are drawn without them. */
const NUMBER_CELL = 11;
const LIT_SMALL_RADIUS = 5.5;
/** The "Just started" lobe: a quiet blob, its few marks spread out so that each can be hit. */
const STARTED_BLOB = "#34352C";
const STARTED_SPREAD = 1.7;
const STARTED_RING = 0.36;
const LENS_DIM = 0.6;
const LIT_DIM = 0.66;
/** How much a dot grows while its card or row is pointed at. */
const POINTED_GAIN = 1.5;

export function readInk(el: HTMLElement): Ink {
  const root = getComputedStyle(document.documentElement);
  const v = (name: string) => root.getPropertyValue(name).trim();
  return {
    lobe: [1, 2, 3, 4, 5, 6].map((n) => v(`--lobe-${n}`)),
    ink: v("--on-lobe"),
    lit: v("--lit"),
    display: getComputedStyle(el).fontFamily,
    sans: getComputedStyle(document.body).fontFamily,
    mono: v("--font-geist-mono") || "monospace",
  };
}

/** Sizes the canvas to its box at the device's density (2x at most) and returns a context in CSS pixels. */
export function fitCanvas(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

const bareName = (project: Project) => project.name.split("/").pop() ?? project.name;

/** One project's dots around the middle of their blob, in lattice cells, with the radius that holds it and how far it reaches up. */
export function shapeLobe(graph: ProjectGraph) {
  const raw = layoutLobe(graph.nodes);
  if (raw.length === 0) return { dots: raw, above: EMPTY_RADIUS, radius: EMPTY_RADIUS };
  const xs = raw.map((d) => d.x);
  const ys = raw.map((d) => d.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const dots = raw.map((d) => ({ ...d, x: d.x - cx, y: d.y - cy }));
  return { dots, above: cy - Math.min(...ys) + BLOB, radius: Math.max(...dots.map((d) => Math.hypot(d.x, d.y))) + BLOB };
}

interface Mark { docId: string; x: number; y: number; r: number }
/** What becomes one lobe: a project, or every project just started. */
interface Plot { name: string; count: number; lobe: Lobe | null; dots: Mark[]; members: { lobe: Lobe; mark: Mark }[]; above: number; radius: number }

function plotOf(lobe: Lobe): Plot {
  const { dots, above, radius } = shapeLobe(lobe.graph);
  return {
    name: bareName(lobe.project), count: lobe.graph.nodes.length, lobe, above, radius, members: [],
    dots: dots.map((d) => ({ docId: d.doc_id, x: d.x, y: d.y, r: d.r })),
  };
}

/** One mark per doc, one ring per project without docs, project after project. */
function startedPlot(lobes: Lobe[]): Plot {
  const items = lobes.flatMap((lobe) => {
    const docs = layoutLobe(lobe.graph.nodes);
    return docs.length > 0 ? docs.map((d) => ({ lobe, docId: d.doc_id, r: d.r })) : [{ lobe, docId: "", r: STARTED_RING }];
  });
  const cells = hexSpiral(items.length);
  const members = items.map(({ lobe, docId, r }, i) => ({
    lobe, mark: { docId, x: cells[i].x * STARTED_SPREAD, y: cells[i].y * STARTED_SPREAD, r: r * STARTED_SPREAD },
  }));
  const xs = members.map((m) => m.mark.x);
  const ys = members.map((m) => m.mark.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  for (const { mark } of members) {
    mark.x -= cx;
    mark.y -= cy;
  }
  const reach = BLOB * STARTED_SPREAD;
  return {
    name: LENS_NAMES.started, count: lobes.length, lobe: null, dots: [], members,
    above: cy - Math.min(...ys) + reach, radius: Math.max(...members.map(({ mark }) => Math.hypot(mark.x, mark.y))) + reach,
  };
}

function plotsFor(lobes: Lobe[]): Plot[] {
  const few = startedProjects(lobes);
  const plots = lobes.filter((l) => !few.has(l.project.id)).map(plotOf);
  if (few.size > 0) plots.push(startedPlot(lobes.filter((l) => few.has(l.project.id))));
  return plots;
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Where lobes may go: the canvas minus these margins and minus the `blocked` places (in pixels of the canvas). */
export interface Frame { top: number; bottom: number; side: number; blocked: Rect[]; names: boolean }

interface Layout { cell: number; centres: { x: number; y: number }[]; captions: Caption[] }

// Filling from one side packs tighter than filling from the middle; which side works best depends on the sizes, so each is tried.
const FOCI: Focus[] = [
  { x: 0, y: 0.5, lean: 2.5 }, { x: 0, y: 0, lean: 1.6 }, { x: 0, y: 1, lean: 2.5 }, { x: 0.3, y: 1, lean: 0.9 }, { x: 0.5, y: 0.5, lean: 1.6 },
];
const MIN_CELL = 1;
/** Panels narrower than this get smaller names. */
const PHONE = 600;
const SEARCH_STEPS = 4;
/** With more projects than this, one focus has to do: every try costs more, and they differ less. */
const MANY_LOBES = 16;
/** With names, lobes smaller than this are no longer readable as dots; then only the largest keep their name. */
const NAMES_MIN_CELL = 4;
const FEW_NAMES = 3;
/** How far apart, in cells, two lobes of one hue must be, and how far they should be if that costs little size. */
const HUE_GAP_MIN = 3;
const HUE_GAPS = [9, 6];
const HUE_GAP_COST = 0.94;

/** Arranges every lobe with its name above it, as large as fits. The same docs in the same box always land in the same places. */
export function composeScene(ctx: CanvasRenderingContext2D, ink: Ink, lobes: Lobe[], width: number, height: number, frame: Frame): Scene {
  const plots = plotsFor(lobes);
  const radii = plots.map((p) => p.radius);
  const hues = plots.map((p) => p.lobe?.hue ?? 0);
  const texts = measureNames(ctx, ink, plots, width < PHONE);
  const tries = frame.names ? [plots.length, FEW_NAMES, 0] : [0];
  let layout: Layout | null = null;
  for (const names of tries) {
    layout = largest(texts, hues, radii, width, height, frame, names) ?? layout;
    if (layout && layout.cell >= NAMES_MIN_CELL) break;
  }
  // Only a panel with hundreds of projects gets here: draw what fits, all in the middle.
  layout ??= { cell: MIN_CELL, captions: plots.map(() => NO_CAPTION), centres: plots.map(() => ({ x: width / 2, y: height / 2 })) };
  return place(plots, layout, width, height);
}

const NO_CAPTION: Caption = { text: "", count: "", size: 0, width: 0, countX: 0 };

/** Measured once per name at this size; other sizes scale from it. */
const MEASURE_PX = 100;

interface Name { text: string; count: string; textWidth: number; countWidth: number }

function measureNames(ctx: CanvasRenderingContext2D, ink: Ink, plots: Plot[], small: boolean): Name[] {
  return plots.map((plot) => {
    const text = shorten(plot.name, small ? 18 : 24);
    const count = String(plot.count);
    ctx.font = `700 ${MEASURE_PX}px ${ink.display}`;
    const textWidth = ctx.measureText(text).width / MEASURE_PX;
    ctx.font = `400 ${MEASURE_PX}px ${ink.mono}`;
    return { text, count, textWidth, countWidth: ctx.measureText(count).width / MEASURE_PX };
  });
}

const countSize = (size: number) => Math.max(11, size * 0.5);

function caption({ text, count, textWidth, countWidth }: Name, radius: number, small: boolean): Caption {
  const size = Math.min(small ? 15 : 34, Math.max(small ? 11 : 15, radius * 0.24));
  const countX = textWidth * size + 4;
  return { text, count, size, countX, width: countX + countWidth * countSize(size) };
}

/** The largest arrangement with the names of the `names` biggest lobes, or null if none fits. */
function largest(
  texts: Name[], hues: number[], radii: number[], width: number, height: number, frame: Frame, names: number,
): Layout | null {
  const roomW = Math.max(1, width - frame.side * 2);
  const roomH = Math.max(1, height - frame.top - frame.bottom);
  const named = new Set(radii.map((_, i) => i).sort((a, b) => radii[b] - radii[a] || a - b).slice(0, names));
  // Names have a fixed pixel size while lobes scale, so every scale is its own packing problem.
  const attempt = (cell: number, focus: Focus, hueGap: number): Layout | null => {
    const captions = texts.map((t, i) => (named.has(i) ? caption(t, radii[i] * cell, width < PHONE) : NO_CAPTION));
    const room: Room = {
      width: roomW / cell,
      height: roomH / cell,
      hues,
      hueGap,
      captions: captions.map((c) => (c.width > 0 ? { w: (c.width + 14) / cell, h: (c.size * 1.15 + 4) / cell } : { w: 0, h: 0 })),
      blocked: frame.blocked.map((z) => ({
        left: (z.left - frame.side) / cell, right: (z.right - frame.side) / cell, top: (z.top - frame.top) / cell, bottom: (z.bottom - frame.top) / cell,
      })),
    };
    const centres = packLobes(radii, room, focus);
    return centres && { cell, captions, centres: centres.map((c) => ({ x: frame.side + c.x * cell, y: frame.top + c.y * cell })) };
  };
  // No arrangement can be larger than one that covers the whole room.
  const ceiling = Math.min(MAX_CELL, Math.sqrt((roomW * roomH) / radii.reduce((sum, r) => sum + Math.PI * r * r, 0)));
  const foci = radii.length > MANY_LOBES ? FOCI.slice(0, 1) : FOCI;
  const search = (hueGap: number, atLeast: number): Layout | null => {
    let best: Layout | null = null;
    for (const focus of foci) {
      // A focus that cannot beat the best by a little is not worth a full search.
      let low: number = best ? best.cell * 1.03 : Math.max(atLeast, MIN_CELL);
      let high = ceiling;
      if (low > high) break;
      if (!best && atLeast < ceiling) {
        // Come down from the ceiling: tiny scales mean huge rooms, which are slow to fill and never the answer.
        for (low = ceiling; low > atLeast && !attempt(low, focus, hueGap); low *= 0.8) high = low;
        low = Math.max(low, atLeast);
      }
      const first = attempt(low, focus, hueGap);
      if (!first) continue;
      best = first;
      for (let step = 0; step < SEARCH_STEPS && high - low > 0.02 * low; step++) {
        const cell = (low + high) / 2;
        const layout = attempt(cell, focus, hueGap);
        if (layout) {
          low = cell;
          best = layout;
        } else high = cell;
      }
    }
    return best;
  };
  const base = search(HUE_GAP_MIN, MIN_CELL) ?? search(0, MIN_CELL);
  if (!base) return null;
  for (const hueGap of HUE_GAPS) {
    for (const focus of foci) {
      const wider = attempt(base.cell * HUE_GAP_COST, focus, hueGap);
      if (wider) return wider;
    }
  }
  return base;
}

function place(plots: Plot[], { cell, centres, captions }: Layout, width: number, height: number): Scene {
  const dots: Dot[] = [];
  const rings: Dot[] = [];
  const byKey = new Map<string, Dot>();
  const edges = new Map<string, Dot[]>();
  const lobes = plots.map((plot, i): PlacedLobe => {
    const c = centres[i];
    const own = plot.lobe;
    const marks = own ? plot.dots.map((mark) => ({ lobe: own, mark })) : plot.members;
    const nodes = new Map(marks.map(({ lobe }) => [lobe, new Map(lobe.graph.nodes.map((n) => [n.doc_id, n]))]));
    for (const { lobe, mark } of marks) {
      const node = nodes.get(lobe)!.get(mark.docId);
      const dot: Dot = {
        docId: mark.docId, projectId: lobe.project.id, title: node?.title ?? lobe.project.name, path: node?.path ?? "",
        lobe: i, x: c.x + mark.x * cell, y: c.y + mark.y * cell, r: mark.r * cell,
        ...(!own && { own: { hue: lobe.hue, project: bareName(lobe.project) } }),
      };
      (node ? dots : rings).push(dot);
      byKey.set(dotKey(dot.projectId, dot.docId), dot);
    }
    for (const lobe of nodes.keys()) linkDots(lobe.graph.edges, lobe.project.id, byKey, edges);
    return {
      project: own?.project ?? null, hue: own?.hue ?? null, x: c.x, y: c.y, r: plot.radius * cell, above: plot.above * cell,
      empty: marks.length === 0, caption: captions[i],
    };
  });
  return { width, height, cell, lobes, dots, rings, byKey, edges };
}

/** The marks of one doc, or of a whole project just started (an empty `docId`). */
export function marksOf(scene: Scene, projectId: string, docId: string): Dot[] {
  const dot = scene.byKey.get(dotKey(projectId, docId));
  if (dot) return [dot];
  return docId === "" ? scene.dots.filter((d) => d.own && d.projectId === projectId) : [];
}

export const dotKey = (projectId: string, docId: string) => `${projectId}\0${docId}`;

function linkDots(links: GraphEdge[], projectId: string, byKey: Map<string, Dot>, edges: Map<string, Dot[]>): void {
  const add = (from: string, to: Dot) => {
    const key = dotKey(projectId, from);
    const list = edges.get(key);
    if (list) list.push(to);
    else edges.set(key, [to]);
  };
  for (const e of links) {
    const a = byKey.get(dotKey(projectId, e.source));
    const b = byKey.get(dotKey(projectId, e.target));
    if (!a || !b) continue;
    add(e.source, b);
    add(e.target, a);
  }
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, 2 * Math.PI);
}

/** The part that only changes with the data, the size or the colour scheme: coloured blobs with their printed dots. */
export function paintLobes(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink): void {
  ctx.clearRect(0, 0, scene.width, scene.height);
  scene.lobes.forEach((lobe, i) => {
    const colour = lobe.hue ? ink.lobe[lobe.hue - 1] : STARTED_BLOB;
    if (lobe.empty) {
      dashedRing(ctx, lobe.x, lobe.y, lobe.r - 2, colour);
      return;
    }
    const reach = scene.cell * BLOB * (lobe.hue ? 1 : STARTED_SPREAD);
    ctx.fillStyle = colour;
    ctx.beginPath();
    for (const d of scene.dots) if (d.lobe === i) disc(ctx, d.x, d.y, reach);
    for (const d of scene.rings) if (d.lobe === i) disc(ctx, d.x, d.y, reach);
    ctx.fill();
  });
  for (const d of scene.rings) dashedRing(ctx, d.x, d.y, d.r, ink.lobe[d.own!.hue - 1]);
  paintDocs(ctx, scene.dots, ink);
}

function dashedRing(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string, width = 2): void {
  // Short dashes on a small ring, so that it still reads as broken.
  const dash = Math.min(3, (2 * Math.PI * r) / 24);
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.setLineDash([dash, dash * 2 + width / 2]);
  ctx.lineCap = "round";
  ctx.beginPath();
  disc(ctx, x, y, r);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineCap = "butt";
}

/** Darkens the lobes that hold no match, so the lit ones stand out. The panel behind them is the same ink. */
export function paintDim(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink, litLobes: Set<number>, alpha = LIT_DIM): void {
  ctx.fillStyle = ink.ink;
  ctx.globalAlpha = alpha;
  scene.lobes.forEach((lobe, i) => {
    if (litLobes.has(i)) return;
    ctx.beginPath();
    disc(ctx, lobe.x, lobe.y, lobe.r + 2);
    ctx.fill();
  });
  ctx.globalAlpha = 1;
}

const captionLeft = (scene: Scene, { x, caption }: PlacedLobe) => Math.min(scene.width - caption.width - 8, Math.max(8, x - caption.width / 2));
const captionBase = ({ y, above, caption }: PlacedLobe) => y - above - 2 - caption.size * 0.28;

export function paintCaptions(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink): void {
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  for (const lobe of scene.lobes) {
    const { caption } = lobe;
    if (caption.width === 0) continue;
    const left = captionLeft(scene, lobe);
    const base = captionBase(lobe);
    ctx.fillStyle = PAPER;
    ctx.font = `700 ${caption.size}px ${ink.display}`;
    ctx.fillText(caption.text, left, base);
    ctx.fillStyle = QUIET;
    ctx.font = `400 ${countSize(caption.size)}px ${ink.mono}`;
    ctx.fillText(caption.count, left + caption.countX, base - caption.size * 0.36);
  }
}

/** The links of the doc under the pointer, as ink lines on its lobe. */
export function paintLinks(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink, from: Dot): void {
  const lobe = scene.lobes[from.lobe];
  ctx.strokeStyle = ink.ink;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const to of scene.edges.get(dotKey(from.projectId, from.docId)) ?? []) {
    ctx.moveTo(from.x, from.y);
    ctx.quadraticCurveTo((from.x + to.x + lobe.x) / 3, (from.y + to.y + lobe.y) / 3, to.x, to.y);
  }
  ctx.stroke();
}

/** A lit doc and its number. */
export interface LitDot { dot: Dot; n?: number }

export function paintLit(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink, { dot, n }: LitDot, size: number): void {
  if (size <= 0) return;
  const numbered = scene.cell >= NUMBER_CELL;
  const r = Math.max(numbered ? LIT_MIN_RADIUS : LIT_SMALL_RADIUS, Math.min(20, scene.cell * 0.46), dot.r) * size;
  ctx.fillStyle = ink.lit;
  ctx.strokeStyle = ink.ink;
  ctx.lineWidth = 2;
  ctx.beginPath();
  disc(ctx, dot.x, dot.y, r);
  ctx.fill();
  ctx.stroke();
  if (n === undefined || !numbered || size < 1) return;
  ctx.fillStyle = ink.ink;
  ctx.font = `600 ${Math.min(20, Math.max(11, r * 0.95))}px ${ink.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(n), dot.x, dot.y + 0.5);
}

const NOTHING = new Set<number>();

/** A lens: every lobe steps back and the chosen docs come forward, each lens with its own shape. */
export function paintLens(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink, dots: Dot[], key: LensKey, strength: number): void {
  paintDim(ctx, scene, ink, NOTHING, LENS_DIM * strength);
  ctx.globalAlpha = strength;
  paintGlyphs(ctx, scene, ink, dots, key, 1);
  ctx.globalAlpha = 1;
}

function paintGlyphs(ctx: CanvasRenderingContext2D, { cell }: Scene, ink: Ink, dots: Dot[], key: LensKey, gain: number): void {
  const unit = Math.min(9, Math.max(2, cell * 0.4)) * gain;
  const line = Math.max(1, unit * 0.24);
  ctx.fillStyle = PAPER;
  ctx.strokeStyle = PAPER;
  ctx.lineWidth = line;
  ctx.beginPath();
  if (key === "attention") {
    const half = Math.max(4 * gain, unit * 1.05);
    for (const d of dots) ctx.rect(d.x - half, d.y - half, half * 2, half * 2);
    ctx.fill();
    ctx.strokeStyle = ink.ink;
    ctx.stroke();
  } else if (key === "biggest") {
    for (const d of dots) disc(ctx, d.x, d.y, Math.max(1.5, d.r) * gain);
    ctx.fill();
  } else if (key === "empty") {
    const arm = unit * 0.62;
    ctx.lineWidth = Math.max(1.25, unit * 0.3);
    for (const d of dots) {
      ctx.moveTo(d.x - arm, d.y - arm);
      ctx.lineTo(d.x + arm, d.y + arm);
      ctx.moveTo(d.x + arm, d.y - arm);
      ctx.lineTo(d.x - arm, d.y + arm);
    }
    ctx.stroke();
  } else if (key === "started") {
    for (const d of dots) dashedRing(ctx, d.x, d.y, (d.r + 4) * gain, PAPER, 2.5);
  } else {
    for (const d of dots) disc(ctx, d.x, d.y, Math.max(unit * 0.85, d.r * gain));
    ctx.stroke();
    if (key !== "copies") return;
    ctx.beginPath();
    for (const d of dots) disc(ctx, d.x, d.y, Math.max(unit * 0.85, d.r * gain) * 0.4);
    ctx.fill();
  }
}

/** What the dot under a pointed card looks like: the same mark, larger, with a paper tag that names it. */
export function paintPointed(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink, dot: Dot, lit: LitDot | null, lens: LensKey | null, name = dot.title): void {
  if (lit) paintLit(ctx, scene, ink, lit, POINTED_GAIN);
  else if (lens) paintGlyphs(ctx, scene, ink, [dot], lens, POINTED_GAIN);
  else {
    ctx.fillStyle = ink.ink;
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 2;
    ctx.beginPath();
    disc(ctx, dot.x, dot.y, dot.r * POINTED_GAIN);
    ctx.fill();
    ctx.stroke();
  }
  paintTag(ctx, scene, ink, dot, name, lit?.n);
}

const TAG = { height: 30, pad: 12, gap: 18, edge: 8, size: 13 };

function paintTag(ctx: CanvasRenderingContext2D, scene: Scene, ink: Ink, dot: Dot, name: string, n?: number): void {
  const number = n === undefined ? "" : String(n);
  ctx.font = `600 ${TAG.size}px ${ink.mono}`;
  const numberWidth = number ? ctx.measureText(number).width + 18 : 0;
  ctx.font = `600 ${TAG.size}px ${ink.sans}`;
  const title = shorten(name, scene.width < PHONE ? 26 : 44);
  const width = TAG.pad * 2 + numberWidth + ctx.measureText(title).width;
  const right = dot.x + TAG.gap;
  const fits = right + width <= scene.width - TAG.edge;
  const x = Math.max(TAG.edge, fits ? right : Math.min(dot.x - TAG.gap - width, scene.width - TAG.edge - width));
  // Beside the dot; where a narrow panel leaves no room there, above or below it.
  const covers = x < dot.x && x + width > dot.x;
  const wanted = covers ? dot.y + (dot.y > scene.height / 2 ? -TAG.gap - TAG.height : TAG.gap) : dot.y - TAG.height / 2;
  const y = Math.max(TAG.edge, Math.min(wanted, scene.height - 40 - TAG.height));
  ctx.fillStyle = PAPER;
  ctx.strokeStyle = ink.ink;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, width, TAG.height, 10);
  ctx.stroke();
  ctx.fill();
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const middle = y + TAG.height / 2 + 0.5;
  if (number) {
    ctx.fillStyle = ink.lit;
    ctx.beginPath();
    ctx.roundRect(x + 6, y + 5, numberWidth - 4, TAG.height - 10, 10);
    ctx.fill();
    ctx.fillStyle = ink.ink;
    ctx.font = `600 ${TAG.size}px ${ink.mono}`;
    ctx.fillText(number, x + 6 + (numberWidth - 22) / 2 + 2, middle);
    ctx.font = `600 ${TAG.size}px ${ink.sans}`;
  }
  ctx.fillStyle = ink.ink;
  ctx.fillText(title, x + TAG.pad + numberWidth, middle);
}

/** Doc dots, in ink or, in the "Just started" lobe, in their project's colour. */
export function paintDocs(ctx: CanvasRenderingContext2D, dots: Iterable<{ x: number; y: number; r: number; own?: Dot["own"] }>, ink: Ink): void {
  const coloured: { x: number; y: number; r: number; own?: Dot["own"] }[] = [];
  ctx.fillStyle = ink.ink;
  ctx.beginPath();
  for (const d of dots) {
    if (d.own) coloured.push(d);
    else disc(ctx, d.x, d.y, d.r);
  }
  ctx.fill();
  for (const d of coloured) paintDots(ctx, [d], ink.lobe[d.own!.hue - 1]);
}

export function paintDots(ctx: CanvasRenderingContext2D, dots: Iterable<{ x: number; y: number; r: number }>, colour: string): void {
  ctx.fillStyle = colour;
  ctx.beginPath();
  for (const d of dots) disc(ctx, d.x, d.y, d.r);
  ctx.fill();
}
