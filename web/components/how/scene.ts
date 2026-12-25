/** The drawing behind Constellation: a small turning point cloud in Canvas 2D. Pure functions, no React. */

export interface Star {
  id: string;
  label: string;
  /** 1 to 6, a project or kind colour. */
  hue: number;
  /** 0 to 1. */
  size: number;
  /** One mote per word of the doc, if known. */
  motes?: number;
}
export type BeamState = "off" | "waiting" | "on";
export interface View { cx: number; cy: number; rx: number; ry: number }
export interface Spot { id: string; x: number; y: number }

interface Mote { star: number; x: number; y: number; z: number; far: number; size: number }
export interface Scene { stars: Star[]; links: [number, number][]; at: [number, number, number][]; motes: Mote[]; spread: number }

export interface Palette { hues: string[]; lit: string; ink: string; quiet: string; agent: string; sprites: Map<string, HTMLCanvasElement> }

export interface Frame {
  /** Seconds of movement so far. */
  t: number;
  /** 0 to 1: how far the points have gathered. */
  gather: number;
  width: number;
  view: View;
  yaw: number;
  pitch: number;
  lit: ReadonlySet<string>;
  hover: string | null;
  labels: "all" | "lit";
  /** Where a lit star's thread ends, and how many beads run along it. */
  thread?: { x: number; y: number; beads: number };
  beam?: { x: number; y: number; state: BeamState };
  palette: Palette;
  font: string;
}

interface Point { x: number; y: number }

const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const DENSE = 20;

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The same docs always take the same places: spread evenly over a ball, in the order given. */
export function buildScene(stars: Star[], links: readonly (readonly [string, string])[]): Scene {
  const rnd = random(stars.length * 7919 + 17);
  const index = new Map(stars.map((s, i) => [s.id, i]));
  const dense = stars.length > DENSE;
  const at = stars.map((_, i): [number, number, number] => {
    const y = stars.length === 1 ? 0 : 1 - (2 * (i + 0.5)) / stars.length;
    const ring = Math.sqrt(1 - y * y);
    const depth = dense ? 0.45 + 0.55 * Math.cbrt(rnd()) : 1;
    const turn = i * GOLDEN + 0.6;
    return [Math.cos(turn) * ring * depth, y * depth, Math.sin(turn) * ring * depth];
  });
  const motes: Mote[] = stars.flatMap((s, star) => Array.from({ length: s.motes ?? 0 }, () => {
    const u = rnd() * TAU;
    const v = rnd() * 2 - 1;
    const d = 0.1 + 0.34 * rnd() ** 1.6;
    const flat = Math.sqrt(1 - v * v);
    return { star, x: Math.cos(u) * flat * d, y: v * d, z: Math.sin(u) * flat * d, far: rnd(), size: 0.5 + rnd() };
  }));
  const pairs = links.flatMap(([a, b]): [number, number][] => {
    const i = index.get(a);
    const j = index.get(b);
    return i === undefined || j === undefined || i === j ? [] : [[i, j]];
  });
  return { stars, links: pairs, at, motes, spread: dense ? 1 : 1.25 };
}

export function readPalette(el: Element): Palette {
  const css = getComputedStyle(el);
  const read = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
  return {
    hues: [1, 2, 3, 4, 5, 6].map((n) => read(`--lobe-${n}`, "#FF7A4D")),
    lit: read("--lit", "#FFD166"),
    ink: read("--foreground", "#F4F5F8"),
    quiet: read("--muted-foreground", "#A3A9B8"),
    agent: read("--agent", "#6FE3D6"),
    sprites: new Map(),
  };
}

/** A soft round light, drawn once per colour and then stamped. */
function sprite(p: Palette, color: string): HTMLCanvasElement {
  const known = p.sprites.get(color);
  if (known) return known;
  const c = document.createElement("canvas");
  c.width = c.height = 96;
  const g = c.getContext("2d");
  if (g) {
    const light = g.createRadialGradient(48, 48, 0, 48, 48, 48);
    light.addColorStop(0, `${color}FF`);
    light.addColorStop(0.12, `${color}CC`);
    light.addColorStop(0.4, `${color}38`);
    light.addColorStop(1, `${color}00`);
    g.fillStyle = light;
    g.fillRect(0, 0, 96, 96);
  }
  p.sprites.set(color, c);
  return c;
}

