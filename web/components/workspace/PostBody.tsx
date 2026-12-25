"use client";

import Link from "next/link";
import { useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, getToken, type DocDetail, type DocSummary, type Project } from "@/lib/api";
import { cn } from "@/lib/utils";
import { docLinkComponents } from "./docLinkComponents";

const PLUGINS = [remarkGfm];
/** Longer docs are cut in the feed; the thread shows all of it. */
const LONG_FROM = 600;
const CUT_AT = 220;
const CACHED = 60;

// Read docs, so that closing and opening a post again asks nothing. They belong to one signed-in person.
let owner: string | null = null;
const loaded = new Map<string, Promise<DocDetail>>();

/** A doc's text, fetched once per version. */
export function loadDoc(project: Project, doc: DocSummary, branch: string): Promise<DocDetail> {
  if (getToken() !== owner) {
    owner = getToken();
    loaded.clear();
  }
  const key = `${project.id}:${branch}:${doc.doc_id}:${doc.version}:${doc.updated_at}`;
  const hit = loaded.get(key);
  if (hit) return hit;
  const promise = api<DocDetail>(`/api/projects/${project.id}/docs/${encodeURIComponent(doc.doc_id)}?branch=${encodeURIComponent(branch)}`);
  promise.catch(() => loaded.delete(key));
  if (loaded.size >= CACHED) loaded.delete(loaded.keys().next().value!);
  loaded.set(key, promise);
  return promise;
}

const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The first whole paragraphs, about `CUT_AT` words; never inside a code block. */
function cut(body: string): string {
  const out: string[] = [];
  let words = 0;
  let fenced = false;
  for (const line of body.split("\n")) {
    if (words >= CUT_AT && !fenced && line.trim() === "") break;
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    words += wordsIn(line);
    out.push(line);
  }
  return out.join("\n");
}

/** A doc's text inside its post. Its headings sit below the post's own title, and nothing is fetched from elsewhere. */
export function PostBody({ project, doc, docs, branch, hrefOf }: {
  project: Project; doc: DocDetail; docs: DocSummary[]; branch: string; hrefOf: (docId: string, anchor?: string) => string;
}) {
  const long = useMemo(() => wordsIn(doc.body) > LONG_FROM, [doc.body]);
  const text = useMemo(() => (long ? cut(doc.body) : doc.body), [doc.body, long]);
  const components = useMemo<Components>(() => ({
    ...docLinkComponents({ fromPath: doc.path, nodes: docs, githubRepo: project.github_repo, branch, hrefOf, sectionsOf: doc.doc_id }),
    h1: () => null,
    h2: ({ children }) => <h4 className="mt-5 mb-1.5 text-base font-semibold">{children}</h4>,
    h3: ({ children }) => <h5 className="mt-4 mb-1 font-semibold">{children}</h5>,
    h4: ({ children }) => <h6 className="mt-3 mb-1 font-semibold">{children}</h6>,
    h5: ({ children }) => <p className="mt-3 mb-1 font-semibold">{children}</p>,
    h6: ({ children }) => <p className="mt-3 mb-1 font-semibold">{children}</p>,
    img: ({ src, alt }) => (typeof src === "string" && /^https?:/i.test(src)
      ? <span><a href={src} target="_blank" rel="noopener noreferrer">Image{alt ? `: ${alt}` : ""}</a> </span>
      : <span>Image{alt ? `: ${alt}` : ""} </span>),
    pre: ({ children }) => <pre role="group" aria-label="Code" tabIndex={0}>{children}</pre>,
    table: ({ children }) => <div role="group" aria-label="Table" tabIndex={0} className="my-2 overflow-x-auto"><table>{children}</table></div>,
  }), [doc.path, doc.doc_id, docs, project.github_repo, branch, hrefOf]);
  return (
    <div className="mt-3 space-y-3">
      <div
        className={cn(
          "post-body max-w-[66ch] text-[0.9375rem] leading-relaxed wrap-anywhere [&_p]:mb-2.5",
          "[&_a]:underline [&_a]:decoration-2 [&_a]:decoration-[var(--input)] [&_a]:underline-offset-2 [&_a:hover]:decoration-[var(--lit)]",
          "[&_ul]:mb-2.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:mb-2.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:mb-1",
          "[&_code]:rounded-md [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[.88em]",
          "[&_pre]:mb-2.5 [&_pre]:overflow-x-auto [&_pre]:rounded-2xl [&_pre]:bg-muted [&_pre]:p-3 [&_pre_code]:p-0",
          "[&_blockquote]:border-l-4 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
          "[&_td]:border-b [&_td]:p-1.5 [&_td]:align-top [&_th]:border-b [&_th]:p-1.5 [&_th]:text-left [&_hr]:my-4",
        )}
      >
        <ReactMarkdown remarkPlugins={PLUGINS} components={components} skipHtml>{text}</ReactMarkdown>
      </div>
      {long && <Link href={hrefOf(doc.doc_id)} className="link inline-flex min-h-11 items-center text-sm font-medium">Read the rest</Link>}
    </div>
  );
}
