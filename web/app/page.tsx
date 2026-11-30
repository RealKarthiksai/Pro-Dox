"use client";

import { BookOpenText, ChevronRight, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { ErrorState, LoadingState } from "@/components/States";
import { Account, api, getToken, gitHubLogin, gitHubPoll, setToken, signIn } from "@/lib/api";
import { displayName, friendlyError, GITHUB_LABELS, PAT_STEPS } from "@/lib/labels";

const LOCAL_KEY = "prodox.local";
type Device = { device_id: string; user_code: string; verification_uri: string; interval: number };

function GitHubSignIn({ onDone, onError }: { onDone: () => void; onError: (message: string | null) => void }) {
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
    <Card>
      <CardHeader>
        <CardTitle><h2>Your GitHub repos, ready to read and edit</h2></CardTitle>
        <CardDescription>Pro-Dox copies a repo to this computer. Your changes stay here until you click Publish.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {!device && !needPat && (
          <Button size="lg" className="h-12 text-base" disabled={busy} onClick={() => void start()}>
            {busy ? "Connecting to GitHub" : GITHUB_LABELS.signIn}
          </Button>
        )}
        {device && (
          <div className="grid gap-3 text-center" role="status">
            <p>Type this code on GitHub:</p>
            <p className="font-mono text-3xl font-bold tracking-widest">{device.user_code}</p>
            <a className="font-medium underline" href={device.verification_uri} target="_blank" rel="noopener noreferrer">Open GitHub</a>
            <p className="text-sm text-muted-foreground">Waiting for you to approve on GitHub...</p>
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
  );
}

export default function SignIn() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setTokenInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [local, setLocal] = useState(false);
  const toHome = useCallback(() => router.push("/home"), [router]);

  const loadAccounts = () => {
    setLoadError(null);
    api<Account[]>("/api/auth/accounts").then(setAccounts).catch(setLoadError);
  };

  useEffect(() => {
    // Already signed in: go straight to the home page if the saved session still works.
    if (getToken()) api("/api/me").then(() => router.replace("/home")).catch(() => setToken(null));
    setLocal(window.localStorage.getItem(LOCAL_KEY) === "1");
    loadAccounts();
  }, [router]);

  const chooseLocal = (on: boolean) => {
    if (on) window.localStorage.setItem(LOCAL_KEY, "1");
    else window.localStorage.removeItem(LOCAL_KEY);
    setLocal(on);
  };

  const attempt = async (key: string, run: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await run();
      router.push("/home");
    } catch (e) {
      setToken(null);
      setError(friendlyError(e));
      setBusy(null);
    }
  };

  const withToken = (e: React.FormEvent) => {
    e.preventDefault();
    void attempt("token", async () => {
      setToken(token.trim());
      await api("/api/me");
    });
  };

  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-8 px-5 py-12">
      <header className="space-y-2 text-center">
        <BookOpenText className="mx-auto size-10 text-primary" aria-hidden="true" />
        <h1 className="text-3xl font-bold tracking-tight">Pro-Dox</h1>
        <p className="text-muted-foreground">Your team&apos;s documents, in one place you can trust.</p>
      </header>

      {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-sm text-destructive">{error}</p>}

      {!local ? (
        <>
          <GitHubSignIn onDone={toHome} onError={setError} />
          <Button id="use-local" variant="link" className="mx-auto" onClick={() => chooseLocal(true)}>{GITHUB_LABELS.withoutGitHub}</Button>
        </>
      ) : (
      <>
      <Button variant="link" className="mx-auto" onClick={() => chooseLocal(false)}>{GITHUB_LABELS.signIn} instead</Button>
      <section aria-labelledby="who-title" className="space-y-3">
        <h2 id="who-title" className="text-lg font-semibold">Who are you?</h2>
        {loadError ? (
          <ErrorState error={loadError} onRetry={loadAccounts} title="Can't load the sign-in list" />
        ) : accounts === null ? (
          <LoadingState lines={2} label="Loading people" />
        ) : accounts.length === 0 ? (
          <p className="text-sm text-muted-foreground">Everyone here uses a password. Sign in with your email below.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {accounts.map((a) => (
              <li key={a.email}>
                <Button
                  variant="outline"
                  className="h-auto w-full justify-start gap-3 px-4 py-3 text-left"
                  disabled={busy !== null}
                  onClick={() => attempt(a.email, () => signIn(a.email))}
                >
                  <UserRound aria-hidden="true" className="size-5! text-muted-foreground" />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-base font-semibold">{displayName(a.name)}</span>{" "}
                    <span className="truncate text-xs text-muted-foreground">{a.email}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="ml-auto text-muted-foreground" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <Separator className="flex-1" /> or <Separator className="flex-1" />
      </div>

      <Card>
        <CardHeader>
          <CardTitle><h2>Sign in with a password</h2></CardTitle>
          <CardDescription>For people who have set a password.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void attempt("password", () => signIn(email.trim(), password)); }}>
            <div className="grid gap-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <Button type="submit" size="lg" disabled={busy !== null}>{busy === "password" ? "Signing in" : "Sign in"}</Button>
          </form>
        </CardContent>
      </Card>

      <details className="rounded-lg border px-4 py-3 text-sm">
        <summary id="advanced-token" className="cursor-pointer font-medium">Advanced: use an access token</summary>
        <form className="mt-3 grid gap-2" onSubmit={withToken}>
          <Label htmlFor="token">Access token</Label>
          <Input id="token" type="password" autoComplete="off" required value={token} onChange={(e) => setTokenInput(e.target.value)} />
          <p className="text-xs text-muted-foreground">For administrators and automated tools. Most people don&apos;t need this.</p>
          <Button type="submit" variant="secondary" disabled={busy !== null}>Connect</Button>
        </form>
      </details>
      </>
      )}
    </main>
  );
}
