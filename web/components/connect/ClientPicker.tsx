"use client";

import { MousePointer2, Orbit, Plug, Terminal, type LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import type { AgentClient } from "@/lib/api";
import { cn } from "@/lib/utils";

export const CLIENTS: { key: AgentClient; label: string; hint: string; icon: LucideIcon }[] = [
  { key: "claude", label: "Claude Code", hint: "One command in a terminal", icon: Terminal },
  { key: "cursor", label: "Cursor", hint: "Paste into mcp.json", icon: MousePointer2 },
  { key: "antigravity", label: "Antigravity", hint: "Paste into its MCP file", icon: Orbit },
  { key: "other", label: "Other", hint: "Any app that reads mcpServers JSON", icon: Plug },
];

export function ClientPicker({ value, onChange }: { value: AgentClient; onChange: (client: AgentClient) => void }) {
  return (
    <div role="radiogroup" aria-label="Which agent do you use?" className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {CLIENTS.map(({ key, label, hint, icon: Icon }) => {
        const selected = value === key;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(key)}
            className={cn("relative flex flex-col items-start gap-2 rounded-xl border p-4 text-left transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", selected && "bg-accent/40")}
          >
            {selected && <motion.span layoutId="client-ring" className="pointer-events-none absolute inset-0 rounded-xl ring-2 ring-primary" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
            <Icon aria-hidden="true" className="size-6 text-primary" />
            <span className="font-semibold">{label}</span>
            <span className="text-xs text-muted-foreground">{hint}</span>
          </button>
        );
      })}
    </div>
  );
}
