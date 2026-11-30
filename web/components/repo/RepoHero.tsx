"use client";

import { FilePlus2, ExternalLink, RefreshCw, Settings } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { AgentStatusBadge } from "@/components/connect/AgentStatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { NumberTicker } from "@/components/ui/number-ticker";
import { api, Project, waitForJob } from "@/lib/api";
import { friendlyError } from "@/lib/labels";
import { cn } from "@/lib/utils";

function Count({ value, one, many }: { value: number; one: string; many: string }) {
  return (
    <span>
      <NumberTicker value={value} className="font-semibold text-foreground dark:text-foreground" /> {value === 1 ? one : many}
    </span>
  );
}

/** Top of the repo page: name, counts, and the few things you do from here. */
export function RepoHero({ project, fileCount, folderCount, onRefreshed }: {
  project: Project; fileCount: number; folderCount: number; onRefreshed: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const canSync = Boolean(project.can?.sync && project.github_repo);

  const getLatest = async () => {
    setBusy(true);
    try {
      const job = await api<{ id: string }>(`/api/projects/${project.id}/refresh`, { method: "POST" });
      await waitForJob(project.id, job.id);
      await onRefreshed();
      toast.success("Up to date with GitHub.");
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <header className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 id="docs-title" className="text-3xl font-bold tracking-tight">{project.name}</h1>
        <Link href={`/settings?project=${project.id}`} className="ml-auto inline-flex items-center gap-1 text-sm"><Settings aria-hidden="true" className="size-4" />Settings</Link>
        {project.can?.propose && (
          <Link href={`/p/${project.id}?new=1`} className={buttonVariants({ size: "lg" })}><FilePlus2 aria-hidden="true" />New doc</Link>
        )}
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <Count value={fileCount} one="file" many="files" />
        <Count value={folderCount} one="folder" many="folders" />
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {project.github_repo && (
          <a href={`https://github.com/${project.github_repo}`} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: "outline" }), "no-underline")}>
            <ExternalLink aria-hidden="true" />View on GitHub
          </a>
        )}
        {canSync && (
          <Button variant="outline" disabled={busy} onClick={() => void getLatest()}>
            <RefreshCw aria-hidden="true" className={busy ? "animate-spin" : undefined} />{busy ? "Getting latest" : "Get latest from GitHub"}
          </Button>
        )}
        {/* The badge is the link; its ::after stretches over this outline button so the whole button is clickable. */}
        <span className={cn(buttonVariants({ variant: "outline" }), "relative empty:hidden [&>a]:no-underline [&>a]:after:absolute [&>a]:after:inset-0")}>
          <AgentStatusBadge projectId={project.id} />
        </span>
      </div>
    </header>
  );
}
