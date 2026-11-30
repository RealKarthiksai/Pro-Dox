import Link from "next/link";
import { AppHeader } from "@/components/AppHeader";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <>
      <AppHeader />
      <main id="main" tabIndex={-1} className="mx-auto max-w-xl px-5 py-24 text-center">
        <h1 className="text-3xl font-bold tracking-tight">We can&apos;t find that page</h1>
        <p className="mt-3 text-muted-foreground">The link may be old, or the page may have moved.</p>
        <Link href="/home" className={`${buttonVariants()} mt-6`}>Go home</Link>
      </main>
    </>
  );
}
