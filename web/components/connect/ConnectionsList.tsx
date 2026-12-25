"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AgentConnection, disconnectAgent } from "@/lib/api";
import { friendlyError, timeAgo } from "@/lib/labels";
import { CLIENTS } from "./ClientPicker";

const clientName = (c: AgentConnection) => CLIENTS.find((x) => x.key === c.client)?.label ?? "Agent";

/** Connected agents, newest first, with a confirm-first Disconnect. */
export function ConnectionsList({ projectId, connections, canManage, onChange }: { projectId: string; connections: AgentConnection[]; canManage: boolean; onChange: () => void }) {
  const [target, setTarget] = useState<AgentConnection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await disconnectAgent(projectId, target.token_id);
      setTarget(null);
      onChange();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="connections-title" className="space-y-3">
      <h2 id="connections-title" className="text-h2">Connected agents</h2>
      {connections.length === 0 ? (
        <p className="text-sm text-muted-foreground">No agents yet. Create a connection key above.</p>
      ) : (
        <ul className="space-y-2">
          {connections.map((c) => (
            <li key={c.token_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border bg-card p-4 text-sm">
              <span>
                <span className="font-semibold">{clientName(c)}</span>
                <span className="text-muted-foreground">: {c.last_used_at ? `last used ${timeAgo(c.last_used_at)} with ${c.last_tool}` : "Not used yet"}</span>
              </span>
              <span className="text-muted-foreground">{c.expires_at ? `Expires ${timeAgo(new Date(c.expires_at * 1000).toISOString())}` : "Never expires"}</span>
              {canManage && <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => { setError(null); setTarget(c); }}>Disconnect</Button>}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect this agent?</DialogTitle>
            <DialogDescription>{target ? `${clientName(target)} will stop working until you create a new key.` : ""}</DialogDescription>
          </DialogHeader>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setTarget(null)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void confirm()}>Disconnect</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
