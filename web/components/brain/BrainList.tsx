"use client";

import Link from "next/link";
import { docHref, type Project, type ProjectGraph } from "@/lib/api";
import { useLens, useLit, type LobeHue } from "@/lib/brain";
import { LENS_NAMES, startedProjects } from "@/lib/lenses";

type Lobe = { project: Project; graph: ProjectGraph; hue: LobeHue };

/** The map in words: every project with its docs, and which ones match the current search or lens. Sits on the ink panel. */
export function BrainList({ lobes }: { lobes: Lobe[] }) {
  const few = startedProjects(lobes);
  return (
    <ul aria-label="All docs by project" className="columns-1 gap-8 sm:columns-2 lg:columns-3">
      {lobes.filter((l) => !few.has(l.project.id)).map((lobe) => <ProjectDocs key={lobe.project.id} lobe={lobe} />)}
      {few.size > 0 && (
        <li>
          <p className="mb-3 font-display text-lg font-bold tracking-tight text-[#F4F4EF]">{LENS_NAMES.started}</p>
          <ul className="border-l border-[#34352C] pl-4">
            {lobes.filter((l) => few.has(l.project.id)).map((lobe) => <ProjectDocs key={lobe.project.id} lobe={lobe} />)}
          </ul>
        </li>
      )}
    </ul>
  );
}

function ProjectDocs({ lobe: { project, graph, hue } }: { lobe: Lobe }) {
  const lit = useLit();
  const lens = useLens();
  const matches = new Map(lit.flatMap((l) => (l.projectId === project.id ? [[l.docId, l.n] as const] : [])));
  const marked = new Set(lens?.docs.flatMap((d) => (d.projectId === project.id ? [d.docId] : [])));
  return (
    <li className="mb-6 break-inside-avoid-column">
      <Link href={`/p/${project.id}`} className="inline-flex min-h-8 items-center gap-2 font-display text-lg font-bold tracking-tight text-[#F4F4EF] hover:underline">
        <span aria-hidden="true" className="size-3.5 shrink-0 rounded-full" style={{ background: `var(--lobe-${hue})` }} />
        {project.name}
      </Link>
      <ul className="mt-1 text-sm text-[#A9AA9C]">
        {graph.nodes.map((n) => (
          <li key={n.doc_id}>
            <Link
              href={docHref(project.id, n.doc_id)}
              data-doc-id={n.doc_id}
              data-lit={matches.has(n.doc_id) || undefined}
              data-marked={marked.has(n.doc_id) || undefined}
              className="block min-h-6 py-0.5 hover:text-[#F4F4EF] hover:underline data-lit:font-semibold data-lit:text-lit data-marked:font-semibold data-marked:text-[#F4F4EF]"
            >
              {n.title}
              {matches.has(n.doc_id) && ` matches [${matches.get(n.doc_id)}]`}
              {lens && marked.has(n.doc_id) && ` (${LENS_NAMES[lens.key]})`}
            </Link>
          </li>
        ))}
        {graph.nodes.length === 0 && <li>No docs yet</li>}
      </ul>
    </li>
  );
}
