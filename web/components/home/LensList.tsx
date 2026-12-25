"use client";

import { ChevronRight, Link2 } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { docHref, type Project } from "@/lib/api";
import { hueOf, pointAt, usePointedOnMap, type DocRef } from "@/lib/brain";
import type { Lens, LensGroup, LensItem, LensKey } from "@/lib/lenses";
import { cn } from "@/lib/utils";
import { LensGlyph } from "./LensBar";

const FIRST = 12;

/** `[Title](/path)`, with the characters escaped that would end a Markdown link early. */
function markdownLink({ title, path }: LensItem): string {
  const target = encodeURI(path).replaceAll("(", "%28").replaceAll(")", "%29");
  return `[${title.replace(/[[\]\\]/g, (c) => `\\${c}`)}](/${target})`;
}

async function copyLink(item: LensItem): Promise<void> {
  try {
    await navigator.clipboard.writeText(markdownLink(item));
    toast.success("Link copied. Paste it into the doc that should lead here.");
  } catch {
    toast.error("Couldn't copy the link.");
  }
}

function ActionLink({ href, label, about }: { href: string; label: string; about: string }) {
  return <Link href={href} aria-label={`${label}: ${about}`} className={cn(buttonVariants({ variant: "outline" }))}>{label}</Link>;
}

/** The next step for one doc; nothing where the title's own link is the step. */
function Action({ item, project }: { item: LensItem; project: Project }) {
  const href = docHref(project.id, item.docId);
  const canWrite = Boolean(project.can?.propose);
  switch (item.action) {
    case "review": return <ActionLink href={`/p/${project.id}/review`} label="Review now" about={item.title} />;
    case "finish": return canWrite ? <ActionLink href={`${href}&edit=1`} label="Finish it" about={item.title} /> : null;
    case "publish": return <ActionLink href={href} label="Publish" about={item.title} />;
    case "sections": return <ActionLink href={href} label="See its sections" about={item.title} />;
    case "write":
      if (!canWrite) return null;
      if (item.docId) return <ActionLink href={`${href}&edit=1`} label="Write it" about={item.title} />;
      return <ActionLink href={`/p/${project.id}?new=1`} label={item.reason === "No docs yet" ? "Write the first doc" : "Write another"} about={item.title} />;
    case "link":
      return (
        <Button type="button" variant="outline" aria-label={`Copy a link to paste: ${item.title}`} onClick={() => void copyLink(item)}>
          <Link2 aria-hidden="true" /> Copy a link to paste
        </Button>
      );
    default: return null;
  }
}

function Where({ project, path }: { project: Project; path: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ background: `var(--lobe-${hueOf(project.id)})` }} />
      <span className="min-w-0 break-words">
        <span className="font-medium text-foreground">{project.name.split("/").pop()}</span> <span className="font-mono text-xs">{path}</span>
      </span>
    </span>
  );
}

/** A row for one doc points at its dot; a row for several leaves that to the links inside it. */
function RowShell({ docs, className, children }: { docs: DocRef[]; className?: string; children: ReactNode }) {
  const pointed = usePointedOnMap(docs);
  return (
    <li
      className={cn("border-t py-3 pl-4", pointed && "shadow-[inset_4px_0_0_var(--foreground)]", className)}
      data-pointed={pointed || undefined}
      {...(docs.length === 1 && pointAt(docs[0].projectId, docs[0].docId))}
    >
      {children}
    </li>
  );
}

function Row({ lens, item, project, share }: { lens: LensKey; item: LensItem; project: Project; share?: number }) {
  return (
    <RowShell docs={[item]} className="flex items-center gap-3 max-sm:flex-wrap">
      <LensGlyph lens={lens} />
      <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-2.5rem)]">
        <p className="leading-snug font-semibold break-words">
          {item.docId ? <Link href={docHref(project.id, item.docId)} className="inline-block min-h-6 hover:underline">{item.title}</Link> : item.title}
        </p>
        <p className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
          {item.docId && <Where project={project} path={item.path} />}
          <span className="tabular-nums">{item.reason}</span>
        </p>
        {share !== undefined && (
          <span aria-hidden="true" className="mt-1.5 block h-2 overflow-hidden rounded-full bg-muted">
            <span className="block h-full rounded-full bg-foreground" style={{ width: `${Math.max(1, share * 100)}%` }} />
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-4 max-sm:ml-7">
        <Action item={item} project={project} />
        {!item.docId && <Link href={`/p/${project.id}`} className="link inline-flex min-h-11 items-center text-sm font-medium">See {item.title}</Link>}
      </div>
    </RowShell>
  );
}

