import type { GraphNode, Project, ProjectGraph } from "@/lib/api";
import type { LobeHue } from "@/lib/brain";
import { random, seedOf } from "@/lib/lattice";

// Where everything sits in the brain, in brain units: x to its left and right, y up, z to its front. The same docs always land
// in the same places: every choice below is seeded by ids, never by time or chance.

export interface Lobe { project: Project; graph: ProjectGraph; hue: LobeHue }
export interface Vec { x: number; y: number; z: number }

/** One doc; with an empty `docId`, a project without docs. `size` is 0 to 1, by its length. */
export interface Dot extends Vec {
  docId: string; projectId: string; title: string; path: string; tokens: number; size: number; region: number; phase: number;
  /** Where it flies in from the first time. */
  from: Vec;
}

/** One project's part of the brain, or, under three docs, a satellite at its base. */
export interface Region { project: Project; hue: LobeHue; docs: number; centre: Vec; satellite: boolean }

export interface Edge { a: Dot; b: Dot; mid: Vec; phase: number }

/** The folds of the surface as line pieces, region after region; region -1 is the cerebellum and stem, which hold no docs. */
export interface Folds { points: Float32Array; normals: Float32Array; ranges: { region: number; from: number; to: number }[]; count: number }

/** A sample of the surface, to tell which region is under the pointer. */
interface Site extends Vec { nx: number; ny: number; nz: number; region: number }

export interface Brain { regions: Region[]; dots: Dot[]; edges: Edge[]; folds: Folds; sites: Site[]; byKey: Map<string, Dot>; edgesOf: Map<Dot, Edge[]> }

export const dotKey = (projectId: string, docId: string) => `${projectId}:${docId}`;

const SATELLITE_UNDER = 3;
const SITES = 2600;
/** Even the smallest region needs room to be seen and hit. */
const MIN_WEIGHT = 10;
/** Above this many docs, spreading them by farthest point would take too long; every n-th site is nearly as even. */
const EVEN_LIMIT = 1500;

/** Where pulses enter: the bottom of the stem, right above the ask bar. */
export const STEM: Vec = { x: 0, y: -0.86, z: -0.3 };

const WAVES = (() => {
  const next = random(20261130);
  return Array.from({ length: 18 }, () => {
    const a = next() * Math.PI * 2;
    const z = next() * 2 - 1;
    const r = Math.sqrt(1 - z * z);
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, z, phase: next() * Math.PI * 2 };
  });
})();

/** Waves of one length in many directions; where they cancel out, lines meander like the folds of a brain. */
function fold(p: Vec, pitch: number): number {
  let sum = 0;
  for (const w of WAVES) sum += Math.cos((w.x * p.x + w.y * p.y + w.z * p.z) * pitch + w.phase);
  return sum / 3;
}

const FOLD_PITCH = 17;
const gauss = (d: number, width: number) => Math.exp(-((d / width) ** 2));
const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The point of one hemisphere's surface in direction `d` from its middle; `d.x` points away from the other hemisphere. */
function hemisphere(side: number, d: Vec): Vec {
  let x = 0.315 + d.x * (d.x > 0 ? 0.36 : 0.295);
  let y = d.y * (d.y > 0 ? 0.6 : 0.4);
  let z = d.z * 0.9;
  x *= 1 - 0.13 * d.z - 0.1 * d.z * d.z;
  y *= 1 - 0.1 * Math.max(0, d.z) ** 2;
  if (d.y < 0) y *= 1 - 0.42 * smooth(0.35, 1, d.z);
  else y += 0.03 * gauss(d.z + 0.25, 0.4) * d.y;
  // The temporal lobe, and above it the cleft that sets it apart.
  const t = gauss(Math.hypot(d.x - 0.72, d.y + 0.62, d.z - 0.28), 0.5);
  x += 0.05 * t;
  y -= 0.17 * t;
  z += 0.1 * t;
  if (d.x > 0) {
    const along = Math.min(1, Math.max(0, (0.62 - d.z) / 1.05));
    const cleft = gauss(Math.hypot(d.z - (0.62 - 1.05 * along), d.y - (-0.34 + 0.46 * along)), 0.13) * d.x * (1 - 0.55 * along);
    x -= 0.16 * cleft;
  }
  const bump = 0.016 * Math.tanh(fold({ x: side * x, y, z }, FOLD_PITCH));
  return { x: side * (x + d.x * bump), y: y + d.y * bump, z: z + d.z * bump };
}

/** Points spread evenly over a sphere. */
function sphere(count: number): Vec[] {
  return Array.from({ length: count }, (_, i) => {
    const z = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - z * z);
    const a = i * Math.PI * (3 - Math.sqrt(5));
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, z };
  });
}

interface Share { index: number; weight: number; id: string }

