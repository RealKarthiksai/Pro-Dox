"use client";

import { Lock } from "lucide-react";
import Link from "next/link";
import { ViewTransition } from "react";
import { MiniLobe } from "@/components/brain/MiniLobe";
import type { ProjectGraph, RepoCard } from "@/lib/api";
import type { LobeHue } from "@/lib/brain";
import { cn } from "@/lib/utils";

export interface Tile {
  key: string;
  name: string;
  /** Set once the repo or folder is open in Pro-Dox. */
  projectId: string | null;
  repo?: RepoCard;
  graph?: ProjectGraph;
  /** Null while unknown. */
  docs: number | null;
  hue: LobeHue;
  /** The one thing worth saying about an opened project. */
  line: string | null;
}

export type TileSize = "large" | "wide" | "small";

const ANCHOR: Record<TileSize, { at: readonly [number, number]; reach: number }> = {
  large: { at: [0.75, 0.7], reach: 0.54 },
  wide: { at: [0.86, 0.52], reach: 0.7 },
  small: { at: [0.76, 0.92], reach: 0.4 },
};

const TILE = "relative flex h-full w-full flex-col items-start overflow-hidden rounded-xl p-6 text-left [transition:translate_160ms_var(--ease-out),scale_120ms_var(--ease-out),border-color_160ms] hover:-translate-y-0.5 active:scale-[.985]";

/** A hexagon of cells, three rings around the middle. */
const LATTICE = [-3, -2, -1, 0, 1, 2, 3].flatMap((row) =>
  Array.from({ length: 7 - Math.abs(row) }, (_, i) => ({ x: i - (6 - Math.abs(row)) / 2, y: row * (Math.sqrt(3) / 2) })));

/** The lattice the docs will print on: every cell still empty. */
function EmptyLattice({ hue }: { hue: LobeHue }) {
  return (
    <svg aria-hidden="true" viewBox="-3.6 -3.2 7.2 6.4" className="pointer-events-none absolute right-5 bottom-5 w-20 fill-none" style={{ stroke: `var(--lobe-${hue})` }}>
      {LATTICE.map((p, i) => <circle key={i} cx={p.x.toFixed(3)} cy={p.y.toFixed(3)} r="0.3" strokeWidth="0.1" />)}
    </svg>
  );
}

function Opened({ tile, size }: { tile: Tile; size: TileSize }) {
  const { name, docs, graph, repo, line } = tile;
  const [owner, bare] = repo ? repo.full_name.split("/") : [null, name];
  const Name = repo ? "span" : "h3"; // a button cannot hold a heading
  return (
    <>
      {docs === 0 ? <EmptyLattice hue={tile.hue} /> : graph && <MiniLobe graph={graph} anchor={ANCHOR[size].at} reach={ANCHOR[size].reach} />}
      <span className={cn("relative max-w-full", size === "large" ? "lg:max-w-[70%]" : size === "wide" && "md:max-w-[58%]")}>
        {owner && <span className="block text-sm">{owner}</span>}
        <Name className={cn("block max-w-full break-words", size === "large" ? "text-h2 lg:text-[4.5rem] lg:leading-none" : size === "wide" ? "text-h2 lg:text-[2.5rem]" : "text-h3 lg:text-[1.5rem]")}>
          {bare}
          {docs !== null && docs > 0 && (
            <sup aria-hidden="true" className="ml-1 font-mono text-[max(.5em,1.125rem)] font-normal tracking-normal tabular-nums">{docs}</sup>
          )}
        </Name>
      </span>
      <span className={cn("relative mt-1.5 max-w-[48%] text-sm font-medium", size === "small" && "max-w-full")}>
        {docs !== null && docs > 0 && <span className="sr-only">{docs} {docs === 1 ? "doc" : "docs"}. </span>}
        {line}
      </span>
    </>
  );
}

function Unopened({ tile, busy }: { tile: Tile; busy: boolean }) {
  const repo = tile.repo!;
  const [owner] = repo.full_name.split("/");
  return (
    <>
      {!busy && <EmptyLattice hue={tile.hue} />}
      <span className={cn("relative text-sm", !busy && "text-muted-foreground")}>{owner}</span>
      <span className="relative max-w-full text-h3 break-words">{repo.name}</span>
      {busy ? (
        <span role="status" className="relative mt-auto text-sm font-medium">Downloading and indexing, usually a few seconds</span>
      ) : (
        <>
          <span className="relative mt-1.5 line-clamp-2 max-w-[68%] text-sm text-muted-foreground sm:max-w-full">{repo.description || "Not opened yet"}</span>
          <span className="relative mt-auto flex max-w-[60%] flex-wrap gap-x-3 pt-3 text-xs text-muted-foreground">
            {repo.private && <span className="inline-flex items-center gap-1"><Lock aria-hidden="true" className="size-3" />Private</span>}
            {repo.language && <span>{repo.language}</span>}
            {repo.description && <span>Not opened yet</span>}
          </span>
        </>
      )}
    </>
  );
}

/** One repo in the bento. Opened: solid in its lobe colour with its own dots. Not opened or without docs: an empty outline. */
export function RepoTile({ tile, size, busy, disabled, landing, onOpen }: {
  tile: Tile; size: TileSize; busy: boolean; disabled: boolean; landing: string | null; onOpen: (repo: RepoCard) => void;
}) {
  const morphId = tile.projectId ?? landing;
  const filled = busy || (tile.projectId !== null && tile.docs !== 0);
  const look = cn(TILE, filled ? "text-on-lobe" : "border bg-card hover:border-foreground");
  const style = filled ? { background: `var(--lobe-${tile.hue})` } : undefined;
  const body = tile.projectId !== null ? <Opened tile={tile} size={size} /> : <Unopened tile={tile} busy={busy} />;
  const { repo } = tile;
  const card = repo ? (
    <button type="button" className={cn(look, "disabled:pointer-events-none", disabled && !busy && "opacity-60")} style={style} disabled={disabled} aria-label={`Open ${repo.full_name}`} onClick={() => onOpen(repo)}>
      {body}
      {busy && tile.projectId !== null && <span role="status" className="relative mt-auto rounded-full bg-on-lobe px-3 py-1 text-xs text-[#F4F4EF]">Downloading and indexing, usually a few seconds</span>}
    </button>
  ) : (
    <Link href={`/p/${tile.projectId}`} className={look} style={style}>{body}</Link>
  );
  // Keyed names must be unique on the page, so a tile without a project takes part in no transition.
  return morphId ? <ViewTransition name={`repo-${morphId}`} share="morph" default="none">{card}</ViewTransition> : card;
}
