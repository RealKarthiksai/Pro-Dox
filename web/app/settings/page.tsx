"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AppHeader } from "@/components/AppHeader";
import { ErrorState, LoadingState } from "@/components/States";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, FormatCard, getToken, Project } from "@/lib/api";
import { friendlyError } from "@/lib/labels";
import { usePageTitle } from "@/lib/title";

function DefaultFormat({ project, formats }: { project: Project; formats: FormatCard[] }) {
  const [value, setValue] = useState(project.default_format ?? (project.doc_scope === "all" ? "plain" : "guide"));
  const [note, setNote] = useState<string | null>(null);
  const choices = formats.filter((f) => f.changeable && (f.key !== "plain" || project.doc_scope === "all"));
  const save = async (format: string) => {
    setValue(format);
    setNote(null);
    try {
      await api(`/api/projects/${project.id}/default-format`, { method: "PATCH", body: { format } });
      setNote("Saved. New docs in this project start in this format.");
    } catch (e) {
      setNote(friendlyError(e));
    }
  };
  return (
    <section aria-labelledby="default-title" className="space-y-2 rounded-xl border p-4">
      <h2 id="default-title" className="text-lg font-semibold">Default format for new docs in {project.name}</h2>
      <label htmlFor="default-format" className="block text-sm">New docs start as</label>
      <select id="default-format" className="h-10 rounded-md border bg-background px-3" value={value}
        disabled={!project.can?.settings} onChange={(e) => void save(e.target.value)}>
        {choices.map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}
      </select>
      {!project.can?.settings && <p className="text-sm text-muted-foreground">Only project admins can change this.</p>}
      {note && <p role="status" className="text-sm">{note}</p>}
    </section>
  );
}

function RequireApproval({ project }: { project: Project }) {
  const [on, setOn] = useState(project.require_human_approval ?? false);
  const [note, setNote] = useState<string | null>(null);
  const allowed = project.can?.settings === true;
  const toggle = async () => {
    const next = !on;
    setOn(next);
    setNote(null);
    try {
      await api(`/api/projects/${project.id}/settings`, { method: "PATCH", body: { require_human_approval: next } });
      setNote(next ? "Saved. Changes from agents now wait for a person." : "Saved. Changes are approved automatically.");
    } catch (e) {
      setOn(!next);
      setNote(friendlyError(e));
    }
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          id="require-approval"
          aria-checked={on}
          disabled={!allowed}
          onClick={() => void toggle()}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 ${on ? "bg-primary" : "bg-muted-foreground/40"}`}
        >
          <span aria-hidden="true" className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-background transition-transform ${on ? "translate-x-5" : ""}`} />
        </button>
        <label htmlFor="require-approval" className="text-sm">Require a person to approve changes</label>
      </div>
      {!allowed && <p className="text-sm text-muted-foreground">Only project admins can change this.</p>}
      {note && <p role="status" className="text-sm">{note}</p>}
    </div>
  );
}

function RepoSection({ project, formats }: { project: Project; formats: FormatCard[] }) {
  return (
    <section aria-labelledby="repo-title" className="space-y-4">
      <h2 id="repo-title" className="text-xl font-semibold">Repo</h2>
      <DefaultFormat project={project} formats={formats} />
      <div className="rounded-xl border p-4"><RequireApproval project={project} /></div>
    </section>
  );
}

function SettingsBody() {
  usePageTitle("Settings");
  const router = useRouter();
  const projectId = useSearchParams().get("project");
  const [formats, setFormats] = useState<FormatCard[] | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!getToken()) return router.replace("/");
    api<FormatCard[]>("/api/formats").then(setFormats).catch(setError);
    if (projectId) api<Project>(`/api/projects/${projectId}`).then(setProject).catch(setError);
  }, [projectId, router]);

  return (
    <>
      <AppHeader right={projectId ? <Link href={`/p/${projectId}`} className="text-sm">Back to the repo</Link> : undefined} />
      <main id="main" tabIndex={-1} className="mx-auto max-w-5xl space-y-8 px-4 py-10">
        <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
        {error ? <ErrorState error={error} /> : !formats ? <LoadingState /> : (
          <>
            {project && <RepoSection project={project} formats={formats} />}
            {projectId && (
              <section aria-labelledby="agent-title" className="space-y-2">
                <h2 id="agent-title" className="text-xl font-semibold">Your agent</h2>
                <p className="text-muted-foreground">Let your AI coding agent search and cite these docs.</p>
                <Link href={`/p/${projectId}/connect`} className="inline-block text-sm font-medium">Connect your agent</Link>
              </section>
            )}
            <section aria-labelledby="formats-title" className="space-y-4">
              <h2 id="formats-title" className="text-xl font-semibold">Document formats</h2>
              <p className="text-muted-foreground">Every doc is a Markdown file. These are the shapes Pro-Dox understands. You can change a doc&apos;s format from the doc page.</p>
              <ul aria-label="Document formats" className="grid gap-3 md:grid-cols-2">
                {formats.map((f) => (
                  <li key={f.key}>
                    <Card className="h-full">
                      <CardHeader>
                        <CardTitle><h3>{f.name}</h3></CardTitle>
                        <CardDescription>{f.what}</CardDescription>
                      </CardHeader>
                      <CardContent className="space-y-2 text-sm">
                        <p><strong>How to read it:</strong> {f.how_to_read}</p>
                        <p><strong>Advantage:</strong> {f.advantage}</p>
                        <p><strong>Disadvantage:</strong> {f.disadvantage}</p>
                        <details>
                          <summary className="cursor-pointer font-medium">Example</summary>
                          <pre className="mt-2 overflow-x-auto rounded-md bg-muted p-3 text-xs">{f.example}</pre>
                        </details>
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            </section>
            <section aria-labelledby="ai-title" className="space-y-2">
              <h2 id="ai-title" className="text-xl font-semibold">About AI</h2>
              <p className="text-muted-foreground">Pro-Dox ships no AI model. Answers come from your agent&apos;s AI over MCP. An optional server model is off unless PRODOX_LLM_PROVIDER is set.</p>
            </section>
          </>
        )}
      </main>
    </>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<main id="main" className="mx-auto max-w-2xl px-5 py-16"><LoadingState /></main>}>
      <SettingsBody />
    </Suspense>
  );
}