function glow(g: CanvasRenderingContext2D, p: Palette, color: string, x: number, y: number, r: number, alpha: number): void {
  if (alpha <= 0.004) return;
  g.globalAlpha = Math.min(1, alpha);
  g.drawImage(sprite(p, color), x - r, y - r, r * 2, r * 2);
}

function along(a: Point, b: Point, lift: number, t: number): Point {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2 - lift;
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * mx + t * t * b.x, y: u * u * a.y + 2 * u * t * my + t * t * b.y };
}

function strokeArc(g: CanvasRenderingContext2D, a: Point, b: Point, lift: number): void {
  g.beginPath();
  g.moveTo(a.x, a.y);
  g.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2 - lift, b.x, b.y);
  g.stroke();
}

/** off: a dotted line, nothing sent. waiting: the signal leaves the agent and stops halfway. on: light both ways. */
function drawBeam(g: CanvasRenderingContext2D, f: Frame, beam: NonNullable<Frame["beam"]>, projectHue: string): void {
  const { palette: p, view } = f;
  const a = { x: beam.x, y: beam.y };
  const b = { x: view.cx, y: view.cy };
  if (beam.state === "on") {
    for (const [width, alpha] of [[12, 0.12], [4, 0.35], [1.6, 0.95]] as const) {
      g.globalAlpha = alpha;
      g.lineWidth = width;
      g.strokeStyle = p.agent;
      strokeArc(g, a, b, 0);
    }
    for (let k = 0; k < 5; k++) {
      const u = (k / 5 + 0.1 + f.t * 0.16) % 1;
      const there = along(a, b, 0, u);
      const back = along(a, b, 0, 1 - u);
      const bright = Math.sin(Math.PI * u);
      glow(g, p, p.agent, there.x, there.y, 16, 0.95 * bright);
      glow(g, p, projectHue, back.x, back.y, 14, 0.9 * bright);
    }
    return;
  }
  const waiting = beam.state === "waiting";
  const end = along(a, b, 0, waiting ? 0.5 : 1);
  g.setLineDash([2, 10]);
  g.globalAlpha = waiting ? 0.95 : 0.7;
  g.lineWidth = 2.5;
  g.strokeStyle = waiting ? p.lit : p.quiet;
  strokeArc(g, a, end, 0);
  g.setLineDash([]);
  if (!waiting) return;
  const u = (f.t * 0.35) % 1;
  const at = along(a, b, 0, u * 0.5);
  glow(g, p, p.lit, at.x, at.y, 18, 1 - u * u);
  glow(g, p, p.lit, end.x, end.y, 26, 0.6);
}

