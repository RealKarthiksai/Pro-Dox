"use client";

import { useRouter } from "next/navigation";
import { useMemo, type PointerEvent } from "react";
import type { GraphNode, ProjectGraph } from "@/lib/api";
import { setPointed, unpoint, usePointed } from "@/lib/brain";
import { cn } from "@/lib/utils";

const W = 400;
const H = 232;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** How near the pointer has to be, in map units. */
const REACH = 22;

interface Dot { node: GraphNode; x: number; y: number; r: number }

/** Every doc as a point. Docs of one folder are neighbours: sorted by path, they fill the disc by angle. */
function layout(nodes: GraphNode[]): Dot[] {
  const n = nodes.length;
  const spots = Array.from({ length: n }, (_, i) => {
    const r = Math.sqrt((i + 0.6) / n);
    const a = i * GOLDEN;
    return { x: W / 2 + Math.cos(a) * r * (W / 2 - 22), y: H / 2 + Math.sin(a) * r * (H / 2 - 18), a: Math.atan2(Math.sin(a), Math.cos(a)) };
  }).sort((p, q) => p.a - q.a);
  const max = Math.max(1, ...nodes.map((x) => x.tokens));
  return [...nodes]
    .sort((a, b) => (a.path < b.path ? -1 : 1))
    .map((node, i) => ({ node, x: spots[i].x, y: spots[i].y, r: 1.8 + 6.2 * Math.sqrt(node.tokens / max) }));
}

/**
 * The project's docs, the channel's own ones lit; lines are real links and size is tokens. A pointer shortcut only: every doc
 * is also a post or a search away, so it is hidden from screen readers and has no tab stops.
 */
export function DocMap({ graph, ids, hrefOf }: { graph: ProjectGraph; ids: ReadonlySet<string>; hrefOf: (docId: string) => string }) {
  const router = useRouter();
  const pointed = usePointed();
  const dots = useMemo(() => layout(graph.nodes), [graph]);
  const at = useMemo(() => new Map(dots.map((d) => [d.node.doc_id, d])), [dots]);
  const edges = useMemo(() => graph.edges.flatMap((e) => {
    const a = at.get(e.source);
    const b = at.get(e.target);
    return a && b && a !== b ? [{ a, b }] : [];
  }), [graph, at]);
  const here = pointed?.projectId === graph.project_id ? at.get(pointed.docId) : undefined;
  const hovering = here !== undefined && pointed?.from === "map";

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    const y = ((e.clientY - box.top) / box.height) * H;
    let best: Dot | null = null;
    let near = REACH;
    for (const d of dots) {
      const far = Math.hypot(d.x - x, d.y - y) - d.r;
      if (far < near) [best, near] = [d, far];
    }
    if (!best) unpoint("map");
    else if (best !== here || !hovering) setPointed({ projectId: graph.project_id, docId: best.node.doc_id, from: "map" });
  };

  return (
    <div aria-hidden="true">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={cn("block w-full", hovering && "cursor-pointer")}
        onPointerMove={move}
        onPointerLeave={() => unpoint("map")}
        onClick={() => { if (here && hovering) router.push(hrefOf(here.node.doc_id)); }}
      >
        <defs>
          <radialGradient id="doc-halo"><stop offset="0" stopColor="var(--hue)" stopOpacity=".5" /><stop offset="1" stopColor="var(--hue)" stopOpacity="0" /></radialGradient>
        </defs>
        {edges.map(({ a, b }, i) => {
          const on = a === here || b === here;
          return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--hue)" strokeOpacity={on ? 0.9 : 0.16} strokeWidth={on ? 1.4 : 0.8} />;
        })}
        {dots.map(({ node, x, y, r }) => {
          const on = ids.has(node.doc_id);
          return (
            <g key={node.doc_id}>
              {on && <circle cx={x} cy={y} r={r * 3.2} fill="url(#doc-halo)" />}
              <circle cx={x} cy={y} r={r} fill="var(--hue)" fillOpacity={on ? 1 : 0.2} className="transition-[fill-opacity] duration-300" />
            </g>
          );
        })}
        {here && <circle cx={here.x} cy={here.y} r={here.r + 4} fill="none" stroke="var(--foreground)" strokeWidth="1.5" />}
      </svg>
      <p className="flex min-h-6 items-baseline gap-2 text-xs text-muted-foreground">
        {here ? (
          <>
            <span className="line-clamp-1 font-medium text-foreground">{here.node.title}</span>
            <span className="ml-auto shrink-0 font-mono tabular-nums">{here.node.tokens.toLocaleString("en")} tokens</span>
          </>
        ) : "Each point is a doc. Bigger means more text."}
      </p>
    </div>
  );
}
