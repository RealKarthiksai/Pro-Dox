"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

const SHOWN_MS = 2000;

/** Copies `text`, or what it loads. With `icon`, the label is only spoken. */
export function CopyText({ text, label, icon = false, className }: { text: string | (() => Promise<string>); label: string; icon?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(typeof text === "string" ? text : await text());
      setCopied(true);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it by hand.");
    }
  };
  const Icon = copied ? Check : Copy;
  return (
    <>
      <Button type="button" variant={icon ? "ghost" : "outline"} size={icon ? "icon" : "sm"} aria-label={icon ? label : undefined} className={className} onClick={() => void copy()}>
        <Icon aria-hidden="true" />{!icon && (copied ? "Copied" : label)}
      </Button>
      {icon && <span role="status" className="sr-only">{copied && "Copied"}</span>}
    </>
  );
}