/** Cuts a patch of surface into one piece per project, sized by its docs, along whichever way the patch is longest. */
function divide(sites: Site[], shares: Share[]): void {
  if (shares.length === 1) {
    for (const s of sites) s.region = shares[0].index;
    return;
  }
  const total = shares.reduce((sum, s) => sum + s.weight, 0);
  let held = 0;
  let cut = 0;
  while (cut < shares.length - 1 && (cut === 0 || held + shares[cut].weight / 2 < total / 2)) held += shares[cut++].weight;
  const extent = (axis: "x" | "y" | "z") => Math.max(...sites.map((s) => s[axis])) - Math.min(...sites.map((s) => s[axis]));
  const axis = (["z", "y", "x"] as const).reduce((best, a) => (extent(a) > extent(best) * 1.05 ? a : best));
  // Wavy rather than straight borders, as folds are.
  const along = (s: Site) => s[axis] + 0.05 * Math.sin(s.y * 9 + s.x * 5) + 0.04 * Math.sin(s.z * 11 + s.y * 6);
  const sorted = [...sites].sort((a, b) => along(a) - along(b));
  const at = Math.round((sorted.length * held) / total);
  divide(sorted.slice(0, at), shares.slice(0, cut));
  divide(sorted.slice(at), shares.slice(cut));
}

/** Which projects go left and which right, so that both hemispheres hold about as much. */
function sides(shares: Share[]): [Share[], Share[]] {
  const out: [Share[], Share[]] = [[], []];
  const held = [0, 0];
  for (const s of [...shares].sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1))) {
    const to = held[0] <= held[1] ? 0 : 1;
    out[to].push(s);
    held[to] += s.weight;
  }
  return out.map((list) => list.sort((a, b) => (a.id < b.id ? -1 : 1))) as [Share[], Share[]];
}

/** `count` of these sites, as far from each other as they can be. */
function spread(sites: Site[], count: number): Site[] {
  if (count >= sites.length) return Array.from({ length: count }, (_, i) => sites[i % sites.length]);
  if (count > EVEN_LIMIT) return Array.from({ length: count }, (_, i) => sites[Math.floor((i * sites.length) / count)]);
  const far = new Float64Array(sites.length).fill(Infinity);
  const out: Site[] = [];
  let next = 0;
  while (out.length < count) {
    const chosen = sites[next];
    out.push(chosen);
    let best = -1;
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      const d = (s.x - chosen.x) ** 2 + (s.y - chosen.y) ** 2 + (s.z - chosen.z) ** 2;
      if (d < far[i]) far[i] = d;
      if (far[i] > best) [best, next] = [far[i], i];
    }
  }
  return out;
}

const byPath = (nodes: GraphNode[]) => [...nodes].sort((a, b) => (`${a.path}\0${a.doc_id}` < `${b.path}\0${b.doc_id}` ? -1 : 1));

/** A shell far around the brain, where the points come from. */
function origin(next: () => number): Vec {
  const a = next() * Math.PI * 2;
  const y = next() * 2 - 1;
  const r = Math.sqrt(1 - y * y);
  const far = 1.7 + next() * 1.6;
  return { x: Math.cos(a) * r * far, y: y * far * 0.7, z: Math.sin(a) * r * far };
}

function dotOf(lobe: Lobe, region: number, n: GraphNode | null, at: Vec, size: number): Dot {
  const next = random(seedOf(n?.doc_id ?? lobe.project.id));
  return {
    x: at.x, y: at.y, z: at.z, region, size, phase: next() * Math.PI * 2, from: origin(next), projectId: lobe.project.id,
    docId: n?.doc_id ?? "", title: n?.title ?? lobe.project.name, path: n?.path ?? "", tokens: n?.tokens ?? 0,
  };
}

/** Docs of one project over its sites: sorted by path, so folders stay together, and a little under the surface, so the brain has depth. */
function settle(lobe: Lobe, region: number, sites: Site[], longest: number): Dot[] {
  const nodes = byPath(lobe.graph.nodes);
  const chosen = spread(sites, nodes.length).sort((a, b) => Math.floor(b.z * 6) - Math.floor(a.z * 6) || b.y - a.y);
  return nodes.map((n, i) => {
    const s = chosen[i];
    const depth = 0.015 + random(seedOf(n.doc_id) ^ 7)() * 0.075;
    const at = { x: s.x - s.nx * depth, y: s.y - s.ny * depth, z: s.z - s.nz * depth };
    return dotOf(lobe, region, n, at, Math.sqrt(n.tokens / longest));
  });
}

