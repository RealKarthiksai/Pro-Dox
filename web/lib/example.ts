// The demo project that ships in examples/sample-repo, as shown by the Example panel. Quotes are copied word for word;
// e2e/brain-edges.spec.ts reads each file and fails if a quote or path no longer matches. This file imports nothing so the spec can load it.

/** `kind` is one colour per folder; `words` counts the words people read, for a picture with one light per word. */
export interface SampleDoc { id: string; title: string; path: string; kind: number; words: number }

/** One dot per doc, in path order (the same order the map uses). */
export const SAMPLE_DOCS: readonly SampleDoc[] = [
  { id: "ADR-001", title: "Use idempotency keys for charges", path: "docs/adr/ADR-001-idempotent-charges.md", kind: 4, words: 44 },
  { id: "API-001", title: "Invoice API", path: "docs/api/API-001.md", kind: 6, words: 34 },
  { id: "ARC-001", title: "Sample Shop architecture", path: "docs/architecture/ARC-001.md", kind: 2, words: 65 },
  { id: "PRD-001", title: "Sample Shop product requirements", path: "docs/prd/PRD-001.md", kind: 3, words: 40 },
  { id: "REQ-104", title: "Charge each invoice exactly once", path: "docs/requirements/REQ-104.md", kind: 1, words: 29 },
  { id: "REQ-105", title: "Retry failed charges", path: "docs/requirements/REQ-105.md", kind: 1, words: 29 },
  { id: "RB-001", title: "Stuck payments", path: "docs/runbooks/RB-001.md", kind: 5, words: 58 },
];

/** The links written in those files' header blocks. */
export const SAMPLE_LINKS: readonly (readonly [string, string])[] = [["API-001", "REQ-104"], ["ARC-001", "ADR-001"], ["REQ-104", "ADR-001"]];

export interface ExampleQuestion { question: string; docId: string; quote: string }

export const EXAMPLES: readonly ExampleQuestion[] = [
  { question: "How many times is an invoice charged?", docId: "REQ-104", quote: "The billing service shall charge each confirmed invoice exactly once within 2 seconds of confirmation." },
  { question: "What stops a double charge?", docId: "ADR-001", quote: "Every charge request carries an idempotency key and the server stores the first result." },
  { question: "What if a payment is stuck?", docId: "RB-001", quote: "A charge stays pending for more than 5 minutes." },
];
