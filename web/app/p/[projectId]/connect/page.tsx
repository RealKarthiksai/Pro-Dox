"use client";

import { useParams } from "next/navigation";
import { Suspense } from "react";
import { ProjectShell } from "@/components/ProjectShell";
import { LoadingState } from "@/components/States";

export default function ConnectPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <Suspense fallback={<main id="main" className="mx-auto max-w-2xl px-5 py-16"><LoadingState /></main>}>
      <ProjectShell projectId={projectId}>
        {() => (
          <div className="mx-auto max-w-3xl px-5 py-10">
            <h1 className="text-2xl font-bold tracking-tight">Connect an agent</h1>
            <p className="mt-2 text-muted-foreground">This page is coming soon.</p>
          </div>
        )}
      </ProjectShell>
    </Suspense>
  );
}
