"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FormatCard, Project } from "@/lib/api";
import { useGraph } from "@/lib/brain";

/** The example without its header block (the `---` lines), which people only see in the file. */
const bodyOf = (example: string) => example.replace(/^---\n[\s\S]*?\n---\n/, "");

// Headings inside an example are shown as bold lines, so the page keeps one heading per format.
const asLine = ({ children }: { children?: ReactNode }) => <p className="font-bold">{children}</p>;

function Count({ docs, projectId }: { docs: number | null; projectId: string }) {
  if (docs === null) return null;
  if (docs === 0) return <p className="text-sm text-muted-foreground">No docs of this kind here yet.</p>;
  return (
    <p className="text-sm">
      <Link href={`/p/${projectId}`} className="link font-semibold">{docs} {docs === 1 ? "doc" : "docs"} here</Link>
    </p>
  );
}

function FormatList({ formats, countOf, projectId }: { formats: FormatCard[]; countOf: (key: string) => number | null; projectId: string }) {
  return (
    <ul aria-label="Document formats" className="grid gap-4">
      {formats.map((f) => (
        <li key={f.key} className="space-y-4 rounded-xl border bg-card p-5">
          <div>
            <h3 className="text-h3">{f.name}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{f.what}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col">
              <p className="mb-1 text-sm font-semibold">The file</p>
              <pre className="flex-1 overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 font-mono text-xs">{f.example}</pre>
            </div>
            <div className="flex min-w-0 flex-col">
              <p className="mb-1 text-sm font-semibold">How it reads</p>
              <div className="prose flex-1 rounded-lg border p-3 text-[0.9375rem]! leading-normal!">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ h1: asLine, h2: asLine, h3: asLine }}>{bodyOf(f.example)}</ReactMarkdown>
              </div>
            </div>
          </div>
          <div className="space-y-1 text-sm">
            <p><strong>How to read it:</strong> {f.how_to_read}</p>
            <p><strong>Advantage:</strong> {f.advantage}</p>
            <p><strong>Disadvantage:</strong> {f.disadvantage}</p>
            <p><strong>How to change:</strong> Open a doc, choose Format options.</p>
          </div>
          <Count docs={countOf(f.key)} projectId={projectId} />
        </li>
      ))}
    </ul>
  );
}

/** Counts how many docs of each kind this project holds. Only for projects that use formats; plain Markdown repos show none. */
function WithCounts({ project, formats }: { project: Project; formats: FormatCard[] }) {
  const graph = useGraph(project.id);
  const countOf = (key: string) => (graph ? graph.nodes.filter((n) => n.type === key).length : null);
  return <FormatList formats={formats} countOf={countOf} projectId={project.id} />;
}

export function Formats({ formats, project }: { formats: FormatCard[]; project: Project | null }) {
  if (project && project.doc_scope !== "all") return <WithCounts project={project} formats={formats} />;
  return <FormatList formats={formats} countOf={() => null} projectId="" />;
}
