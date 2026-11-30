"use client";

import { FileText } from "lucide-react";
import Link from "next/link";
import { BorderBeam } from "@/components/ui/border-beam";
import { MagicCard } from "@/components/ui/magic-card";
import { docHref, DocSummary } from "@/lib/api";
import { Reveal } from "@/lib/motion";

const AGENT_FILES = new Set(["agents.md", "claude.md", "gemini.md", "copilot-instructions.md"]);
const WORDS_PER_MINUTE = 220;

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Root-level README: the "Start here" doc. */
export const isStartHere = (path: string) => path.toLowerCase() === "readme.md";

/** Instruction files for AI agents, at the root or in .github (a nested one belongs to its own folder). */
export const isAgentFile = (path: string) =>
  AGENT_FILES.has(baseName(path).toLowerCase()) && (!path.includes("/") || path.toLowerCase().startsWith(".github/"));

/** What a file is for, from its name. */
export function docKind(path: string): string | null {
  const name = baseName(path).toLowerCase();
  if (isStartHere(path)) return "Start here";
  if (AGENT_FILES.has(name)) return "For AI agents";
  if (name === "changelog.md") return "Change log";
  if (name === "contributing.md") return "How to contribute";
  return null;
}

export const readMinutes = (words: number | undefined) => Math.max(1, Math.round((words ?? 0) / WORDS_PER_MINUTE));

export function DocCard({ projectId, branch, doc, index = 0, featured = false }: {
  projectId: string; branch: string; doc: DocSummary; index?: number; featured?: boolean;
}) {
  const kind = docKind(doc.path);
  return (
    <li>
      <Reveal delay={Math.min(index, 12) * 0.04} className="h-full">
        <Link href={docHref(projectId, doc.doc_id, branch)} className="block h-full rounded-xl text-foreground no-underline">
          <MagicCard className="h-full rounded-xl border">
            <div className="relative flex h-full flex-col gap-2 p-4">
              {featured && <BorderBeam size={140} duration={10} />}
              {kind && <span className="w-fit rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">{kind}</span>}
              <h3 className="flex items-center gap-2 font-semibold"><FileText aria-hidden="true" className="size-4 shrink-0 text-primary" />{doc.title}</h3>
              <p className="truncate font-mono text-xs text-muted-foreground">{doc.path}</p>
              {doc.excerpt && <p className="line-clamp-2 text-sm text-muted-foreground">{doc.excerpt}</p>}
              <p className="mt-auto pt-1 text-xs text-muted-foreground">{readMinutes(doc.words)} min read</p>
            </div>
          </MagicCard>
        </Link>
      </Reveal>
    </li>
  );
}
