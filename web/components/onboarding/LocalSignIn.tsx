"use client";

import { ChevronRight, UserRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { ErrorState, LoadingState } from "@/components/States";
import { Account, api, setToken, signIn } from "@/lib/api";
import { displayName, friendlyError } from "@/lib/labels";

/** Sign-in without GitHub: pick your name, type a password, or paste an access token. */
export function LocalSignIn({ onDone, onError }: { onDone: () => void; onError: (message: string | null) => void }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setTokenInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const loadAccounts = useCallback(() => {
    setLoadError(null);
    api<Account[]>("/api/auth/accounts").then(setAccounts).catch(setLoadError);
  }, []);
  useEffect(loadAccounts, [loadAccounts]);

  const attempt = async (key: string, run: () => Promise<void>) => {
    setBusy(key);
    onError(null);
    try {
      await run();
      onDone();
    } catch (e) {
      setToken(null);
      onError(friendlyError(e));
      setBusy(null);
    }
  };

  return (
    <div className="grid gap-5 pt-4">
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

      <Card className="panel">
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

      <details className="panel px-5 py-3 text-sm">
        <summary id="advanced-token" className="cursor-pointer font-medium">Advanced: use an access token</summary>
        <form
          className="mt-3 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void attempt("token", async () => {
              setToken(token.trim());
              await api("/api/me");
            });
          }}
        >
          <Label htmlFor="token">Access token</Label>
          <Input id="token" type="password" autoComplete="off" required value={token} onChange={(e) => setTokenInput(e.target.value)} />
          <p className="text-xs text-muted-foreground">For administrators and automated tools. Most people don&apos;t need this.</p>
          <Button type="submit" variant="secondary" disabled={busy !== null}>Connect</Button>
        </form>
      </details>
    </div>
  );
}
