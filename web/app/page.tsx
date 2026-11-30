"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Hero } from "@/components/onboarding/Hero";
import { LocalSignIn } from "@/components/onboarding/LocalSignIn";
import { SignInCard } from "@/components/onboarding/SignInCard";
import { Button } from "@/components/ui/button";
import { api, getToken, setToken } from "@/lib/api";
import { EASE } from "@/lib/motion";
import { GITHUB_LABELS } from "@/lib/labels";
import { usePageTitle } from "@/lib/title";

const LOCAL_KEY = "prodox.local";

export default function SignIn() {
  usePageTitle("Sign in");
  const router = useRouter();
  const reduce = useReducedMotion();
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
    <main id="main" className="bg-dots mx-auto grid min-h-dvh max-w-6xl grid-cols-1 content-center gap-10 px-5 py-12 lg:grid-cols-2 lg:items-center lg:gap-16">
      <Hero />
      <div className="grid min-w-0 grid-cols-1 gap-4">
        {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-sm text-destructive">{error}</p>}
        <SignInCard onDone={toHome} onError={setError} />
        <Button id="use-local" variant="link" className="mx-auto" aria-expanded={local} aria-controls="local-sign-in" onClick={toggleLocal}>
          {GITHUB_LABELS.withoutGitHub}
        </Button>
        <AnimatePresence initial={false}>
          {local && (
            <motion.div
              id="local-sign-in"
              key="local"
              className="-mx-1 overflow-hidden px-1"
              initial={reduce ? false : { height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { height: 0, opacity: 0 }}
              transition={{ duration: 0.3, ease: EASE }}
            >
              <LocalSignIn onDone={toHome} onError={setError} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </main>
  );
}
