"use client";

import { Badge } from "@/components/ui/badge";
import { Stagger } from "@/lib/motion";

const WAYS = [
  { title: "Exact words", badge: "BM25", text: "Finds names, error messages and codes like REQ-104, word for word." },
  { title: "Similar wording", badge: "Vectors", text: "Finds close word forms, such as \"payment\" and \"payments\". Matching ideas (\"log in\" for \"sign in\") needs an optional embedding model, which is off by default." },
  { title: "Filters", badge: "Metadata", text: "Narrow by folder, document type, version or audience before anything is ranked." },
];

export function ThreeWays() {
  return (
    <Stagger className="grid gap-4 sm:grid-cols-3">
      {WAYS.map((w) => (
        <div key={w.title} className="h-full rounded-lg border bg-card p-4">
          <Badge variant="secondary">{w.badge}</Badge>
          <h3 className="mt-2 font-semibold">{w.title}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{w.text}</p>
        </div>
      ))}
    </Stagger>
  );
}
