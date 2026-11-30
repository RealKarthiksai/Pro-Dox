"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, getToken, Me } from "@/lib/api";

const PROMPT = "Use the Pro-Dox tools to answer: how do I set this project up? Cite sources.";

/** Three steps from a repo to an agent answering with citations. */
export function StartUsing() {
  const [connectHref, setConnectHref] = useState("/home");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!getToken()) return;
    api<Me>("/api/me")
      .then((me) => { if (me.projects[0]) setConnectHref(`/p/${me.projects[0].id}/connect`); })
      .catch(() => undefined); // signed out or offline: the link stays on /home
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(PROMPT);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <ol className="space-y-3 text-sm">
      <li>
        <span className="font-semibold">1. Open a repo.</span> <Link href="/home" className="underline underline-offset-4">Pick one from your home page</Link>.
      </li>
      <li>
        <span className="font-semibold">2. Connect your agent.</span> <Link href={connectHref} className="underline underline-offset-4">Connect your agent</Link> in two clicks.
      </li>
      <li>
        <span className="font-semibold">3. Paste a prompt.</span>
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
          <code className="flex-1 text-xs">{PROMPT}</code>
          <Button variant="outline" size="sm" onClick={copy}>{copied ? "Copied" : "Copy prompt"}</Button>
        </div>
      </li>
    </ol>
  );
}
