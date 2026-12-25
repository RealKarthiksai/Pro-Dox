"use client";

import { List } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { BrainList } from "@/components/brain/BrainList";
import type { Project } from "@/lib/api";
import { hueOf, useLens, type DocRef, type useBrain } from "@/lib/brain";
import type { Lens } from "@/lib/lenses";
import { cn } from "@/lib/utils";
import { LensBar } from "./LensBar";

const BrainMap = dynamic(() => import("@/components/brain/BrainMap").then((m) => m.BrainMap), { ssr: false });

type Brain = ReturnType<typeof useBrain>;

/** True once the element is in view and the browser is idle, so the map never competes with the page itself. */
function useIdleInView(ref: RefObject<HTMLElement | null>): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancel = () => {};
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      // Safari has no requestIdleCallback.
      if (typeof window.requestIdleCallback === "function") {
        const id = window.requestIdleCallback(() => setReady(true), { timeout: 1500 });
        cancel = () => window.cancelIdleCallback(id);
      } else {
        const id = window.setTimeout(() => setReady(true), 200);
        cancel = () => window.clearTimeout(id);
      }
    });
    seen.observe(ref.current!);
    return () => {
      seen.disconnect();
      cancel();
    };
  }, [ref]);
  return ready;
}

/** While the graphs load: the projects that are known, and no dots. */
function Outline({ projects }: { projects: Project[] }) {
  return (
    <ul aria-hidden="true" className="absolute inset-x-6 top-14 bottom-12 flex flex-wrap content-center items-center justify-center gap-x-8 gap-y-3 overflow-hidden">
      {projects.slice(0, 12).map((p) => (
        <li key={p.id} className="grid justify-items-center gap-2 text-sm">
          <span className="size-12 rounded-full border-2 border-dashed md:size-24" style={{ borderColor: `var(--lobe-${hueOf(p.id)})` }} />
          <span className="max-w-28 overflow-hidden text-ellipsis whitespace-nowrap">{p.name}</span>
        </li>
      ))}
    </ul>
  );
}

function Empty() {
  return (
    <div className="absolute inset-0 flex items-center justify-center gap-8 px-6 pb-8 max-md:flex-col max-md:gap-4">
      <span aria-hidden="true" className="size-24 shrink-0 rounded-full border-2 border-dashed border-lobe-1 md:size-48" />
      <p className="max-w-sm text-center md:text-left md:text-h3">Your brain is empty. Open a repo and it grows here.</p>
    </div>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The ink panel that holds the map. Its size never depends on the data, so nothing moves when the map arrives. */
export function BrainPanel({ projects, brain: { lobes, loading, failed }, lenses, list, onList, onPick, compact }: {
  projects: Project[]; brain: Brain; lenses: Lens[]; list: boolean; onList: (list: boolean) => void; onPick: (doc: DocRef) => void; compact: boolean;
}) {
  const panel = useRef<HTMLElement>(null);
  const ready = useIdleInView(panel);
  const pressed = useLens()?.key;
  const reasons = useMemo(
    () => new Map(lenses.find((l) => l.key === pressed)?.items.map((it) => [`${it.projectId}:${it.docId}`, it.reason])),
    [lenses, pressed],
  );
  const reasonOf = useCallback((d: DocRef) => reasons.get(`${d.projectId}:${d.docId}`), [reasons]);
  const docs = lobes.reduce((sum, l) => sum + l.graph.nodes.length, 0);
  const empty = !loading && failed.length === 0 && docs === 0;
  const drawn = lobes.length > 0 && !empty;

  return (
    <section
      ref={panel}
      aria-label="Your brain"
      className={cn(
        "relative overflow-hidden rounded-xl border border-transparent bg-on-lobe text-[#F4F4EF] [--ring:#F4F4EF] md:h-[clamp(380px,calc(100svh-322px),560px)] md:rounded-2xl dark:border-border",
        compact ? "h-40" : "h-[26rem]",
      )}
    >
      <div className="pointer-events-none absolute inset-x-0 top-3 z-20 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 md:top-5 md:gap-y-2">
        <LensBar lenses={lenses} className={cn("pointer-events-auto col-span-2 px-4 py-1 md:px-8 xl:col-span-1 xl:pr-0", compact && "max-md:hidden")} />
        <p className={cn("col-start-1 row-start-2 pl-4 text-xs text-[#A9AA9C] md:pl-8", compact && "max-md:hidden")}>Each dot is a doc, sized by length</p>
        {drawn && (
          <button
            type="button"
            aria-expanded={list}
            onClick={() => onList(!list)}
            className={cn(
              "pointer-events-auto col-start-2 row-start-2 mr-4 min-h-11 rounded-full border border-[#7C7D70] bg-on-lobe px-4 text-sm font-medium hover:bg-[#34352C] md:mr-8 xl:row-start-1",
              compact && "max-md:row-start-1 max-md:min-w-11 max-md:px-0",
            )}
          >
            {compact && <List aria-hidden="true" className="mx-auto size-5 md:hidden" />}
            <span className={cn(compact && "max-md:sr-only")}>{list ? "Show as map" : "Show as list"}</span>
          </button>
        )}
      </div>
      {loading && <p role="status" className="sr-only">Drawing your map</p>}
      {empty ? <Empty /> : drawn && ready ? (
        <>
          <BrainMap
            lobes={lobes}
            label={`Map of ${plural(docs, "doc")} in ${plural(lobes.length, "project")}`}
            className={cn("absolute inset-0", list && "invisible")}
            reasonOf={reasonOf}
            onPick={onPick}
          />
          {list && (
            <div className="absolute inset-x-0 top-30 bottom-9 overflow-y-auto px-4 pb-6 md:top-32 md:px-8 xl:top-27">
              <BrainList lobes={lobes} />
            </div>
          )}
        </>
      ) : <Outline projects={projects} />}
    </section>
  );
}

/** The projects that did not load, below the map. */
export function BrainNotes({ brain: { failed, reload } }: { brain: Brain }) {
  if (failed.length === 0) return null;
  return (
    <p role="alert" className="text-center text-sm">
      The map couldn&apos;t load {failed.map((p) => p.name).join(", ")}.{" "}
      <button type="button" className="link min-h-6 font-medium" onClick={reload}>Try again</button>
    </p>
  );
}
