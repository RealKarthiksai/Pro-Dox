"use client";

import { ExternalLink } from "lucide-react";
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

function ConnectBody({ projectId }: { projectId: string }) {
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
        <h1 className="text-2xl font-bold tracking-tight">Connect your agent</h1>
        <p className="text-muted-foreground">Let your AI coding agent search these docs and cite them. It takes about a minute.</p>
      </header>

      {!state.can_manage ? (
        <p role="status" className="rounded-xl border p-4">Ask the person who set up Pro-Dox to connect agents.</p>
      ) : (
        <>
          {!state.uv_found && (
            <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
              Pro-Dox needs <strong>uv</strong> to start your agent&apos;s connection, and it is not installed on this computer.{" "}
              <a href={UV_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">Install uv<ExternalLink aria-hidden="true" className="size-3" /></a>
            </p>
          )}
          <section aria-labelledby="pick-title" className="space-y-3">
            <h2 id="pick-title" className="text-lg font-semibold">1. Pick your agent</h2>
            <ClientPicker value={client} onChange={(c) => { setClient(c); setConfig(null); }} />
          </section>
          <section aria-labelledby="key-title" className="space-y-3">
            <h2 id="key-title" className="text-lg font-semibold">2. Create a key and paste it</h2>
            {!config && <Button type="button" disabled={creating || !state.uv_found} onClick={() => void create()}>{creating ? "Creating..." : "Create connection key"}</Button>}
            {createError && <p role="alert" className="text-sm text-destructive">{createError}</p>}
            {config && (
              <>
                <SnippetCard config={config} />
                <LiveStatus key={config.token_id} projectId={projectId} tokenId={config.token_id} onData={setState} />
              </>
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
        {() => (
          <div className="mx-auto max-w-3xl px-5 py-10">
            <ConnectBody projectId={projectId} />
          </div>
        )}
      </ProjectShell>
    </Suspense>
  );
}
