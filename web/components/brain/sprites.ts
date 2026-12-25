// Glows drawn once and then stamped: a radial gradient per dot per frame would be far too slow.

const SIZE = 96;

export interface Ink { lobe: string[]; lit: string; fg: string; quiet: string; bg: string; display: string; sans: string; mono: string }

/** Colours and fonts as the page resolves them right now. */
export function readInk(): Ink {
  const root = getComputedStyle(document.documentElement);
  const v = (name: string) => root.getPropertyValue(name).trim();
  return {
    lobe: [1, 2, 3, 4, 5, 6].map((n) => v(`--lobe-${n}`)), lit: v("--lit"), fg: v("--foreground"), quiet: v("--muted-foreground"), bg: v("--background"),
    display: v("--font-display") || "sans-serif", sans: getComputedStyle(document.body).fontFamily, mono: v("--font-geist-mono") || "monospace",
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

/** `#rrggbb` with an opacity. */
export function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16} ${(n >> 8) & 255} ${n & 255} / ${alpha})`;
}

function radial(stops: [at: number, colour: string][]): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext("2d")!;
  const half = SIZE / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  for (const [at, colour] of stops) g.addColorStop(at, colour);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SIZE, SIZE);
  return canvas;
}

/** How much wider than its dot a star's light reaches. */
export const STAR_REACH = 3.6;

/** A dot: a near-white heart, its colour, then light falling off. */
export const star = (hex: string) => radial([
  [0, "#fff"], [0.1, "rgb(255 255 255 / .96)"], [0.2, withAlpha(hex, 0.95)], [0.3, withAlpha(hex, 0.5)], [0.48, withAlpha(hex, 0.16)], [0.75, withAlpha(hex, 0.04)], [1, withAlpha(hex, 0)],
]);

/** Light without a source. */
export const haze = (hex: string) => radial([[0, withAlpha(hex, 1)], [0.35, withAlpha(hex, 0.42)], [0.7, withAlpha(hex, 0.1)], [1, withAlpha(hex, 0)]]);

/** Stamps a sprite with its middle at x, y. */
export function stamp(ctx: CanvasRenderingContext2D, sprite: HTMLCanvasElement, x: number, y: number, radius: number): void {
  ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
}
