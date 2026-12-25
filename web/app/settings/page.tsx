"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AppHeader } from "@/components/AppHeader";
import { ErrorState, LoadingState } from "@/components/States";
import { Formats } from "@/components/settings/Formats";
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
    <section aria-labelledby="default-title" className="space-y-2 rounded-xl border bg-card p-5">
      <h2 id="default-title" className="text-h3">Default format for new docs in {project.name}</h2>
      <label htmlFor="default-format" className="block text-sm">New docs start as</label>
      <select id="default-format" className="h-11 rounded-lg border border-input bg-background px-3" value={value}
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
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 ${on ? "bg-primary" : "bg-input"}`}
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
      <h2 id="repo-title" className="text-h2">Repo</h2>
      <DefaultFormat project={project} formats={formats} />
      <div className="rounded-xl border bg-card p-5"><RequireApproval project={project} /></div>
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
      <AppHeader right={projectId ? <Link href={`/p/${projectId}`} className="text-sm whitespace-nowrap">Back to the repo</Link> : undefined} />
      <main id="main" tabIndex={-1} className="mx-auto max-w-4xl space-y-10 px-4 py-10 md:px-6">
        <h1 className="text-d2">Settings</h1>
        {error ? <ErrorState error={error} /> : !formats ? <LoadingState /> : (
          <>
            {project && <RepoSection project={project} formats={formats} />}
            {projectId && (
              <section aria-labelledby="agent-title" className="space-y-2">
                <h2 id="agent-title" className="text-h2">Your agent</h2>
                <p className="text-muted-foreground">Let your AI coding agent search and cite these docs.</p>
                <Link href={`/p/${projectId}/connect`} className="link inline-block text-sm font-medium">Connect your agent</Link>
              </section>
            )}
            <section aria-labelledby="formats-title" className="space-y-4">
              <h2 id="formats-title" className="text-h2">Document formats</h2>
              <p className="max-w-2xl text-muted-foreground">Every doc is a Markdown file. These are the shapes Pro-Dox understands, with the file text beside how it reads.</p>
              <Formats formats={formats} project={project} />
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