const middle = (points: Vec[]): Vec => {
  const sum = points.reduce((m, p) => ({ x: m.x + p.x, y: m.y + p.y, z: m.z + p.z }), { x: 0, y: 0, z: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length, z: sum.z / points.length };
};

/** The site nearest to the middle of its region, so that a region's centre lies on the surface. */
function centreOf(sites: Site[]): Vec {
  const m = middle(sites);
  const distance = (s: Site) => (s.x - m.x) ** 2 + (s.y - m.y) ** 2 + (s.z - m.z) ** 2;
  return sites.reduce((best, s) => (distance(s) < distance(best) ? s : best));
}

const LONGITUDES = 104;
const LATITUDES = 60;

type Piece = [ax: number, ay: number, az: number, bx: number, by: number, bz: number, nx: number, ny: number, nz: number];

/** The lines where the folds cross zero: marching squares over each hemisphere. */
function foldPieces(regionAt: (p: Vec, side: number) => number): Map<number, Piece[]> {
  const pieces = new Map<number, Piece[]>();
  for (const side of [-1, 1]) {
    const grid: { p: Vec; d: Vec; f: number }[] = [];
    for (let j = 0; j <= LATITUDES; j++) {
      const lat = (j / LATITUDES) * Math.PI;
      for (let i = 0; i <= LONGITUDES; i++) {
        const lon = (i / LONGITUDES) * Math.PI * 2;
        const d = { x: Math.sin(lat) * Math.cos(lon), y: Math.sin(lat) * Math.sin(lon), z: Math.cos(lat) };
        const p = hemisphere(side, d);
        grid.push({ p, d, f: fold(p, FOLD_PITCH) });
      }
    }
    const cross = (a: (typeof grid)[number], b: (typeof grid)[number]): Vec => {
      const t = a.f / (a.f - b.f);
      return { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t, z: a.p.z + (b.p.z - a.p.z) * t };
    };
    for (let j = 0; j < LATITUDES; j++) {
      for (let i = 0; i < LONGITUDES; i++) {
        const at = j * (LONGITUDES + 1) + i;
        const corners = [grid[at], grid[at + 1], grid[at + LONGITUDES + 2], grid[at + LONGITUDES + 1]];
        const points: Vec[] = [];
        for (let k = 0; k < 4; k++) if (corners[k].f > 0 !== corners[(k + 1) % 4].f > 0) points.push(cross(corners[k], corners[(k + 1) % 4]));
        const { d } = corners[0];
        for (let k = 0; k + 1 < points.length; k += 2) {
          const [a, b] = [points[k], points[k + 1]];
          const region = regionAt(a, side);
          const list = pieces.get(region);
          const piece: Piece = [a.x, a.y, a.z, b.x, b.y, b.z, side * d.x, d.y, d.z];
          if (list) list.push(piece);
          else pieces.set(region, [piece]);
        }
      }
    }
  }
  return pieces;
}

/** The cerebellum's fine rows and the stem's fibres: they make the shape a brain, and hold no docs. */
function basePieces(): Piece[] {
  const out: Piece[] = [];
  const join = (points: Vec[], normals: Vec[]) => {
    for (let i = 0; i + 1 < points.length; i++) {
      const [a, b, n] = [points[i], points[i + 1], normals[i]];
      out.push([a.x, a.y, a.z, b.x, b.y, b.z, n.x, n.y, n.z]);
    }
  };
  for (const side of [-1, 1]) {
    for (let row = 1; row < 9; row++) {
      const lat = (row / 9) * Math.PI;
      const normals = Array.from({ length: 37 }, (_, i) => {
        const lon = (i / 36) * Math.PI * 2;
        return { x: Math.sin(lat) * Math.cos(lon), y: Math.cos(lat), z: Math.sin(lat) * Math.sin(lon) };
      });
      join(normals.map((n) => ({ x: side * 0.21 + n.x * 0.25, y: -0.46 + n.y * 0.17 + 0.012 * Math.sin(n.x * 9), z: -0.6 + n.z * 0.24 })), normals);
    }
  }
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    const n = { x: Math.cos(a), y: 0, z: Math.sin(a) };
    const points = Array.from({ length: 9 }, (_, k) => {
      const t = k / 8;
      const r = 0.12 - 0.055 * t + 0.035 * gauss(t - 0.22, 0.16);
      return { x: n.x * r, y: -0.34 + (STEM.y + 0.34) * t, z: -0.16 + (STEM.z + 0.16) * t + n.z * r };
    });
    join(points, points.map(() => n));
  }
  return out;
}

function toFolds(groups: Map<number, Piece[]>): Folds {
  const count = [...groups.values()].reduce((sum, g) => sum + g.length, 0);
  const points = new Float32Array(count * 6);
  const normals = new Float32Array(count * 3);
  const ranges: Folds["ranges"] = [];
  let at = 0;
  for (const [region, pieces] of groups) {
    ranges.push({ region, from: at, to: at + pieces.length });
    for (const piece of pieces) {
      points.set(piece.slice(0, 6), at * 6);
      normals.set(piece.slice(6), at * 3);
      at++;
    }
  }
  return { points, normals, ranges, count };
}

