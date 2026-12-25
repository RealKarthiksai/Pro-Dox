"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, ApiError, docHref, type DocDetail, type FormatCard, type Project } from "@/lib/api";
import { friendlyError } from "@/lib/labels";

/** Above an open doc: the way back and the quiet format controls. */
export function DocToolbar({ project, doc, branch, backHref, onChanged }: { project: Project; doc: DocDetail; branch: string; backHref: string; onChanged: () => void }) {
  const router = useRouter();
  const [formats, setFormats] = useState<FormatCard[]>([]);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plainRepo = project.doc_scope === "all";
  const current = doc.fm.plain ? "plain" : doc.type;

  useEffect(() => {
    api<FormatCard[]>("/api/formats").then(setFormats).catch(() => setFormats([]));
  }, []);
  const choices = formats.filter((f) => f.changeable && f.key !== current && (f.key !== "plain" || plainRepo));
  const currentName = formats.find((f) => f.key === current)?.name ?? current;

  const changeFormat = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ doc_id: string; state: string }>(`/api/projects/${project.id}/docs/${encodeURIComponent(doc.doc_id)}/format`, {
        method: "POST", body: { format: target, branch },
      });
      toast.success(r.state === "approved" ? "Format changed and saved." : "Format change sent for review.");
      if (r.state === "approved" && r.doc_id !== doc.doc_id) router.push(docHref(project.id, r.doc_id, branch));
      else onChanged();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "CONFLICT" ? e.message : friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {plainRepo && (
          <Link href={backHref} className="inline-flex min-h-11 items-center gap-1 text-sm hover:underline"><ArrowLeft aria-hidden="true" className="size-4" />Back to docs</Link>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-xs text-muted-foreground">Format: <strong data-testid="doc-format" className="font-medium">{currentName}</strong></span>
          {project.can?.propose && choices.length > 0 && (
            // Closed by default: changing a doc's format is rare, so it stays out of the main toolbar.
            <details className="text-xs text-muted-foreground">
              <summary className="flex min-h-11 cursor-pointer list-none items-center rounded-md px-1 hover:text-foreground [&::-webkit-details-marker]:hidden">Format options</summary>
              <span className="mt-2 flex items-center gap-2">
                <label htmlFor="change-format" className="sr-only">New format</label>
                <select id="change-format" className="h-11 rounded-2xl border border-input bg-background px-2 text-xs text-foreground" value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">Choose a format</option>
                  {choices.map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}
                </select>
                <Button variant="outline" disabled={!target || busy} onClick={() => void changeFormat()}>{busy ? "Changing" : "Change format"}</Button>
              </span>
            </details>
          )}
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </>
  );
}