/** Docs with one and the same text: the title once, then every place it lives. */
function SameTextRow({ items, projects }: { items: LensItem[]; projects: Map<string, Project> }) {
  return (
    <RowShell docs={items}>
      <p className="flex items-center gap-3 leading-snug font-semibold"><LensGlyph lens="copies" />{items[0].title}</p>
      <ul className="mt-1 ml-7 text-sm text-muted-foreground">
        {items.map((it) => {
          const project = projects.get(it.projectId)!;
          return (
            <li key={`${it.projectId}:${it.docId}`} {...pointAt(it.projectId, it.docId)}>
              <Link href={docHref(it.projectId, it.docId)} aria-label={`${project.name.split("/").pop()} ${it.path}`} className="inline-flex min-h-6 items-center py-0.5 hover:underline">
                <Where project={project} path={it.path} />
              </Link>
            </li>
          );
        })}
      </ul>
    </RowShell>
  );
}

/** Splits a list into runs of equal text. */
function runs(items: LensItem[]): LensItem[][] {
  const out: LensItem[][] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (last && last[0].textKey === it.textKey) last.push(it);
    else out.push([it]);
  }
  return out;
}

function Group({ group, projects }: { group: LensGroup; projects: Map<string, Project> }) {
  return (
    <details className="group border-t">
      <summary className="flex min-h-13 cursor-pointer items-center gap-3 py-2 font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 transition-transform group-open:rotate-90" />
        {group.label}
      </summary>
      <ul className="grid gap-x-10 pb-4 lg:grid-cols-2">
        {runs(group.items).map((items) => <SameTextRow key={items[0].textKey} items={items} projects={projects} />)}
      </ul>
    </details>
  );
}

const isDoc = (a: DocRef, b: DocRef) => a.projectId === b.projectId && a.docId === b.docId;

/** The docs of the pressed lens, each with its next step. `picked`: a doc chosen on the map, which must then be in the list. */
export function LensList({ lens, projects, picked }: { lens: Lens; projects: Map<string, Project>; picked: DocRef | null }) {
  const [more, setMore] = useState(false);
  const { groups, items } = lens;
  const total = (groups ?? items).length;
  const at = !picked ? -1 : groups ? groups.findIndex((g) => g.items.some((it) => isDoc(it, picked))) : items.findIndex((it) => isDoc(it, picked));
  const shown = more || at >= FIRST ? total : FIRST;
  const most = items[0]?.tokens || 1;
  return (
    <section aria-labelledby="lens-title" className="space-y-4">
      <div className="space-y-1.5">
        <h2 id="lens-title" className="flex items-center gap-3 text-h2"><LensGlyph lens={lens.key} className="size-6" />{lens.name}</h2>
        <p className="max-w-[70ch]">{lens.sentence}</p>
      </div>
      {groups ? (
        <div>{groups.slice(0, shown).map((g) => <Group key={g.label} group={g} projects={projects} />)}</div>
      ) : (
        <ul aria-label={lens.name} className="grid gap-x-10 lg:grid-cols-2">
          {items.slice(0, shown).map((it) => (
            <Row key={`${it.projectId}:${it.docId}`} lens={lens.key} item={it} project={projects.get(it.projectId)!} share={lens.key === "biggest" ? it.tokens / most : undefined} />
          ))}
        </ul>
      )}
      {total > shown && <Button type="button" variant="outline" onClick={() => setMore(true)}>Show all {total.toLocaleString("en")}</Button>}
    </section>
  );
}
