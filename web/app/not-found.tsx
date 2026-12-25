"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AppHeader } from "@/components/AppHeader";
import { Button, buttonVariants } from "@/components/ui/button";
import { getToken } from "@/lib/api";
import { useIsland } from "@/lib/island";

export default function NotFound() {
  const { openIsland } = useIsland();
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => setSignedIn(getToken() !== null), []);

  return (
    <>
      <AppHeader />
      <main id="main" tabIndex={-1} className="mx-auto max-w-[1240px] px-4 py-24 md:px-6">
        <h1 className="text-d2">This page isn&apos;t here</h1>
        <p className="mt-4 text-lg text-muted-foreground">The link may be old, or the page may have moved.</p>
        <div className="mt-8 flex flex-wrap gap-3">
          {signedIn && <Button size="lg" onClick={() => openIsland("find")}>Search your docs</Button>}
          <Link href="/home" className={buttonVariants({ variant: signedIn ? "outline" : "default", size: "lg" })}>Go home</Link>
        </div>
      </main>
    </>
  );
}
