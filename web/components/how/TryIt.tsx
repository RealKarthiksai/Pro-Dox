"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Example } from "@/components/how/Example";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AnswerContext, api, getAnswerContext, getToken, Me, Project, searchExplained, SearchHit } from "@/lib/api";
import { friendlyError } from "@/lib/labels";
import { Bands } from "./Bands";
import { WhyChips } from "./WhyChips";

/** The project the visitor came from: `?project=<id>`, else the reader page they followed a link from. */
function cameFrom(projects: Project[]): Project | undefined {
  const fromQuery = new URLSearchParams(window.location.search).get("project");
  const fromReferrer = /\/p\/([^/?#]+)/.exec(document.referrer)?.[1];
  return projects.find((p) => p.id === fromQuery) ?? projects.find((p) => p.id === fromReferrer);
}

/** A live search on your own repo that shows why each result matched. */
export function TryIt() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [projectId, setProjectId] = useState("");
  const [question, setQuestion] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [pack, setPack] = useState<AnswerContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!getToken()) {
      setSignedIn(false);
      return;
    }
    api<Me>("/api/me")
      .then((me) => {
        setProjects(me.projects);
        setProjectId(cameFrom(me.projects)?.id ?? me.projects[0]?.id ?? "");
        setSignedIn(true);
      })
      .catch(() => setSignedIn(false));
  }, []);

  if (signedIn === null) return <p role="status" className="text-sm text-muted-foreground">Loading...</p>;
  if (!signedIn) {
    return (
      <div className="space-y-5">
        <Example />
        <p className="text-sm">
          <Link href="/" className="link font-semibold">Sign in and open a repo</Link> to try this on your own docs.
        </p>
      </div>
    );
  }
  if (!projects?.length) {
    return (
      <p className="text-sm">
        <Link href="/home" className="link font-semibold">
          Open a repo
        </Link>{" "}
        first, then come back to try it.
      </p>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q) return;
    setBusy(true);
    try {
      const [found, context] = await Promise.all([searchExplained(projectId, q), getAnswerContext(projectId, q)]);
      setHits(found.results);
      setPack(context);
      setError(null);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="text-sm font-medium">
          Repo to search
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="mt-1 block h-11 w-full rounded-lg border border-input bg-card px-3 text-sm sm:w-auto">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex-1 text-sm font-medium">
          Your question
          <Input className="mt-1" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="how do I install" />
        </label>
        <Button type="submit" disabled={busy || !question.trim()}>
          Try it
        </Button>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {hits && hits.length === 0 && <p className="text-sm text-muted-foreground">Nothing matches. Try a shorter word.</p>}
      {hits && pack && hits.length > 0 && (
        <>
          <Bands hits={hits} pack={pack} />
          <div>
            <h3 className="mb-2 text-h3">Why each result matched</h3>
            <ul aria-label="Why each result matched" className="space-y-2">
              {hits.map((h) => (
                <li key={`${h.doc_id}#${h.heading}`} className="rounded-lg border bg-card p-3">
                  <p className="text-sm font-semibold">{h.title}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <WhyChips hit={h} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
      {pack && pack.items.length > 0 && (
        <div>
          <h3 className="mb-2 text-h3">What your agent would read</h3>
          <ol className="space-y-2">
            {pack.items.map((it) => (
              <li key={`${it.doc_id}#${it.n}`} className="rounded-lg border bg-card p-3 text-sm">
                <p className="font-semibold">
                  [{it.n}] {it.heading_path.length ? it.heading_path.join(" > ") : it.title}
                </p>
                <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-muted-foreground">{it.text}</p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