/** Small projects circle the base of the stem, each a point per doc or an empty ring. */
function satellites(lobes: Lobe[], first: number, longest: number): { regions: Region[]; dots: Dot[] } {
  const regions: Region[] = [];
  const dots: Dot[] = [];
  lobes.forEach((lobe, i) => {
    const a = ((i + 0.5) / lobes.length) * Math.PI * 2 + 0.5;
    const centre = { x: Math.cos(a) * 0.46, y: -0.7 + 0.05 * Math.sin(i * 2.4), z: -0.15 + Math.sin(a) * 0.42 };
    regions.push({ project: lobe.project, hue: lobe.hue, docs: lobe.graph.nodes.length, centre, satellite: true });
    const nodes = byPath(lobe.graph.nodes);
    if (nodes.length === 0) dots.push(dotOf(lobe, first + i, null, centre, 0.3));
    nodes.forEach((n, k) => {
      const off = nodes.length === 1 ? 0 : k === 0 ? -0.035 : 0.035;
      dots.push(dotOf(lobe, first + i, n, { x: centre.x + off, y: centre.y + off * 0.4, z: centre.z }, Math.sqrt(n.tokens / longest)));
    });
  });
  return { regions, dots };
}

export function buildBrain(lobes: Lobe[]): Brain {
  const longest = Math.max(1, ...lobes.flatMap((l) => l.graph.nodes.map((n) => n.tokens)));
  const some = lobes.some((l) => l.graph.nodes.length >= SATELLITE_UNDER);
  const big = some ? lobes.filter((l) => l.graph.nodes.length >= SATELLITE_UNDER) : lobes.filter((l) => l.graph.nodes.length > 0);
  const small = lobes.filter((l) => !big.includes(l));

  const total = big.reduce((sum, l) => sum + l.graph.nodes.length, 0);
  const perSide = Math.max(SITES, total * 3) / 2;
  const patches = [-1, 1].map((side) => sphere(Math.round(perSide)).map((d): Site => ({ ...hemisphere(side, d), nx: side * d.x, ny: d.y, nz: d.z, region: -1 })));
  const shares = big.map((l, index): Share => ({ index, weight: Math.max(MIN_WEIGHT, l.graph.nodes.length), id: l.project.id }));
  if (shares.length === 1) divide(patches.flat(), shares);
  else if (shares.length > 1) sides(shares).forEach((list, i) => divide(patches[i], list));
  const sites = patches.flat();

  const regions: Region[] = [];
  const dots: Dot[] = [];
  big.forEach((lobe, i) => {
    const mine = sites.filter((s) => s.region === i);
    regions.push({ project: lobe.project, hue: lobe.hue, docs: lobe.graph.nodes.length, centre: centreOf(mine), satellite: false });
    dots.push(...settle(lobe, i, mine, longest));
  });
  const extra = satellites(small, regions.length, longest);
  regions.push(...extra.regions);
  dots.push(...extra.dots);

  const byKey = new Map(dots.map((d) => [dotKey(d.projectId, d.docId), d]));
  const edges = lobes.flatMap(({ project, graph }) => graph.edges.flatMap((e): Edge[] => {
    const a = byKey.get(dotKey(project.id, e.source));
    const b = byKey.get(dotKey(project.id, e.target));
    if (!a || !b || a === b) return [];
    const bend = 1 + 0.1 * Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const mid = { x: ((a.x + b.x) / 2) * bend, y: ((a.y + b.y) / 2) * bend, z: ((a.z + b.z) / 2) * bend };
    return [{ a, b, mid, phase: random(seedOf(`${e.source}>${e.target}`))() }];
  }));
  const edgesOf = new Map<Dot, Edge[]>();
  for (const e of edges) for (const d of [e.a, e.b]) edgesOf.set(d, [...(edgesOf.get(d) ?? []), e]);

  // Every third site is dense enough to colour the folds and to find the region under the pointer.
  const sample = sites.filter((_, i) => i % 3 === 0);
  const halves = [sample.filter((s) => s.x < 0), sample.filter((s) => s.x >= 0)];
  const regionAt = (p: Vec, side: number): number => {
    let best = -1;
    let least = Infinity;
    for (const s of halves[side < 0 ? 0 : 1]) {
      const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2 + (s.z - p.z) ** 2;
      if (d < least) [least, best] = [d, s.region];
    }
    return best;
  };
  const groups = foldPieces(regionAt);
  groups.set(-1, [...(groups.get(-1) ?? []), ...basePieces()]);
  return { regions, dots, edges, folds: toFolds(groups), sites: sample, byKey, edgesOf };
}
