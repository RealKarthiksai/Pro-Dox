"use client";

import type { Me } from "@/lib/api";
import { displayName } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** A count in the headline that takes you to what it counts; the tap area is larger than the pill. */
function Chip({ className, after, action, text, onClick }: { className: string; after?: string; action: string; text: string; onClick?: () => void }) {
  const look = cn("headline-chip h-[1em] align-baseline", className);
  return (
    <span className="whitespace-nowrap">
      {onClick ? (
        <button type="button" aria-label={`${text}. ${action}`} onClick={onClick} className={cn(look, "relative transition-[scale] after:absolute after:-inset-y-1.5 after:inset-x-0 hover:underline hover:decoration-[.06em] hover:underline-offset-[.1em] active:scale-[.97]")}>
          <span className="text-[.86em]">{text}</span>
        </button>
      ) : <span className={look}><span className="text-[.86em]">{text}</span></span>}
      {after}
    </span>
  );
}

const count = (n: number, word: string) => `${n.toLocaleString("en")} ${word}${n === 1 ? "" : "s"}`;

/** `docs` is null while the map loads. With `partial`, some projects did not load, so the number is a minimum. */
export function Greeting({ me, docs, partial, onDocs, onProjects }: {
  me: Me; docs: number | null; partial: boolean; onDocs: () => void; onProjects: () => void;
}) {
  const name = displayName(me.name || me.actor);
  const first = me.actor_type === "human" ? name.split(" ")[0] : name;
  if (me.projects.length === 0) return <h1 className="text-d2">Hi {first}. Your brain is empty.</h1>;
  const docsText = docs === null ? "docs" : partial ? `${docs.toLocaleString("en")}+ docs` : count(docs, "doc");
  const projectsText = count(me.projects.length, "project");
  return (
    <h1 aria-label={`Hi ${first}. Ask ${docsText} in ${projectsText}.`} className="text-d2 leading-[1.12]">
      Hi {first}. Ask{" "}
      <Chip className={cn("bg-lobe-1", docs === null && "min-w-[3.2em]")} text={docsText} action="Show all docs as a list" onClick={docs ? onDocs : undefined} />{" "}
      in <Chip className="bg-lobe-4" after="." text={projectsText} action="Go to your repos" onClick={onProjects} />
    </h1>
  );
}
