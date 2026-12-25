"use client";

import { useMemo, type PointerEvent } from "react";

/**
 * Handlers for an element with the `spotlight` utility: they put the pointer in --mx and --my. With `tilt` (degrees) they also
 * set --rx and --ry, which the element's own `transform` turns into a 3D tilt. Mouse and pen only; no tilt under reduced motion.
 */
export function useSpotlight({ tilt = 0 }: { tilt?: number } = {}): {
  onPointerMove(e: PointerEvent<HTMLElement>): void; onPointerLeave(e: PointerEvent<HTMLElement>): void;
} {
  return useMemo(() => ({
    onPointerMove: (e) => {
      if (e.pointerType === "touch") return;
      const { style } = e.currentTarget;
      const box = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      style.setProperty("--mx", `${x.toFixed(0)}px`);
      style.setProperty("--my", `${y.toFixed(0)}px`);
      if (tilt === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      style.setProperty("--ry", `${((x / box.width - 0.5) * 2 * tilt).toFixed(2)}deg`);
      style.setProperty("--rx", `${((0.5 - y / box.height) * 2 * tilt).toFixed(2)}deg`);
    },
    onPointerLeave: (e) => {
      const { style } = e.currentTarget;
      style.setProperty("--rx", "0deg");
      style.setProperty("--ry", "0deg");
    },
  }), [tilt]);
}
