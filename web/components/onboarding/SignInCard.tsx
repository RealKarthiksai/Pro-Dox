"use client";

import { motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { CopyButton } from "@/components/onboarding/CopyButton";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ShineBorder } from "@/components/ui/shine-border";
import { gitHubLogin, gitHubPoll, setToken } from "@/lib/api";
import { friendlyError, GITHUB_LABELS, PAT_STEPS } from "@/lib/labels";

type Device = { device_id: string; user_code: string; verification_uri: string; interval: number };

const SHINE = ["var(--brand-1)", "var(--brand-2)", "var(--brand-3)"];

function WaitingDots() {
  const reduce = useReducedMotion();
  return (
    <span aria-hidden="true" className="ml-1 inline-flex gap-0.5">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="size-1 rounded-full bg-current"
          animate={reduce ? undefined : { opacity: [0.2, 1, 0.2] }}
          transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }}
        />
      ))}
    </span>
  );
}

/** The one big "Sign in with GitHub" card: one click, then a device code or a token form if GitHub can't do one-click. */
export function SignInCard({ onDone, onError }: { onDone: () => void; onError: (message: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [device, setDevice] = useState<Device | null>(null);
  const [needPat, setNeedPat] = useState<string | null>(null);
  const [pat, setPat] = useState("");

  useEffect(() => {
    if (!device) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = (wait: number) => {
      timer = setTimeout(async () => {
        try {
          const r = await gitHubPoll(device.device_id);
          if (cancelled) return;
          if ("token" in r) onDone();
          else tick(r.interval);
        } catch (e) {
          if (!cancelled) { setDevice(null); onError(friendlyError(e)); }
        }
      }, wait * 1000);
    };
    tick(device.interval);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [device, onDone, onError]);

  const start = async (token?: string) => {
    setBusy(true);
    onError(null);
    try {
      const r = await gitHubLogin(token);
      if ("token" in r) return onDone();
      if ("device_id" in r) {
        setDevice(r);
        window.open(r.verification_uri, "_blank", "noopener");
      } else setNeedPat(r.pat_guide_url);
    } catch (e) {
      setToken(null);
      onError(friendlyError(e));
    }
    setBusy(false);
  };

  return (
    <div className="relative rounded-xl">
      <ShineBorder shineColor={SHINE} borderWidth={2} />
      <Card className="bg-card/90 backdrop-blur">
        <CardHeader>
          <CardTitle><h2>Your GitHub repos, ready to read and edit</h2></CardTitle>
          <CardDescription>Pro-Dox copies a repo to this computer. Your changes stay here until you click Publish.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {!device && !needPat && (
            <Button size="lg" className="h-14 text-base" disabled={busy} onClick={() => void start()}>
              {busy ? "Connecting to GitHub" : GITHUB_LABELS.signIn}
            </Button>
          )}
          {device && (
            <div className="grid justify-items-center gap-3 text-center" role="status">
              <p>Type this code on GitHub:</p>
              <p className="font-mono text-4xl font-bold tracking-widest">{device.user_code}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <CopyButton text={device.user_code} label="Copy code" />
                <a className="inline-flex h-8 items-center rounded-lg border px-3 text-sm font-medium underline-offset-4 hover:underline" href={device.verification_uri} target="_blank" rel="noopener noreferrer">Open GitHub</a>
              </div>
              <p className="flex items-center text-sm text-muted-foreground">Waiting for you to approve on GitHub<WaitingDots /></p>
            </div>
          )}
          {needPat && (
            <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (pat.trim()) void start(pat.trim()); }}>
              <p className="text-sm">One more step: make a GitHub token so Pro-Dox can see your repos.</p>
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                {PAT_STEPS.map((step) => <li key={step}>{step}</li>)}
              </ol>
              <a className="text-sm font-medium underline" href={needPat} target="_blank" rel="noopener noreferrer">Open the GitHub token page</a>
              <Label htmlFor="github-token">GitHub token</Label>
              <Input id="github-token" type="password" autoComplete="off" value={pat} onChange={(e) => setPat(e.target.value)} />
              <Button type="submit" disabled={busy || !pat.trim()}>{busy ? "Checking" : "Connect GitHub"}</Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
