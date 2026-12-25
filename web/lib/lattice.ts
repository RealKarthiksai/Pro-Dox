const ROW = Math.sqrt(3) / 2;
// The six steps around a hexagonal ring, in axial coordinates.
const SIDES = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]] as const;

/** The first `n` cells of a hex spiral: the centre, then ring after ring. Cell size 1. */
export function hexSpiral(n: number): { x: number; y: number }[] {
  const cells: { x: number; y: number }[] = [];
  const add = (q: number, r: number) => cells.push({ x: q + r / 2, y: r * ROW });
  if (n > 0) add(0, 0);
  for (let ring = 1; cells.length < n; ring++) {
    let q = 0;
    let r = -ring;
    for (const [dq, dr] of SIDES) {
      for (let step = 0; step < ring && cells.length < n; step++) {
        add(q, r);
        q += dq;
        r += dr;
      }
    }
  }
  return cells;
}

/** FNV-1a over a text: the same id always gives the same seed. */
export function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Mulberry32: numbers from 0 to 1, the same ones for the same seed. */
export function random(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
