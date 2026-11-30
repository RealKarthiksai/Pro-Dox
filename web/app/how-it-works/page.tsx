import type { ReactNode } from "react";
import { AppHeader } from "@/components/AppHeader";
import { CitedPack } from "@/components/how/CitedPack";
import { FuseRerank } from "@/components/how/FuseRerank";
import { Glossary } from "@/components/how/Glossary";
import { PageTitle } from "@/components/how/PageTitle";
import { RetrievalDiagram } from "@/components/how/RetrievalDiagram";
import { StartUsing } from "@/components/how/StartUsing";
import { StructureTree } from "@/components/how/StructureTree";
import { ThreeWays } from "@/components/how/ThreeWays";
import { TryIt } from "@/components/how/TryIt";
import { Badge } from "@/components/ui/badge";
import { Reveal } from "@/lib/motion";

function Step({ title, badge, intro, children }: { title: string; badge?: string; intro: string; children: ReactNode }) {
  return (
    <section className="mt-14">
      <Reveal>
        <h2 className="flex flex-wrap items-center gap-3 text-xl font-semibold tracking-tight">
          {title}
          {badge && <Badge variant="secondary">{badge}</Badge>}
        </h2>
        <p className="mt-2 text-muted-foreground">{intro}</p>
      </Reveal>
      <Reveal className="mt-5">{children}</Reveal>
    </section>
  );
}

export default function HowItWorksPage() {
  return (
    <>
      <PageTitle title="How it works" />
      <AppHeader />
      <main id="main" tabIndex={-1} className="mx-auto max-w-4xl px-5 py-12">
        <h1 className="text-3xl font-bold tracking-tight">How Pro-Dox finds the right answer</h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          Pro-Dox reads your docs like a book, searches three ways at once, double-checks the results, and hands cited passages to your agent&apos;s AI.
        </p>
        <div className="mt-8">
          <RetrievalDiagram />
        </div>

        <Step title="1. It reads your docs like a book" badge="STAIR-inspired" intro="Every document is split into a title, chapters and sections, so each passage keeps its place.">
          <StructureTree />
        </Step>
        <Step title="2. It searches three ways at once" intro="No single kind of search is enough, so Pro-Dox runs these together.">
          <ThreeWays />
        </Step>
        <Step title="3. It combines and double-checks" badge="Rerank" intro="The lists are merged into one, then a few simple rules put the most trustworthy passage first.">
          <FuseRerank />
        </Step>
        <Step title="4. It hands cited passages to your agent" intro="Your agent receives the exact text with a number and a path, so every claim can point back to its source.">
          <CitedPack />
        </Step>
        <Step title="Try it on your repo" intro="Ask a question and see why each result matched.">
          <TryIt />
        </Step>
        <Step title="Start using it" intro="Three steps from a repo to an agent that answers with sources.">
          <StartUsing />
        </Step>
        <Step title="Words you may see" intro="One line each.">
          <Glossary />
        </Step>
      </main>
    </>
  );
}
