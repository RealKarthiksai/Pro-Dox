"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Example } from "@/components/how/Example";
import { Hero } from "@/components/onboarding/Hero";
import { LocalSignIn } from "@/components/onboarding/LocalSignIn";
import { SignInCard } from "@/components/onboarding/SignInCard";
import { Button } from "@/components/ui/button";
import { api, getToken, setToken } from "@/lib/api";
import { GITHUB_LABELS } from "@/lib/labels";
import { usePageTitle } from "@/lib/title";

const LOCAL_KEY = "prodox.local";

export default function SignIn() {
  usePageTitle("Sign in");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState(false);
  const toHome = useCallback(() => router.push("/home"), [router]);

  useEffect(() => {
    // Already signed in: go straight to the home page if the saved session still works.
    if (getToken()) api("/api/me").then(() => router.replace("/home")).catch(() => setToken(null));
    setLocal(window.localStorage.getItem(LOCAL_KEY) === "1");
  }, [router]);

  const toggleLocal = () => {
    const next = !local;
    if (next) window.localStorage.setItem(LOCAL_KEY, "1");
    else window.localStorage.removeItem(LOCAL_KEY);
    setLocal(next);
  };

  return (
    <main id="main" tabIndex={-1} className="relative isolate overflow-x-clip">
      <div className="mx-auto grid min-h-dvh max-w-[1360px] grid-cols-1 gap-10 px-4 py-8 md:px-8 lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)] lg:gap-16">
        <div className="relative z-10 grid min-w-0 content-center gap-8 lg:py-8">
          <Hero />
          <div className="grid justify-items-start gap-4">
            {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-sm text-destructive">{error}</p>}
            <SignInCard onDone={toHome} onError={setError} />
            <p className="max-w-sm text-sm text-muted-foreground">Pro-Dox copies docs to this computer. Nothing is sent to GitHub until you publish.</p>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Button id="use-local" variant="link" className="h-11 px-0" aria-expanded={local} aria-controls="local-sign-in" onClick={toggleLocal}>
              {GITHUB_LABELS.withoutGitHub}
            </Button>
            <Link href="/how-it-works" className="link inline-flex h-11 items-center text-sm font-medium">How it works</Link>
          </div>
          {local && (
            <div id="local-sign-in">
              <LocalSignIn onDone={toHome} onError={setError} />
            </div>
          )}
        </div>
        <Example bleed className="lg:sticky lg:top-8 lg:h-[calc(100dvh-4rem)]" />
      </div>
    </main>
  );
}
