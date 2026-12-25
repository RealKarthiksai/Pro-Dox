"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { ClientPicker } from "@/components/connect/ClientPicker";
import { ConnectionsList } from "@/components/connect/ConnectionsList";
import { LiveStatus } from "@/components/connect/LiveStatus";
import { SnippetCard } from "@/components/connect/SnippetCard";
import { ProjectShell } from "@/components/ProjectShell";
import { ErrorState, LoadingState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { AgentClient, AgentConnections, createMcpConfig, listAgentConnections, McpConfig } from "@/lib/api";
import { friendlyError } from "@/lib/labels";
import { usePageTitle } from "@/lib/title";

const UV_URL = "https://docs.astral.sh/uv/getting-started/installation/";

/** What an agent key can do, in three lines. Approval follows the project's setting. */
function MayDo({ projectId, needsApproval }: { projectId: string; needsApproval: boolean }) {
  return (
    <section aria-labelledby="may-title" className="space-y-3 rounded-xl border bg-card p-5">
      <h2 id="may-title" className="text-h3">What it may do</h2>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        <li>Search and read the docs in this project.</li>
        <li>Suggest changes. {needsApproval ? "They wait for a person to approve them." : "They go live straight away."}</li>
        <li>Never approves, rejects or publishes anything.</li>
      </ul>
      <p className="text-sm text-muted-foreground">
        You choose whether a person approves suggestions in <Link href={`/settings?project=${projectId}`} className="link">Settings</Link>.
      </p>
    </section>
  );
}

function ConnectBody({ projectId, needsApproval }: { projectId: string; needsApproval: boolean }) {
  usePageTitle("Connect your agent");
  const [state, setState] = useState<AgentConnections | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [client, setClient] = useState<AgentClient>("claude");
  const [config, setConfig] = useState<McpConfig | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const refresh = useCallback(() => listAgentConnections(projectId).then(setState).catch(setError), [projectId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const create = async () => {
    setCreating(true);
    setCreateError(null);
    try {
      setConfig(await createMcpConfig(projectId, client));
      void refresh();
    } catch (e) {
      setCreateError(friendlyError(e));
    } finally {
      setCreating(false);
    }
  };

  if (error) return <ErrorState error={error} onRetry={() => { setError(null); void refresh(); }} />;
  if (!state) return <LoadingState />;

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-d2">Connect your agent</h1>
        <p className="max-w-xl text-lg text-muted-foreground">Let your AI coding agent search these docs and cite them. It takes about a minute.</p>
      </header>
      <MayDo projectId={projectId} needsApproval={needsApproval} />

      {!state.can_manage ? (
        <p role="status" className="rounded-xl border p-4">Ask the person who set up Pro-Dox to connect agents.</p>
      ) : (
        <>
          {!state.uv_found && (
            <p role="alert" className="rounded-xl bg-warning-soft p-4 text-sm text-warning">
              Pro-Dox needs <strong>uv</strong> to start your agent&apos;s connection, and it is not installed on this computer.{" "}
              <a href={UV_URL} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1">Install uv<ExternalLink aria-hidden="true" className="size-3" /></a>
            </p>
          )}
          <section aria-labelledby="pick-title" className="space-y-3">
            <h2 id="pick-title" className="text-h3">1. Pick your agent</h2>
            <ClientPicker value={client} onChange={(c) => { setClient(c); setConfig(null); }} />
          </section>
          <section aria-labelledby="key-title" className="space-y-3">
            <h2 id="key-title" className="text-h3">2. Create a key and paste it</h2>
            {!config && <Button type="button" disabled={creating || !state.uv_found} onClick={() => void create()}>{creating ? "Creating..." : "Create connection key"}</Button>}
            {createError && <p role="alert" className="text-sm text-destructive">{createError}</p>}
            {config && <SnippetCard config={config} />}
          </section>
          <section aria-labelledby="status-title" className="space-y-3">
            <h2 id="status-title" className="text-h3">3. Check that it works</h2>
            {config ? (
              <LiveStatus key={config.token_id} projectId={projectId} tokenId={config.token_id} onData={setState} />
            ) : (
              <p className="text-sm text-muted-foreground">After you paste the key, this page tells you when your agent connects.</p>
            )}
          </section>
        </>
      )}

      <ConnectionsList projectId={projectId} connections={state.connections} canManage={state.can_manage} onChange={() => void refresh()} />
    </div>
  );
}

export default function ConnectPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <Suspense fallback={<main id="main" className="mx-auto max-w-2xl px-5 py-16"><LoadingState /></main>}>
      <ProjectShell projectId={projectId}>
        {({ project }) => (
          <div className="mx-auto max-w-3xl px-4 py-10 md:px-6">
            <ConnectBody projectId={projectId} needsApproval={Boolean(project.require_human_approval)} />
          </div>
        )}
      </ProjectShell>
    </Suspense>
  );
}
