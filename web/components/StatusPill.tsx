"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { STATUS, statusLabel, type Tone } from "@/lib/labels";

const TONES: Record<Tone, string> = {
  success: "bg-success-soft text-success",
  info: "bg-info-soft text-info",
  neutral: "bg-muted text-muted-foreground",
  agent: "bg-agent-soft text-agent",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-destructive",
};

/** A status badge in plain words; with `explain`, hover or focus shows what it means. */
export function StatusPill({ status, explain = true }: { status: string; explain?: boolean }) {
  const info = STATUS[status];
  const pill = (
    <span
      data-status={status}
      className={cn(
        "pill inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap",
        "before:size-1.5 before:rounded-full before:bg-current before:content-['']",
        TONES[info?.tone ?? "neutral"],
      )}
    >
      {statusLabel(status)}
    </span>
  );
  // Inside links and list options a focusable tooltip trigger would nest interactive elements.
  if (!info || !explain) return pill;
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="rounded-full" />}>{pill}</TooltipTrigger>
      <TooltipContent>{info.hint}</TooltipContent>
    </Tooltip>
  );
}
