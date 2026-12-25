"use client";

import type { AgentClient } from "@/lib/api";
import { cn } from "@/lib/utils";

export const CLIENTS: { key: AgentClient; label: string; hint: string }[] = [
  { key: "claude", label: "Claude Code", hint: "One command in a terminal" },
  { key: "cursor", label: "Cursor", hint: "Paste into mcp.json" },
  { key: "antigravity", label: "Antigravity", hint: "Paste into its MCP file" },
  { key: "other", label: "Other", hint: "Any app that reads mcpServers JSON" },
];

export function ClientPicker({ value, onChange }: { value: AgentClient; onChange: (client: AgentClient) => void }) {
  return (
    <div role="radiogroup" aria-label="Which agent do you use?" className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {CLIENTS.map(({ key, label, hint }) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={value === key}
          onClick={() => onChange(key)}
          className={cn(
            "flex min-h-11 flex-col items-start gap-1 rounded-xl border border-input bg-card p-4 text-left transition-colors hover:bg-muted active:scale-97",
            value === key && "border-foreground bg-primary text-primary-foreground hover:bg-primary",
          )}
        >
          <span className="font-semibold">{label}</span>
          <span className={cn("text-xs", value === key ? "text-primary-foreground/80" : "text-muted-foreground")}>{hint}</span>
        </button>
      ))}
    </div>
  );
}
