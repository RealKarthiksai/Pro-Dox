import { AppHeader } from "@/components/AppHeader";
import { ConnectLine } from "@/components/how/ConnectLine";
import { Glossary } from "@/components/how/Glossary";
import { PageTitle } from "@/components/how/PageTitle";
import { TryIt } from "@/components/how/TryIt";

export default function HowItWorksPage() {
  return (
    <>
      <PageTitle title="How it works" />
      <AppHeader />
      <main id="main" tabIndex={-1} className="mx-auto max-w-4xl px-4 py-12 md:px-6">
        <h1 className="text-d2">How Pro-Dox finds the right answer</h1>
        <p className="mt-4 max-w-2xl text-lg text-muted-foreground">
          Pro-Dox reads your docs like a book, searches two ways at once, double-checks the results, and hands cited passages to your agent&apos;s AI.
        </p>

        <section aria-labelledby="try-title" className="mt-12 space-y-5">
          <h2 id="try-title" className="text-h2">See it work</h2>
          <TryIt />
        </section>

        <section aria-labelledby="ai-title" className="mt-14 space-y-2">
          <h2 id="ai-title" className="text-h2">About AI</h2>
          <p className="max-w-2xl text-muted-foreground">
            Pro-Dox ships no AI model. Answers come from your agent&apos;s AI over MCP. An optional server model is off unless PRODOX_LLM_PROVIDER is set.
          </p>
          <ConnectLine />
        </section>

        <details className="mt-14 rounded-lg border">
          <summary className="min-h-11 cursor-pointer px-4 py-3 font-semibold">Words you may see</summary>
          <Glossary />
        </details>
      </main>
    </>
  );
}
