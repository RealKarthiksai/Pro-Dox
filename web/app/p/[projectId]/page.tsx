"use client";

import { useParams } from "next/navigation";
import { Suspense } from "react";
import { ProjectShell } from "@/components/ProjectShell";
import { LoadingState } from "@/components/States";
import { Workspace } from "@/components/workspace/Workspace";

export default function ProjectPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <Suspense fallback={<main id="main" className="mx-auto max-w-2xl px-5 py-16"><LoadingState /></main>}>
      <ProjectShell projectId={projectId}>{(data) => <Workspace {...data} />}</ProjectShell>
    </Suspense>
  );
}