/** Draws one frame and returns where each star landed. Costs one stamp per mote and per star. */
export function draw(g: CanvasRenderingContext2D, scene: Scene, f: Frame): Spot[] {
  const { view, palette: p } = f;
  const { stars } = scene;
  const unit = Math.min(view.rx, view.ry);
  const cy = Math.cos(f.yaw), sy = Math.sin(f.yaw), cp = Math.cos(f.pitch), sp = Math.sin(f.pitch);
  const place = (x: number, y: number, z: number, out: number) => {
    const X = x * cy + z * sy;
    const Z = -x * sy + z * cy;
    const Y = y * cp - Z * sp;
    const depth = y * sp + Z * cp;
    const k = out / (1 - depth * 0.24);
    return { x: view.cx + X * view.rx * k, y: view.cy + Y * view.ry * k, k, depth };
  };
  const spots = scene.at.map(([x, y, z]) => place(x, y, z, 1 + (1 - f.gather) * 0.9));
  const some = f.lit.size > 0 || f.hover !== null;
  const strong = stars.map((s) => f.lit.has(s.id) || f.hover === s.id);
  const colorOf = (s: Star) => p.hues[(s.hue - 1) % p.hues.length];
  const scale = Math.max(0.75, Math.min(1.5, unit / 190));
  const radius = (s: Star) => (scene.motes.length > 0 ? 5 : 1.8 + 4.8 * Math.sqrt(s.size)) * scale;

  g.globalCompositeOperation = "lighter";
  g.lineCap = "round";

  // The links between docs: faint, and brighter next to a lit or pointed-at doc.
  for (const [i, j] of scene.links) {
    const near = strong[i] || strong[j];
    g.globalAlpha = f.gather * (near ? 0.75 : 0.32);
    g.lineWidth = near ? 1.6 : 1;
    g.strokeStyle = colorOf(stars[i]);
    strokeArc(g, spots[i], spots[j], unit * 0.12);
  }

  // A cloud per doc, then one mote per word.
  stars.forEach((s, i) => {
    if (s.motes) glow(g, p, colorOf(s), spots[i].x, spots[i].y, unit * (0.34 + s.motes / 190) * spots[i].k, (some && !strong[i] ? 0.17 : 0.32) * f.gather);
  });
  for (const m of scene.motes) {
    const s = stars[m.star];
    const [x, y, z] = scene.at[m.star];
    const sway = f.t * (0.05 + m.far * 0.12);
    const c = Math.cos(sway), n = Math.sin(sway);
    const at = place(x + m.x * c + m.z * n, y + m.y, z - m.x * n + m.z * c, 1 + (1 - f.gather) * (0.6 + m.far * 2.4));
    const dim = some && !strong[m.star] ? 0.6 : 1;
    const r = (2.6 + m.size * 2.6) * at.k * Math.max(0.8, unit / 220);
    glow(g, p, f.lit.has(s.id) ? p.lit : colorOf(s), at.x, at.y, r, (0.6 + 0.4 * at.depth) * dim * (0.3 + 0.7 * f.gather));
  }

  // The docs themselves, far ones first.
  const order = stars.map((_, i) => i).sort((a, b) => spots[a].depth - spots[b].depth);
  for (const i of order) {
    const s = stars[i];
    const at = spots[i];
    const color = f.lit.has(s.id) ? p.lit : colorOf(s);
    const r = radius(s) * at.k;
    const fade = (some && !strong[i] ? 0.6 : 1) * (0.64 + 0.36 * at.depth);
    glow(g, p, color, at.x, at.y, r * (strong[i] ? 7 : 4.2), (strong[i] ? 0.95 : 0.6) * fade);
    g.globalAlpha = strong[i] ? 1 : 0.9 * fade;
    g.fillStyle = strong[i] ? "#FFFFFF" : color;
    g.beginPath();
    g.arc(at.x, at.y, r * (strong[i] ? 0.95 : 0.7), 0, TAU);
    g.fill();
  }

  // From a lit doc to what it said: one bead per word.
  const thread = f.thread;
  if (thread) {
    stars.forEach((s, i) => {
      if (!f.lit.has(s.id)) return;
      const lift = Math.abs(thread.x - spots[i].x) * 0.1;
      g.globalAlpha = 0.5 * f.gather;
      g.lineWidth = 1.5;
      g.strokeStyle = p.lit;
      strokeArc(g, spots[i], thread, lift);
      for (let b = 0; b < thread.beads; b++) {
        const at = along(spots[i], thread, lift, ((b + f.t * 1.1) / thread.beads) % 1);
        glow(g, p, p.lit, at.x, at.y, 7, 0.9 * f.gather);
      }
    });
  }
  if (f.beam) drawBeam(g, f, f.beam, stars.length > 0 ? colorOf(stars[0]) : p.quiet);

  // Names. Never additive, so they stay readable over the light.
  g.globalCompositeOperation = "source-over";
  g.textBaseline = "middle";
  g.lineJoin = "round";
  stars.forEach((s, i) => {
    if ((!strong[i] && f.labels !== "all") || f.gather < 0.6) return;
    const at = spots[i];
    g.font = `${strong[i] ? 600 : 500} ${strong[i] ? 15 : 12.5}px ${f.font}`;
    const gap = radius(s) * 2 + 8;
    const wide = g.measureText(s.label).width;
    const flip = at.x + gap + wide > f.width - 8 && at.x - gap - wide > 0;
    const x = flip ? at.x - gap : Math.min(at.x + gap, f.width - wide - 8);
    g.textAlign = flip ? "right" : "left";
    g.globalAlpha = (strong[i] ? 1 : some ? 0.7 : 0.88) * f.gather;
    g.strokeStyle = "rgba(7,8,12,.85)";
    g.lineWidth = 4;
    g.strokeText(s.label, x, at.y);
    g.fillStyle = strong[i] ? p.ink : p.quiet;
    g.fillText(s.label, x, at.y);
  });
  g.globalAlpha = 1;
  return stars.map((s, i) => ({ id: s.id, x: spots[i].x, y: spots[i].y }));
}
