"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, docHref } from "@/lib/api";
import { CREATE_TYPES, friendlyError, LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";

const FIELDS: Record<string, (check: string) => string> = {
  requirement: (check) => `priority: should\nverification: test\nacceptance: [${JSON.stringify(check)}]\n`,
  adr: () => "topics: [architecture]\ndecision: State the decision in one sentence\n",
};

/** "Checkout retries!" -> "REQ-checkout-retries", unique among the project's documents. */
function idFromTitle(prefix: string, title: string, taken: Set<string>): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "") || "new";
  let id = `${prefix}-${slug}`;
  for (let n = 2; taken.has(id); n++) id = `${prefix}-${slug}-${n}`;
  return id;
}

function compose(type: string, id: string, title: string, owner: string, body: string, check: string): string {
  const head = `---\nid: ${id}\ntype: ${type}\ntitle: ${JSON.stringify(title)}\nstatus: draft\nowner: ${JSON.stringify(owner)}\nversion: 1\n${FIELDS[type]?.(check) ?? ""}---\n`;
  return `${head}# ${title}\n\n${body.trim() || "Write the document here."}\n`;
}

interface Props {
  projectId: string;
  branch: string;
  owner: string;
  takenIds: string[];
}

export function NewDocForm({ projectId, branch, owner: defaultOwner, takenIds }: Props) {
  const [type, setType] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [why, setWhy] = useState("");
  const [check, setCheck] = useState("");
  const [customId, setCustomId] = useState("");
  const [owner, setOwner] = useState(defaultOwner);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; live: boolean } | null>(null);
  const chosen = CREATE_TYPES.find((t) => t.type === type);
  const id = chosen ? customId.trim() || idFromTitle(chosen.prefix, title, new Set(takenIds)) : "";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string; auto_approved?: boolean }>(`/api/projects/${projectId}/proposals`, {
        method: "POST",
        body: { path: `docs/${chosen.folder}/${id}.md`, content: compose(chosen.type, id, title.trim(), owner.trim(), body, check.trim()), rationale: why || "New document from the reader", branch },
      });
      setSent({ id: r.id, live: Boolean(r.auto_approved) });
      toast.success(r.auto_approved ? "Saved. It's live now." : "Sent for review. A reviewer will publish it.");
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <section aria-labelledby="new-doc-title" className="space-y-4">
        <h1 id="new-doc-title" className="text-3xl font-bold tracking-tight">New document</h1>
        <p role="status" data-proposal-id={sent.id} className="rounded-lg bg-info-soft px-4 py-3 text-info">
          {sent.live ? <>“{title}” is saved. It&apos;s live now.</> : <>“{title}” was sent for review. It goes live once a reviewer approves it.</>}
        </p>
        {sent.live ? <Link href={docHref(projectId, id, branch)}>Open “{title}”</Link> : <Link href={`/p/${projectId}/review`}>See it in Review changes</Link>}
      </section>
    );
  }

  return (
    <section aria-labelledby="new-doc-title" className="space-y-6">
      <div>
        <h1 id="new-doc-title" className="text-3xl font-bold tracking-tight">New document</h1>
        <p className="mt-1 text-muted-foreground">{chosen ? `Step 2 of 2: write your ${chosen.name.toLowerCase()}` : "Step 1 of 2: what kind of document is it?"}</p>
      </div>
      {!chosen ? (
        <fieldset>
          <legend className="sr-only">Document type</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {CREATE_TYPES.map((t) => (
              <button
                key={t.type}
                type="button"
                onClick={() => setType(t.type)}
                className={cn("rounded-xl border p-4 text-left shadow-sm transition-colors hover:border-primary hover:bg-accent", type === t.type && "border-primary bg-accent")}
              >
                <span className="block font-semibold">{t.name}</span>
                <span className="mt-1 block text-sm text-muted-foreground">{t.description}</span>
              </button>
            ))}
          </div>
        </fieldset>
      ) : (
        <form onSubmit={submit} className="grid gap-5">
          <div className="grid gap-2">
            <Label htmlFor="nd-title">Title</Label>
            <Input id="nd-title" value={title} required maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="For example: How refunds work" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="nd-body">What should it say?</Label>
            {chosen.type === "requirement" && (
              <p id="nd-body-hint" className="text-sm text-muted-foreground">
                Write it as one clear rule with a number someone can check, for example: “The checkout page shall load within 2 seconds.”
                Use “shall” or “must”, and avoid vague words like fast, easy or several.
              </p>
            )}
            <Textarea id="nd-body" aria-describedby={chosen.type === "requirement" ? "nd-body-hint" : undefined} value={body} rows={12} onChange={(e) => setBody(e.target.value)} placeholder="Write in plain sentences. Start a line with ## to add a section heading." />
          </div>
          {chosen.type === "requirement" && (
            <div className="grid gap-2">
              <Label htmlFor="nd-check">How do we check it&apos;s done?</Label>
              <Input id="nd-check" value={check} required onChange={(e) => setCheck(e.target.value)} placeholder="For example: 95 of 100 test loads finish in under 2 seconds" />
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="nd-why">{LABELS.rationale} (optional)</Label>
            <Input id="nd-why" value={why} onChange={(e) => setWhy(e.target.value)} />
          </div>
          <details className="rounded-lg border px-4 py-3 text-sm">
            <summary className="cursor-pointer font-medium">Advanced</summary>
            <div className="mt-3 grid gap-4">
              <div className="grid gap-2">
                <Label htmlFor="nd-id">Reference</Label>
                <Input id="nd-id" value={customId} placeholder={id} onChange={(e) => setCustomId(e.target.value)} pattern={`${chosen.prefix}-[A-Za-z0-9_.\\-]+`} />
                <p className="text-xs text-muted-foreground">Made from the title. Must start with {chosen.prefix}-.</p>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="nd-owner">Owner</Label>
                <Input id="nd-owner" value={owner} required onChange={(e) => setOwner(e.target.value)} />
              </div>
            </div>
          </details>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>{busy ? "Sending" : "Send for review"}</Button>
            <Button type="button" variant="outline" onClick={() => setType(null)}><ArrowLeft aria-hidden="true" />Back</Button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Plain-Markdown repos: just a title and text, saved as `docs/<slug>.md` with no header block. */
export function PlainNewDocForm({ projectId, branch, takenIds }: Omit<Props, "owner">) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; docId: string; live: boolean } | null>(null);
  const taken = new Set(takenIds);
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60).replace(/-$/, "") || "new-doc";
  let slug = base;
  for (let n = 2; taken.has(`GUIDE-docs.${slug}`); n++) slug = `${base}-${n}`;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string; doc_id: string; auto_approved?: boolean }>(`/api/projects/${projectId}/proposals`, {
        method: "POST",
        body: { path: `docs/${slug}.md`, content: `# ${title.trim()}\n\n${body.trim() || "Write the document here."}\n`, rationale: "New document from the reader", branch },
      });
      setSent({ id: r.id, docId: r.doc_id, live: Boolean(r.auto_approved) });
      toast.success(r.auto_approved ? "Saved on this computer." : "Sent for review.");
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="new-doc-title" className="space-y-6">
      <Link href={`/p/${projectId}`} className="inline-flex items-center gap-1 text-sm"><ArrowLeft aria-hidden="true" className="size-4" />Back to docs</Link>
      <h1 id="new-doc-title" className="text-3xl font-bold tracking-tight">New doc</h1>
      {sent ? (
        <>
          <p role="status" data-proposal-id={sent.id} className="rounded-lg bg-info-soft px-4 py-3 text-info">
            {sent.live ? <>“{title}” is saved on this computer. Click Publish on the doc to send it to GitHub.</> : <>“{title}” was sent for review.</>}
          </p>
          {sent.live && <Link href={docHref(projectId, sent.docId, branch)}>Open “{title}”</Link>}
        </>
      ) : (
        <form onSubmit={submit} className="grid gap-5">
          <div className="grid gap-2">
            <Label htmlFor="nd-title">Title</Label>
            <Input id="nd-title" value={title} required maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="For example: How refunds work" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="nd-body">What should it say?</Label>
            <Textarea id="nd-body" rows={10} value={body} onChange={(e) => setBody(e.target.value)} />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={busy || !title.trim()}>{busy ? "Saving" : "Save"}</Button>
        </form>
      )}
    </section>
  );
}
