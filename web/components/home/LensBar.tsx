"use client";

import { setLens, useLens } from "@/lib/brain";
import type { Lens, LensKey } from "@/lib/lenses";
import { cn } from "@/lib/utils";

/** The mark a lens puts on its docs, as it looks on the map. */
export function LensGlyph({ lens, className }: { lens: LensKey; className?: string }) {
  const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 2 };
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={cn("size-4 shrink-0", className)}>
      {lens === "attention" && <rect x="2.5" y="2.5" width="11" height="11" fill="currentColor" />}
      {lens === "copies" && <><circle cx="8" cy="8" r="6" {...stroke} /><circle cx="8" cy="8" r="2.4" fill="currentColor" /></>}
      {lens === "biggest" && <circle cx="8" cy="8" r="7" fill="currentColor" />}
      {lens === "empty" && <path d="M4 4l8 8M12 4l-8 8" {...stroke} strokeLinecap="round" />}
      {lens === "unlinked" && <circle cx="8" cy="8" r="6" {...stroke} />}
      {lens === "started" && <circle cx="8" cy="8" r="6" {...stroke} strokeDasharray="2 2.7" strokeLinecap="round" />}
    </svg>
  );
}

/** What the map can point out, as buttons on its ink panel. One at a time; pressing it again takes the marks away. */
export function LensBar({ lenses, className }: { lenses: Lens[]; className?: string }) {
  const pressed = useLens()?.key;
  if (lenses.length === 0) return null;
  return (
    <div role="group" aria-label="What to look at" className={cn("flex gap-2 overflow-x-auto [scrollbar-width:none]", className)}>
      {lenses.map(({ key, name, count, items }) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === pressed}
          onClick={() => setLens(key === pressed ? null : { key, docs: items.map(({ projectId, docId }) => ({ projectId, docId })) })}
          className="flex min-h-11 shrink-0 items-center gap-2 rounded-full border border-[#7C7D70] bg-on-lobe px-4 text-sm font-medium whitespace-nowrap text-[#F4F4EF] transition-[background-color,scale] hover:bg-[#34352C] active:scale-[.97] aria-pressed:border-[#F4F4EF] aria-pressed:bg-[#F4F4EF] aria-pressed:text-on-lobe"
        >
          <LensGlyph lens={key} />
          {name} <span className="font-mono tabular-nums">{count.toLocaleString("en")}</span>
        </button>
      ))}
    </div>
  );
}
