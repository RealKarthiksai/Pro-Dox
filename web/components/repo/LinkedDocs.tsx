"use client";

import Link from "next/link";
import { docHref, type DocDetail, type ProjectGraph } from "@/lib/api";
import { useGraph, useSameText } from "@/lib/brain";

interface Linked { id: string; title: string }

/** Docs that lead here and docs this one leads to, each once. Backlinks need no graph; links written in the text do. */
function linksOf(doc: DocDetail, graph: ProjectGraph | null): { into: Linked[]; out: Linked[] } {
  const titles = new Map([...doc.backlinks, ...(graph?.nodes ?? [])].map((d) => [d.doc_id, d.title]));
  const list = (ids: string[]) => [...new Set(ids)].map((id) => ({ id, title: titles.get(id) ?? id }));
  const edges = graph?.edges ?? [];
  return {
    into: list([...doc.backlinks.map((b) => b.doc_id), ...edges.filter((e) => e.target === doc.doc_id).map((e) => e.source)]),
    out: list(edges.filter((e) => e.source === doc.doc_id).map((e) => e.target)),
  };
}

function Column({ name, docs, projectId, branch }: { name: string; docs: Linked[]; projectId: string; branch: string }) {
  if (docs.length === 0) return null;
  return (
    <div className="min-w-60 flex-1">
      <h3 className="font-sans text-sm font-semibold tracking-normal text-muted-foreground">{name} <span className="font-mono font-normal tabular-nums">{docs.length}</span></h3>
      <ul aria-label={name} className="mt-2 border-t">
        {docs.map((d) => (
          <li key={d.id} className="border-b">
            <Link href={docHref(projectId, d.id, branch)} className="flex min-h-11 items-center py-2 leading-snug font-medium break-words hover:underline">{d.title}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Where to go from this doc, in both directions; nothing when it has no links. */
export function LinkedDocs({ projectId, doc }: { projectId: string; doc: DocDetail }) {
  const graph = useGraph(projectId);
  const { into, out } = linksOf(doc, graph?.branch === doc.branch ? graph : null);
  if (into.length + out.length === 0) return null;
  return (
    <section className="mt-12">
      <h2 className="mb-3 text-h3">Linked docs</h2>
      <div className="flex flex-wrap gap-x-10 gap-y-6">
        <Column name="Links here" docs={into} projectId={projectId} branch={doc.branch} />
        <Column name="Links to" docs={out} projectId={projectId} branch={doc.branch} />
      </div>
    </section>
  );
}

const SHOWN = 3;

/** Says where else exactly this text lives, so nobody edits only one copy. Compares with the projects loaded so far. */
export function SameTextNotice({ projectId, doc }: { projectId: string; doc: DocDetail }) {
  const graph = useGraph(projectId);
  const same = useSameText(projectId, doc.doc_id);
  if (graph?.branch !== doc.branch || same.length === 0) return null;
  const more = same.length - SHOWN;
  return (
    <p className="rounded-lg border border-input px-4 py-3 text-sm">
      The same text is also in{" "}
      {same.slice(0, SHOWN).map(({ project, node }, i) => (
        <span key={`${project.id}:${node.doc_id}`}>
          {i > 0 && ", "}
          <Link href={docHref(project.id, node.doc_id)} className="link font-medium break-words">
            {project.id === projectId ? node.path : project.name.split("/").pop()}
          </Link>
        </span>
      ))}
      {more > 0 && ` and ${more} more ${more === 1 ? "place" : "places"}`}. Editing here changes only this copy.
    </p>
  );
}
