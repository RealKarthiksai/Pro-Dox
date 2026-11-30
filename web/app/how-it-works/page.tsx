import { AppHeader } from "@/components/AppHeader";

export default function HowItWorksPage() {
  return (
    <>
      <AppHeader />
      <main id="main" tabIndex={-1} className="mx-auto max-w-3xl px-5 py-12">
        <h1 className="text-3xl font-bold tracking-tight">How it works</h1>
        <p className="mt-3 text-muted-foreground">This page is coming soon.</p>
      </main>
    </>
  );
}
